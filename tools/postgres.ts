import { configureBackup } from '../deploy/backup-role.ts'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { Client } from 'pg'
import { z } from 'zod'
import { schemaLevel, type Connections } from '@crawlfoundry/database/migrate'

const checkpointPattern = /^cf_checkpoint_[0-9a-f]{32}_[1-9]\d{0,6}_[1-9]\d{0,6}$/

const run = promisify(execFile)
// Recovery syncs the whole data directory, including every local checkpoint.
const recoverySeconds = 600
const recoveryTimeout =
  'Local PostgreSQL is still not ready. Recovery may continue in the background. Check postgres/server.log before retrying.'
export class LocalPostgresError extends Error {}

// On Windows a long-lived postmaster must not keep the parent's stdio pipes open.
function control(
  exe: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number },
) {
  return new Promise<void>((ok, fail) => {
    const child = spawn(exe, args, { ...options, stdio: 'ignore' })
    child.once('error', fail)
    child.once('exit', (code) =>
      code === 0 ? ok() : fail(new Error('Local PostgreSQL control failed (' + String(code) + ')')),
    )
  })
}
const host = '127.0.0.1'
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const secret = () => randomBytes(32).toString('hex')

export async function freePort() {
  const server = createServer()
  await new Promise<void>((ready, fail) => {
    server.once('error', fail)
    server.listen(0, host, ready)
  })
  const info = server.address()
  if (!info || typeof info === 'string') throw new Error('No loopback port available')
  await new Promise<void>((ok, fail) => server.close((e) => (e ? fail(e) : ok())))
  return info.port
}

const databaseName = /^cf_test_[0-9a-f]{24}$/
function freshName() {
  return 'cf_test_' + randomBytes(12).toString('hex')
}

// This helper never accepts an external cluster or a connection string from the environment.
export async function disposablePostgres(staging = join(root, '.agent-work', 'staging', 'postgres')) {
  await mkdir(staging, { recursive: true })
  const parent = await realpath(staging)
  const base = await mkdtemp(join(parent, 'cluster-'))
  const secrets = keys()
  const pg = await cluster(base, secrets, true, async () => {
    const actual = await realpath(base)
    if (actual !== base || dirname(actual) !== parent || !actual.startsWith(join(parent, 'cluster-')))
      throw new Error('Unexpected temporary directory')
    await rm(actual, { recursive: true, maxRetries: 8, retryDelay: 200 })
  })
  return { ...pg, ownerPassword: secrets.owner }
}

// Starts the server of tools/shared-postgres.ts and leaves it running.
export async function newCluster(base: string, secrets: z.infer<typeof Keys>, connections: number) {
  const pg = await cluster(base, secrets, true, () => Promise.resolve(), false, connections)
  await pg.release()
  return pg.port
}

const password = z.string().regex(/^[a-f0-9]{64}$/)
export const Keys = z.strictObject({
  owner: password,
  migrate: password,
  app: password,
  worker: password,
  auth: password,
  signing: password,
  epoch: z.uuid(),
})
export function keys() {
  return {
    owner: secret(),
    migrate: secret(),
    app: secret(),
    worker: secret(),
    auth: secret(),
    signing: secret(),
    epoch: randomUUID(),
  }
}

// Cover startup and shutdown as well as the advisory lock's lifetime. A
// process crash releases this OS endpoint, leaving no stale file to remove.
async function launcherLock(directory: string) {
  const windows = process.platform === 'win32'
  const name = createHash('sha256')
    .update(windows ? directory.toLowerCase() : directory)
    .digest('hex')
  const path = (windows ? '\\\\.\\pipe\\' : '\0') + 'cf-developer-' + name
  const server = createServer((client) => client.destroy())
  await new Promise<void>((ready, fail) => {
    server.once('error', () => fail(new Error('Local database already in use or not verified')))
    server.listen({ path, exclusive: true }, ready)
  })
  return () => new Promise<void>((done) => server.close(() => done()))
}

// Persistent local development uses a private directory outside the checkout.
// Fail closed on partial initialization. Never remove or reinitialize this cluster.
export async function developerPostgres(home: string, mode: 'isolated' | 'app' | 'update' = 'isolated') {
  await mkdir(home, { recursive: true, mode: 0o700 })
  const base = await realpath(home)
  const resources = new AsyncDisposableStack()
  try {
    if (mode !== 'isolated') resources.defer(await launcherLock(base))
    const file = join(base, 'cluster.json')
    const fresh = (await readdir(base)).length === 0
    if (mode === 'update' && fresh) throw new Error('Missing local installation')
    const state = fresh ? keys() : Keys.parse(JSON.parse(await readFile(file, 'utf8')))
    if (fresh) await writeFile(file, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    const pg = resources.use(await cluster(base, state, fresh, undefined, mode !== 'isolated'))
    const urls = await pg.developer(fresh)
    const close = () => resources.disposeAsync()
    return {
      urls,
      epoch: state.epoch,
      signing: state.signing,
      ...(mode === 'app' ? { prepareBackup: pg.prepareBackup } : {}),
      ...(mode === 'update' ? { checkpoint: pg.checkpoint } : {}),
      ...(mode === 'app' && !fresh ? { pruneCheckpoints: pg.pruneCheckpoints } : {}),
      close,
      [Symbol.asyncDispose]: close,
    }
  } catch (error) {
    await resources.disposeAsync()
    throw error
  }
}

// A second local process, such as the provider import, reaches the running
// developer database as the migration role. It never starts, stops or locks
// the cluster, so the launcher keeps running.
export async function runningDeveloper(home: string) {
  const base = await realpath(home)
  const state = Keys.parse(JSON.parse(await readFile(join(base, 'cluster.json'), 'utf8')))
  const platform = process.platform === 'win32' ? 'windows' : process.platform
  const binary = z
    .object({ pg_ctl: z.string() })
    .parse(await import('@embedded-postgres/' + platform + '-' + process.arch))
  const live = await runningCluster(join(base, 'data'), binary.pg_ctl)
  if (!live) throw new Error('Local database not running')
  return {
    migrate:
      'postgresql://cf_migrate:' + state.migrate + '@' + host + ':' + live.port + '/cf_development',
    epoch: state.epoch,
    signing: state.signing,
  }
}

// A detached local app can exit while its private database remains ready.
// Never remove a PID file, reinitialize a cluster or stop a borrowed server.
export async function runningCluster(data: string, controlPath: string, waitForRecovery = false) {
  if (!(await readdir(data)).includes('postmaster.pid')) return
  const deadline = performance.now() + recoverySeconds * 1000
  let previous: string | undefined
  for (let pause = 250; ; pause = Math.min(5000, pause * 2)) {
    const current = await inspectCluster(data, controlPath, waitForRecovery).catch((cause: unknown) => {
      if (cause instanceof LocalPostgresError) throw cause
      throw new LocalPostgresError(
        'Cannot verify local PostgreSQL. Check postgres/server.log. Leave postmaster.pid untouched.',
        { cause },
      )
    })
    if (previous !== undefined && current.header !== previous)
      throw new LocalPostgresError(
        'Local PostgreSQL changed during recovery. Check postgres/server.log.',
      )
    if (current.status === 'ready') return current
    const remaining = deadline - performance.now()
    if (remaining <= 0) throw new LocalPostgresError(recoveryTimeout)
    previous = current.header
    await delay(Math.min(pause, remaining))
  }
}

async function inspectCluster(data: string, controlPath: string, waitForRecovery: boolean) {
  const identity = await readFile(join(data, 'postmaster.pid'), 'utf8')
  const lines = identity.split(/\r?\n/)
  const [pid, directory, epoch, port, , address] = lines
  const status = lines[7]?.trim()
  if (status !== 'ready' && !(waitForRecovery && status === 'starting'))
    throw new LocalPostgresError('Local PostgreSQL is not ready. Check postgres/server.log.')
  if (
    !directory ||
    resolve(directory) !== data ||
    address !== host ||
    !pid ||
    !/^\d+$/.test(pid) ||
    !epoch ||
    !/^\d+$/.test(epoch)
  )
    throw new LocalPostgresError('Unverified local database state. Check postgres/server.log.')
  const number = z.coerce.number().int().min(1024).max(65535).parse(port)
  const { stdout } = await run(controlPath, ['-D', data, 'status'], { windowsHide: true, timeout: 5000 })
  const [headline, command] = stdout.split(/\r?\n/)
  const words = command?.replaceAll('"', '').split(/\s+/)
  if (
    !headline?.split(/\D+/).includes(pid) ||
    !words ||
    words[words.indexOf('-p') + 1] !== String(number) ||
    words[words.indexOf('-h') + 1] !== host
  )
    throw new LocalPostgresError('Unexpected local database process. Check postgres/server.log.')
  return { port: number, identity, header: lines.slice(0, 7).join('\n'), status }
}

async function cluster(
  base: string,
  state: z.infer<typeof Keys>,
  fresh: boolean,
  cleanup?: () => Promise<void>,
  reconnect = false,
  connections = 96,
) {
  const platform = process.platform === 'win32' ? 'windows' : process.platform
  const binary = z
    .object({ pg_ctl: z.string(), initdb: z.string() })
    .parse(await import('@embedded-postgres/' + platform + '-' + process.arch))
  const data = join(base, 'data')
  const passfile = join(base, 'password')
  const ownerPassword = state.owner
  const existing = !fresh && !cleanup
  using notice =
    existing && reconnect
      ? setTimeout(
          () => console.log('Waiting for local PostgreSQL. Recovery can take several minutes.'),
          15000,
        )
      : undefined
  notice?.unref()
  const live = reconnect && existing ? await runningCluster(data, binary.pg_ctl, true) : undefined
  const port = live?.port ?? (await freePort())
  const address = host + ':' + port
  const credentials = { migrate: state.migrate, app: state.app, worker: state.worker, auth: state.auth }
  const hostUrl = 'postgresql://test_admin:' + ownerPassword + '@' + address + '/postgres'
  const admin = new Client({ connectionString: hostUrl, connectionTimeoutMillis: 10000 })
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^PG|^DATABASE_URL$/i.test(key)),
  )
  const options = { env, windowsHide: true, timeout: 60000, cwd: base }
  const slowOptions = { ...options, timeout: (recoverySeconds + 10) * 1000 }
  let started = false
  let closed = false
  let adminClosed = false
  const dbs = new Set<string>()
  function connection(database: string): Connections {
    if (!dbs.has(database)) throw new Error('Not this test cluster')
    const url = (key: keyof typeof credentials) =>
      'postgresql://cf_' + key + ':' + credentials[key] + '@' + address + '/' + database
    return { migrate: url('migrate'), app: url('app'), auth: url('auth'), worker: url('worker') }
  }
  async function provision(name: string, template?: string) {
    await admin.query(
      'CREATE DATABASE ' + name + ' OWNER cf_migrate TEMPLATE ' + (template ?? 'template0'),
    )
    await admin.query('REVOKE ALL ON DATABASE ' + name + ' FROM PUBLIC')
    await admin.query('GRANT CONNECT ON DATABASE ' + name + ' TO cf_auth, cf_app, cf_worker')
  }
  async function developer(first: boolean) {
    const name = 'cf_development'
    if (first) await provision(name)
    dbs.add(name)
    // The local launcher keeps its control lock from first boot through shutdown.
    if (!reconnect) {
      await admin.end()
      adminClosed = true
    }
    return connection(name)
  }
  async function prepareBackup(password?: string) {
    if (!reconnect || adminClosed || !dbs.has('cf_development'))
      throw new Error('Missing local installation')
    const db = new Client({ connectionString: hostUrl.replace(/postgres$/, 'cf_development') })
    try {
      await db.connect()
      if (password) await db.query(configureBackup(password, false))
      else
        await db.query(`DO $$ BEGIN IF to_regrole('cf_backup') IS NOT NULL THEN ALTER ROLE cf_backup NOLOGIN PASSWORD NULL; END IF; END $$;
 UPDATE app.installation SET backup_state=NULL,backup_reason=NULL`)
    } finally {
      await db.end()
    }
  }
  async function checkpoint(name: string) {
    if (
      closed ||
      adminClosed ||
      cleanup ||
      fresh ||
      !reconnect ||
      !dbs.has('cf_development') ||
      !checkpointPattern.test(name)
    )
      throw new Error('Unexpected local checkpoint')
    // CREATE DATABASE needs an empty source and a connection to another DB.
    // The copy is never opened. A template does not copy database-level ACLs.
    await admin.query(
      'CREATE DATABASE ' + name + ' OWNER cf_migrate TEMPLATE cf_development ALLOW_CONNECTIONS false',
    )
    await admin.query('REVOKE ALL ON DATABASE ' + name + ' FROM PUBLIC')
    await admin.query('GRANT CONNECT ON DATABASE ' + name + ' TO cf_auth, cf_app, cf_worker')
  }
  async function pruneCheckpoints() {
    if (closed || adminClosed || cleanup || fresh || !reconnect || !dbs.has('cf_development')) return
    const db = new Client({ connectionString: connection('cf_development').migrate })
    await db.connect()
    try {
      // Hold the active installation stable. DROP runs separately on the launcher connection.
      await db.query('BEGIN')
      const active = await db.query(
        `SELECT FROM app.installation WHERE enabled AND NOT paused AND epoch=$1
          AND current_database()='cf_development' AND current_user='cf_migrate' FOR SHARE`,
        [state.epoch],
      )
      if (active.rowCount !== 1) return
      const copies = await db.query<{ name: string; oid: number }>(
        `WITH matches AS (
          SELECT d.datname AS name,d.oid,d.datallowconn,d.datdba,d.datistemplate,e.at,
            count(*) OVER (PARTITION BY e.id) AS names,count(*) OVER (PARTITION BY e.at) AS stamps
          FROM app.system_event e JOIN pg_database d
            ON starts_with(d.datname,'cf_checkpoint_'||replace(e.id::text,'-','')||'_')
          WHERE e.event='update_started' AND e.target=$1 AND e.at>0
            AND e.at<=extract(epoch FROM statement_timestamp())*1000)
        SELECT name,oid FROM matches WHERE names=1 AND stamps=1 AND NOT datallowconn
          AND NOT datistemplate AND datdba='cf_migrate'::regrole ORDER BY at DESC`,
        [state.epoch],
      )
      let kept = 0
      for (const { name, oid } of copies.rows) {
        if (!checkpointPattern.test(name)) continue
        const parts = name.split('_')
        const from = Number(parts[3])
        const to = Number(parts[4])
        if (from >= to || to > schemaLevel) continue
        if (++kept <= 3) continue
        const locked = await admin.query(
          `SELECT FROM pg_database WHERE oid=$1 AND datname=$2 AND NOT datallowconn
            AND NOT datistemplate AND datdba='cf_migrate'::regrole`,
          [oid, name],
        )
        if (locked.rowCount === 1) await admin.query('DROP DATABASE ' + name)
      }
      await db.query('COMMIT')
    } finally {
      await db.end()
    }
  }
  async function create(template?: string) {
    if (template !== undefined && (!databaseName.test(template) || !dbs.has(template)))
      throw new Error('Invalid snapshot')
    const name = freshName()
    await provision(name, template)
    dbs.add(name)
    return { name, urls: connection(name), epoch: randomUUID() }
  }
  // Leaves the server running for other processes.
  async function release() {
    closed = true
    await admin.end()
  }
  async function close() {
    if (closed) return
    closed = true
    if (!adminClosed) await admin.end().catch(() => undefined)
    // Flushing a large database can take as long as recovering it at startup.
    if (started)
      await control(
        binary.pg_ctl,
        ['-D', data, '-m', cleanup ? 'immediate' : 'fast', '-w', '-t', String(recoverySeconds), 'stop'],
        slowOptions,
      )
    await cleanup?.()
  }
  try {
    if (fresh) {
      await writeFile(passfile, ownerPassword + '\n', { flag: 'wx', mode: 0o600 })
      await run(
        binary.initdb,
        [
          '-D',
          data,
          '-U',
          'test_admin',
          '--auth=scram-sha-256',
          '--pwfile=' + passfile,
          '-E',
          'UTF8',
          '--locale=C',
          ...(cleanup ? ['--no-sync'] : []),
        ],
        { ...options, timeout: 180000 },
      )
      await unlink(passfile)
    }
    const socket = platform === 'windows' ? '' : " -c unix_socket_directories=''"
    // A disposable cluster is deleted on close, so it never has to survive a crash.
    const volatile = cleanup
      ? ' -c fsync=off -c full_page_writes=off -c synchronous_commit=off -c jit=off'
      : ''
    // One server for every test at once. Copying a small database is its most frequent work.
    const busy =
      connections > 96
        ? ' -c shared_buffers=1GB -c max_wal_size=8GB -c checkpoint_timeout=1h -c wal_level=minimal' +
          // Parallel upgrades can hold locks on several complete schemas at once.
          ' -c max_wal_senders=0 -c autovacuum_naptime=600 -c max_locks_per_transaction=256'
        : ''
    if (!live) {
      const startedAt = performance.now()
      await control(
        binary.pg_ctl,
        [
          '-D',
          data,
          '-o',
          '-h ' +
            host +
            ' -p ' +
            port +
            ' -c timezone=UTC -c log_min_error_statement=panic -c max_connections=' +
            connections +
            volatile +
            busy +
            socket,
          '-l',
          join(base, 'server.log'),
          '-w',
          ...(existing ? ['-t', String(recoverySeconds)] : []),
          'start',
        ],
        existing ? slowOptions : options,
      ).catch((cause: unknown) => {
        if (!existing) throw cause
        const timedOut = performance.now() - startedAt >= recoverySeconds * 1000
        throw new LocalPostgresError(
          timedOut ? recoveryTimeout : 'Local PostgreSQL failed to start. Check postgres/server.log.',
          { cause },
        )
      })
    }
    started = !live
    await admin.connect()
    if (reconnect) {
      // The PID file records process creation, earlier than pg_postmaster_start_time().
      // Verify the exact file checked with pg_ctl, even when startup crosses a second.
      const check = await admin.query<{ path: string; safe: boolean }>(
        `SELECT current_setting('data_directory') AS path,
        inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=$1 AND NOT pg_is_in_recovery()
        AND ($2::text IS NULL OR pg_read_file('postmaster.pid')=$2)
        AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND backend_type='client backend')
        AND pg_try_advisory_lock(hashtext('cf.developer')) AS safe`,
        [port, live?.identity ?? null],
      )
      const row = check.rows[0]
      if (!row?.safe || resolve(row.path) !== data)
        throw new Error('Local database already in use or not verified')
    }
    if (fresh) {
      for (const [key, password] of Object.entries(credentials)) {
        await admin.query(
          'CREATE ROLE cf_' +
            key +
            " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '" +
            password +
            "'",
        )
      }
      await admin.query('ALTER ROLE cf_auth SET search_path = auth,pg_catalog')
    }
    return {
      port,
      create,
      developer,
      prepareBackup,
      checkpoint,
      pruneCheckpoints,
      release,
      close,
      [Symbol.asyncDispose]: close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
