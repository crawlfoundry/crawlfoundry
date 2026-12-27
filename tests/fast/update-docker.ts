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
let paused = false
let restarted = false
let pulled = false
export function spawn(command: string, args: string[]) {
  const dumping = args.includes('pg_dump')
  if (command !== 'docker' || (!dumping && !args.includes('pg_restore')))
    throw new Error('Unexpected asynchronous command')
  log(dumping ? 'dump' : 'restore')
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: 0,
  })
  child.stdout.end(dumping ? 'PGDMP-simulated' : '')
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
      return { paused: !approved, installed: approved, schema: 1 }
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

function compose(args: string[]) {
  if (args.includes('stop')) log('stop')
  if (args.includes('template1')) return ok('ready')
  // A restored database confirms durable writes before it is handed over.
  if (args.at(-1)?.includes('initdb --sync-only')) return ok('on')
  const suggestions = args.at(-1) === 'suggestions'
  if (args.includes('up') && suggestions && fail === 'profile-start') return failed
  if (!args.includes('ps')) return ok()
  if (args.includes('-q')) {
    if (suggestions) {
      log('suggestions')
      if (fail === 'profile-missing' || (fail === 'profile-start' && restarted)) return ok()
    }
    return ok('a'.repeat(64))
  }
  if (!args.includes('--format')) return ok()
  const names = ['app', 'postgres', 'browser', 'worker', 'mail', 'valkey', 'proxy']
  if (args.includes('suggestions.yaml')) names.push('suggestions')
  const unavailable =
    fail === 'profile-unhealthy' ||
    (fail === 'profile-after' && restarted) ||
    (fail === 'pull-profile' && process.env.UPDATE_PULLED === '1')
  return ok(
    JSON.stringify(
      names.map((Service) => ({
        Service,
        State: 'running',
        ...(Service === 'suggestions' && { Health: unavailable ? 'unhealthy' : 'healthy' }),
      })),
    ),
  )
}

export function spawnSync(command: string, args: string[], options: { input?: string }) {
  if (command !== 'docker') throw new Error('Unexpected command')
  switch (args[0] ?? '') {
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
      return ok('linux/amd64')
    case 'container': {
      if (args[1] === 'inspect' && args.at(-1)?.endsWith('-operator')) return failed
      const release = Release.parse(
        JSON.parse(readFileSync(join(import.meta.dirname, 'images/release.json'), 'utf8')),
      )
      const drift = fail === 'drift' || (fail === 'drift-after' && restarted)
      return ok('sha256:' + (drift ? '1'.repeat(64) : release.images.worker) + ' true')
    }
    case 'compose':
      if (options.input?.includes('GRANT') && options.input.includes('\\if :agent')) log('agent-role')
      return compose(args)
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
    case 'image': {
      log('inspect')
      if (fail === 'offline') return failed
      const release = Release.parse(
        JSON.parse(readFileSync(join(import.meta.dirname, 'images/release.json'), 'utf8')),
      )
      const ref = args.at(-1) ?? ''
      if (fail?.startsWith('pull-') && !pulled && ref.includes('/app@') && release.version !== '1.0.9')
        return failed
      if (args[3] === '{{.Id}}') return ok(ref.split('@')[1])
      if (args[3] === '{{.Os}}/{{.Architecture}}') return ok('linux/amd64')
      if (args[3]?.includes('org.crawlfoundry.source'))
        return ok(ref.includes('/app@') ? release.images.app : release.images.worker)
      throw new Error('Unexpected image query')
    }
    case 'run': {
      const [header = '', body = ''] = (options.input ?? '').split(erasureSeparator)
      const { action, recovery } = JSON.parse(header) as { action: string; recovery?: true }
      log('operator.' + action)
      if (process.env.UPDATE_RECOVERY) {
        const reply = recoveryReply(process.env.UPDATE_RECOVERY, action)
        return ok(JSON.stringify(recovery ? { ...reply, recovery: 'ok' } : reply))
      }
      if (action === fail) return failed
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
      const verification = !args.includes('cf0000000000000000_state')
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
          schema: fail === 'schema' ? 2 : 1,
          backupAt: now,
          verifiedAt: now,
          failedAt: null,
        }),
      )
    }
    default:
      throw new Error('Unexpected Docker operation')
  }
}
