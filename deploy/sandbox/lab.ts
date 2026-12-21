// Bundled separately on a reviewed, dedicated Linux lab host. Never imported
// by the regular installer. Keep its lock, service checks and agent startup.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { MissingKvm } from '@crawlfoundry/core/sandboxd'
import { startAgent, stopAgent } from '../agent.ts'
import { checkProviderFiles, compose, open, serviceMode } from '../config.ts'
import { localEngine, release, execute } from '../docker.ts'
import { lockInstallation } from '../lock.ts'
import { requireActiveSource } from '../recovery-roles.ts'
import { updating } from '../update.ts'
import { checkLabProfile } from './profile.ts'
import { ready, repositoryOverlay } from './host.ts'

declare const LAB_RELEASE: string
declare const LAB_AGENT: string
declare const LAB_REPOSITORY: string
const app = ['up', '-d', '--no-deps', '--wait', '--wait-timeout', '240', 'app']

async function main() {
  const { values, positionals } = parseArgs({
    options: { home: { type: 'string' }, confirm: { type: 'boolean' } },
    allowPositionals: true,
  })
  const [action] = positionals
  if (
    !values.home ||
    !values.confirm ||
    positionals.length !== 1 ||
    (action !== 'start' && action !== 'repository' && action !== 'stop')
  )
    throw new Error('Use start, repository or stop with --home DIR --confirm')
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    process.env.CF_SANDBOX_HOST !== 'isolated-lab' ||
    process.env.DOCKER_HOST ||
    process.env.DOCKER_CONTEXT ||
    createHash('sha256')
      .update(readFileSync(join(import.meta.dirname, 'images/release.json')))
      .digest('hex') !== LAB_RELEASE
  )
    throw new Error('Use the reviewed local Linux lab installation')
  const home = resolve(values.home)
  await using lock = await lockInstallation(home)
  void lock
  const i = open(home)
  requireActiveSource(home)
  if (
    serviceMode(i) !== 'selfhost' ||
    i.agentKeyMode !== 'isolated' ||
    i.version !== release.version ||
    updating(i) ||
    existsSync(join(home, 'initializing')) ||
    existsSync(join(home, 'restored.json'))
  )
    throw new Error('Use a ready isolated self-host lab')
  if (
    execute(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']) !==
    'unix:///var/run/docker.sock'
  )
    throw new Error('Use the local system Docker socket')
  localEngine()
  function restoreApp() {
    using files = mkdtempDisposableSync(join(home, '.lab-'))
    const path = join(files.path, 'repository.yaml')
    writeFileSync(
      path,
      LAB_REPOSITORY.replace('${CF_GITHUB_EGRESS_NETWORK:?}', i.id + '-github-egress'),
      { flag: 'wx', mode: 0o400 },
    )
    compose(i, ['-f', path, 'rm', '--stop', '--force', 'github'])
    compose(i, app)
  }
  if (action === 'stop') {
    checkProviderFiles(i, 'replace')
    stopAgent(i)
    restoreApp()
    return
  }
  await ready()
  const repository = action === 'repository'
  let restore = false
  try {
    startAgent(i, (command) => {
      using files = mkdtempDisposableSync(join(home, '.lab-'))
      const flags: string[] = []
      const add = (name: string, text: string) => {
        const path = join(files.path, name)
        writeFileSync(path, text, { flag: 'wx', mode: 0o400 })
        flags.push('-f', path)
      }
      add('agent.yaml', LAB_AGENT)
      if (repository)
        add(
          'repository.yaml',
          repositoryOverlay(i.id, home, LAB_REPOSITORY, process.env.CF_GITHUB_EGRESS_NETWORK),
        )
      const profile = compose(i, [...flags, '--profile', 'agent', 'config', '--format', 'json'])
      checkLabProfile(profile, repository)
      if (repository) {
        restore = true
        compose(i, [...flags, ...app.slice(0, -1), 'github'])
        compose(i, [...flags, ...app])
        const socket = lstatSync('/run/cf-repository/worker.sock')
        if (!socket.isSocket() || socket.uid !== 1000 || (socket.mode & 0o777) !== 0o600)
          throw new Error('Missing private repository socket')
      }
      compose(i, [...flags, ...command])
    })
  } catch (error) {
    if (restore) restoreApp()
    throw error
  }
}

main().catch((error) => {
  process.exitCode = error instanceof MissingKvm ? MissingKvm.exitCode : 1
  console.error(
    error instanceof MissingKvm
      ? 'KVM is unavailable'
      : 'Review lab mode, release, role, sockets and Docker settings',
  )
})
