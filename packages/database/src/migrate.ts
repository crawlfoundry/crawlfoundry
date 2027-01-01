import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { ServiceMode } from '@crawlfoundry/contracts/provider-settings'
import { connectQueue, deliveryOptions, deliveryQueues } from './queue.ts'
import { reportDatabase } from './log.ts'
import {
  cleanBootstrap,
  compactFile,
  compactHistory,
  compactLevel,
  expandCompact,
  historyDigest,
  packagedPlanMatches,
  verifiedCompact,
} from './compact.ts'
import { files, schemaLevel, queueSchema } from './history.ts'

export type Connections = { app: string; auth: string; worker: string; migrate: string }
export { schemaLevel }
type Options = {
  baseline?: boolean
  restore?: boolean
  online?: 'defer' | 'finish'
  requireActive?: boolean
  serviceMode?: ServiceMode
}
type Target = { epoch: string; policy: string; mode: ServiceMode }
type Step = { id: number; name: string; source: string; digest: string }
type Plan = { pending: Step[]; compact?: { schema: string; grants: string } }
const createInstallation = 'INSERT INTO app.installation(epoch,policy) VALUES ($1,$2)'
const serviceModeMigration = '0069_service_mode.sql'
// Also works on predecessors without an operator or setup code column.
const emptyInstallation = `SELECT FROM app.installation i WHERE (to_jsonb(i)->>'operator_id') IS NULL
  AND (to_jsonb(i)->>'setup_hash') IS NULL AND NOT EXISTS(SELECT FROM auth."user")
  AND NOT EXISTS(SELECT FROM app.workspace) AND NOT EXISTS(SELECT FROM jobs.operation)`
// The changed file is named in a field, never in the message (docs/adr/0013-errors.md).
export class MigrationDrift extends Error {
  readonly migration: string
  constructor(migration: string) {
    super('Unexpected migration history')
    this.name = 'MigrationDrift'
    this.migration = migration
  }
}

const readSql = async (name: string) =>
  (await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

// Bound file handles, retain manifest order and read again before commit.
async function readPlan(names: string[]) {
  const history: Step[] = []
  const batch = 16
  for (let first = 0; first < names.length; first += batch) {
    const group = names.slice(first, first + batch)
    const steps = await Promise.all(
      group.map(async (name, index) => {
        const source = await readSql(name)
        const digest = createHash('sha256').update(source).digest('hex')
        return { id: first + index + 1, name, source, digest }
      }),
    )
    history.push(...steps)
  }
  return history
}

async function verifiedHistory(db: Client, options: { baseline?: boolean; exact?: boolean } = {}) {
  const { rows } = await db.query<{ id: number; digest: string }>(
    'SELECT id,digest FROM cf_schema.change ORDER BY id',
  )
  const existing = rows.length
  const selected = options.baseline ? files.slice(0, 1) : files
  if (existing > selected.length) throw new Error('Downgrade refused')
  if (options.exact && existing !== selected.length) throw new Error('Incomplete schema')
  const history = await readPlan(selected)
  for (const [index, row] of rows.entries()) {
    const step = history[index]!
    if (row.id !== step.id || row.digest !== step.digest) throw new MigrationDrift(step.name)
  }
  if (history.length >= compactLevel && historyDigest(history) !== compactHistory)
    throw new MigrationDrift(compactFile)
  if (!options.baseline && !(await packagedPlanMatches(history))) throw new MigrationDrift('history.ts')
  if (options.exact) {
    const queue = await db.query(
      `SELECT FROM pgboss.version v WHERE v.version=$1 AND
       (SELECT count(*) FROM pgboss.queue q WHERE q.name=ANY($2::text[]) AND NOT q.partition)=cardinality($2)`,
      [queueSchema, deliveryQueues],
    )
    if (queue.rowCount !== 1) throw new Error('Unsupported delivery schema')
  }
  return { pending: history.slice(existing), existing, history }
}

export async function validateHistory(
  db: Client,
  options: { baseline?: boolean; exact?: boolean } = {},
) {
  const { pending, existing } = await verifiedHistory(db, options)
  return { pending, existing }
}

// Commit quarantine independently. An interrupted upgrade must leave
// the copy paused, fenced and without its former credentials.
async function quarantine(conn: Client, { mode, epoch, policy }: Target) {
  // Check the archived binding before rotating credentials or pausing the copy.
  const compatible = await conn.query(
    "SELECT FROM app.installation i WHERE coalesce(to_jsonb(i)->>'service_mode','selfhost')=$1",
    [mode],
  )
  if (compatible.rowCount !== 1) throw new Error('Installation mode mismatch')
  await conn.query('BEGIN')
  const rotated = await conn.query<{ operator: string | null }>(
    `UPDATE app.installation i SET paused=true,epoch=$1,policy=$2 WHERE epoch<>$1
     RETURNING to_jsonb(i)->>'operator_id' AS operator`,
    [epoch, policy],
  )
  if (rotated.rowCount !== 1) throw new Error('Restore requires a fresh epoch')
  await conn.query(`
    DO $restore$ BEGIN
      IF EXISTS(SELECT FROM pg_attribute WHERE attrelid='app.installation'::regclass
        AND attname='setup_hash' AND NOT attisdropped) THEN
        UPDATE app.installation SET setup_hash=NULL,setup_until=NULL,operator_id=NULL;
      END IF;
      DELETE FROM auth.session; DELETE FROM auth.verification;
      IF to_regclass('app.invitation') IS NOT NULL THEN DELETE FROM app.invitation; END IF;
      IF to_regclass('app.report_release') IS NOT NULL THEN DELETE FROM app.report_release; END IF;
      IF to_regclass('jobs.keyword_order') IS NOT NULL THEN
        DELETE FROM jobs.keyword_order WHERE state='quoted';
        UPDATE jobs.keyword_order SET generation=generation+1,lease_until=NULL
          WHERE settled_at IS NULL;
      END IF;
      IF to_regclass('jobs.market_order') IS NOT NULL THEN
        DELETE FROM jobs.market_order WHERE state='quoted';
        UPDATE jobs.market_order SET generation=generation+1,lease_until=NULL
          WHERE settled_at IS NULL;
      END IF;
      IF to_regclass('jobs.check_order') IS NOT NULL THEN DELETE FROM jobs.check_order WHERE state='quoted'; END IF;
      IF to_regclass('jobs.local_volume_order') IS NOT NULL THEN
        DELETE FROM jobs.local_volume_order WHERE state='quoted';
        UPDATE jobs.local_volume_order SET generation=generation+1,lease_until=NULL
          WHERE settled_at IS NULL;
      END IF;
      IF to_regclass('billing.agent_dispatch') IS NOT NULL THEN
        -- Fence an in-flight call exactly once. Receipt matching requires dispatch generation + 1.
        UPDATE jobs.agent_run r SET failure='acceptance_unknown',generation=r.generation+1
          FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
          WHERE r.id=d.run_id AND r.generation=d.generation AND u.cost_cents IS NULL
            AND r.runner='platform' AND r.state='running' AND r.failure IS NULL;
      END IF;
      IF to_regclass('jobs.repository_read') IS NOT NULL THEN
        UPDATE jobs.repository_read SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000)
          WHERE revoked_at IS NULL;
      END IF;
      IF to_regclass('billing.agent_direct') IS NOT NULL THEN
        UPDATE jobs.task_wake k SET state='cancelled',finished_at=floor(extract(epoch FROM clock_timestamp())*1000)
          FROM billing.agent_direct d WHERE k.id=d.wake_id AND k.state='open' AND d.terms ? 'repositoryCheck';
      END IF;
      IF to_regclass('jobs.suggestion_usage') IS NOT NULL THEN DELETE FROM jobs.suggestion_usage; END IF;
      IF to_regclass('jobs.suggestion') IS NOT NULL THEN DELETE FROM jobs.suggestion; END IF;
      IF to_regclass('data.daily_report') IS NOT NULL THEN DELETE FROM data.daily_report; END IF;
      IF to_regclass('data.inspection_history') IS NOT NULL THEN DELETE FROM data.inspection_history; END IF;
      IF to_regclass('app.google_account') IS NOT NULL THEN
        DELETE FROM data.google_binding;
        DELETE FROM app.google_request;
        DELETE FROM app.google_account;
      END IF;
    END $restore$;
    UPDATE auth.account SET password=NULL,"accessToken"=NULL,"refreshToken"=NULL,"idToken"=NULL;
    UPDATE app.access_grant SET revoked=true;
    UPDATE app.membership SET active=false;
    UPDATE jobs.operation SET generation=generation+1,lease_until=NULL
      WHERE status IN ('queued','running','acceptance_unknown')
  `)
  await conn.query('COMMIT')
  return rotated.rows[0]?.operator ?? null
}

async function prepare(conn: Client, { mode, epoch, policy }: Target, options: Options): Promise<Plan> {
  await conn.query(`
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
    CREATE SCHEMA IF NOT EXISTS cf_schema;
    CREATE TABLE IF NOT EXISTS cf_schema.change(id integer PRIMARY KEY, digest text NOT NULL);
    GRANT USAGE ON SCHEMA cf_schema TO cf_app, cf_worker;
    GRANT SELECT ON cf_schema.change TO cf_app, cf_worker
  `)
  const { pending, existing } = await validateHistory(conn, options)
  if (existing) {
    const checked = await conn.query<{ paused: boolean; policy: string; mode: string | null }>(
      "SELECT paused,policy,to_jsonb(i)->>'service_mode' AS mode FROM app.installation i WHERE epoch=$1",
      [epoch],
    )
    const state = checked.rows[0]
    if (!state) throw new Error('Epoch mismatch')
    if (state.mode !== null && state.mode !== mode) throw new Error('Installation mode mismatch')
    if (state.paused) {
      if (options.requireActive) throw new Error('Installation paused')
    } else if (
      state.policy !== policy ||
      (pending.length && (await conn.query(emptyInstallation)).rowCount !== 1)
    )
      throw new Error('Pause the installation before updating')
    return { pending }
  }
  if (options.restore || pending.length < compactLevel) return { pending }
  return bootstrap(conn, pending)
}

async function bootstrap(conn: Client, pending: Step[]): Promise<Plan> {
  if (!(await cleanBootstrap(conn, deliveryOptions, queueSchema)))
    throw new Error('Unexpected nonempty installation')
  const compact = await readSql(compactFile)
  if (!verifiedCompact(compact, pending)) throw new MigrationDrift(compactFile)
  const [schema, grants] = compact.split('-- @installation\n')
  if (!schema || !grants) throw new MigrationDrift(compactFile)
  return { pending, compact: { schema: expandCompact(schema, pending.slice(0, compactLevel)), grants } }
}

async function chooseMode(conn: Client, mode: ServiceMode, epoch: string) {
  if (mode === 'selfhost') return
  const initialized = await conn.query(
    `UPDATE app.installation SET service_mode=$1 WHERE epoch=$2
      AND NOT EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo')
      AND (EXISTS(${emptyInstallation}) OR ($1 IN ('connect-local','connect-cloud') AND EXISTS(
        SELECT FROM billing.connect_grant g WHERE g.price_version>1 AND 'connect-'||g.side=$1
        AND g.epoch=app.installation.epoch)))`,
    [mode, epoch],
  )
  if (initialized.rowCount !== 1) throw new Error('Installation mode mismatch')
}

// Only marked, non-unique indexes and validations may run after the services start.
// Raw SQL still installs the complete schema for bootstrap and direct migrations.
const onlineStep = /^-- @online\n([^;]+;)/gm
const onlineIndex = /^CREATE INDEX ([a-z_]+) ON ([a-z_]+)\.([a-z_]+)\b/
const validation = /^ALTER TABLE "?[a-z_]+"?\."?[a-z_]+"? VALIDATE CONSTRAINT "?[a-z_]+"?;$/

function offlineSql(source: string) {
  return source.replace(onlineStep, (_, statement: string) => {
    if (!onlineIndex.test(statement) && !validation.test(statement))
      throw new Error('Unsupported online migration')
    return ''
  })
}

async function completeIndex(
  conn: Client,
  statement: string,
  match: RegExpExecArray,
  quarantine: boolean,
) {
  const [, name, schema, table] = match
  const index = schema + '.' + name
  const previous = await conn.query<{ valid: boolean }>(
    `SELECT i.indisvalid AS valid FROM pg_index i
      WHERE i.indexrelid=to_regclass($1) AND i.indrelid=$2::regclass
        AND NOT i.indisunique AND NOT i.indisprimary AND NOT i.indisexclusion`,
    [index, schema + '.' + table],
  )
  if (previous.rows[0]?.valid) return
  // A cancelled concurrent build leaves an invalid index with its final name.
  if (previous.rowCount) await conn.query('DROP INDEX CONCURRENTLY ' + index)
  // A quarantined copy has no writers and needs only one scan.
  await conn.query(
    quarantine ? statement : statement.replace('CREATE INDEX ', 'CREATE INDEX CONCURRENTLY '),
  )
}

async function completeOnline(conn: Client, target: Target, quarantine = false) {
  const { history } = await verifiedHistory(conn, { exact: true })
  const current = await conn.query(
    `SELECT FROM app.installation WHERE epoch=$1 AND policy=$2 AND service_mode=$3
      AND (NOT $4::boolean OR paused)`,
    [target.epoch, target.policy, target.mode, quarantine],
  )
  if (current.rowCount !== 1) throw new Error('Installation mismatch')
  // The transaction-local settings from the upgrade have expired.
  await conn.query(`
    SELECT set_config('maintenance_work_mem','128MB',false)
      WHERE pg_size_bytes(current_setting('maintenance_work_mem'))>134217728;
    SELECT set_config('work_mem','16MB',false)
      WHERE pg_size_bytes(current_setting('work_mem'))>16777216;
    SELECT set_config('lock_timeout','30s',false)
      WHERE (SELECT setting::bigint FROM pg_settings WHERE name='lock_timeout') NOT BETWEEN 1 AND 30000
  `)
  for (const { source } of history) {
    for (const [, statement] of source.matchAll(onlineStep)) {
      if (!statement) throw new Error('Missing online migration')
      const index = onlineIndex.exec(statement)
      if (index) await completeIndex(conn, statement, index, quarantine)
      else if (validation.test(statement)) await conn.query(statement)
      else throw new Error('Unsupported online migration')
    }
  }
}

async function apply(
  conn: Client,
  { mode, epoch, policy }: Target,
  { pending, compact }: Plan,
  defer: boolean,
) {
  if (!pending.length) return
  if (compact) {
    await conn.query(compact.schema)
    await conn.query(createInstallation, [epoch, policy])
    // The prefix can already contain service modes. Its triggers come with the grants.
    if (pending.slice(0, compactLevel).some(({ name }) => name === serviceModeMigration))
      await chooseMode(conn, mode, epoch)
    await conn.query(compact.grants)
  }
  for (const { id, name, source } of compact ? pending.slice(compactLevel) : pending) {
    // The opening balances and holds written by wallet_posting.sql still
    // have deferred checks. Validate them before market orders alter the
    // ledger, keeping the entire upgrade in one rollback boundary.
    if (name === '0049_market_orders.sql') {
      await conn.query(`
        SET CONSTRAINTS billing.complete_posting, billing.balanced_posting IMMEDIATE;
        SET CONSTRAINTS billing.complete_posting, billing.balanced_posting DEFERRED
      `)
    }
    await conn.query(defer ? offlineSql(source) : source)
    if (name === serviceModeMigration) await chooseMode(conn, mode, epoch)
    if (id === 1) await conn.query(createInstallation, [epoch, policy])
  }
  // The compact prefix and its remaining steps form one atomic upgrade.
  await conn.query(
    'INSERT INTO cf_schema.change(id,digest) SELECT * FROM unnest($1::int[],$2::text[])',
    [pending.map((step) => step.id), pending.map((step) => step.digest)],
  )
}

export async function migrate(url: string, epoch: string, policy: string, options: Options = {}) {
  const mode = ServiceMode.parse(options.serviceMode ?? 'selfhost')
  const target = { mode, epoch, policy }
  const conn = new Client({ connectionString: url })
  await conn.connect()
  try {
    // Every write of the running services shares cf.schema. Online work only excludes other
    // schema work, so it neither fails on an open write nor blocks the services meanwhile.
    const keys = options.online === 'finish' ? ['cf.schema.online'] : ['cf.schema', 'cf.schema.online']
    const lock = await conn.query(
      'SELECT FROM unnest($1::text[]) key HAVING bool_and(pg_try_advisory_lock(hashtext(key)))',
      [keys],
    )
    if (!lock.rowCount) throw new Error('Migration already running')
    const who = await conn.query<{ ok: boolean }>("SELECT current_user='cf_migrate' AS ok")
    if (!who.rows[0]?.ok) throw new Error('Use the separate migration role')
    if (options.online === 'finish') return await completeOnline(conn, target)
    const priorOperator = options.restore ? await quarantine(conn, target) : null
    const plan = await prepare(conn, target, options)
    const boss = await connectQueue(url, 'migrate', (error) =>
      reportDatabase('migration.queue_failed', error),
    )
    await boss.stop()
    await conn.query('BEGIN')
    await apply(conn, target, plan, options.online === 'defer')
    await validateHistory(conn, { ...options, exact: true })
    if (!options.baseline) {
      const compatible = await conn.query(
        // The reproducible prefix predates service modes. Only that prefix is
        // implicitly self-hosted. A missing column on a current database is fatal.
        files.includes(serviceModeMigration)
          ? 'SELECT FROM app.installation WHERE epoch=$1 AND service_mode=$2'
          : "SELECT FROM app.installation WHERE epoch=$1 AND $2::text='selfhost'",
        [epoch, mode],
      )
      if (compatible.rowCount !== 1) throw new Error('Installation mode mismatch')
      await conn.query(
        'UPDATE app.installation SET policy=$2 WHERE epoch=$1 AND paused AND policy<>$2',
        [epoch, policy],
      )
    }
    if (options.restore) {
      await conn.query(`
        DELETE FROM app.service_check;
        UPDATE app.installation SET recovered_at=NULL,source_backup_at=NULL,verified_at=NULL,backup_at=NULL`)
      if (files.includes('0106_backup_state.sql'))
        await conn.query('UPDATE app.installation SET backup_state=NULL,backup_reason=NULL')
      await conn.query(
        `INSERT INTO app.system_event(at,event,target,actor)
         VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'restore_paused',$1,$2)`,
        [epoch, priorOperator],
      )
    }
    await conn.query('COMMIT')
    // An archive can have been taken while a previous controller was still building indexes.
    if (options.restore && files.includes('operator_openrouter_limit.sql'))
      await completeOnline(conn, target, true)
  } finally {
    await conn.end()
  }
}
export async function restore(url: string, policy: string, serviceMode: ServiceMode = 'selfhost') {
  const epoch = randomUUID()
  await migrate(url, epoch, policy, { restore: true, serviceMode })
  return epoch
}
