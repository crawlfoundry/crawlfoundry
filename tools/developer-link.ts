import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { connectionKey } from '@crawlfoundry/core'
import { LinkedUmami, openLinkedUmami, sealLinkedUmami } from '@crawlfoundry/core/providers'

// Provision pre-existing, workspace-bound Umami connections. No token in argv,
// logs, build output or browser state. Never overwrite another binding.
// The first binding stays in umami.enc. Every further workspace gets its own
// file in umami/, named by its workspace ID.

const named = /^[0-9a-f-]{36}\.enc$/
const missing = (e: unknown) => e instanceof Error && 'code' in e && e.code === 'ENOENT'

// Reads every binding of a developer installation. `developer` is the
// directory that holds umami.enc and the postgres directory.
export async function readLinkedUmami(developer: string, key: Buffer) {
  const names = await readdir(join(developer, 'umami')).catch((e: unknown) => {
    if (missing(e)) return []
    throw e
  })
  const files = [
    join(developer, 'umami.enc'),
    ...names
      .filter((name) => named.test(name))
      .sort()
      .map((name) => join(developer, 'umami', name)),
  ]
  const sites: LinkedUmami[] = []
  for (const [index, path] of files.entries()) {
    const data = await readFile(path, 'utf8').catch((e: unknown) => {
      if (missing(e)) return null
      throw new Error('Cannot read the linked Umami configuration')
    })
    if (data === null) continue
    const site = openLinkedUmami(key, data)
    if (index > 0 && !path.endsWith(site.workspaceId + '.enc'))
      throw new Error('Linked Umami file does not match its workspace')
    sites.push(site)
  }
  return sites
}

const Reuse = LinkedUmami.pick({ workspaceId: true, domain: true, id: true })

async function link() {
  // --like <workspace ID> reuses the connection of that existing binding.
  const { values } = parseArgs({ options: { like: { type: 'string' } }, strict: true })
  const base =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? process.env.LOCALAPPDATA
      : join(homedir(), '.local', 'share')
  const home = join(base, 'CrawlFoundry', 'developer')
  const { signing, epoch } = z
    .object({ signing: z.string().min(32), epoch: z.uuid() })
    .parse(JSON.parse(await readFile(join(home, 'postgres', 'cluster.json'), 'utf8')))
  const key = connectionKey(signing, epoch)
  let input = ''
  process.stdin.setEncoding('utf8')
  for await (const part of process.stdin) {
    input += String(part)
    if (input.length > 16384) throw new Error()
  }
  const existing = await readLinkedUmami(home, key)
  let site: LinkedUmami
  if (values.like !== undefined) {
    const like = z.uuid().parse(values.like)
    const source = existing.find((s) => s.workspaceId === like)
    if (!source) throw new Error()
    const { address, scriptOrigin, token } = source
    site = LinkedUmami.parse({ ...Reuse.parse(JSON.parse(input)), address, scriptOrigin, token })
  } else site = LinkedUmami.parse(JSON.parse(input))
  if (existing.some((s) => s.workspaceId === site.workspaceId)) throw new Error()
  const encrypted = sealLinkedUmami(key, site)
  if (!existing.length) {
    await writeFile(join(home, 'umami.enc'), encrypted, { mode: 0o600, flag: 'wx' })
    return
  }
  await mkdir(join(home, 'umami'), { recursive: true, mode: 0o700 })
  await writeFile(join(home, 'umami', site.workspaceId + '.enc'), encrypted, {
    mode: 0o600,
    flag: 'wx',
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  link().catch(() => {
    console.error('Could not provision Umami. Check the installation, existing binding and input.')
    process.exitCode = 1
  })
