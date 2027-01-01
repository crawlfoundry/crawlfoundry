import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkProviderFiles, compose, configure, type Installation } from './config.ts'
import { release } from './docker.ts'
import { localFile } from './files.ts'
import { derivedAgentKey } from './mail.ts'

function secret(i: Installation, name: string) {
  const file = join(i.home, 'secrets', name)
  const info = lstatSync(file)
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 66 ||
    (process.platform !== 'win32' && (info.mode & 0o022) !== 0)
  )
    throw new Error('Review the agent secret files')
  const value = readFileSync(file, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid agent credential')
  return value
}

function checkKey(i: Installation, prepare = false) {
  const path = join(i.home, 'secrets', 'agent-key')
  const expected = derivedAgentKey(secret(i, 'signing'), i.epoch)
  if (prepare && !existsSync(path)) localFile(path, expected + '\n', 0o444)
  if (secret(i, 'agent-key') !== expected)
    throw new Error('The isolated key does not match this installation')
}

export function stopAgent(i: Installation) {
  if (i.agentKeyMode) compose(i, ['--profile', 'agent', 'stop', '--timeout', '45', 'agent'])
}

export function isolateAgent(i: Installation) {
  if (i.version !== release.version) throw new Error('Use the matching installer to isolate agents')
  const { home, ...previous } = i
  const config = { ...previous, agentKeyMode: 'isolated' as const }
  const next = { home, ...config }
  checkProviderFiles(next, true)
  checkProviderFiles(next)
  if (compose(next, ['--profile', 'agent', 'ps', '-q', '--status', 'running']))
    throw new Error('Stop the installation before changing the OpenRouter key mode')
  checkKey(next, true)
  compose(next, ['--profile', 'agent', 'config', '--quiet'])
  configure(home, config)
}

export function checkAgent(i: Installation, mode: 'start' | 'inspect') {
  if (!i.agentKeyMode || i.version !== release.version)
    throw new Error('Run agent-isolate with the matching installer first')
  checkProviderFiles(i, mode === 'inspect' ? mode : false)
  checkKey(i)
  const login = secret(i, 'agent')
  if (
    ['worker', 'app', 'auth', 'migrate', 'postgres', 'signing', 'agent-key'].some(
      (name) => secret(i, name) === login,
    )
  )
    throw new Error('Use a dedicated database password for the agent')
  if (compose(i, ['--profile', 'agent', 'ps', '-q', '--status', 'running', 'agent']))
    throw new Error('The agent is already running')
  if (!compose(i, ['ps', '-q', '--status', 'running', 'worker']))
    throw new Error('Start the regular workers before starting the agent')
  // Check the running app as well as the intended configuration.
  compose(i, [
    'exec',
    '-T',
    'app',
    'node',
    '-e',
    "process.exit(process.env.CF_AGENT_KEY_MODE === 'isolated' ? 0 : 1)",
  ])
}

export function startAgent(
  i: Installation,
  launch = (args: string[]) => {
    compose(i, args)
  },
  slots?: number,
) {
  checkAgent(i, 'start')
  if (slots !== undefined && slots !== i.agentSlots) {
    const { home, ...config } = i
    configure(home, { ...config, agentSlots: slots })
  }
  try {
    launch([
      '--profile',
      'agent',
      'up',
      '-d',
      '--wait',
      '--wait-timeout',
      '240',
      '--no-deps',
      '--force-recreate',
      'agent',
    ])
  } catch (error) {
    stopAgent(i)
    throw error
  }
}
