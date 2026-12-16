import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { connectQueue, deliveryQueues } from './queue.ts'

export type Connections = { app: string; auth: string; worker: string; migrate: string }
import { files, schemaLevel, queueSchema } from './history.ts'
export { schemaLevel }
export async function validateHistory(
  db: Client,
  options: { baseline?: boolean; exact?: boolean } = {},
) {
  const previous = await db.query<{ id: number; digest: string }>(
    'SELECT id,digest FROM cf_schema.change ORDER BY id',
  )
  const selected = options.baseline ? files.slice(0, 1) : files
  if (previous.rows.length > selected.length) throw new Error('Downgrade refused')
  if (options.exact && previous.rows.length !== selected.length) throw new Error('Incomplete schema')
  const pending = []
  for (const [index, name] of selected.entries()) {
    const source = (
      await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8')
    ).replaceAll('\r\n', '\n')
    const digest = createHash('sha256').update(source).digest('hex')
    const current = previous.rows[index]
    if (current) {
      if (current.id !== index + 1 || current.digest !== digest)
        throw new Error('Unexpected migration history at ' + name)
    } else pending.push({ id: index + 1, source, digest })
  }
  if (options.exact) {
    const queue = await db.query(
      `SELECT FROM pgboss.version v WHERE v.version=$1 AND
       (SELECT count(*) FROM pgboss.queue q WHERE q.name=ANY($2::text[]) AND NOT q.partition)=cardinality($2)`,
      [queueSchema, deliveryQueues],
    )
    if (queue.rowCount !== 1) throw new Error('Unsupported delivery schema')
  }
  return { pending, existing: previous.rows.length }
}

export async function migrate(
  url: string,
  epoch: string,
  policy: string,
  options: { baseline?: boolean; restore?: boolean; requireActive?: boolean } = {},
) {
  const conn = new Client({ connectionString: url })
  await conn.connect()
  let priorOperator: string | null = null
  try {
    await conn.query("SELECT pg_advisory_lock(hashtext('cf.schema'))")
    const who = await conn.query<{ ok: boolean }>("SELECT current_user='cf_migrate' AS ok")
    if (!who.rows[0]?.ok) throw new Error('Use the separate migration role')
    if (options.restore) {
      // Quarantine an offline copy before queue setup or any other schema work.
      await conn.query('BEGIN')
      const rotated = await conn.query<{ operator: string | null }>(
        `UPDATE app.installation i SET paused=true,epoch=$1,policy=$2 WHERE epoch<>$1
         RETURNING to_jsonb(i)->>'operator_id' AS operator`,
        [epoch, policy],
      )
      if (rotated.rowCount !== 1) throw new Error('Restore requires a fresh epoch')
      priorOperator = rotated.rows[0]?.operator ?? null
      if (
        (
          await conn.query(
            "SELECT FROM pg_attribute WHERE attrelid='app.installation'::regclass AND attname='setup_hash' AND NOT attisdropped",
          )
        ).rowCount
      ) {
        await conn.query('UPDATE app.installation SET setup_hash=NULL,setup_until=NULL,operator_id=NULL')
      }
      await conn.query(`
     DELETE FROM auth.session; DELETE FROM auth.verification;
     DO $restore$ BEGIN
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
    }
    await conn.query(`
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
    CREATE SCHEMA IF NOT EXISTS cf_schema;
    CREATE TABLE IF NOT EXISTS cf_schema.change(id integer PRIMARY KEY, digest text NOT NULL);
    GRANT USAGE ON SCHEMA cf_schema TO cf_app, cf_worker;
    GRANT SELECT ON cf_schema.change TO cf_app, cf_worker
  `)
    const { pending, existing } = await validateHistory(conn, options)
    if (existing > 0) {
      const checked = await conn.query<{ paused: boolean; policy: string }>(
        'SELECT paused,policy FROM app.installation WHERE epoch=$1',
        [epoch],
      )
      const state = checked.rows[0]
      if (!state) throw new Error('Epoch mismatch')
      if (options.requireActive && state.paused) throw new Error('Installation paused')
      if (!state.paused && (pending.length || state.policy !== policy)) {
        const empty =
          await conn.query(`SELECT FROM app.installation i WHERE (to_jsonb(i)->>'operator_id') IS NULL
          AND (to_jsonb(i)->>'setup_hash') IS NULL AND NOT EXISTS(SELECT FROM auth."user")
          AND NOT EXISTS(SELECT FROM app.workspace) AND NOT EXISTS(SELECT FROM jobs.operation)`)
        if (state.policy !== policy || empty.rowCount !== 1)
          throw new Error('Pause the installation before updating')
      }
    }
    const boss = await connectQueue(url, 'migrate', () => console.error('Delivery schema setup failed'))
    await boss.stop()
    await conn.query('BEGIN')
    for (const { id, source, digest } of pending) {
      // The opening balances and holds written by wallet_posting.sql still
      // have deferred checks. Validate them before market orders alter the
      // ledger, keeping the entire upgrade in one rollback boundary.
      if (files[id - 1] === '0049_market_orders.sql') {
        await conn.query(`
          SET CONSTRAINTS billing.complete_posting, billing.balanced_posting IMMEDIATE;
          SET CONSTRAINTS billing.complete_posting, billing.balanced_posting DEFERRED
        `)
      }
      await conn.query(source)
      await conn.query('INSERT INTO cf_schema.change VALUES ($1,$2)', [id, digest])
      if (id === 1)
        await conn.query('INSERT INTO app.installation(epoch,policy) VALUES ($1,$2)', [epoch, policy])
    }
    await validateHistory(conn, { ...options, exact: true })
    if (!options.baseline) {
      await conn.query(
        'UPDATE app.installation SET policy=$2 WHERE epoch=$1 AND paused AND policy<>$2',
        [epoch, policy],
      )
    }
    if (options.restore) {
      await conn.query('DELETE FROM app.service_check')
      await conn.query(
        'UPDATE app.installation SET recovered_at=NULL,source_backup_at=NULL,verified_at=NULL,backup_at=NULL',
      )
      await conn.query(
        `
        INSERT INTO app.system_event(at,event,target,actor) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'restore_paused',$1,$2);
        `,
        [epoch, priorOperator],
      )
    }
    await conn.query('COMMIT')
  } finally {
    await conn.end()
  }
}
export async function restore(url: string, policy: string) {
  const epoch = randomUUID()
  await migrate(url, epoch, policy, { restore: true })
  return epoch
}
