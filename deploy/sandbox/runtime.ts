import { startAgent } from '../agent.ts'
import { checkProviderFiles, compose, type Installation } from '../config.ts'
import { execute } from '../docker.ts'
import { repositoryContainers, requirePlainApp, requireReady } from './active.ts'
import {
  markRepository,
  prepareRepositoryHost,
  rememberRepositorySocket,
  releaseRepositoryHost,
  repositoryPhase,
  restoreAppPending,
} from './prepare.ts'

const up = ['up', '-d', '--no-deps', '--wait', '--wait-timeout', '240']

// Stop by verified ID, even when the host service, its mounts or the external
// credential no longer exist. Never start the normal app during a full stop.
export async function stopRepository(i: Installation, restore = true) {
  const phase = repositoryPhase(i)
  if (phase === 'idle' && !i.agentKeyMode) return { status: 'idle' }
  const containers = repositoryContainers(i)
  if (!containers.size && phase === 'idle') return { status: 'idle' }
  const restart =
    restore && (restoreAppPending(i) || (phase !== 'stopping' && !!containers.get('app')?.running))
  markRepository(i, 'stopping', restart)
  for (const service of ['agent', 'app', 'github'] as const) {
    const current = containers.get(service)
    if (!current) continue
    if (current.running) execute(['container', 'stop', '--timeout', '45', current.id])
    execute(['container', 'rm', current.id])
  }
  requirePlainApp(i)
  if (restart) {
    // A previous attempt may already have restored the healthy plain app.
    // Compose can reuse it without forcing another replacement.
    checkProviderFiles(i, 'inspect')
    compose(i, [...up, 'app'])
    requirePlainApp(i)
    markRepository(i, 'stopping', false)
  }
  await releaseRepositoryHost(i)
  return { status: 'stopped' }
}

// Preflight checks the running plain app. If its replacement fails during
// creation there may be no running container to observe in the catch block.
export async function startRepository(i: Installation) {
  requirePlainApp(i)
  const phase = repositoryPhase(i)
  if (phase !== 'idle' && phase !== 'preparing' && phase !== 'prepared')
    throw new Error('Run repository-stop before starting the repository profile')
  try {
    const profile = await prepareRepositoryHost(i)
    const run = (args: string[]) =>
      compose(i, ['-f', profile.agent, '-f', '-', ...args], profile.repository)
    markRepository(i, 'starting')
    run([...up, '--force-recreate', 'github'])
    requireReady(i, ['github'])
    rememberRepositorySocket(i, 'github')
    markRepository(i, 'starting', true)
    run([...up, '--force-recreate', 'app'])
    requireReady(i, ['github', 'app'])
    rememberRepositorySocket(i, 'repository')
    startAgent(i, run)
    requireReady(i, ['github', 'app', 'agent'])
    markRepository(i, 'active')
    return { status: 'started' }
  } catch (error) {
    if (repositoryPhase(i) !== 'idle') await stopRepository(i)
    throw error
  }
}
