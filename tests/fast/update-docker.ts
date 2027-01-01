// esbuild substitutes this module for node:child_process in both test packages.
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Release } from '../../deploy/manifest.ts'
import { erasureSeparator } from '@crawlfoundry/contracts/recovery'
import { UpdateNotice } from '@crawlfoundry/contracts/update-notice'

const log = (step: string) => appendFileSync(String(process.env.UPDATE_TRACE), step + '\n')
const fail = process.env.UPDATE_FAIL
const platform = process.env.UPDATE_PLATFORM ?? 'linux/amd64'
const schema = Number(process.env.UPDATE_SCHEMA ?? 1)
const installation = process.env.UPDATE_INSTALLATION ?? 'cf0000000000000000'
const manifest = () =>
  Release.parse(JSON.parse(readFileSync(join(import.meta.dirname, 'images/release.json'), 'utf8')))
let paused = process.env.UPDATE_DRAINED === 'yes'
let dumped = false
let restarted = false
let restoring = false
let pulled = false
let labStarted = false
const labId = 'sha256:' + 'c'.repeat(64)
const labContainer = 'd'.repeat(64)
export function spawn(command: string, args: string[]) {
  const dumping = args.includes('pg_dump')
  if (command !== 'docker' || (!dumping && !args.includes('pg_restore')))
    throw new Error('Unexpected asynchronous command')
  log(dumping ? 'dump' : 'restore')
  if (dumping) dumped = true
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: 0,
  })
  child.stdout.end(dumping && fail !== 'empty-dump' ? 'PGDMP-simulated' : '')
  child.stdin.resume()
  child.stdin.once('finish', () => child.emit('close', !dumping && fail === 'restore' ? 1 : 0))
  return child
}

const ok = (stdout = '') => ({ status: 0, stdout })
const failed = { status: 1 }

// Model only the Docker and operator responses. The rollback test keeps the
// real signed controllers, private files, recovery decisions and handoff.
function recoveryReply(organization: string, action: string) {
  const account = 'a'.repeat(64)
  const owners = [{ organization, account, digest: account }]
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([account, owners]))
    .digest('hex')
  const approved = readFileSync(String(process.env.UPDATE_TRACE), 'utf8').includes('operator.resume\n')
  switch (action) {
    case 'status':
      return { paused: !approved, installed: approved, schema }
    case 'approved':
      return { approved }
    case 'candidates':
      return { organizations: [{ id: organization }] }
    case 'recovery-roles':
      return { operator: account, owners, fingerprint }
    case 'preflight':
      return { ready: true, organizations: [organization], accounts: [account] }
    case 'retire':
      return { retired: true, receipts: [] }
    case 'restore':
    case 'replay':
    case 'resume':
      return { ok: true }
    default:
      throw new Error('Unexpected recovery command')
  }
}

function attachLab(service: string | undefined) {
  log('attach-' + service)
  if (service === 'lab') {
    if (fail === 'lab-start') return failed
    labStarted = true
  }
  if (service === 'worker' && fail === 'lab-worker') return failed
  return ok()
}

function compose(args: string[], input?: string) {
  if (args.at(-1) === 'backup') {
    if (args.includes('start')) log('backup-start')
    if (args.includes('ps') && fail === 'database-full') return ok()
    if (fail === 'backup-stop') {
      if (args.includes('ps')) return ok('backup')
      if (args.includes('stop')) {
        log('backup-stop')
        return failed
      }
    }
  }
  if (args.includes('df')) {
    log('database-space')
    const full = fail === 'database-full' || (fail === 'full-after-dump' && dumped)
    const free = full ? 1024 : 1024 * 1024 * 1024
    return ok('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/db 1 1 ' + free + ' 1% /')
  }
  if (input?.includes('pg_try_advisory_lock')) {
    log('schema-lock')
    return ok(restoring || fail === 'transaction-open' ? 'f' : 't')
  }
  if (input?.includes('pg_database_size')) {
    log('size')
    return ok(fail === 'space' ? '9007199254740991' : '4096')
  }
  if (input?.includes('GRANT') && input.includes('\\if :agent')) {
    log('agent-role')
    if (fail === 'agent-role') return failed
  }
  if (args.at(-1) === 'SELECT id,digest FROM cf_schema.change ORDER BY id') {
    const history = manifest().migrations.slice(0, schema)
    return ok(
      history
        .map(({ digest }, i) => i + 1 + '|' + (fail === 'history' ? 'f'.repeat(64) : digest))
        .join('\n'),
    )
  }
  return serviceReply(args)
}

function serviceReply(args: string[]) {
  if (args.includes('stop')) log('stop')
  if (args.includes('template1')) return ok('ready')
  // A restored database confirms durable writes before it is handed over.
  if (args.at(-1)?.includes('initdb --sync-only')) return ok('on')
  const service = args.at(-1)
  if (args.includes('lab.yaml') && args.includes('up')) return attachLab(service)
  if (process.env.UPDATE_LAB === 'yes' && args.includes('up') && args.includes('worker'))
    log('base-worker')
  const marketDown =
    fail === 'market-missing' ||
    fail === 'current-market' ||
    (fail === 'market-drift-after' && !restarted) ||
    (fail === 'market-start' && restarted)
  if (service === 'market' && args.includes('up')) {
    log('start-market')
    if (marketDown) return failed
  }
  if (service === 'market' && marketDown && args.includes('stop') && args.includes('75')) return failed
  if (
    args.includes('up') &&
    (service === 'suggestions' || service === 'github') &&
    fail === 'profile-start'
  )
    return failed
  if (!args.includes('ps')) return ok()
  if (args.includes('-q')) return serviceId(args, marketDown)
  if (!args.includes('--format')) return ok()
  const names = ['app', 'postgres', 'browser', 'worker', 'mail', 'valkey', 'proxy']
  if (args.includes('suggestions.yaml')) names.push('suggestions')
  if (args.includes('market-installation.yaml') && !marketDown) names.push('market')
  const unavailable =
    fail === 'profile-unhealthy' ||
    (fail === 'profile-after' && restarted) ||
    (fail === 'pull-profile' && process.env.UPDATE_PULLED === '1')
  return ok(
    JSON.stringify(
      names.map((Service) => ({
        Service,
        State: 'running',
        ...(Service === 'market' && { Health: 'healthy' }),
        ...(Service === 'suggestions' && { Health: unavailable ? 'unhealthy' : 'healthy' }),
      })),
    ),
  )
}

function serviceId(args: string[], marketDown: boolean) {
  const service = args.at(-1)
  if (fail === 'stopped') return ok(args.includes('exited') ? 'a'.repeat(64) : '')
  if (service === 'market') {
    if (marketDown) return ok()
    if (fail === 'market-drift' || (fail === 'market-drift-after' && restarted))
      return ok('b'.repeat(64))
  }
  if (fail === 'current-renderer' && service === 'renderer') return ok()
  if (service === 'github' && process.env.UPDATE_PUBLISHED && (!restarted || fail === 'profile-start'))
    return ok()
  if (fail === 'missing-worker' && service === 'worker') return ok()
  if (service === 'suggestions') {
    log('suggestions')
    if (fail === 'profile-drift') return ok('b'.repeat(64))
    if (fail === 'profile-missing' || (fail === 'profile-start' && restarted)) return ok()
  }
  if (
    (restarted || fail === 'current' || fail?.startsWith('current-')) &&
    process.env.UPDATE_PUBLISHED &&
    (service === 'app' || service === 'github')
  )
    return ok('b'.repeat(64))
  return ok('a'.repeat(64))
}

function labReply(args: string[]) {
  switch (args[0] ?? '') {
    case 'info':
      return ok('8 8589934592')
    case 'rm':
      if (args.at(-1) !== labContainer) throw new Error('Unexpected removal')
      log('remove-lab')
      labStarted = false
      return ok()
    case 'ps':
      if (args.at(-1)?.startsWith('label=com.docker.compose.service=lab')) {
        return ok(labStarted || fail === 'lab-drift' || fail === 'lab-running' ? labContainer : '')
      }
      return undefined
    case 'container':
      if (args.at(-1) === labContainer) {
        if (args[3] === '{{.State.Health.Status}}') return ok('healthy')
        return ok((fail === 'lab-drift' ? 'sha256:' + '1'.repeat(64) : labId) + ' true')
      }
      return undefined
    default:
      return undefined
  }
}

export function spawnSync(
  command: string,
  args: string[],
  options: { input?: string; timeout?: number },
) {
  if (command !== 'docker') throw new Error('Unexpected command')
  if (process.env.UPDATE_LAB === 'yes') {
    const reply = labReply(args)
    if (reply) return reply
  }
  switch (args[0] ?? '') {
    case 'network':
      if (args[1] !== 'inspect') throw new Error('Unexpected network operation')
      return failed
    case 'ps':
      if (!process.env.UPDATE_RECOVERY) throw new Error('Unexpected process inspection')
      return ok(
        readFileSync(String(process.env.UPDATE_TRACE), 'utf8').includes('stop\n') ? '' : 'source',
      )
    case 'volume':
      if (!process.env.UPDATE_RECOVERY) throw new Error('Unexpected volume inspection')
      return ok('source_database')
    case 'context':
      return ok('unix:///mock')
    case 'version':
      return ok(platform)
    case 'container': {
      if (args[1] === 'inspect' && args.at(-1)?.endsWith('-operator')) {
        if (fail === 'operator-running')
          return ok(
            'a'.repeat(64) + ' running true cf0000000000000000_state ' + process.env.UPDATE_EPOCH,
          )
        return failed
      }
      const release = manifest()
      const drift = fail === 'drift' || (fail === 'drift-after' && restarted)
      const id = args.at(-1) === 'b'.repeat(64) ? release.images.app : release.images.worker
      return ok('sha256:' + (drift ? '1'.repeat(64) : id) + ' true')
    }
    case 'compose':
      return compose(args, options.input)
    case 'pull': {
      log('pull')
      pulled = true
      process.env.UPDATE_PULLED = '1'
      // Both bundled controllers run in this isolated child. Advance only
      // their clock while the simulated image download is in progress.
      const delay = fail === 'pull-window' ? 30 : fail === 'pull-expiry' ? 61 : 0
      const now = Date.now()
      if (delay) Date.now = () => now + delay * 60_000
      return ok()
    }
    case 'image':
      return imageReply(args)
    case 'run':
      if (options.input && /"action":"(migrate|restore|finish-upgrade)"/.test(options.input)) {
        if (options.timeout !== 0) throw new Error('Client can abandon the database')
      }
      return operatorReply(args, options.input)
    default:
      throw new Error('Unexpected Docker operation')
  }
}

function imageReply(args: string[]) {
  log('inspect')
  if (fail === 'offline') return failed
  const release = manifest()
  const ref = args.at(-1) ?? ''
  if (process.env.UPDATE_LAB === 'yes' && (ref.includes('/lab@') || ref === labId)) {
    log('inspect-lab')
    if (fail === 'lab-missing' || (fail === 'lab-pull' && !pulled)) return failed
    if (args[3] === '{{.Id}}') return ok(labId)
    if (args[3] === '{{json .}}')
      return ok(
        JSON.stringify({
          Id: labId,
          Os: 'linux',
          Architecture: 'amd64',
          Config: { Labels: { 'org.crawlfoundry.lab': '1', 'org.crawlfoundry.source': 'e'.repeat(64) } },
        }),
      )
  }
  if (fail?.startsWith('pull-') && !pulled && ref.includes('/app@') && release.version !== '1.0.9')
    return failed
  if (args[3] === '{{.Id}}') return ok(ref.split('@')[1])
  if (args[3] === '{{.Os}}/{{.Architecture}}') return ok(platform)
  if (args[3]?.includes('org.crawlfoundry.source'))
    return ok(ref.includes('/app@') ? release.images.app : release.images.worker)
  throw new Error('Unexpected image query')
}

function operatorReply(args: string[], input?: string) {
  const [header = '', body = ''] = (input ?? '').split(erasureSeparator)
  const { action, recovery } = JSON.parse(header) as { action: string; recovery?: true }
  log('operator.' + action)
  if (process.env.UPDATE_RECOVERY) {
    const reply = recoveryReply(process.env.UPDATE_RECOVERY, action)
    return ok(JSON.stringify(recovery ? { ...reply, recovery: 'ok' } : reply))
  }
  if (action === fail) return failed
  if (action === 'restore' && fail === 'restore-open') restoring = true
  if (restoring || (action === 'migrate' && fail === 'lost-reply'))
    return { status: null, signal: 'SIGTERM' }
  if (action === 'finish-upgrade' && !restarted) throw new Error('Services not started')
  if (action === 'update-notice') {
    const notice = UpdateNotice.parse(JSON.parse(body))
    log('preview ' + JSON.stringify(notice))
    return ok(JSON.stringify({ ok: true }))
  }
  if (action === 'drain') paused = true
  if (action === 'restart') {
    // Keep the journal visible until the test kills this controller.
    if (fail === 'interrupt') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000)
    paused = false
    restarted = true
  }
  const verification = !args.includes(installation + '_state')
  const now = String(Date.now())
  return ok(
    JSON.stringify({
      installed: !verification,
      ...(fail !== 'legacy' && { updateNotice: true }),
      paused: verification || paused,
      worker: true,
      browser: true,
      pending: fail === 'busy' ? 1 : 0,
      reserved: '0',
      ...(recovery && {
        recovery: fail === (verification ? 'copy-hold' : 'source-hold') ? 'agent' : 'ok',
      }),
      schema: fail === 'schema' ? 2 : verification ? manifest().schema : schema,
      backupAt: now,
      verifiedAt: now,
      failedAt: null,
    }),
  )
}
