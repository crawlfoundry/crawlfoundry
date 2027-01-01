import { AsyncLocalStorage } from 'node:async_hooks'
import { Client, Pool } from 'pg'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AgentArea, AgentRight } from '@crawlfoundry/contracts/agent/common'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ChatTurnId } from '@crawlfoundry/contracts/chat'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { ServiceMode } from '@crawlfoundry/contracts/provider-settings'
import type { PgBoss } from 'pg-boss'
import type { Scope } from './access.ts'
import { schemaLevel } from './history.ts'
import { marketApplication } from './market-wait.ts'
import { connectQueue, freeResearchApplication } from './queue.ts'
import { reportDatabase } from './log.ts'

export type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0]
export type Principal =
  | { kind: 'session'; sessionId: string; subject: string; name: string; expectedAccess?: string }
  | {
      kind: 'chat'
      subject: string
      organizationId: OrganizationId
      workspaceId: WorkspaceId
      turnId: ChatTurnId
      generation: number
      proof: string
      capability: string
      area: AgentArea
      right: 'read'
    }
  | {
      kind: 'own_agent'
      runId: string
      generation: number
      proof: string
      capability: string
      area: AgentArea | 'any'
      right: 'read'
    }
  | {
      kind: 'mcp' | 'api'
      digest: string
      client: string
      resource: string
      // What this call does, set only by the register of capabilities. SQL checks it
      // against the rights of the connection (app.grant_opens). any reads across all
      // areas that the connection may read and changes nothing (app.grant_reads).
      // SQL resolves the customer grant from this website on every transaction.
      targetSite?: string
      // Fail a later transaction of the same call if the website moved meanwhile.
      targetCustomer?: string
      area?: AgentArea | 'any'
      right?: AgentRight
    }
type ConnectionOptions = {
  serviceMode?: ServiceMode
  url: string
  role: 'app' | 'agent' | 'worker'
  epoch: string
  policy: string
  size?: number
  // Dedicated services identify their active connections.
  task?: 'market' | 'suggestions' | 'free-research'
  // Set where purchases run in a service of their own, not in this process.
  marketService?: 'configured' | 'missing'
  onError?: (error: Error) => void
}
export type Database = {
  readonly serviceMode?: ServiceMode
  // A single provider authorization can span both snapshots of a module query.
  readonly prepareRead?: () => Promise<Database['read']>
  readonly installationEpoch?: string
  readonly marketService?: 'configured' | 'missing'
  // The usable price list of a website for keyword data, set by keywordOrderService.
  readonly keywordRates?: (s: Scope) => RateCard | undefined
  entry: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>
  read: <T>(actor: Principal, run: (tx: Tx) => Promise<T>) => Promise<T>
  write: <T>(actor: Principal, run: (tx: Tx, queue: PgBoss) => Promise<T>) => Promise<T>
  process: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>
  listen: (
    handle: (payload?: string) => void,
    channel?: 'cf_changes' | 'cf_chat' | 'cf_answer_lab' | 'cf_starter',
  ) => Promise<() => Promise<void>>
  listenKnowledge?: (handle: (payload: string) => void) => Promise<() => Promise<void>>
  queue: PgBoss
  close: () => Promise<void>
}

export class StorageError extends Error {
  readonly code:
    | 'unauthorized'
    | 'forbidden'
    | 'conflict'
    | 'limit_reached'
    | 'invalid_request'
    | 'not_found'
    | 'unavailable'
    | 'recovery_required'
  constructor(code: StorageError['code'], options?: ErrorOptions) {
    super(code, options)
    this.code = code
  }
}

export function sqlState(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  if ('code' in error && typeof error.code === 'string') return error.code
  return sqlState(error.cause)
}

export async function context(
  tx: Tx,
  epoch: string,
  policy: string,
  actor?: Principal,
  serviceMode: ServiceMode = 'selfhost',
) {
  await tx.execute(sql`SELECT set_config('cf.epoch',${epoch},true),set_config('cf.policy',${policy},true),
   set_config('cf.credential',${actor ? JSON.stringify(actor) : ''},true)`)
  const check = await tx.execute(
    sql`SELECT app.ready() AND app.service_mode()=${serviceMode} AND (SELECT count(*) FROM cf_schema.change)=${schemaLevel} AS ready,
       ${actor ? sql`(SELECT count(*)=1 FROM app.identity())` : sql`true`} AS identified`,
  )
  if (check.rows[0]?.ready !== true) throw new StorageError('recovery_required')
  if (check.rows[0].identified !== true) throw new StorageError('unauthorized')
}

export async function verifyRole(pool: Pool, role: 'app' | 'agent' | 'worker' | 'auth') {
  const result = await pool.query<{ role: string; level: string; safe: boolean }>(`
    SELECT current_user AS role,(SELECT count(*) FROM cf_schema.change) AS level,
      NOT rolsuper AND NOT rolreplication AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole
      AND NOT has_database_privilege(current_database(),'CREATE')
      AND NOT has_database_privilege(current_database(),'TEMP')
      AND (current_user <> 'cf_agent' OR NOT EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid))
      AND NOT pg_has_role(current_user,'cf_migrate','MEMBER')
      AND NOT EXISTS(SELECT FROM pg_namespace n WHERE has_schema_privilege(n.oid,'CREATE')) AS safe
    FROM pg_roles WHERE rolname=current_user`)
  const info = result.rows[0]
  if (!info?.safe || info.role !== 'cf_' + role || Number(info.level) !== schemaLevel)
    throw new Error('Unsupported runtime role or schema')
}
// The pool only listens to idle connections. Without a listener of its own, a connection in
// use that ends between two queries would end the process. Its next query fails and is
// reported there.
export function guardClients(pool: Pool) {
  pool.on('connect', (client) => {
    client.on('error', () => undefined)
  })
}
// A deadlock aborts the purchase. Let the caller see it.
const agentPurchase = new AsyncLocalStorage<boolean>()
export function manualAgentPurchase<T>(work: () => Promise<T>) {
  return agentPurchase.run(true, work)
}

// A queue runs on its own pool, outside the read-only transaction.
const agentRead = new AsyncLocalStorage<'own_agent' | 'chat'>()

async function chatRead<T>(tx: Tx, callback: (tx: Tx) => Promise<T>) {
  const guard = async () => (await tx.execute(sql`SELECT app.chat_guard() AS stamp`)).rows[0]?.stamp
  const before = await guard()
  if (!before) throw new StorageError('forbidden')
  const value = await agentRead.run('chat', () => callback(tx))
  if (before !== (await guard())) throw new StorageError('forbidden')
  return value
}

export async function openDatabase(options: ConnectionOptions): Promise<Database> {
  const { epoch, policy, url, role } = options
  const serviceMode = ServiceMode.parse(options.serviceMode ?? 'selfhost')
  const report = options.onError ?? ((error: Error) => reportDatabase('database.unavailable', error))
  const pool = new Pool({
    connectionString: url,
    max: options.size ?? (role === 'app' ? 16 : 6),
    application_name:
      options.task === 'market'
        ? marketApplication
        : options.task === 'free-research'
          ? freeResearchApplication
          : 'cf-' + role,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 20000,
    statement_timeout: 20000,
    idle_in_transaction_session_timeout: 30000,
  })
  pool.on('error', report)
  guardClients(pool)
  const db = drizzle(pool)
  let queue: PgBoss
  try {
    await verifyRole(pool, role)
    await db.transaction((tx) => context(tx, epoch, policy, undefined, serviceMode))
    queue = await connectQueue(
      url,
      role,
      report,
      options.task === 'free-research' ? 'suggestions' : options.task,
    )
  } catch (error) {
    await pool.end()
    throw error
  }

  async function run<T>(
    actor: Principal | undefined,
    readOnly: boolean,
    callback: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const restricted = actor?.kind === 'own_agent' || actor?.kind === 'chat'
    const outer = agentRead.getStore()
    if ((!readOnly && (restricted || outer)) || outer === 'chat') throw new StorageError('forbidden')
    if ((role === 'app') !== Boolean(actor)) throw new StorageError('forbidden')
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.transaction(
          async (tx) => {
            if (!readOnly)
              await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('cf.schema'))`)
            await context(tx, epoch, policy, actor, serviceMode)
            if (actor?.kind === 'chat') return chatRead(tx, callback)
            return actor?.kind === 'own_agent'
              ? agentRead.run('own_agent', () => callback(tx))
              : callback(tx)
          },
          readOnly
            ? {
                accessMode: 'read only',
                // A stop or revocation must be visible to the next statement of this run.
                isolationLevel: restricted ? 'read committed' : 'repeatable read',
              }
            : { isolationLevel: 'read committed' },
        )
      } catch (error) {
        const state = sqlState(error)
        if (state === 'CF404') throw new StorageError('not_found')
        if (state === 'CF400' || state === '22021') throw new StorageError('invalid_request')
        if (state === 'CF410') throw new StorageError('conflict')
        if (state === '25006' && actor?.kind === 'chat') throw new StorageError('forbidden')
        // Row security, a revoked privilege or an access guard (CF403) refuses the
        // write. A limit backstop raises CF409. A violated CHECK (23514) is a
        // programming error: it is logged and stays an internal error.
        if (state === '42501' || state === 'CF403') throw new StorageError('forbidden', { cause: error })
        if (state === 'CF409') throw new StorageError('limit_reached')
        if (state === '23514') reportDatabase('database.check_violation', error)
        if (
          state === '40P01' &&
          serviceMode === 'cloud' &&
          (role === 'agent' || agentPurchase.getStore())
        )
          throw error
        if (attempt >= 3 || !(state === '40001' || state === '40P01')) throw error
        await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt + Math.random() * 15))
      }
    }
  }
  return {
    serviceMode,
    installationEpoch: epoch,
    ...(options.marketService && { marketService: options.marketService }),
    entry: async (callback) => {
      if (role !== 'app' || agentRead.getStore()) throw new StorageError('forbidden')
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('cf.schema'))`)
        await context(tx, epoch, policy, undefined, serviceMode)
        return callback(tx)
      })
    },
    read: (actor, callback) => run(actor, true, callback),
    write: (actor, callback) => run(actor, false, (tx) => callback(tx, queue)),
    process: (callback) => run(undefined, false, callback),
    get queue() {
      if (agentRead.getStore()) throw new StorageError('forbidden')
      return queue
    },
    async listenKnowledge(handle) {
      if (role !== 'app') throw new StorageError('forbidden')
      const client = new Client({ connectionString: url, application_name: 'cf-knowledge' })
      client.on('notification', ({ payload }) => {
        if (payload) handle(payload)
      })
      client.on('error', report)
      try {
        await client.connect()
        await client.query('LISTEN cf_knowledge')
      } catch (error) {
        await client.end()
        throw error
      }
      return async () => {
        await client.end()
      }
    },
    async listen(handle, channel = 'cf_changes') {
      const client = new Client({ connectionString: url, application_name: 'cf-events' })
      client.on('notification', ({ payload }) => handle(payload))
      client.on('error', report)
      try {
        await client.connect()
        await client.query(
          channel === 'cf_answer_lab'
            ? 'LISTEN cf_answer_lab'
            : channel === 'cf_chat'
              ? 'LISTEN cf_chat'
              : channel === 'cf_starter'
                ? 'LISTEN cf_starter'
                : 'LISTEN cf_changes',
        )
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
