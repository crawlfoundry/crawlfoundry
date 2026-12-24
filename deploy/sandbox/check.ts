import { existsSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { join } from 'node:path'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { kvmDevice } from '@crawlfoundry/core/sandboxd'
import { checkAgent } from '../agent.ts'
import { compose, serviceMode, type Installation } from '../config.ts'
import { execute, release, runningImage, templates } from '../docker.ts'
import { repositoryCheckInputs, repositorySource } from './check-inputs.ts'
import { ready, repositoryOverlay } from './host.ts'
import { checkLabProfile } from './profile.ts'
import { repositoryRoles } from './roles.ts'
import { requirePlainApp } from './active.ts'
import { sandboxUnit } from './unit.ts'

declare const CF_REPOSITORY_CHECK: string

// Check the selected context before the shared engine probe contacts Docker.
export function requireRepositoryHost(hardware = true) {
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    process.getuid?.() !== 0 ||
    process.env.DOCKER_HOST ||
    process.env.DOCKER_CONTEXT ||
    execute(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']) !==
      'unix:///var/run/docker.sock'
  )
    throw new Error('Use the dedicated Linux x64 host administrator and local system Docker socket')
  if (hardware && !kvmDevice()?.gid) throw new Error('Provide /dev/kvm with a dedicated device group')
}

function runningServices(i: Installation) {
  for (const [service, ref] of [
    ['app', i.images.CF_APP_IMAGE],
    ['worker', i.images.CF_WORKER_IMAGE],
  ] as const) {
    const id = compose(i, ['ps', '-q', '--status', 'running', service])
    if (
      !runningImage(id, ref) ||
      execute([
        'image',
        'inspect',
        '--format',
        '{{index .Config.Labels "org.crawlfoundry.source"}}',
        ref,
      ]) !== release.images[service]
    )
      throw new Error('Check the running app and worker images against the release')
  }
}

export function repositoryProfile(i: Installation, prepare = false) {
  if (serviceMode(i) !== 'selfhost' || i.agentKeyMode !== 'isolated' || i.version !== release.version)
    throw new Error('Use the matching release and an isolated self-host installation')
  // Both use a service named github with keys of its own. The file outlives an
  // interrupted switch, and so may the service.
  if (i.github || existsSync(join(i.home, 'github.yaml')))
    throw new Error('Run github --disable before starting the repository profile')
  if (
    !i.origin.startsWith('https://') ||
    !outboundPolicy({ BlockList, isIP }).AllowedOrigin.safeParse(i.origin).success
  )
    throw new Error('Use an HTTPS domain name without a custom port for the repository broker')
  requirePlainApp(i)
  const checked = repositoryCheckInputs(
    templates,
    typeof CF_REPOSITORY_CHECK === 'string' ? CF_REPOSITORY_CHECK : '',
  )
  const source = repositorySource(
    templates,
    release,
    i.images,
    process.env.CF_RELEASE_EVIDENCE,
    process.env.CF_RELEASE_PUBLIC_KEY,
  )
  checkAgent(i, 'inspect')
  runningServices(i)
  const network = i.id + '-github-egress'
  const overlay = repositoryOverlay(i.id, i.home, checked.repository, network, prepare)
  const profile = compose(
    i,
    ['-f', checked.agent, '-f', '-', '--profile', 'agent', 'config', '--format', 'json'],
    overlay,
  )
  checkLabProfile(profile, true, i)
  const roles = compose(
    i,
    [
      'exec',
      '-T',
      '-u',
      'postgres',
      'postgres',
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-w',
      '-U',
      'postgres',
      '-d',
      'crawl',
    ],
    repositoryRoles(i.epoch, release.migrations),
  )
  if (roles !== 't') throw new Error('Review the installation epoch, schema and isolated database roles')
  return { agent: checked.agent, repository: overlay, unit: checked.unit, source }
}

export async function checkRepository(i: Installation) {
  const { unit, source } = repositoryProfile(i)
  if (!sandboxUnit(unit)) throw new Error('Check the active sandbox service')
  await ready()
  return { status: 'checked', source, version: release.version, started: false }
}
