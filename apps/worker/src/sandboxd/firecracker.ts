import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, lstat, mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { request } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { inspectSandboxContainer, MissingKvm } from '@crawlfoundry/core/sandboxd'
import { SandboxProgram, SandboxResult } from '@crawlfoundry/core/agent-sandbox'
import type { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import { exchange } from './protocol.ts'

const root = '/opt/cf-vm'
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const Images = z.strictObject({ firecracker: hash, vmlinux: hash, 'guest.cpio': hash })

async function protectedPath(path: string, max?: number) {
  const stat = await lstat(path)
  if (
    stat.uid !== 0 ||
    stat.mode & 0o022 ||
    (max ? !stat.isFile() || !stat.size || stat.size > max : !stat.isDirectory())
  )
    throw new Error('Invalid sandbox image path')
}

async function verifyImages(signal: AbortSignal) {
  await protectedPath('/opt')
  await protectedPath(root)
  await protectedPath(root + '/images.json', 1024)
  const pins = Images.parse(JSON.parse(await readFile(root + '/images.json', 'utf8')))
  for (const [file, pin] of Object.entries(pins)) {
    const path = root + '/' + file
    await protectedPath(path, 256 * 1024 ** 2)
    const actual = createHash('sha256')
    for await (const chunk of createReadStream(path, { signal })) actual.update(chunk as Buffer)
    if (actual.digest('hex') !== pin) throw new Error('Unexpected sandbox image')
  }
}

// No drive, network, host volume, MMDS, configurable flags or guest credentials.
// The initramfs and all changes live only in guest memory.
export function configuration(vsock: string) {
  return [
    ['/machine-config', { vcpu_count: 2, mem_size_mib: 1024, smt: false }],
    [
      '/boot-source',
      {
        kernel_image_path: root + '/vmlinux',
        initrd_path: root + '/guest.cpio',
        boot_args: 'console=ttyS0 reboot=k panic=1 pci=off rdinit=/init quiet',
      },
    ],
    ['/vsock', { guest_cid: 3, uds_path: vsock }],
    ['/actions', { action_type: 'InstanceStart' }],
  ] as const
}

function put(socketPath: string, path: string, value: unknown, signal: AbortSignal) {
  const body = Buffer.from(JSON.stringify(value))
  return new Promise<void>((resolve, reject) => {
    const req = request(
      {
        method: 'PUT',
        socketPath,
        path,
        signal,
        agent: false,
        headers: { 'content-type': 'application/json', 'content-length': body.length },
      },
      (reply) => {
        reply.on('error', reject)
        reply.once('end', () => {
          if (reply.complete && reply.statusCode === 204) resolve()
          else reject(new Error('Firecracker refused configuration'))
        })
        reply.resume()
      },
    )
    req.once('error', reject)
    req.end(body)
  })
}

function assertHost() {
  if (process.platform !== 'linux' || process.arch !== 'x64' || process.pid !== 1)
    throw new Error('Sandbox host unavailable')
  const profile = inspectSandboxContainer(true)
  if (profile === 'kvm') throw new MissingKvm()
  if (profile !== 'profile-matched') throw new Error('Sandbox host unavailable')
}

// Verify the image trust root before publishing the worker endpoint.
export async function prepare(cancelled: AbortSignal) {
  assertHost()
  await access('/dev/kvm', constants.R_OK | constants.W_OK)
  await verifyImages(cancelled)
  return boot
}

async function boot(program: string, cancelled: AbortSignal, files?: RepositoryFiles) {
  SandboxProgram.parse(program)
  assertHost()
  const dead = new AbortController()
  const signal = AbortSignal.any([cancelled, dead.signal, AbortSignal.timeout(15_000)])
  signal.throwIfAborted()
  const directory = await mkdtemp('/tmp/cf-vm-')
  const api = directory + '/api.sock'
  const vsock = directory + '/guest.sock'
  try {
    const vm = spawn(root + '/firecracker', ['--api-sock', api], {
      cwd: directory,
      env: {},
      stdio: 'ignore',
      shell: false,
    })
    const exited = new Promise<void>((resolve) => {
      vm.once('error', () => dead.abort())
      vm.once('close', () => {
        dead.abort()
        resolve()
      })
    })
    try {
      while (
        !(await lstat(api).then(
          (s) => s.isSocket(),
          () => false,
        ))
      )
        await wait(20, undefined, { signal })
      for (const [path, body] of configuration(vsock)) await put(api, path, body, signal)
      return SandboxResult.parse(await exchange(vsock, { v: 1, program, files }, signal, true))
    } finally {
      vm.kill('SIGKILL')
      await exited
    }
  } finally {
    for (const path of [api, vsock])
      await unlink(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    await rmdir(directory)
  }
}
