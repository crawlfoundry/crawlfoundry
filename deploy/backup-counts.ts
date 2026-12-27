import { Client, type ClientConfig } from 'pg'
import { isDeepStrictEqual } from 'node:util'
import { recoveryCheckSql } from '@crawlfoundry/database/recovery-check'
import type { DatabaseName } from './dump.ts'

type Counts = Map<string, string>
export type Totals = { crawl: Counts; cf_umami?: Counts }

// Count physical tables once, including individual partitions. PostgreSQL quotes identifiers.
export async function rowCounts(db: Client) {
  const tables = await db.query<{ statement: string }>(`
    SELECT format('SELECT %L AS name,count(*)::text AS rows FROM ONLY %I.%I',
                  format('%I.%I',n.nspname,c.relname),n.nspname,c.relname) AS statement
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema')
      AND n.nspname !~ '^pg_' AND NOT EXISTS (
        SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass
          AND d.objid=c.oid AND d.deptype='e')`)
  const counts: Counts = new Map()
  for (let i = 0; i < tables.rows.length; i += 64) {
    const query = tables.rows
      .slice(i, i + 64)
      .map((r) => r.statement)
      .join(' UNION ALL ')
    const result = await db.query<{ name: string; rows: string }>(query)
    for (const { name, rows } of result.rows) counts.set(name, rows)
  }
  return counts
}

export async function checkCounts(db: Client, expected: Counts) {
  if (!isDeepStrictEqual(await rowCounts(db), expected)) throw new Error('Restore row count mismatch')
}

type Blocker = 'pending' | 'connect' | 'connect_sent' | 'operation'

export async function backupBlocker(db: Client): Promise<Blocker | null> {
  const result = await db.query<{ recovery: string }>(recoveryCheckSql)
  const reason = result.rows[0]?.recovery
  if (reason === 'ok') return null
  return reason === 'connect' || reason === 'connect_sent' || reason === 'operation' ? reason : 'pending'
}

// Keep each snapshot alive until pg_dump has finished importing it.
export async function withSnapshots(
  config: ClientConfig & { database: string },
  tracking: boolean,
  signal: AbortSignal,
  save: (snapshot: (name: DatabaseName) => string) => Promise<void>,
): Promise<Totals | Blocker> {
  const clients: Client[] = []
  async function snapshot(database: string) {
    signal.throwIfAborted()
    const db = new Client({ ...config, database })
    db.on('error', () => undefined)
    clients.push(db)
    await db.connect()
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL lock_timeout='5s'")
    await db.query('SET LOCAL max_parallel_workers_per_gather=0')
    const id = (await db.query<{ id: string }>('SELECT pg_export_snapshot() AS id')).rows[0]?.id
    if (!id) throw new Error('Missing export snapshot')
    return { db, id }
  }
  const stop = () => Promise.all(clients.map((db) => db.end()))
  const cancel = () => void stop().catch(() => undefined)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const main = await snapshot(config.database)
    const blocker = await backupBlocker(main.db)
    if (blocker) return blocker
    const other = tracking ? await snapshot('cf_umami') : undefined
    const totals: Totals = { crawl: await rowCounts(main.db) }
    if (other) totals.cf_umami = await rowCounts(other.db)
    signal.throwIfAborted()
    await save((name) => {
      if (name === 'crawl') return main.id
      if (!other) throw new Error('Missing tracking snapshot')
      return other.id
    })
    return totals
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) await stop()
  }
}
