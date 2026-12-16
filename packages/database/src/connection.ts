import { Client, Pool } from 'pg'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { PgBoss } from 'pg-boss'
import { schemaLevel } from './history.ts'
import { connectQueue } from './queue.ts'

export type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0]
export type Principal =
  | { kind: 'session'; sessionId: string; subject: string; name: string; expectedAccess?: string }
  | { kind: 'mcp' | 'api'; digest: string; client: string; resource: string }
type ConnectionOptions = {
  url: string
  role: 'app' | 'worker'
  epoch: string
  policy: string
  size?: number
  onError?: (error: Error) => void
}
export type Database = {
  entry: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>
  read: <T>(actor: Principal, run: (tx: Tx) => Promise<T>) => Promise<T>
  write: <T>(actor: Principal, run: (tx: Tx, queue: PgBoss) => Promise<T>) => Promise<T>
  process: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>
  listen: (handle: () => void) => Promise<() => Promise<void>>
  queue: PgBoss
  close: () => Promise<void>
}

export class StorageError extends Error {
  readonly code: 'unauthorized' | 'forbidden' | 'unavailable' | 'recovery_required'
  constructor(code: StorageError['code']) {
    super(code)
    this.code = code
  }
}

export function sqlState(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  if ('code' in error && typeof error.code === 'string') return error.code
  return sqlState(error.cause)
}

export async function context(tx: Tx, epoch: string, policy: string, actor?: Principal) {
  await tx.execute(sql`SELECT set_config('cf.epoch',${epoch},true),set_config('cf.policy',${policy},true),
   set_config('cf.credential',${actor ? JSON.stringify(actor) : ''},true)`)
  const check = await tx.execute(
    sql`SELECT app.ready() AND (SELECT count(*) FROM cf_schema.change)=${schemaLevel} AS ready,
       ${actor ? sql`(SELECT count(*)=1 FROM app.identity())` : sql`true`} AS identified`,
  )
  if (check.rows[0]?.ready !== true) throw new StorageError('recovery_required')
  if (check.rows[0].identified !== true) throw new StorageError('unauthorized')
}

export async function verifyRole(pool: Pool, role: 'app' | 'worker' | 'auth') {
  const result = await pool.query<{ role: string; level: string; safe: boolean }>(`
    SELECT current_user AS role,(SELECT count(*) FROM cf_schema.change) AS level,
      NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole
      AND NOT has_database_privilege(current_database(),'CREATE')
      AND NOT has_database_privilege(current_database(),'TEMP')
      AND NOT pg_has_role(current_user,'cf_migrate','MEMBER')
      AND NOT EXISTS(SELECT FROM pg_namespace n WHERE has_schema_privilege(n.oid,'CREATE')) AS safe
    FROM pg_roles WHERE rolname=current_user`)
  const info = result.rows[0]
  if (!info?.safe || info.role !== 'cf_' + role || Number(info.level) !== schemaLevel)
    throw new Error('Unsupported runtime role or schema')
}
export async function openDatabase(options: ConnectionOptions): Promise<Database> {
  const { epoch, policy, url, role } = options
  const report = options.onError ?? (() => console.error('Database service unavailable'))
  const pool = new Pool({
    connectionString: url,
    max: options.size ?? (role === 'app' ? 16 : 6),
    application_name: 'cf-' + role,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 20000,
    statement_timeout: 20000,
    idle_in_transaction_session_timeout: 30000,
  })
  pool.on('error', report)
  const db = drizzle(pool)
  let queue: PgBoss
  try {
    await verifyRole(pool, role)
    await db.transaction((tx) => context(tx, epoch, policy))
    queue = await connectQueue(url, role, report)
  } catch (error) {
    await pool.end()
    throw error
  }

  async function run<T>(
    actor: Principal | undefined,
    readOnly: boolean,
    callback: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    if ((role === 'app') !== Boolean(actor)) throw new StorageError('forbidden')
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.transaction(
          async (tx) => {
            if (!readOnly)
              await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('cf.schema'))`)
            await context(tx, epoch, policy, actor)
            return callback(tx)
          },
          readOnly
            ? { accessMode: 'read only', isolationLevel: 'repeatable read' }
            : { isolationLevel: 'read committed' },
        )
      } catch (error) {
        const state = sqlState(error)
        if (state === '42501' || state === '23514') throw new StorageError('forbidden')
        if (attempt >= 3 || !(state === '40001' || state === '40P01')) throw error
        await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt + Math.random() * 15))
      }
    }
  }
  return {
    entry: async (callback) => {
      if (role !== 'app') throw new StorageError('forbidden')
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('cf.schema'))`)
        await context(tx, epoch, policy)
        return callback(tx)
      })
    },
    read: (actor, callback) => run(actor, true, callback),
    write: (actor, callback) => run(actor, false, (tx) => callback(tx, queue)),
    process: (callback) => run(undefined, false, callback),
    queue,
    async listen(handle) {
      const client = new Client({ connectionString: url, application_name: 'cf-events' })
      client.on('notification', handle)
      client.on('error', report)
      try {
        await client.connect()
        await client.query('LISTEN cf_changes')
      } catch (error) {
        await client.end()
        throw error
      }
      return async () => {
        await client.end()
      }
    },
    async close() {
      try {
        await queue.stop({ timeout: 5000 })
      } finally {
        await pool.end()
      }
    },
  }
}

export const identifier = z.string().min(1).max(200)
