import { join } from 'node:path'
import { readFileSync, statfsSync, existsSync, unlinkSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { z } from 'zod'
import { backupHealth } from '@crawlfoundry/contracts/session'
import { withoutService, serviceState } from './optional-services.ts'
import { requireConnectIdle } from './connect.ts'
import { stopAgent } from './agent.ts'
import { repositoryStatus, requireRepositoryIdle } from './sandbox/prepare.ts'
import { checkIsolation } from './preview.ts'
import {
  checkProviderFiles,
  compose,
  configure,
  connectSide,
  serviceMode,
  rendererRuntime,
  type Installation,
} from './config.ts'
import { rendererFiles, checkRendererImage, removeRenderer } from './renderer.ts'
import { execute, localTag, release, runningImage } from './docker.ts'
import { checkTracking, verifyTracking } from './tracking-control.ts'
import {
  prepareAutocomplete,
  prepareProviders,
  marketService,
  providerServices,
  removeProviderFiles,
  type ProviderSet,
  type ProviderSettings,
} from './providers.ts'

const password = z.string().regex(/^[0-9a-f]{64}$/)
const rendererUnavailable =
  'Renderer unavailable. HTML mode active. Check the image and sandbox, then run start.'
export function firstDatabase(i: Installation) {
  compose(i, ['config', '--quiet'])
  compose(i, ['up', '-d', '--wait', '--wait-timeout', '390', 'postgres'])
  const roles = ['migrate', 'auth', 'app', 'worker']
  const sql = [
    'BEGIN;',
    "SELECT NOT EXISTS (SELECT FROM pg_roles WHERE rolname='cf_migrate') AS fresh \\gset",
    '\\if :fresh',
    'REVOKE ALL ON DATABASE crawl FROM PUBLIC;',
  ]
  for (const name of roles) {
    const value = password.parse(readFileSync(join(i.home, 'secrets', name), 'utf8').trim())
    sql.push(
      'CREATE ROLE cf_' +
        name +
        " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '" +
        value +
        "';",
    )
  }
  // pg_restore replays object grants by role name. Restore no password or login.
  if (i.agentKeyMode)
    sql.push(
      'CREATE ROLE cf_agent NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;',
    )
  sql.push(
    'ALTER ROLE cf_auth SET search_path=auth,pg_catalog;',
    'ALTER DATABASE crawl OWNER TO cf_migrate;',
    'GRANT CONNECT ON DATABASE crawl TO cf_auth,cf_app,cf_worker;',
    '\\endif',
    'COMMIT;',
  )
  compose(
    i,
    [
      'exec',
      '-T',
      '-u',
      'postgres',
      'postgres',
      'psql',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      'crawl',
    ],
    sql.join('\n') + '\n',
  )
}

// A killed Docker client can leave an operator between create and start.
// The installation lock excludes other callers. Never remove by name, force a
// running command to stop, or reuse a container from a different installation.
function operatorSlot(i: Installation) {
  const name = i.id + '-operator'
  const label = 'io.crawlfoundry.operator-epoch'
  const format = `{{.Id}} {{.State.Status}} {{.HostConfig.AutoRemove}} {{.HostConfig.NetworkMode}} {{index .Config.Labels "${label}"}}`
  const current = execute(['container', 'inspect', '--format', format, name], { optional: true })
  if (current) {
    const id = current.split(' ')[0]!
    if (!/^[0-9a-f]{64}$/.test(id) || current !== id + ' created true ' + i.id + '_state ' + i.epoch)
      throw new Error('Operator slot is occupied. Check the installation before resuming.')
    execute(['container', 'rm', id])
  }
  return ['--name', name, '--label', label + '=' + i.epoch]
}
export function control(i: Installation, cmd: Record<string, unknown>) {
  const mount =
    'type=bind,source=' + join(i.home, 'secrets', 'migrate') + ',target=/run/secrets/migrate,readonly'
  const response = execute(
    [
      'run',
      '--rm',
      ...operatorSlot(i),
      '--pull',
      'never',
      '-i',
      '--log-driver',
      'none',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--pids-limit',
      '96',
      '--memory',
      '512m',
      '--network',
      i.id + '_state',
      '--mount',
      mount,
      '-e',
      'CF_DB_HOST=postgres',
      '-e',
      'CF_EPOCH=' + i.epoch,
      '-e',
      'CF_SERVICE_MODE=' + serviceMode(i),
      i.images.CF_APP_IMAGE,
      'src/operator.mjs',
    ],
    { input: JSON.stringify(cmd), wait: 420000 },
  )
  return z.record(z.string(), z.unknown()).parse(JSON.parse(response))
}
export function databaseOnly(i: Installation) {
  compose(i, ['up', '-d', '--wait', '--wait-timeout', '390', 'postgres'])
}
// Use the original Compose definitions even for older installations. Only
// attach optional credentials after their respective service passes its checks.
function startWithProfiles(i: Installation, mode: 'start' | 'restart' | 'existing' = 'start') {
  let runtime = i
  const unavailable: string[] = []
  function start(service: 'suggestions' | 'market' | 'umami') {
    try {
      if (service === 'umami') checkTracking(i)
      if (mode === 'existing') {
        if (!compose(i, ['ps', '-q', '--status', 'running', service]))
          throw new Error('Optional service stopped')
      } else compose(i, ['up', '-d', '--wait', '--wait-timeout', '240', '--no-deps', service])
      if (service === 'umami') verifyTracking(i)
    } catch {
      if (mode !== 'existing') compose(i, ['stop', '--timeout', '45', service])
      if (service === 'market' && i.providers?.connect)
        throw new Error(
          'Connect requires a healthy local market worker. Check the profile and retry start.',
        )
      unavailable.push(service)
      runtime = { ...runtime, ...withoutService(runtime, service) }
    }
  }
  if (i.tracking?.state === 'enabled') start('umami')
  if (i.providers?.suggestions) start('suggestions')
  if (marketService(i.providers)) start('market')
  compose(runtime, [
    'up',
    '-d',
    '--wait',
    '--wait-timeout',
    '420',
    '--no-deps',
    ...(mode === 'restart' ? ['--force-recreate'] : []),
    'app',
  ])
  if (unavailable.length)
    console.warn(
      'Optional services unavailable: ' + unavailable.join(', ') + '. Review status and repeat start.',
    )
  return unavailable
}
export function up(i: Installation) {
  if (existsSync(join(i.home, 'retired'))) throw new Error('This installation has been retired')
  try {
    checkProviderFiles(i)
    checkIsolation(i, false)
    const runtime = rendererRuntime(i, true)
    if (i.renderer || i.tracking?.state === 'enabled' || providerServices(i.providers).length) {
      compose(runtime, [
        'up',
        '-d',
        '--wait',
        '--wait-timeout',
        '420',
        'postgres',
        'valkey',
        'worker',
        'mail',
        'browser',
        ...(i.preview ? ['preview-site', 'preview-dns'] : []),
      ])
      startWithProfiles(runtime)
      if (i.mode === 'caddy')
        compose(runtime, ['up', '-d', '--wait', '--wait-timeout', '420', '--no-deps', 'proxy'])
    } else compose(i, ['up', '-d', '--wait', '--wait-timeout', '420'])
    checkIsolation(i, true)
    if (i.renderer && !runtime.renderer) {
      console.warn(rendererUnavailable)
      return false
    }
    return true
  } catch (error) {
    if (i.preview) stopPreview(i)
    throw error
  }
}
export function stopPreview(i: Installation) {
  if (!i.preview) return
  for (const service of ['browser', 'preview-site', 'preview-dns']) {
    const ids = execute([
      'ps',
      '-q',
      '--filter',
      'label=com.docker.compose.project=' + i.id,
      '--filter',
      'label=com.docker.compose.service=' + service,
    ])
    if (ids) execute(['stop', '--timeout', '10', ...ids.split(/\s+/)])
  }
}
export function down(i: Installation) {
  stopAgent(i)
  compose(i, ['stop', '--timeout', '45'])
}
export function setMapProfile(i: Installation, mapProfile: NonNullable<Installation['mapProfile']>) {
  if (i.version !== release.version) throw new Error('Use the matching installer to configure maps')
  checkProviderFiles(i)
  const { home, ...previous } = i
  const next = { ...i, mapProfile }
  checkProviderFiles(next, true)
  const running = !!compose(i, ['ps', '-q', '--status', 'running', 'app'])
  const restart = ['up', '-d', '--wait', '--wait-timeout', '420', '--no-deps', 'app']
  try {
    configure(home, { ...previous, mapProfile })
    checkProviderFiles(next)
    compose(next, ['config', '--quiet'])
    if (running) compose(next, restart)
  } catch (error) {
    configure(home, previous)
    if (running) compose(i, restart)
    throw error
  }
}

export function setRenderer(i: Installation, renderer?: string) {
  if (!renderer && !i.renderer) return
  if (i.version !== release.version) throw new Error('Use the matching installer to configure rendering')
  checkProviderFiles(i)
  const running = ['worker', 'app'].filter((name) =>
    compose(i, ['ps', '-q', '--status', 'running', name]),
  )
  if (renderer) {
    if (running.length !== 2) throw new Error('Start the installation before enabling rendering')
    checkRendererImage(renderer, execute)
  }
  const { home, ...previous } = i
  const config = { ...previous, renderer }
  const next = { home, ...config }
  checkProviderFiles(next, true)
  if (i.renderer && i.renderer !== renderer) removeRenderer((args) => compose(i, args))
  try {
    configure(home, config)
    checkProviderFiles(next)
    compose(next, ['config', '--quiet'])
  } catch (error) {
    configure(home, previous)
    throw error
  }
  if (!renderer) for (const name of rendererFiles) unlinkSync(join(home, name))
  const runtime = rendererRuntime(next, true)
  if (running.includes('worker'))
    compose(runtime, ['up', '-d', '--wait', '--wait-timeout', '420', '--no-deps', 'worker'])
  if (running.includes('app')) startWithProfiles(runtime, 'existing')
  if (renderer && !runtime.renderer) throw new Error(rendererUnavailable)
}
export function setProviders(i: Installation, input: ProviderSettings | undefined, confirmed = false) {
  if (!input && !i.providers) return
  const side = connectSide(i)
  if (!side && input?.connect && !confirmed)
    throw new Error('Review the permanent Connect side and repeat with --confirm')
  if (side && (input?.external || (input?.connect && input.connect.side !== side)))
    throw new Error('The Connect side is fixed for this installation')
  replaceProviders(i, () => (input ? prepareProviders(i, input) : undefined))
}

export function setAutocomplete(i: Installation, enabled: boolean) {
  replaceProviders(i, () => prepareAutocomplete(i, enabled))
}

function replaceProviders(i: Installation, prepare: () => ProviderSet | undefined) {
  if (i.version !== release.version) throw new Error('Use the matching installer to configure providers')
  checkProviderFiles(i, 'replace')
  const { home, providers: previous, ...base } = i
  const running = !!compose(i, ['ps', '-q', '--status', 'running', 'app'])
  const selected = prepare()
  if (selected === previous) return
  const side = connectSide(i)
  const binding = !side && !!selected?.connect
  const config = { ...base, providers: selected, disconnected: selected?.connect ? undefined : side }
  const next = { home, ...config }
  try {
    checkProviderFiles(next, true)
    // Avoid downtime when orders are open, then recheck with admission closed.
    const ensureSettled = () => {
      const connect = previous?.connect || selected?.connect
      if (!marketService(previous) && !connect) return
      const status = control(i, { action: 'status' })
      if (status.marketPending || status.keywordPending)
        throw new Error('Resolve open market and keyword orders before changing providers')
      if (connect) requireConnectIdle(status, previous?.connect, selected?.connect)
    }
    ensureSettled()
    if (
      binding &&
      i.agentKeyMode &&
      compose(i, ['--profile', 'agent', 'ps', '-q', '--status', 'running', 'agent'])
    )
      throw new Error('Stop the agent before enabling Connect')
    const services = providerServices(previous)
    compose(i, ['stop', '--timeout', '45', 'app', ...services])
    try {
      ensureSettled()
      if (
        binding &&
        control(i, { action: 'bind-connect', mode: serviceMode(next), confirmed: true }).ok !== true
      )
        throw new Error('Connect binding failed')
    } catch (error) {
      if (running) startWithProfiles(rendererRuntime(i))
      throw error
    }
    if (services.length) compose(i, ['rm', '-f', ...services])
    configure(home, config)
  } catch (error) {
    removeProviderFiles(home, selected)
    throw error
  }
  removeProviderFiles(home, previous)
  checkProviderFiles(next)
  compose(next, ['config', '--quiet'])
  if (running) {
    const runtime = rendererRuntime(next)
    if (binding)
      compose(runtime, ['up', '-d', '--wait', '--wait-timeout', '420', '--no-deps', 'worker', 'mail'])
    if (startWithProfiles(runtime, 'restart').length)
      throw new Error(
        'Settings saved. Optional services failed to start. Check status and run start to retry.',
      )
  }
}
export function capacity(i: Installation) {
  const fs = statfsSync(i.home)
  return {
    version: i.version,
    origin: i.origin,
    mode: i.mode,
    processors: availableParallelism(),
    memoryMiB: Math.floor(totalmem() / 1048576),
    freeMiB: Math.floor((fs.bsize * fs.bavail) / 1048576),
    concurrentAudits: 1,
    browserMiB: 256,
  }
}
// A signed installation record alone does not establish what is running.
export function automaticUpdateReady(i: Installation) {
  try {
    requireRepositoryIdle(i)
  } catch {
    return false
  }
  const images = i.images
  const expected: Record<string, string | undefined> = {
    app: images.CF_APP_IMAGE,
    worker: images.CF_WORKER_IMAGE,
    mail: images.CF_WORKER_IMAGE,
    postgres: images.CF_POSTGRES_IMAGE,
    browser: images.CF_BROWSER_IMAGE,
    valkey: images.CF_VALKEY_IMAGE,
  }
  if (i.mode === 'caddy') expected.proxy = images.CF_CADDY_IMAGE
  if (i.preview) {
    expected['preview-site'] = images.CF_BROWSER_IMAGE
    expected['preview-dns'] = images.CF_BROWSER_IMAGE
  }
  if (i.renderer) expected.renderer = i.renderer
  if (i.tracking?.state === 'preparing') return false
  if (i.tracking?.state === 'enabled') expected.umami = localTag('umami')
  for (const name of providerServices(i.providers)) expected[name] = images.CF_WORKER_IMAGE
  // The agent needs manual approval to restart. Do not silently stop it.
  if (i.agentKeyMode && compose(i, ['--profile', 'agent', 'ps', '-q', '--status', 'running', 'agent']))
    return false
  return (
    Object.entries(expected).every(
      ([name, ref]) => !!ref && runningImage(compose(i, ['ps', '-q', '--status', 'running', name]), ref),
    ) && diagnose(i).healthy
  )
}
export function diagnose(i: Installation) {
  const names =
    i.mode === 'caddy'
      ? ['proxy', 'app', 'postgres', 'browser', 'worker', 'mail', 'valkey']
      : ['app', 'postgres', 'browser', 'worker', 'mail', 'valkey']
  if (i.preview) names.push('preview-dns', 'preview-site')
  if (i.tracking?.state === 'enabled') names.push('umami')
  if (i.renderer) names.push('renderer')
  names.push(...providerServices(i.providers))
  const output = compose(i, [
    ...(i.agentKeyMode ? ['--profile', 'agent'] : []),
    'ps',
    '-a',
    '--format',
    'json',
  ])
  const entries = z
    .array(z.object({ Service: z.string(), State: z.string(), Health: z.string().optional() }))
    .parse(
      output.startsWith('[')
        ? JSON.parse(output)
        : output
            .split('\n')
            .filter(Boolean)
            .map((s): unknown => JSON.parse(s)),
    )
  const services = Object.fromEntries(
    names.map((name) => {
      const item = entries.find((x) => x.Service === name)
      return [name, serviceState(item)]
    }),
  )
  const results: Record<string, unknown> = { ...capacity(i), services }
  if (i.agentKeyMode)
    results.agent = {
      keyMode: i.agentKeyMode,
      state: serviceState(entries.find((x) => x.Service === 'agent')),
    }
  let rendererHealthy = true
  if (i.renderer) {
    rendererHealthy = services.renderer === 'healthy' && !!rendererRuntime(i).renderer
    results.renderer = { image: i.renderer, ready: rendererHealthy }
  }
  if (i.providers)
    results.providers = {
      external: i.providers.external,
      google: i.providers.google,
      suggestions: i.providers.suggestions,
      ...(i.providers.marketLibrary && { marketLibrary: true }),
      ...(i.providers.marketSupplier && { marketSupplier: true }),
    }
  const providersHealthy = providerServices(i.providers).every((name) => services[name] === 'healthy')
  let healthy = Object.entries(services).every(
    ([name, s]) =>
      ['suggestions', 'market', 'renderer'].includes(name) || s === 'healthy' || s === 'running',
  )
  const repository = repositoryStatus(i)
  if (repository) {
    results.repository = repository
    if (!repository.hostReady || !repository.servicesReady) healthy = false
  }
  if (i.tracking) {
    const { state, version } = i.tracking
    results.tracking = { state, version }
    if (state === 'preparing') healthy = false
    // Umami's heartbeat alone does not check the database or the account.
    if (state === 'enabled') {
      try {
        checkProviderFiles(i)
        checkTracking(i)
        verifyTracking(i)
        results.tracking = { state, version, authenticated: true }
      } catch {
        results.tracking = { state, version, authenticated: false }
        healthy = false
      }
    }
  }
  try {
    checkIsolation(i, true)
    const db = control(i, { action: 'status' })
    results.database = db
    const backup = backupHealth(
      {
        backupAt: db.backupAt ? Number(db.backupAt) : null,
        verifiedAt: db.verifiedAt ? Number(db.verifiedAt) : null,
        failedAt: db.failedAt ? Number(db.failedAt) : null,
      },
      Date.now(),
    )
    results.backupAgeHours = backup.ageHours
    results.backup = backup.status
    results.pendingMigrations = Math.max(0, release.schema - Number(db.schema))
    if (
      db.paused ||
      !db.installed ||
      results.backup !== 'verified' ||
      db.schema !== release.schema ||
      i.version !== release.version ||
      !db.worker ||
      !db.browser
    )
      healthy = false
  } catch {
    results.database = 'unavailable'
    healthy = false
  }
  return { healthy: healthy && providersHealthy && rendererHealthy, readyForUpdate: healthy, results }
}
