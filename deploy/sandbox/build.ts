// Offline build only. Every external input is listed in an independently
// reviewed lock file. Never crawl a host filesystem or run a guest executable.
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { z } from 'zod'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const path = z
  .string()
  .max(240)
  .regex(
    /^(?:usr\/bin\/python3|(?:usr\/)?lib(?:64)?\/(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/)*[A-Za-z0-9_][A-Za-z0-9._-]*\.(?:py|so(?:\.\d+)*))$/,
  )
  .refine((p) => !p.includes('..') && !p.includes('/site-packages/') && !p.includes('/dist-packages/'))
const Lock = z.strictObject({
  firecracker: digest,
  vmlinux: digest,
  seccomp: digest,
  guest: z.record(path, digest),
})
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')

async function verified(base: string, name: string, expected: string, limit: number) {
  const file = join(base, name)
  let directory = base
  for (const part of name.split('/').slice(0, -1)) {
    directory = join(directory, part)
    if (!(await lstat(directory)).isDirectory()) throw new Error('Invalid artifact directory')
  }
  const info = await lstat(file)
  if (!info.isFile() || info.size > limit) throw new Error('Invalid artifact size or type')
  const data = await readFile(file)
  if (sha(data) !== digest.parse(expected)) throw new Error('Artifact checksum mismatch')
  return data
}

// newc with stable byte order, inode numbers, timestamps, owners and modes.
// The only device entries are generated here. Inputs must be regular files.
export function archive(files: ReadonlyMap<string, Buffer>) {
  const entries = new Set(['dev', 'dev/null', 'dev/console', 'tmp'])
  for (const name of files.keys()) {
    let prefix = ''
    for (const segment of name.split('/')) {
      prefix = prefix ? prefix + '/' + segment : segment
      entries.add(prefix)
    }
  }
  const parts: Buffer[] = []
  const aligned = (data: Buffer) => parts.push(data, Buffer.alloc((4 - (data.length % 4)) % 4))
  let ino = 0
  for (const name of [...entries].sort().concat('TRAILER!!!')) {
    const data = files.get(name)
    const device = name === 'dev/null' ? [1, 3] : name === 'dev/console' ? [5, 1] : null
    const mode = data
      ? name === 'init' || name === 'usr/bin/python3' || /\.so(?:\.\d+)*$/.test(name)
        ? 0o100555
        : 0o100444
      : device
        ? name === 'dev/console'
          ? 0o020600
          : 0o020666
        : name === 'tmp'
          ? 0o041777
          : name === 'TRAILER!!!'
            ? 0
            : 0o040755
    const fields = [
      ++ino,
      mode,
      0,
      0,
      (mode & 0o170000) === 0o040000 ? 2 : 1,
      0,
      data?.length ?? 0,
      0,
      0,
      ...(device ?? [0, 0]),
      name.length + 1,
      0,
    ]
    aligned(
      Buffer.from('070701' + fields.map((n) => n.toString(16).padStart(8, '0')).join('') + name + '\0'),
    )
    if (data) aligned(data)
  }
  return Buffer.concat(parts)
}

// One graph for both services. Check the actual bytes read, including the
// non-JS inputs, before publishing anything from a changing checkout.
function checkout() {
  const inputs = new Map<string, Buffer>()
  async function read(file: string) {
    const bytes = await readFile(file)
    inputs.set(file, bytes)
    return bytes
  }
  async function bundle(entryPoints: Record<string, string>, define: Record<string, string> = {}) {
    const result = await build({
      entryPoints,
      outdir: '.',
      define,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node24',
      write: false,
      charset: 'utf8',
      legalComments: 'inline',
      plugins: [
        {
          name: 'reviewed-sources',
          setup(builder) {
            builder.onLoad({ filter: /\.[jt]s$/ }, async ({ path }) => ({
              contents: await read(path),
              loader: 'default',
            }))
          },
        },
      ],
    })
    await Promise.all(
      [...inputs].map(async ([file, bytes]) => {
        if (!bytes.equals(await readFile(file))) throw new Error('Sandbox sources changed during build')
      }),
    )
    return (name: string) =>
      Buffer.from(result.outputFiles.find((file) => file.path === resolve(name + '.js'))!.contents)
  }
  return { read, bundle }
}

// Keep the signed installer's dist tree untouched. The extra lab command is
// tied to this reviewed checkout and embeds only the two fixed overlays.
export async function buildLab(destination: string) {
  const { read, bundle } = checkout()
  const release = resolve('dist')
  const digest = sha(await read(join(release, 'images/release.json')))
  const overlay = async (name: string) =>
    JSON.stringify((await read('deploy/sandbox/' + name + '-lab.yaml')).toString())
  const command = await bundle(
    { lab: 'deploy/sandbox/lab.ts' },
    {
      'import.meta.dirname': JSON.stringify(release),
      LAB_RELEASE: JSON.stringify(digest),
      LAB_AGENT: await overlay('agent'),
      LAB_REPOSITORY: await overlay('repository'),
    },
  )
  await writeFile(destination, command('lab'), { flag: 'wx', mode: 0o400 })
}

const driver = 'apps/worker/src/sandboxd'
export const sandboxServices = () => services(checkout())
async function services({ read, bundle }: ReturnType<typeof checkout>) {
  const { node } = z
    .object({ node: z.object({ id: z.string().regex(/^sha256:[a-f0-9]{64}$/) }) })
    .parse(JSON.parse((await read('deploy/templates/images.json')).toString()))
  const output = await bundle({ main: driver + '/main.ts', controller: 'deploy/sandbox/controller.ts' })
  return {
    image: node.id,
    main: output('main'),
    controller: output('controller'),
  }
}

export async function buildSandbox(source: string, expected: string, destination: string) {
  const lock = Lock.parse(
    JSON.parse((await verified(source, 'artifacts.json', expected, 2 ** 20)).toString()),
  )
  const guest = new Map<string, Buffer>()
  const sources = checkout()
  guest.set(
    'init',
    Buffer.from((await sources.read(driver + '/guest/init.py')).toString().replaceAll('\r\n', '\n')),
  )
  let size = 0
  for (const [file, pin] of Object.entries(lock.guest)) {
    const data = await verified(source, 'root/' + file, pin, 32 * 2 ** 20)
    size += data.length
    if (size > 240 * 2 ** 20 || guest.size > 4096) throw new Error('Guest archive exceeds limit')
    guest.set(file, data)
  }
  if (!guest.has('usr/bin/python3') || ![...guest.keys()].some((p) => p.endsWith('/libseccomp.so.2')))
    throw new Error('Missing guest runtime')
  const images = {
    firecracker: await verified(source, 'firecracker', lock.firecracker, 256 * 2 ** 20),
    vmlinux: await verified(source, 'vmlinux', lock.vmlinux, 256 * 2 ** 20),
    'guest.cpio': archive(guest),
  }
  for (const binary of [images.firecracker, images.vmlinux, guest.get('usr/bin/python3')!])
    if (
      binary.length < 64 ||
      binary.readUInt32BE() !== 0x7f454c46 ||
      binary[4] !== 2 ||
      binary[5] !== 1 ||
      binary.readUInt16LE(18) !== 62
    )
      throw new Error('Expected Linux x86-64 ELF')
  const seccomp = await verified(source, 'seccomp.json', lock.seccomp, 2 ** 20)
  z.object({
    defaultAction: z.literal('SCMP_ACT_ERRNO'),
    syscalls: z.array(z.object({ names: z.array(z.string()), action: z.string() })).min(1),
  }).parse(JSON.parse(seccomp.toString()))
  const { main, controller, image } = await services(sources)
  const pins = Object.fromEntries(Object.entries(images).map(([name, data]) => [name, sha(data)]))
  const built: Record<string, Buffer> = {
    'vm/images.json': Buffer.from(JSON.stringify(pins)),
    'vm/main.mjs': main,
    'controller.mjs': controller,
    'seccomp.json': seccomp,
  }
  for (const [name, data] of Object.entries(images)) built['vm/' + name] = data
  await mkdir(destination)
  await mkdir(join(destination, 'vm'))
  for (const [name, data] of Object.entries(built))
    await writeFile(join(destination, name), data, {
      flag: 'wx',
      mode: name === 'vm/firecracker' ? 0o555 : 0o444,
    })
  const manifest = {
    image,
    files: Object.fromEntries(Object.entries(built).map(([name, data]) => [name, sha(data)])),
  }
  await writeFile(join(destination, 'manifest.json'), JSON.stringify(manifest), {
    flag: 'wx',
    mode: 0o444,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, pin, out] = process.argv.slice(2)
  if (source === '--lab' && pin && !out) await buildLab(resolve(pin))
  else if (!source || !pin || !out)
    throw new Error('Expected artifact directory, reviewed lock digest and fresh output directory')
  else await buildSandbox(resolve(source), pin, resolve(out))
}
