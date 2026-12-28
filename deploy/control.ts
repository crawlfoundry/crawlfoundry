import { backupRole } from './backup-role.ts'
import { backupSettings, startBackups, stopBackups } from './backup-host.ts'
import { join } from 'node:path'
import { readFileSync, rmSync, statfsSync, existsSync, unlinkSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { z } from 'zod'
import { backupHealth } from '@crawlfoundry/contracts/session'
import { operatorInput } from './receipts.ts'
import { withoutService, serviceState } from './optional-services.ts'
import { requireConnectIdle } from './connect.ts'
import {
  beginProviderChange,
  changingProviders,
  finishProviderChange,
  pendingProviderChange,
  providerTarget,
} from './provider-change.ts'
import { stopAgent } from './agent.ts'
import { repositoryStatus, requireRepositoryIdle } from './sandbox/prepare.ts'
import { crawlTemplate } from './crawl-template.ts'
import { checkIsolation } from './preview.ts'
import { proxyDefinition } from './proxy.ts'
import { atomicFile, syncParent } from './files.ts'
import {
  inPostgres,
  psql,
  checkProviderFiles,
  compose,
  configure,
  connectSide,
  Instance,
  open,
  serviceMode,
  rendererRuntime,
  stopDatabase,
  type Installation,
} from './config.ts'
import {
  defaultRenderer,
  rendererDescription,
  rendererFiles,
  checkRendererImage,
  removeRenderer,
} from './renderer.ts'
import { execute, localTag, publishedRenderer, release, runningImage, templates } from './docker.ts'
import type { SourceProbe } from './source-release.ts'
import { checkTracking, verifyTracking } from './tracking-control.ts'
import {
  prepareAutocomplete,
  prepareProviders,
  marketService,
  providerServices,
  providerTemplates,
  removeProviderFiles,
  type ProviderSet,
  type ProviderSettings,
} from './providers.ts'

const password = z.string().regex(/^[0-9a-f]{64}$/)
const unsafeVolume = new Error(
  'Cannot confirm an empty database volume for this installation. Keep it and use a new directory for a fresh install or restore.',
)

function requireDatabaseVolume(i: Installation, volume: string) {
  // A label in compose.yaml would let `compose up -y` replace every existing volume.
  const format = ['com.docker.compose.project', 'com.docker.compose.volume']
    .map((label) => '{{index .Labels "' + label + '"}}')
    .join(' ')
  if (execute(['volume', 'inspect', '--format', format, volume]) !== i.id + ' database')
    throw unsafeVolume
}

function startDatabase(i: Installation) {
  databaseOnly(i)
  // pg_isready also succeeds when the requested database is missing.
  const query = `SELECT CASE WHEN EXISTS (SELECT FROM pg_database WHERE datname='crawl') THEN 'ready'
    WHEN NOT EXISTS (SELECT FROM pg_roles WHERE oid >= 16384)
    AND NOT EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('postgres','template0','template1'))
    THEN 'empty' ELSE 'unknown' END`
  return compose(i, [
    ...inPostgres,
    'psql',
    '-XAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-d',
    'template1',
    '-c',
    query,
  ])
}

function initializeDatabase(i: Installation) {
  const pending = join(i.home, 'database-pending')
  const volume = i.id + '_database'
  const fresh = existsSync(pending)
  if (fresh) {
    if (
      readFileSync(pending, 'utf8') !== i.epoch ||
      readFileSync(join(i.home, 'initializing'), 'utf8') !== i.id ||
      existsSync(join(i.home, 'restored.json'))
    )
      throw unsafeVolume
    if (execute(['volume', 'ls', '-q', '--filter', 'name=^' + volume + '$']))
      requireDatabaseVolume(i, volume)
  }
  const state = startDatabase(i)
  if (state !== 'ready') {
    if (!fresh || state !== 'empty') throw unsafeVolume
    requireDatabaseVolume(i, volume)
    const id = compose(i, ['ps', '-q', 'postgres'])
    const mount = '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql"}}{{.Name}}{{end}}{{end}}'
    if (
      !/^[a-f0-9]{64}$/.test(id) ||
      execute(['container', 'inspect', '--format', mount, id]) !== volume
    )
      throw unsafeVolume
    execute(['stop', id])
    execute(['rm', id])
    requireDatabaseVolume(i, volume)
    execute(['volume', 'rm', volume])
    if (startDatabase(i) !== 'ready') throw new Error('Incomplete database')
  }
  // Permanently close the recovery window before creating roles or migrating.
  if (fresh) {
    requireDatabaseVolume(i, volume)
    unlinkSync(pending)
    syncParent(pending)
  }
}

export function firstDatabase(i: Installation) {
  try {
    compose(i, ['config', '--quiet'])
    initializeDatabase(i)
  } catch (error) {
    if (error === unsafeVolume) throw error
    throw new Error(
      'Database setup incomplete. Check Docker and the PostgreSQL logs. Repeat install with the same settings or restore into a new directory. Keep the volume.',
      { cause: error },
    )
  }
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
    backupRole,
    'ALTER ROLE cf_auth SET search_path=auth,pg_catalog;',
    'ALTER DATABASE crawl OWNER TO cf_migrate;',
    'GRANT CONNECT ON DATABASE crawl TO cf_auth,cf_app,cf_worker;',
    '\\endif',
    'COMMIT;',
    // After a power loss PostgreSQL otherwise syncs every file on its own,
    // which takes up to a minute on Docker Desktop.
    'ALTER SYSTEM SET recovery_init_sync_method=syncfs;',
  )
  // Nothing is worth keeping before the first schema is complete. Writing every
  // new file to disk separately takes most of the setup time on slow disks.
  psql(i, [...sql, 'ALTER SYSTEM SET fsync=off;', 'SELECT pg_reload_conf();'])
}
// Required after firstDatabase, before the installation accepts any data. One
// sync of the file system covers everything written so far. The last checkpoint
// already runs with the regular setting.
export function secureDatabase(i: Installation) {
  const query = 'psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d crawl -c '
  const script = [
    'set -e',
    query + 'CHECKPOINT -c "ALTER SYSTEM RESET fsync" -c "SELECT pg_reload_conf()"',
    'initdb --sync-only --sync-method=syncfs --pgdata "$PGDATA"',
    query + 'CHECKPOINT -c "SHOW fsync"',
  ]
  const output = compose(i, [...inPostgres, 'sh', '-c', script.join('\n')])
  if (output.split('\n').at(-1) !== 'on') throw new Error('Database writes are not durable')
}
// The optional agent login is created once by the operator. A new schema can
// add functions it needs, so every update grants the rights of this release.
export function refreshAgentRole(i: Installation) {
  const file = readFileSync(join(templates, 'agent-role.sql'), 'utf8')
  const grants = file.replace(/^CREATE ROLE cf_agent [A-Z ]+;$/m, '')
  if (grants === file) throw new Error('Invalid agent role definition')
  psql(i, [
    "SELECT to_regrole('cf_agent') IS NOT NULL AS agent \\gset",
    '\\if :agent',
    grants,
    '\\endif',
  ])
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
    { input: operatorInput(cmd), wait: 420000 },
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
  function start(service: 'suggestions' | 'market' | 'umami' | 'github') {
    try {
      if (service === 'umami') checkTracking(i)
      if (mode === 'existing') {
        if (!compose(i, ['ps', '-q', '--status', 'running', service]))
          throw new Error('Optional service stopped')
      } else compose(i, ['up', '-d', '--wait', '--wait-timeout', '240', '--no-deps', service])
      if (service === 'umami') verifyTracking(i)
    } catch {
      if (mode !== 'existing') {
        try {
          compose(i, ['stop', '--timeout', '75', service])
        } catch (error) {
          // A failed start may not have created a suggestions container.
          if (service !== 'suggestions') throw error
        }
      }
      if (service === 'market' && i.providers?.connect)
        throw new Error(
          'Connect requires a healthy local market worker. Check the profile and retry start.',
        )
      unavailable.push(service)
      // The app keeps its connection to GitHub and only says that it is off.
      if (service !== 'github') runtime = { ...runtime, ...withoutService(runtime, service) }
    }
  }
  if (i.tracking?.state === 'enabled') start('umami')
  if (i.providers?.suggestions) start('suggestions')
  // The installation account attaches nothing to the app, so both start together.
  const alongside =
    mode !== 'existing' && providerTemplates(i.providers).includes('market-installation.yaml')
  if (alongside)
    try {
      compose(i, ['up', '-d', '--no-deps', 'market'])
    } catch {
      // The check after the app reports it.
    }
  else if (marketService(i.providers)) start('market')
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
  if (alongside) start('market')
  if (i.github && mode !== 'existing') start('github')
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
    const runtime = i.renderer && rendererRuntime(i).renderer ? i : startRendering(i)
    if (
      i.renderer ||
      i.github ||
      i.tracking?.state === 'enabled' ||
      providerServices(i.providers).length
    ) {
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
    checkIsolation(runtime, true)
    if (!existsSync(join(i.home, 'update.json'))) startBackups(runtime)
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
  stopBackups(i)
  stopAgent(i)
  const services = compose(i, ['ps', '-a', '--services'])
    .split(/\s+/)
    .filter((name) => name && name !== 'postgres')
  if (services.length) compose(i, ['stop', '--timeout', '75', ...services])
  stopDatabase(i)
}
// Deletes the database and all services. The recovery key stays in place.
export function remove(i: Installation) {
  const { home } = i
  // Address the project by name, so that a damaged service definition cannot block removal.
  execute(
    ['compose', '--project-name', i.id, 'down', '--volumes', '--remove-orphans', '--timeout', '45'],
    {
      wait: 600000,
    },
  )
  if (execute(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + i.id]))
    throw new Error('Some services are still present. Repeat the command.')
  rmSync(home, { recursive: true, maxRetries: 3 })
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

// Nginx runs outside and would log the one-time codes of a GitHub sign-in. Only its
// operator can load the rule against that, so GitHub stays off until the second call.
// Nobody else's change to the file is ever replaced.
function githubProxy(i: Installation) {
  if (i.mode !== 'nginx') return
  const proxy = proxyDefinition(i.mode, i.origin, i.port)
  const earlier = proxyDefinition(i.mode, i.origin, i.port, false)
  const file = join(i.home, proxy.name)
  const current = existsSync(file) ? readFileSync(file, 'utf8') : earlier.content
  if (current === proxy.content) return
  if (current !== earlier.content)
    throw new Error(
      'GitHub stays off. ' +
        proxy.name +
        ' was edited. Move it out of the installation folder and repeat this command to get a new one.',
    )
  atomicFile(file, proxy.content, proxy.mode)
  throw new Error(
    'GitHub stays off, because Nginx would still log the codes of GitHub sign-ins. ' +
      proxy.name +
      ' now contains the rule against that. Update it in your HTTPS server, run nginx -t, ' +
      'reload Nginx and then repeat this command.',
  )
}

// Needs no input. The operator registers the app in the browser, so its keys never
// pass this process. Switching off keeps the volume with the keys and connections.
export function setGithub(i: Installation, enabled: boolean) {
  if (i.version !== release.version) throw new Error('Use the matching installer to configure GitHub')
  const file = join(i.home, 'github.yaml')
  // An interrupted switch leaves the file behind and is finished here.
  if (!enabled && !i.github && !existsSync(file)) return
  checkProviderFiles(i)
  if (enabled) githubProxy(i)
  const { home, ...previous } = i
  const config = Instance.parse({ ...previous, github: enabled || undefined })
  const next = { home, ...config }
  const service = { ...i, github: true as const }
  const running = !!compose(i, ['ps', '-q', '--status', 'running', 'app'])
  const restart = (current: Installation) => {
    if (running) startWithProfiles(rendererRuntime(current), 'existing')
  }
  const discard = () => {
    compose(service, ['rm', '--stop', '--force', 'github'])
    unlinkSync(file)
  }
  try {
    if (enabled) checkProviderFiles(next, true)
    configure(home, config)
    compose(next, ['config', '--quiet'])
    // The app keeps running until the service answers.
    if (enabled && running)
      compose(next, ['up', '-d', '--wait', '--wait-timeout', '120', '--no-deps', 'github'])
    restart(next)
  } catch (error) {
    configure(home, previous)
    restart(i)
    if (enabled && !i.github && existsSync(file)) discard()
    throw error
  }
  if (!enabled) discard()
  return running
}

function startBrowser(i: Installation) {
  compose(rendererRuntime(i), ['up', '-d', '--wait', '--wait-timeout', '120', '--no-deps', 'browser'])
}

export function disablePreview(i: Installation) {
  if (!i.preview) return
  if (i.version !== release.version) throw new Error('Use the matching installer to remove the preview')
  checkProviderFiles(i)
  const { home, ...previous } = i
  const config = Instance.parse({ ...previous, preview: undefined })
  const next = { home, ...config }
  const running = !!compose(i, ['ps', '-q', '--status', 'running', 'browser'])
  compose(next, ['config', '--quiet'])
  compose(i, ['rm', '--stop', '--force', 'browser', 'preview-site', 'preview-dns'])
  // Release the project's preview slot without touching the HTML export.
  const network = execute([
    'network',
    'ls',
    '-q',
    '--filter',
    'label=com.docker.compose.project=' + i.id,
    '--filter',
    'label=com.docker.compose.network=isolated',
  ])
  if (network) execute(['network', 'rm', network])
  configure(home, config)
  if (running) startBrowser(next)
}

// One fetch service for the websites of all workspaces (ADR 0008).
export function setCrawler(i: Installation, siteCrawl: Installation['siteCrawl']) {
  if (!siteCrawl && !i.siteCrawl) return
  if (i.version !== release.version) throw new Error('Use the matching installer to configure crawls')
  if (i.preview) throw new Error('Run site --disable before enabling website crawls')
  checkProviderFiles(i, siteCrawl ? false : 'replace')
  const { home, ...previous } = i
  const config = Instance.parse({ ...previous, siteCrawl })
  const next = { home, ...config }
  if (siteCrawl && !crawlTemplate(next, templates, 'upgrade'))
    throw new Error('Review changed service definitions before enabling website crawls')
  const running = !!compose(next, ['ps', '-q', '--status', 'running', 'browser'])
  if (!siteCrawl && running) compose(next, ['stop', '--timeout', '10', 'browser'])
  try {
    configure(home, config)
    compose(next, ['config', '--quiet'])
    if (running) startBrowser(next)
  } catch (error) {
    // Never load a modified crawl template while switching off.
    if (siteCrawl) {
      configure(home, previous)
      if (running) startBrowser(i)
    }
    throw error
  }
}

function startRendering(i: Installation) {
  if (i.renderer) {
    // checkProviderFiles accepted only the shipped template or its exact predecessor.
    const file = join(i.home, 'renderer.yaml')
    const template = readFileSync(join(templates, 'renderer.yaml'), 'utf8')
    if (readFileSync(file, 'utf8') !== template) atomicFile(file, template)
  }
  const runtime = rendererRuntime(i, true)
  if (!i.renderer || runtime.renderer) return runtime
  // Keep the operator's image choice separate from the failed service.
  const { home, ...config } = runtime
  const stopped = Instance.parse({
    ...config,
    rendererState: 'sandbox',
    rendererLocal: i.rendererState === 'auto' ? undefined : i.renderer,
  })
  configure(home, stopped)
  return { home, ...stopped }
}

function automaticChoice(home: string, offline: boolean) {
  if (!publishedRenderer) {
    const arch = execute(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'])
    return { rendererState: arch === 'linux/arm64' ? 'platform' : 'missing' } as const
  }
  return defaultRenderer(publishedRenderer.reference, offline, execute, publishedRenderer.source, home)
}

export function setRenderer(i: Installation, selection?: string, offline = false) {
  if (i.version !== release.version) throw new Error('Use the matching installer to configure rendering')
  checkProviderFiles(i)
  const choice =
    selection === 'auto'
      ? automaticChoice(i.home, offline)
      : selection
        ? { renderer: selection }
        : { rendererState: 'off' as const }
  const { home, ...previous } = i
  const config = Instance.parse({
    ...previous,
    renderer: undefined,
    rendererState: undefined,
    rendererLocal: undefined,
    ...choice,
  })
  const next = { home, ...config }
  const running = ['worker', 'app'].filter((name) =>
    compose(i, ['ps', '-q', '--status', 'running', name]),
  )
  if (next.renderer) {
    if (running.length !== 2) throw new Error('Start the installation before enabling rendering')
    if (selection !== 'auto' && selection !== i.rendererLocal) checkRendererImage(next.renderer, execute)
  }
  checkProviderFiles(next, true)
  if (i.renderer && i.renderer !== next.renderer) removeRenderer((args) => compose(i, args))
  try {
    configure(home, config)
    checkProviderFiles(next)
    compose(next, ['config', '--quiet'])
  } catch (error) {
    configure(home, previous)
    throw error
  }
  if (i.renderer && !next.renderer) for (const name of rendererFiles) unlinkSync(join(home, name))
  const runtime = startRendering(next)
  if ((i.renderer || runtime.renderer) && running.includes('worker'))
    compose(runtime, ['up', '-d', '--wait', '--wait-timeout', '420', '--no-deps', 'worker'])
  if (running.includes('app')) startWithProfiles(runtime, 'existing')
  return runtime
}

// Run only after base services have reached health, so their load counts.
export function installRenderer(i: Installation, offline: boolean) {
  if (i.renderer || i.rendererState === 'off') return i
  if (i.rendererLocal) return setRenderer(i, i.rendererLocal, offline)
  if (
    !publishedRenderer &&
    execute(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}']) !== 'linux/arm64'
  )
    return i
  return setRenderer(i, 'auto', offline)
}

export function setProviders(i: Installation, input: ProviderSettings | undefined, confirmed = false) {
  if (!input && !i.providers) return
  if (input?.linkedUmami && !confirmed)
    throw new Error('Review the existing Umami sites and repeat with --confirm')
  if (input?.cloudMetrics && (!confirmed || !i.cloud))
    throw new Error('Enable Cloud metrics only on a dedicated Cloud installation with --confirm')
  if (i.cloud && (input?.external || input?.connect || input?.marketLibrary))
    throw new Error('Use the separate Cloud profile for this installation')
  const side = connectSide(i)
  if (!side && input?.connect && !confirmed)
    throw new Error('Review the permanent Connect side and repeat with --confirm')
  if (side && (input?.external || (input?.connect && input.connect.side !== side)))
    throw new Error('The Connect side is fixed for this installation')
  replaceProviders(i, () => (input ? prepareProviders(i, input) : undefined))
}

// Leaves the former Connect profile for good. The installation becomes a normal
// self-host, which connects again in the admin area. Repeat after an interruption.
export function releaseConnect(i: Installation, confirmed = false) {
  if (i.version !== release.version) throw new Error('Use the matching installer to configure providers')
  if (i.disconnected !== 'local' || i.providers)
    throw new Error(
      'Revoke the former Connect pairing and run providers --disable on the buying installation first',
    )
  if (!confirmed)
    throw new Error(
      'There is no way back to the former Connect profile. Metrics bought with it are no longer shown and ' +
        'schedules need a new confirmation. Receipts stay. Repeat with --confirm to continue',
    )
  const idle = () => {
    const status = control(i, { action: 'status' })
    if (status.marketPending || status.keywordPending)
      throw new Error('Resolve open market and keyword orders before changing providers')
    requireConnectIdle(status)
  }
  if (i.agentKeyMode && compose(i, ['--profile', 'agent', 'ps', '-q', '--status', 'running', 'agent']))
    throw new Error('Stop the agent before leaving Connect')
  idle()
  const running = !!compose(i, ['ps', '-q', '--status', 'running', 'app'])
  compose(i, ['stop', '--timeout', '45', 'app'])
  try {
    idle()
    if (control(i, { action: 'release-connect', confirmed: true }).ok !== true)
      throw new Error('Connect release failed')
  } catch (error) {
    if (running) startWithProfiles(rendererRuntime(i))
    throw error
  }
  const { home, ...previous } = i
  const config = Instance.parse({ ...previous, disconnected: undefined })
  configure(home, config)
  // Like a new installation, it can use an account from the admin area at once.
  setProviders({ home, ...config }, { external: true })
  if (running) up(open(home))
}

export function setAutocomplete(i: Installation, enabled: boolean) {
  replaceProviders(i, () => prepareAutocomplete(i, enabled))
}

function ensureSettled(i: Installation, selected: ProviderSet | undefined, runtime = i) {
  const previous = i.providers
  const connect = previous?.connect || selected?.connect
  if (!marketService(previous) && !connect) return
  const status = control(i, { action: 'status' })
  if (status.marketPending || status.keywordPending || status.checkPending || status.volumePending)
    throw new Error(
      'Resolve open market, keyword, domain check and search volume orders before changing providers',
    )
  if (connect) requireConnectIdle(status, previous?.connect, selected?.connect)
  if (
    !connectSide(i) &&
    selected?.connect &&
    i.agentKeyMode &&
    compose(runtime, ['--profile', 'agent', 'ps', '-q', '--status', 'running', 'agent'])
  )
    throw new Error('Stop the agent before enabling Connect')
}

function commitProviders(before: Installation, next: Installation) {
  // The permanent binding is idempotent for this exact side and epoch.
  if (
    !connectSide(before) &&
    next.providers?.connect &&
    control(before, { action: 'bind-connect', mode: serviceMode(next), confirmed: true }).ok !== true
  )
    throw new Error('Connect binding failed')
  finishProviderChange(before, next)
}

export function resumeProviders(i: Installation) {
  if (!changingProviders(i.home)) return i
  if (i.version !== release.version) throw new Error('Use the matching installer to configure providers')
  const { before, next, runtime } = pendingProviderChange(i)
  databaseOnly(runtime)
  compose(runtime, ['stop', '--timeout', '60', 'app'])
  ensureSettled(before, next.providers, runtime)
  commitProviders(before, next)
  return next
}

function replaceProviders(i: Installation, prepare: () => ProviderSet | undefined) {
  if (i.version !== release.version) throw new Error('Use the matching installer to configure providers')
  checkProviderFiles(i, 'replace')
  const { home, providers: previous } = i
  const running = !!compose(i, ['ps', '-q', '--status', 'running', 'app'])
  const selected = prepare()
  if (selected === previous) return
  const side = connectSide(i)
  const binding = !side && !!selected?.connect
  const next = providerTarget(i, selected)
  try {
    checkProviderFiles(next, true)
    // Avoid downtime when orders are open, then recheck with admission closed.
    ensureSettled(i, selected)
    const services = providerServices(previous)
    compose(i, ['stop', '--timeout', '75', 'app', ...services])
    try {
      ensureSettled(i, selected)
      if (services.length) compose(i, ['rm', '-f', ...services])
      beginProviderChange(i, selected)
    } catch (error) {
      if (running && !changingProviders(home)) startWithProfiles(rendererRuntime(i))
      throw error
    }
  } catch (error) {
    if (!changingProviders(home)) removeProviderFiles(home, selected)
    throw error
  }
  commitProviders(i, next)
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
export function inspectSource(i: Installation, restartDatabase = false): SourceProbe {
  const inspect = (ref: string, field: string) => execute(['image', 'inspect', '--format', field, ref])
  return {
    image: (ref) => inspect(ref, '{{.Id}}'),
    source: (ref) => inspect(ref, '{{index .Config.Labels "org.crawlfoundry.source"}}'),
    history: () => {
      // A host restart can leave PostgreSQL stopped after the durable update marker.
      // Only a manual resume may start it here, after the signed image checks.
      if (restartDatabase) databaseOnly(i)
      return compose(i, [
        'exec',
        '-T',
        '-u',
        'postgres',
        'postgres',
        'psql',
        '-X',
        '--no-password',
        '-qtA',
        '-v',
        'ON_ERROR_STOP=1',
        '-d',
        'crawl',
        '-c',
        'SELECT id,digest FROM cf_schema.change ORDER BY id',
      ])
    },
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
  if (i.github) expected.github = images.CF_APP_IMAGE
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
function databaseHealth(i: Installation, results: Record<string, unknown>) {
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
    return !(
      db.paused ||
      !db.installed ||
      results.backup !== 'verified' ||
      db.schema !== release.schema ||
      i.version !== release.version ||
      !db.worker ||
      !db.browser
    )
  } catch {
    results.database = 'unavailable'
    return false
  }
}

function serviceNames(i: Installation, backup: boolean) {
  const names = ['app', 'postgres', 'browser', 'worker', 'mail', 'valkey']
  if (i.mode === 'caddy') names.unshift('proxy')
  if (backup) names.push('backup')
  if (i.preview) names.push('preview-dns', 'preview-site')
  if (i.tracking?.state === 'enabled') names.push('umami')
  if (i.renderer) names.push('renderer')
  if (i.github) names.push('github')
  names.push(...providerServices(i.providers))
  return names
}

export function diagnose(i: Installation) {
  const backup = backupSettings(i)
  const names = serviceNames(i, !!backup)
  const output = compose(i, [
    ...(backup && !backup.disabled ? ['--profile', 'backup'] : []),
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
      return [name, name === 'backup' && backup?.disabled ? 'disabled' : serviceState(item)]
    }),
  )
  const results: Record<string, unknown> = { ...capacity(i), services }
  if (i.cloud) results.serviceMode = 'cloud'
  if (i.agentKeyMode)
    results.agent = {
      keyMode: i.agentKeyMode,
      state: serviceState(entries.find((x) => x.Service === 'agent')),
    }
  results.renderer = {
    ready: false,
    reason: i.rendererState ?? 'missing',
    detail: rendererDescription(i),
  }
  let rendererHealthy = true
  if (i.renderer) {
    rendererHealthy = services.renderer === 'healthy' && !!rendererRuntime(i).renderer
    results.renderer = {
      image: i.renderer,
      ready: rendererHealthy,
      ...(!rendererHealthy && { reason: 'stopped' }),
    }
  }
  if (i.providers)
    results.providers = {
      external: i.providers.external,
      ...(i.providers.linkedUmami && { linkedUmami: true }),
      google: i.providers.google,
      suggestions: i.providers.suggestions,
      ...(i.providers.cloudMetrics && { cloudMetrics: true }),
      ...(i.providers.marketLibrary && { marketLibrary: true }),
      ...(i.providers.marketSupplier && { marketSupplier: true }),
    }
  let providersHealthy = providerServices(i.providers).every((name) => services[name] === 'healthy')
  if (i.providers?.cloudMetrics || i.providers?.connect) {
    const field = i.providers.connect ? 'connectProfileValid' : 'cloudTermsValid'
    try {
      checkProviderFiles(i, 'inspect')
      results[field] = true
    } catch {
      results[field] = false
      providersHealthy = false
    }
  }
  let healthy = Object.entries(services).every(
    ([name, s]) =>
      // Updates restart backups only after the new services pass this check.
      (name === 'backup' && (s === 'disabled' || existsSync(join(i.home, 'update.json')))) ||
      ['suggestions', 'market', 'renderer', 'github'].includes(name) ||
      s === 'healthy' ||
      s === 'running',
  )
  const githubHealthy = !i.github || services.github === 'healthy'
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
  // Report the database and backup status even if another service is down.
  if (!databaseHealth(i, results)) healthy = false
  return {
    healthy: healthy && providersHealthy && rendererHealthy && githubHealthy,
    readyForUpdate: healthy && (!i.cloud || providersHealthy),
    results,
  }
}
