import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { PreviewOrigin, Slot, previewNetwork } from '@crawlfoundry/contracts/fetch'
import { Instance, compose, configure, environment, type Installation } from './config.ts'
import { execute, templates } from './docker.ts'

function verifyDirectory(i: Installation, path: string) {
  const source = realpathSync(path)
  const home = realpathSync(i.home)
  const index = lstatSync(join(source, 'index.html'))
  if (
    process.platform !== 'linux' ||
    source !== resolve(path) ||
    source === '/' ||
    !lstatSync(source).isDirectory() ||
    !index.isFile() ||
    index.nlink !== 1 ||
    source === home ||
    source.startsWith(home + sep) ||
    home.startsWith(source + sep) ||
    ['.env', '.git', 'secrets', 'instance.json', 'node_modules'].some((file) =>
      existsSync(join(source, file)),
    )
  )
    throw new Error('Use a dedicated public HTML export separate from the installation')
  return source
}
function freeSlot() {
  const taken = new Set(
    execute([
      'network',
      'ls',
      '--filter',
      'label=org.crawlfoundry.slot',
      '--format',
      '{{.Label "org.crawlfoundry.slot"}}',
    ]).split(/\s+/),
  )
  for (let i = 0; i < 32; i++) if (!taken.has(String(i))) return Slot.parse(i)
  throw new Error('No isolated preview network available')
}

export function previewSettings(
  i: Installation,
  email: unknown,
  organization: unknown,
  origin: unknown,
  directory: unknown,
) {
  const account = z.email().toLowerCase().parse(email)
  const requested = PreviewOrigin.parse(origin)
  if (new URL(requested).hostname === new URL(i.origin).hostname)
    throw new Error('Use a distinct preview hostname')
  const current = i.preview
  const site = {
    origin: requested,
    directory: verifyDirectory(i, z.string().min(1).parse(directory)),
    organization: z.uuid().toLowerCase().parse(organization),
    slot: current?.slot ?? freeSlot(),
  }
  if (
    current &&
    (current.organization !== site.organization ||
      current.origin !== site.origin ||
      current.directory !== site.directory)
  )
    throw new Error('This installation has an isolated site. Reuse its settings.')
  const { home, ...stored } = i
  const config = Instance.parse({ ...stored, preview: site })
  const next = { ...config, home }
  const command = {
    action: 'site',
    email: account,
    organization: site.organization,
    origin: site.origin,
  }
  return { command, next, save: () => configure(home, config), undo: () => configure(home, stored) }
}

const endpoints = z
  .record(z.string(), z.object({ Name: z.string(), IPv4Address: z.string() }))
  .nullable()
export function checkIsolation(i: Installation, active: boolean) {
  const config = i.preview
  if (!config) return
  const policy = previewNetwork(config.slot)
  if (readFileSync(join(i.home, '.env'), 'utf8') !== environment(i))
    throw new Error('Review the isolated environment')
  for (const name of ['preview.yaml', 'compose.yaml', i.mode + '.yaml'])
    if (!readFileSync(join(templates, name)).equals(readFileSync(join(i.home, name))))
      throw new Error('Review the isolated service configuration')
  if (!active) {
    verifyDirectory(i, config.directory)
    compose(i, ['up', '--no-start', '--no-recreate', 'preview-dns'])
  }
  const [network] = z
    .array(
      z.object({
        Driver: z.literal('bridge'),
        Internal: z.literal(true),
        EnableIPv6: z.literal(false),
        Labels: z.object({
          'com.docker.compose.project': z.literal(i.id),
          'org.crawlfoundry.slot': z.literal(String(config.slot)),
        }),
        Options: z.object({ 'com.docker.network.bridge.gateway_mode_ipv4': z.literal('isolated') }),
        IPAM: z.object({ Config: z.tuple([z.object({ Subnet: z.literal(policy.subnet) })]) }),
        Containers: endpoints,
      }),
    )
    .length(1)
    .parse(JSON.parse(execute(['network', 'inspect', i.id + '_isolated'])))
  const allowed = new Map([
    [i.id + '-browser-1', policy.browser],
    [i.id + '-preview-site-1', policy.site],
    [i.id + '-preview-dns-1', policy.dns],
  ])
  for (const [id, entry] of Object.entries(network?.Containers ?? {})) {
    const address = allowed.get(entry.Name)
    if (!address || entry.IPv4Address !== address + '/29')
      throw new Error('Unapproved endpoint in the isolated network')
    const attached = z
      .record(z.string(), z.unknown())
      .parse(
        JSON.parse(
          execute(['container', 'inspect', '--format', '{{json .NetworkSettings.Networks}}', id]),
        ),
      )
    if (Object.keys(attached).length !== 1 || !Object.hasOwn(attached, i.id + '_isolated'))
      throw new Error('Unexpected route on an isolated service')
    const mounts = z
      .array(
        z.object({ Type: z.string(), Destination: z.string(), Source: z.string(), RW: z.boolean() }),
      )
      .parse(JSON.parse(execute(['container', 'inspect', '--format', '{{json .Mounts}}', id])))
    const binds = mounts.filter((m) => m.Type === 'bind')
    if (entry.Name === i.id + '-preview-site-1') {
      const [mount] = binds
      if (
        binds.length !== 1 ||
        !mount ||
        mount.Source !== config.directory ||
        mount.RW ||
        mount.Destination !== '/srv/public'
      )
        throw new Error('The active HTML export does not match the approved directory')
    } else if (binds.length) throw new Error('Unexpected mount on an isolated service')
    allowed.delete(entry.Name)
  }
  if (active && allowed.size > 0) throw new Error('The isolated site is unavailable')
}
