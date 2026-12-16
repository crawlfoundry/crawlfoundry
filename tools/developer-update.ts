import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, schemaLevel, validateHistory } from '@crawlfoundry/database/migrate'
import { maintain, requireKeywordIdle } from '@crawlfoundry/database/operator'
import { developerPostgres } from './postgres.ts'

const idle = `enabled AND epoch=$1 AND operator_id IS NOT NULL AND policy=$2
  AND NOT EXISTS(SELECT FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown'))
  AND NOT EXISTS(SELECT FROM billing.wallet WHERE reserved<>0)
  AND current_user='cf_migrate' AND current_database()='cf_development'`

function checkpointName(id: string, from: number) {
  return 'cf_checkpoint_' + id.replaceAll('-', '') + '_' + from + '_' + schemaLevel
}

// Only the disconnected, loopback developer installation. The regular
// distribution has a separate backup, restore and update controller.
export async function upgradeDeveloper(home: string, report?: (name: string) => void) {
  await using pg = await developerPostgres(home, 'update')
  if (!pg.checkpoint) throw new Error('Local checkpoints unavailable')
  const args = [pg.epoch, policy]
  const inspect = async (pause?: { id: string; from: number }) => {
    const db = new Client({ connectionString: pg.urls.migrate })
    await db.connect()
    try {
      await db.query('BEGIN')
      await db.query("SELECT pg_advisory_xact_lock(hashtext('cf.schema'))")
      const { pending, existing } = await validateHistory(db)
      await requireKeywordIdle(db)
      const state = await db.query<{ paused: boolean }>(
        `SELECT paused FROM app.installation WHERE ${idle} FOR UPDATE`,
        args,
      )
      const row = state.rows[0]
      if (!row) throw new Error('Local update needs an idle installation')
      if (pause) {
        if (row.paused || pause.from !== existing || !pending.length)
          throw new Error('Local installation changed')
        await db.query('UPDATE app.installation SET paused=true')
        await db.query(
          "INSERT INTO app.system_event(id,at,event,target) VALUES($1,floor(extract(epoch FROM clock_timestamp())*1000),'update_started',$2)",
          [pause.id, pg.epoch],
        )
        await db.query('COMMIT')
        return
      }
      if (!row.paused) return pending.length ? { id: randomUUID(), from: existing } : undefined
      // Only resume our own interrupted pause. The event, epoch, locked copy,
      // source and target versions must agree, even after migrate committed.
      const last = await db.query<{ id: string; name: string }>(
        `WITH latest AS (SELECT id,at,event,target FROM app.system_event ORDER BY at DESC LIMIT 1)
         SELECT e.id,d.datname AS name FROM latest e JOIN pg_database d
         ON starts_with(d.datname,'cf_checkpoint_'||replace(e.id::text,'-','')||'_')
         WHERE NOT d.datallowconn AND d.datdba='cf_migrate'::regrole AND e.target=$1 AND e.event='update_started'
         AND NOT EXISTS(SELECT FROM app.system_event x WHERE x.at>=e.at AND x.id<>e.id)`,
        [pg.epoch],
      )
      const prior = last.rows[0]
      const from = Number(prior?.name.split('_')[3])
      if (
        last.rowCount !== 1 ||
        !prior ||
        !Number.isInteger(from) ||
        from < 1 ||
        from >= schemaLevel ||
        prior.name !== checkpointName(prior.id, from) ||
        (existing !== from && existing !== schemaLevel)
      )
        throw new Error('Installation paused for another operation')
      return { id: prior.id, from, resume: true }
    } finally {
      await db.end()
    }
  }
  const plan = await inspect()
  if (!plan) return
  const name = checkpointName(plan.id, plan.from)
  if (!plan.resume) await pg.checkpoint(name)
  report?.(name)
  if (!plan.resume) await inspect(plan)
  await migrate(pg.urls.migrate, pg.epoch, policy)
  await maintain(pg.urls.migrate, pg.epoch, { action: 'restart', policy })
  return name
}
