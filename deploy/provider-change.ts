import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  checkProviderFiles,
  configure,
  connectSide,
  environment,
  Instance,
  type Installation,
} from './config.ts'
import { execute } from './docker.ts'
import { recordFile, syncParent } from './files.ts'
import {
  providerFiles,
  ProviderSet,
  providerTemplates,
  readPrivateJson,
  removeProviderFiles,
} from './providers.ts'

const path = (home: string) => join(home, 'provider-change.json')
export const changingProviders = (home: string) => existsSync(path(home))
const selection = ({ providers, disconnected }: Installation) => ({ providers, disconnected })
const Change = z.strictObject({
  previous: Instance.pick({ providers: true, disconnected: true }),
  selected: ProviderSet.optional(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
})

// Bind the prepared files to this installation and the exact pair of configurations.
// The journal contains only public selections, never the environment or credentials.
function digest({ home, ...before }: Installation, selected?: ProviderSet) {
  const hash = createHash('sha256').update(
    JSON.stringify([realpathSync(home), Instance.parse(before), selected]),
  )
  for (const file of providerFiles(home, selected)) {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && stat.mode & 0o022))
      throw new Error('Review the prepared provider files')
    hash.update(createHash('sha256').update(readFileSync(file)).digest())
  }
  return hash.digest('hex')
}

export function beginProviderChange(i: Installation, selected?: ProviderSet) {
  if (readFileSync(join(i.home, '.env'), 'utf8') !== environment(i))
    throw new Error('Review the environment for optional services')
  recordFile(
    path(i.home),
    JSON.stringify({ previous: selection(i), selected, digest: digest(i, selected) }),
  )
}

export function providerTarget(i: Installation, selected?: ProviderSet): Installation {
  return { ...i, providers: selected, disconnected: selected?.connect ? undefined : connectSide(i) }
}

export function pendingProviderChange(i: Installation) {
  try {
    const {
      previous,
      selected,
      digest: expected,
    } = Change.parse(readPrivateJson(path(i.home), 8192, 0o077))
    const before = { ...i, providers: previous.providers, disconnected: previous.disconnected }
    const next = providerTarget(before, selected)
    const side = connectSide(before)
    if (expected !== digest(before, selected) || (side && side !== connectSide(next))) throw new Error()
    // configure writes .env first. The installation record can lag, never lead.
    const env = readFileSync(join(i.home, '.env'), 'utf8')
    const staged = env === environment(next)
    const current = JSON.stringify(selection(i))
    if (
      current !== JSON.stringify(selection(before)) &&
      !(staged && current === JSON.stringify(selection(next)))
    )
      throw new Error()
    if (!staged && env !== environment(before)) throw new Error()
    checkProviderFiles(next, 'staged')
    if (!staged) checkProviderFiles(before, 'replace')
    return { before, next, runtime: staged ? next : before }
  } catch {
    throw new Error('Review the interrupted provider change, its files and installation before starting')
  }
}

const outbound = new Map([
  ['providers.yaml', 'provider-outbound'],
  ['linked-umami.yaml', 'provider-outbound'],
  ['market-installation.yaml', 'market-outbound'],
  ['market-supplier.yaml', 'market-outbound'],
  ['cloud-supplier.yaml', 'market-outbound'],
  ['connect-cloud.yaml', 'connect-outbound'],
  ['connect-local.yaml', 'connect-outbound'],
  ['suggestions.yaml', 'suggestions-outbound'],
])
const networks = (i: Installation) =>
  new Set(providerTemplates(i.providers).map((file) => outbound.get(file)))
const format = [
  '{{.Id}} {{.Name}} {{.Driver}} {{.Scope}} {{.Internal}} {{len .Containers}}',
  '{{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.network"}}',
].join(' ')

// Compose leaves networks of removed overlays behind. Never force a detach or
// remove by name. A busy network or daemon must not block the committed change.
function releaseNetworks(before: Installation, next: Installation) {
  const kept = networks(next)
  const options = { optional: true, wait: 2000 }
  for (const key of networks(before)) {
    if (!key || kept.has(key)) continue
    const name = before.id + '_' + key
    const state = execute(['network', 'inspect', '--format', format, name], options)
    const id = state.slice(0, 64)
    if (/^[0-9a-f]{64}$/.test(id) && state === `${id} ${name} bridge local false 0 ${before.id} ${key}`)
      execute(['network', 'rm', id], options)
  }
}

export function finishProviderChange(before: Installation, next: Installation) {
  const { home, ...config } = next
  configure(home, config)
  checkProviderFiles(next)
  removeProviderFiles(home, before.providers)
  unlinkSync(path(home))
  syncParent(path(home))
  releaseNetworks(before, next)
}
