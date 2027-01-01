import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID, type UUID } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Client } from 'pg'
import type { ServiceMode } from '@crawlfoundry/contracts/provider-settings'
import { policy } from '@crawlfoundry/core/policy'
import { migrate, restore, type Connections } from '@crawlfoundry/database/migrate'
import { schemaLevel } from '../packages/database/src/history.ts'
import { closeKept, keepConnections, keptConnections } from './kept-connections.mjs'
import { newCluster, keys, Keys, root, runningCluster } from './postgres.ts'

// All tests share one local server that stays running. Every state a test starts from is
// prepared once as a template, and every caller works in its own copy of it. Tests that
// change server-wide state, such as roles, use disposablePostgres instead.
const connections = 600
const staleAfter = 2 * 3600_000
// The product simulates money only in a database whose name starts with cf_test_. A live
// copy has another name and follows the rules of a real installation.
const ownName = /^cf_(test|live)_[0-9a-f]{24}$/
type Profile = 'test' | 'live'
const fresh = (profile: Profile = 'test') => 'cf_' + profile + '_' + randomBytes(12).toString('hex')

// The operating system releases this endpoint when its process ends.
async function exclusive<T>(directory: string, task: () => Promise<T>) {
  const name = 'cf-test-' + createHash('sha256').update(directory.toLowerCase()).digest('hex')
  const path = (process.platform === 'win32' ? '\\\\.\\pipe\\' : '\0') + name
  const deadline = performance.now() + 180_000
  for (;;) {
    const server = createServer((client) => client.destroy())
    const held = await new Promise<boolean>((done) => {
      server.once('error', () => done(false))
      server.listen({ path, exclusive: true }, () => done(true))
    })
    if (held)
      try {
        return await task()
      } finally {
        await new Promise<void>((done) => server.close(() => done()))
      }
    if (performance.now() > deadline) throw new Error('The shared test database is still being prepared')
    await delay(40 + Math.random() * 60)
  }
}

// A test run keeps the schema it was built with, even when a migration is added meanwhile.
// The key covers everything a template is made of, also its rights and sample rows.
export async function schemaKey() {
  const hash = createHash('sha256')
    .update(policy)
    .update(await readFile(new URL(import.meta.url)))
  for (const file of ['deploy/agent-role.sql', 'tests/db/before-migration.ts'])
    hash.update(file).update(await readFile(join(root, file)))
  for (const part of ['migrations', 'src', 'test']) {
    const base = join(root, 'packages/database', part)
    const files = (await readdir(base, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
    const contents = await Promise.all(files.map((file) => readFile(file)))
    files.forEach((file, i) => hash.update(file.slice(base.length)).update(contents[i]!))
  }
  return hash.digest('hex').slice(0, 24)
}

// A process loads the list of migrations once, so its schema never changes either.
let loaded: Promise<string> | undefined
const currentKey = () => process.env.CF_TEST_SCHEMA ?? (loaded ??= schemaKey())

// Every definition a test could change. Statistics and storage are left out. A changed
// row of a catalog carries a later transaction, so counts and sums reveal every change.
const catalogs = ['proc', 'trigger', 'constraint', 'policy', 'attrdef', 'namespace', 'type']
const versions = catalogs
  .map(
    (name) => `(SELECT concat(count(*),' ',sum(xmin::text::bigint)) FROM pg_${name}
    ${name === 'type' ? "WHERE typtype IN ('d','e')" : ''})`,
  )
  .join(',')
const definitions = `SELECT concat_ws(',',${versions},
  (SELECT concat(count(*),' ',sum(xmin::text::bigint)) FROM pg_attribute WHERE attrelid>=16384),
  (SELECT concat(count(*),' ',sum(hashtextextended(concat_ws(',',oid,relname,relnamespace,relowner,relkind,
    relnatts,relchecks,relhastriggers,relrowsecurity,relforcerowsecurity,relacl,reloptions),0)))
    FROM pg_class WHERE relnamespace<>'pg_toast'::regnamespace),
  (SELECT string_agg(concat_ws(',',setrole,setconfig),' ' ORDER BY setrole) FROM pg_db_role_setting
    WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()))) AS digest`
const ownTables = `SELECT format('%I.%I',nspname,relname) AS name,c.oid FROM pg_class c
  JOIN pg_namespace n ON n.oid=relnamespace
  WHERE relkind='r' AND nspname NOT IN ('pg_catalog','information_schema','pg_toast')`

type Baseline = {
  digest: string
  rows: Record<string, { columns: string; rows: string }>
  sequences: { name: string; value: string; called: boolean }[]
}
const content = (table: string) =>
  `SELECT coalesce(jsonb_agg(j ORDER BY j::text),'[]')::text AS rows FROM (SELECT to_jsonb(t) AS j FROM ${table} t) x`

async function sequences(db: Client) {
  const { rows } = await db.query<{ name: string }>(`SELECT format('%I.%I',nspname,relname) AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid=relnamespace WHERE relkind='S' ORDER BY 1`)
  const result: Baseline['sequences'] = []
  for (const { name } of rows) {
    const state = await db.query<{ value: string; called: boolean }>(
      `SELECT last_value::text AS value,is_called AS called FROM ${name}`,
    )
    result.push({ name, ...state.rows[0]! })
  }
  return result
}

async function filledTables(db: Client) {
  // One round trip instead of one query for each of about 300 tables. A table that
  // never held a row, or was vacuumed after its last one, has no pages.
  const tables = (await db.query<{ name: string }>(ownTables + ' AND pg_relation_size(c.oid)>0')).rows
  if (!tables.length) return []
  const { rows } = await db.query<{ name: string }>(
    tables
      .map(({ name }) => `SELECT '${name}' AS name WHERE EXISTS(SELECT FROM ${name})`)
      .join(' UNION ALL '),
  )
  return rows.map(({ name }) => name)
}

async function baseline(db: Client): Promise<Baseline> {
  const rows: Baseline['rows'] = {}
  for (const table of await filledTables(db)) {
    const columns = await db.query<{ columns: string }>(
      `SELECT string_agg(quote_ident(attname),',' ORDER BY attnum) AS columns FROM pg_attribute
      WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND attgenerated=''`,
      [table],
    )
    const saved = await db.query<{ rows: string }>(content(table))
    rows[table] = { columns: columns.rows[0]!.columns, rows: saved.rows[0]!.rows }
  }
  const digest = (await db.query<{ digest: string }>(definitions)).rows[0]!.digest
  return { digest, rows, sequences: await sequences(db) }
}

// The server counts the changed rows of every table, rolled back ones included. A copy this
// process has reset before is only checked where a counter moved, otherwise everywhere.
type Counts = Map<string, string>
const system = 'definitions'
async function counts(db: Client): Promise<Counts> {
  // Without this a server process may report its own changes up to a second later.
  await db.query('SELECT pg_stat_force_next_flush()')
  const { rows } = await db.query<{ name: string; count: string }>(
    `SELECT CASE WHEN n.nspname='pg_catalog' THEN $1 ELSE format('%I.%I',nspname,relname) END AS name,
      sum(pg_stat_get_tuples_inserted(c.oid)+pg_stat_get_tuples_updated(c.oid)
        +pg_stat_get_tuples_deleted(c.oid))::text AS count
    FROM pg_class c JOIN pg_namespace n ON n.oid=relnamespace
    WHERE relkind='r' AND (nspname NOT IN ('pg_catalog','information_schema','pg_toast')
      OR c.oid=ANY($2::regclass[])) GROUP BY 1`,
    [
      system,
      ['pg_class', 'pg_attribute', 'pg_db_role_setting', ...catalogs.map((name) => 'pg_' + name)],
    ],
  )
  return new Map(rows.map(({ name, count }) => [name, count]))
}

// Returns nothing when the database differs in anything but rows. It is then dropped.
async function reset(db: Client, initial: Baseline, before?: Counts): Promise<Counts | undefined> {
  let now = before && (await counts(db))
  // TRUNCATE moves no counter of its table, but one of the catalogs.
  if (now?.get(system) !== before?.get(system)) now = undefined
  const changed = (name: string) => !now || now.get(name) !== before?.get(name)
  if (!now && (await db.query<{ digest: string }>(definitions)).rows[0]!.digest !== initial.digest)
    return
  // Immutable records and foreign keys are enforced by triggers, which this mode skips.
  await db.query("SET session_replication_role='replica'")
  const differs = async (table: string) =>
    (await db.query<{ rows: string }>(content(table))).rows[0]!.rows !== initial.rows[table]?.rows
  const cleared: string[] = []
  for (const table of now ? [...now.keys()].filter((name) => name !== system) : await filledTables(db)) {
    if (!changed(table) || (initial.rows[table] && !(await differs(table)))) continue
    await db.query(`DELETE FROM ${table}`)
    cleared.push(table)
  }
  for (const [table, { columns, rows }] of Object.entries(initial.rows)) {
    if (!changed(table) || !(await differs(table))) continue
    await db.query(
      `INSERT INTO ${table}(${columns}) OVERRIDING SYSTEM VALUE
      SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,
      [rows],
    )
    if (await differs(table)) return
  }
  for (const { name, value, called } of initial.sequences)
    await db.query('SELECT setval($1::regclass,$2::bigint,$3)', [name, value, called])
  // Returns the space of larger tables. Emptying small ones again takes longer than it saves,
  // because every vacuum also drops the plans that other connections have prepared.
  const { rows: large } = await db.query<{ name: string }>(
    'SELECT name FROM unnest($1::text[]) name WHERE pg_table_size(name::regclass)>$2',
    [cleared, 256 * 1024],
  )
  if (large.length) await db.query('VACUUM ' + large.map(({ name }) => name).join(','))
  return counts(db)
}

type State = { port: number; secrets: ReturnType<typeof Keys.parse> }

async function connect({ port, secrets }: State, database = 'postgres') {
  const admin = new Client({
    connectionString: `postgresql://test_admin:${secrets.owner}@127.0.0.1:${port}/${database}`,
    connectionTimeoutMillis: 20_000,
  })
  // A server stopped from outside must fail the next query, not the whole process.
  admin.on('error', () => undefined)
  await admin.connect()
  return admin
}

const run = promisify(execFile)
async function control() {
  const platform = process.platform === 'win32' ? 'windows' : process.platform
  const binary = (await import('@embedded-postgres/' + platform + '-' + process.arch)) as {
    pg_ctl: string
  }
  return binary.pg_ctl
}

async function running(base: string): Promise<State | undefined> {
  const secrets = await readFile(join(base, 'cluster.json'), 'utf8').then(
    (text) => Keys.parse(JSON.parse(text)),
    () => undefined,
  )
  if (!secrets) return
  const live = await runningCluster(join(base, 'data'), await control()).catch(() => undefined)
  if (!live) return
  const state = { port: live.port, secrets }
  const admin = await connect(state).catch(() => undefined)
  if (!admin) return
  try {
    const { rows } = await admin.query<{ path: string }>(
      "SELECT current_setting('data_directory') AS path",
    )
    return resolve(rows[0]!.path) === join(base, 'data') ? state : undefined
  } finally {
    await admin.end()
  }
}

// The data never has to survive a crash. An unusable server is stopped before its
// directory is replaced, because deleting files below a running server breaks it.
async function discard(base: string) {
  await run(await control(), ['-D', join(base, 'data'), '-m', 'immediate', '-w', '-t', '30', 'stop'], {
    windowsHide: true,
  }).catch(() => undefined)
  await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
}

async function start(base: string): Promise<State> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const live = await running(base)
    if (live) return live
    await delay(300)
  }
  await discard(base)
  await mkdir(base, { recursive: true, mode: 0o700 })
  const secrets = keys()
  const port = await newCluster(base, secrets, connections)
  await writeFile(join(base, 'cluster.tmp'), JSON.stringify(secrets), { mode: 0o600 })
  await rename(join(base, 'cluster.tmp'), join(base, 'cluster.json'))
  return { port, secrets }
}

// The agent service has its own role. Tests connect with it through isolatedAgent.
export const agentPassword = (owner: string) =>
  createHash('sha256').update('cf_agent').update(owner).digest('hex')
const createRole = /^CREATE ROLE cf_agent ([^;]+);/m
const agentRole = () => readFile(join(root, 'deploy/agent-role.sql'), 'utf8')
// The server keeps running while the file changes, so every process sets the role again.
// What the file does not name falls back to the defaults of a new role.
async function updateAgent(admin: Client, owner: string) {
  const attributes = createRole.exec(await agentRole())![1]!.replace(/\b(NO)?LOGIN\b/, '')
  const { rowCount } = await admin.query("SELECT FROM pg_roles WHERE rolname='cf_agent'")
  await admin.query(`${rowCount ? '' : 'CREATE ROLE cf_agent;'}
    ALTER ROLE cf_agent INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    ALTER ROLE cf_agent ${attributes} LOGIN PASSWORD '${agentPassword(owner)}'`)
}
// A new installation is migrated before it has this role. Here the role exists already, so
// migrations grant to it. Those rights go first, or they would hide a gap in the file.
export async function grantAgent(db: Client) {
  await db.query(`DO $$ DECLARE item record; BEGIN
    FOR item IN SELECT DISTINCT o.type,o.identity FROM pg_shdepend d
      CROSS JOIN LATERAL pg_identify_object(d.classid,d.objid,0) o
      WHERE d.dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND d.refclassid='pg_authid'::regclass AND d.refobjid='cf_agent'::regrole AND d.deptype='a'
    LOOP
      EXECUTE format('REVOKE ALL ON %s %s FROM cf_agent',CASE
        WHEN item.type IN ('schema','sequence','type') THEN item.type
        WHEN item.type IN ('function','procedure','aggregate') THEN 'routine' ELSE 'table' END,item.identity);
    END LOOP;
  END $$`)
  await db.query((await agentRole()).replace(createRole, ''))
}

function urls({ port, secrets }: State, database: string): Connections {
  const url = (key: 'migrate' | 'app' | 'worker' | 'auth') =>
    `postgresql://cf_${key}:${secrets[key]}@127.0.0.1:${port}/${database}`
  return { migrate: url('migrate'), app: url('app'), auth: url('auth'), worker: url('worker') }
}

async function provision(admin: Client, name: string, template = 'template0') {
  await admin.query(`CREATE DATABASE ${name} OWNER cf_migrate TEMPLATE ${template}`)
  await admin.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`)
  await admin.query(`GRANT CONNECT ON DATABASE ${name} TO cf_auth, cf_app, cf_worker`)
}

// How a template is made. What the build returns is kept with it as notes for its copies.
export type Kind<Notes = unknown> = {
  profile: Profile
  suffix: string
  // The template it continues. Otherwise the build starts with an empty database.
  from?: Kind<Notes>
  build(url: string, notes: Notes | undefined): Promise<Notes>
}
const current = (profile: Profile, serviceMode: ServiceMode, upgrade = false): Kind => ({
  profile,
  suffix: profile === 'test' ? '' : '_' + serviceMode.replace('-', '_') + (upgrade ? '_upgrade' : ''),
  async build(url) {
    const epoch = randomUUID()
    if (upgrade) await migrate(url, epoch, policy, { baseline: true })
    await migrate(url, epoch, policy, { serviceMode })
    const db = new Client({ connectionString: url })
    await db.connect()
    try {
      await grantAgent(db)
    } finally {
      await db.end()
    }
  },
})
const sample = current('test', 'selfhost')
// The same installation after it was restored from the previous schema and upgraded. Every test
// of an upgrade run gets a copy, as going through all steps takes several seconds each time.
// Their suffix has no underscore, or the stock of the sample would include them.
const upgraded: Kind = {
  profile: 'test',
  suffix: 'upgraded',
  from: {
    profile: 'test',
    suffix: 'before',
    build: (url) => migrate(url, randomUUID(), policy, { baseline: true }),
  },
  async build(url) {
    const epoch = await restore(url, policy)
    const db = new Client({ connectionString: url })
    await db.connect()
    try {
      // Only an empty predecessor may be unpaused automatically.
      const resumed = await db.query(
        `UPDATE app.installation SET paused=false WHERE paused AND epoch=$1
        AND NOT EXISTS (SELECT FROM auth."user") AND NOT EXISTS (SELECT FROM jobs.operation)
        AND NOT EXISTS (SELECT FROM app.organization)`,
        [epoch],
      )
      if (resumed.rowCount !== 1) throw new Error('Invalid upgrade rehearsal')
      await grantAgent(db)
    } finally {
      await db.end()
    }
  },
}
const stocked = () => (process.env.CF_TEST_UPGRADE === '1' ? upgraded : sample)
const notesOf = async (admin: Client, template: string) =>
  (
    await admin.query<{ notes: unknown }>('SELECT notes FROM template_state WHERE template=$1', [
      template,
    ])
  ).rows[0]?.notes

// Answers whether the template exists and records its use, which keeps it from being removed.
async function useTemplate(admin: Client, template: string) {
  const { rowCount } = await admin.query(
    `UPDATE template_state SET used=$2 WHERE template=$1
      AND EXISTS(SELECT FROM pg_database WHERE datname=$1)`,
    [template, Date.now()],
  )
  return rowCount === 1
}

// Copies change hands one process after the other. Otherwise one could rename or remove the
// copy that its last owner is just about to use again.
async function claiming<T>(admin: Client, task: () => Promise<T>) {
  await admin.query("SELECT pg_advisory_lock(hashtext('cf.copies'))")
  try {
    return await task()
  } finally {
    await admin.query("SELECT pg_advisory_unlock(hashtext('cf.copies'))")
  }
}
const released = (template: string) => 'free ' + template + ' '

// Removes what older schemas and aborted runs left behind. A template of this schema always
// stays, one of another schema as long as a run uses it. A copy nobody holds goes with its
// schema, everything else after the time in its comment, or else that of its directory.
async function tidy(admin: Client, key: string) {
  const before = Date.now() - staleAfter
  await admin.query('DELETE FROM template_state WHERE used<$1 AND NOT starts_with(template,$2)', [
    before,
    'cf_template_' + key,
  ])
  const left = `SELECT datname FROM pg_database d
    CROSS JOIN LATERAL (SELECT shobj_description(d.oid,'pg_database') AS note) c
    WHERE datname ~ '^cf_(template|ready|test|live)_'
      AND NOT EXISTS(SELECT FROM template_state WHERE template=datname)
      AND NOT EXISTS(SELECT FROM pg_stat_activity a WHERE a.datid=d.oid)
      AND ((starts_with(note,'free ') AND NOT starts_with(note,$2))
        OR coalesce(substring(note FROM '(?:^| )([0-9]{13})$')::bigint,floor(1000*extract(epoch FROM
          (pg_stat_file('base/'||d.oid||'/PG_VERSION',true)).modification)))<$1)`
  const values = [before, 'free cf_template_' + key]
  const { rows } = await admin.query<{ datname: string }>(left, values)
  for (const { datname } of rows)
    await claiming(admin, async () => {
      // Another process may have taken it meanwhile.
      const still = await admin.query(left + ' AND datname=$3', [...values, datname])
      if (still.rowCount) await admin.query(`DROP DATABASE IF EXISTS ${datname}`).catch(() => undefined)
    })
}

async function prepareTemplate(state: State, admin: Client, key: string, kind: Kind, from?: string) {
  const template = 'cf_template_' + key + kind.suffix
  if (await useTemplate(admin, template)) return
  await tidy(admin, key)
  if (!process.env.CF_TEST_SCHEMA) {
    // This process may have loaded the list before someone added a migration to it.
    const listed = await readFile(join(root, 'packages/database/src/history.ts'), 'utf8')
    if (listed.match(/'[^']+\.sql'/g)?.length !== schemaLevel)
      throw new Error('A migration was added after this test started. Start the test again.')
  }
  // An aborted run may have left it without its first rows.
  await admin.query(`DROP DATABASE IF EXISTS ${template}`)
  const name = fresh(kind.profile)
  await provision(admin, name, from)
  try {
    const notes = await kind.build(urls(state, name).migrate, from && (await notesOf(admin, from)))
    if (!process.env.CF_TEST_SCHEMA && key !== (await schemaKey()))
      throw new Error('The schema changed while the test database was prepared. Start the test again.')
    const db = await connect(state, name)
    let body: string
    try {
      await db.query('VACUUM (ANALYZE, FREEZE)')
      body = JSON.stringify(await baseline(db))
    } finally {
      await db.end()
    }
    await closeKept(name)
    await admin.query(`COMMENT ON DATABASE ${name} IS '${Date.now()}'`)
    await admin.query(`ALTER DATABASE ${name} WITH ALLOW_CONNECTIONS false`)
    await admin.query(`ALTER DATABASE ${name} RENAME TO ${template}`)
    // Only now other processes see it.
    await admin.query(
      `INSERT INTO template_state VALUES($1,$2,$3,$4)
        ON CONFLICT(template) DO UPDATE SET body=$2,notes=$3,used=$4`,
      [template, body, JSON.stringify(notes ?? null), Date.now()],
    )
  } catch (error) {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    throw error
  }
}

// Copies that were reset stay with this process, together with their open connections.
// Their comment releases them to others as soon as this process has ended.
type Copy = { name: string; epoch: UUID; source: string; counts: Counts }
const mine: Copy[] = []
const saved = new Map<string, Baseline>()
let server: State | undefined

async function shared(base: string) {
  if (server) {
    const admin = await connect(server).catch(() => undefined)
    if (admin) return { state: server, admin }
    mine.length = 0
  }
  server = await exclusive(base, async () => {
    const state = await start(base)
    const admin = await connect(state)
    try {
      await admin.query(`CREATE TABLE IF NOT EXISTS template_state(template text PRIMARY KEY,
        body json NOT NULL, notes json, used bigint NOT NULL)`)
      await updateAgent(admin, state.secrets.owner)
    } finally {
      await admin.end()
    }
    return state
  })
  keepConnections(server.port)
  return { state: server, admin: await connect(server) }
}

export async function sharedPostgres() {
  const staging = join(root, '.agent-work', 'staging', 'postgres')
  await mkdir(staging, { recursive: true })
  const base = join(await realpath(staging), 'shared')
  const { state, admin } = await shared(base)
  const own = new Set<string>()
  // Copies of the template go back into stock after the test.
  const reusable = new Map<string, { source: string; epoch: UUID; counts?: Counts | undefined }>()
  async function make(template?: string, profile?: Profile) {
    const name = fresh(profile)
    await provision(admin, name, template)
    own.add(name)
    await admin.query(`COMMENT ON DATABASE ${name} IS '${Date.now()}'`)
    return { name, urls: urls(state, name), epoch: randomUUID() }
  }
  async function create(template?: string) {
    if (template === undefined) return make()
    if (!ownName.test(template) || !own.has(template)) throw new Error('Invalid snapshot')
    await closeKept(template)
    return make(template, template.startsWith('cf_live_') ? 'live' : 'test')
  }
  const prepared = new Map<string, Promise<string>>()
  function template(kind: Kind = sample) {
    const known = prepared.get(kind.suffix)
    if (known) return known
    const result = (async (): Promise<string> => {
      const key = await currentKey()
      const name = 'cf_template_' + key + kind.suffix
      if (await useTemplate(admin, name)) return name
      const source = kind.from && (await template(kind.from))
      await exclusive(base, () => prepareTemplate(state, admin, key, kind, source))
      return name
    })()
    prepared.set(kind.suffix, result)
    return result
  }
  // A copy that a test takes through further migrations. It is not used again.
  async function prepare<Notes>(kind: Kind<Notes>) {
    const source = await template(kind)
    return { ...(await make(source, kind.profile)), notes: (await notesOf(admin, source)) as Notes }
  }
  const ready = (source: string) => source.replace('cf_template_', 'cf_ready_') + '_'
  const busy = (name: string) => admin.query(`COMMENT ON DATABASE ${name} IS '${Date.now()}'`)
  async function takeKept(source: string) {
    for (;;) {
      const place = mine.findLastIndex((copy) => copy.source === source)
      const copy = place < 0 ? undefined : mine.splice(place, 1)[0]
      if (!copy) return undefined
      // Without a kept connection another process may have taken it.
      const free = await admin.query(
        `SELECT FROM pg_database WHERE datname=$1
          AND starts_with(shobj_description(oid,'pg_database'),$2)`,
        [copy.name, released(source)],
      )
      if (!free.rowCount) continue
      await busy(copy.name)
      return copy
    }
  }
  // Renaming is atomic and fails while another process is connected. The test runner keeps
  // stock of the kind that its tests use.
  async function takeReady(source: string, kind: Kind) {
    const { rows } = await admin.query<{ datname: string }>(
      `SELECT datname FROM pg_database d WHERE ($3 AND starts_with(datname,$1))
        OR (starts_with(shobj_description(oid,'pg_database'),$2)
          AND NOT EXISTS(SELECT FROM pg_stat_activity a WHERE a.datid=d.oid)) ORDER BY random()`,
      [ready(source), released(source), kind === stocked()],
    )
    for (const { datname } of rows) {
      const name = fresh(kind.profile)
      try {
        await admin.query(`ALTER DATABASE ${datname} RENAME TO ${name}`)
      } catch {
        continue
      }
      await busy(name)
      return { name, epoch: randomUUID(), counts: undefined }
    }
    return undefined
  }
  // The test runner keeps copies in stock, so a test does not wait for its own.
  async function stock(count: number) {
    const source = await template(stocked())
    const prefix = ready(source)
    const { rows } = await admin.query('SELECT FROM pg_database WHERE starts_with(datname,$1)', [prefix])
    for (let missing = count - rows.length; missing > 0; missing--) {
      const name = fresh()
      await provision(admin, name, source)
      await admin.query(`COMMENT ON DATABASE ${name} IS '${Date.now()}'`)
      await admin.query(`ALTER DATABASE ${name} RENAME TO ${prefix}${randomBytes(6).toString('hex')}`)
    }
  }
  // A migrated, empty installation. Only its identity differs from a direct migration.
  const installed = () => lease(sample)
  // The same, or in an upgrade run the one that began with the previous schema.
  const tested = () => lease(stocked())
  // The same without the test profile, so the rules for real money apply. An upgrade run
  // gets an installation that began with the previous schema.
  const live = (serviceMode: ServiceMode = 'selfhost') =>
    lease(current('live', serviceMode, process.env.CF_TEST_UPGRADE === '1'))
  async function lease(kind: Kind) {
    const source = await template(kind)
    const claimed = await claiming(
      admin,
      async () => (await takeKept(source)) ?? (await takeReady(source, kind)),
    )
    const { name, epoch } = claimed ?? (await make(source, kind.profile))
    own.add(name)
    reusable.set(name, { source, epoch, counts: claimed?.counts })
    const copy = { name, urls: urls(state, name), epoch }
    const db = new Client({ connectionString: copy.urls.migrate })
    await db.connect()
    try {
      const renamed = await db.query('UPDATE app.installation SET epoch=$1', [copy.epoch])
      if (renamed.rowCount !== 1) throw new Error('Invalid test template')
    } finally {
      await db.end()
    }
    return copy
  }
  // A pool reports its end before the server has seen its connections close. Cutting them
  // off in that moment would look like a failure of the test. Forgotten ones are cut off.
  async function disconnected(name: string) {
    const deadline = performance.now() + 3000
    while (performance.now() < deadline) {
      const { rowCount } = await admin.query('SELECT FROM pg_stat_activity WHERE datname=$1', [name])
      if ((rowCount ?? 0) <= keptConnections(name)) return true
      await delay(10)
    }
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1', [name])
    await closeKept(name)
    return false
  }
  async function initial(name: string) {
    const known = saved.get(name)
    if (known) return known
    const { rows } = await admin.query<{ body: Baseline }>(
      'SELECT body FROM template_state WHERE template=$1',
      [name],
    )
    saved.set(name, rows[0]!.body)
    return rows[0]!.body
  }
  async function giveBack(name: string, source: string, epoch: UUID, before?: Counts) {
    try {
      const db = await connect(state, name)
      let counts: Counts | undefined
      try {
        counts = await reset(db, await initial(source), before)
      } finally {
        await db.end()
      }
      if (!counts) return false
      await admin.query(`COMMENT ON DATABASE ${name} IS '${released(source)}${Date.now()}'`)
      mine.push({ name, epoch, source, counts })
      return true
    } catch {
      return false
    }
  }
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    try {
      for (const name of own) {
        const complete = await disconnected(name)
        const copy = reusable.get(name)
        if (copy && (await giveBack(name, copy.source, copy.epoch, complete ? copy.counts : undefined)))
          continue
        await closeKept(name)
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      }
    } finally {
      await admin.end()
    }
  }
  return {
    create,
    installed,
    tested,
    live,
    prepare,
    stock,
    ownerPassword: state.secrets.owner,
    close,
    [Symbol.asyncDispose]: close,
  }
}
