import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { WorkspaceId, type OrganizationId } from '@crawlfoundry/contracts/access'
import {
  Closure,
  ClosurePreview,
  HeldClosures,
  OwnClosures,
  type AccountClosure,
  type ClosureChange,
  type ClosureTarget,
  type ReleaseClosure,
} from '@crawlfoundry/contracts/closure'
import { sqlState, StorageError, type Database, type Principal, type Tx } from './connection.ts'

async function read<S extends z.ZodType>(tx: Tx, schema: S, statement: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(statement)).rows[0]?.value ?? null)
}

export const list = (tx: Tx, team: OrganizationId) =>
  read(tx, z.array(Closure), sql`SELECT app.closures(${team}) AS value`)
// Null for everybody who may not archive this target.
export const preview = (tx: Tx, team: OrganizationId, { kind, target }: ClosureTarget) =>
  read(
    tx,
    ClosurePreview.nullable(),
    sql`SELECT app.closure_preview(${team},${kind},${target}) AS value`,
  )
const Changed = z.union([
  z.strictObject({
    action: z.enum(['archive', 'delete', 'restore', 'purge']),
    dueAt: z.int().positive().nullable(),
  }),
  z.strictObject({
    error: z.enum([
      'conflict',
      'not_found',
      'limit_reached',
      'confirm',
      'password',
      'transfer',
      'sites',
      'closed',
    ]),
  }),
])
// Checks the access stamp itself: a scheduled organization has no view that could.
export function change(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  revision: number,
  input: ClosureChange,
  proof: string | null,
) {
  const { password, ...command } = { password: undefined as string | undefined, ...input }
  void password
  return read(
    tx,
    Changed,
    sql`SELECT app.closure_change(${team},${stamp},${revision}::integer,${JSON.stringify(command)}::jsonb,${proof}) AS value`,
  )
}

const Outside = OwnClosures.omit({ session: true, name: true })
const Account = z.union([
  z.strictObject({
    action: z.enum(['delete', 'restore']),
    dueAt: z.int().positive().nullable().optional(),
  }),
  z.strictObject({
    error: z.enum(['conflict', 'confirm', 'password', 'operator', 'owner']),
    organizations: z.array(z.uuid()).optional(),
  }),
])
const account = (tx: Tx, input: AccountClosure, proof: string | null) => {
  const command =
    input.action === 'delete'
      ? { action: input.action, confirm: input.confirm }
      : { action: input.action }
  return read(
    tx,
    Account,
    sql`SELECT app.account_closure(${JSON.stringify(command)}::jsonb,${proof}) AS value`,
  )
}
export const closeAccount = (
  tx: Tx,
  input: Extract<AccountClosure, { action: 'delete' }>,
  proof: string | null,
) => account(tx, input, proof)

// db.read and db.write refuse a person whose account waits for its deletion. These two
// calls are the only way past that check, and neither opens anything else: the first
// lists what can be kept, the second keeps the account.
async function resting<T>(db: Database, actor: Principal, run: (tx: Tx) => Promise<T>) {
  if (actor.kind !== 'session') throw new StorageError('forbidden')
  try {
    return await db.entry(async (tx) => {
      await tx.execute(sql`SELECT set_config('cf.credential',${JSON.stringify(actor)},true)`)
      return run(tx)
    })
  } catch (error) {
    if (sqlState(error) === '42501') throw new StorageError('unauthorized')
    throw error
  }
}
export const own = (db: Database, actor: Principal) =>
  resting(db, actor, async (tx) => {
    const value = await read(tx, Outside.nullable(), sql`SELECT app.own_closures() AS value`)
    if (!value) throw new StorageError('unauthorized')
    return value
  })
export const keepAccount = (db: Database, actor: Principal) =>
  resting(db, actor, (tx) => account(tx, { action: 'restore' }, null))

// Null for everyone but the operator.
export const held = (tx: Tx) =>
  read(tx, HeldClosures.shape.items.nullable(), sql`SELECT app.held_closures() AS value`)
export const release = (tx: Tx, input: ReleaseClosure) =>
  read(
    tx,
    z.enum(['done', 'conflict']),
    sql`SELECT app.release_closure(${input.id},${input.paidCents}::integer,${input.reason}) AS value`,
  )

// The GitHub service keeps its own list of repositories. It learns from here which websites
// are gone. `done` are the ones it has forgotten.
export const erasedRepositories = (db: Database, done: WorkspaceId[]) =>
  db.entry((tx) =>
    read(
      tx,
      z.array(WorkspaceId),
      sql`SELECT app.erased_repositories(${sql.param(done)}::uuid[]) AS value`,
    ),
  )

const Step = z.looseObject({ state: z.string() })
// The worker. A step removes one bounded batch in its own transaction and keeps the
// progress, so an interrupted deletion continues where it stopped. After the budget
// the rest waits for the next call, and a deletion that has to wait costs one step.
export async function eraseDue(
  db: Database,
  {
    size = 1000,
    budget = 30_000,
    signal,
  }: { size?: number; budget?: number; signal?: AbortSignal } = {},
) {
  const end = Date.now() + budget
  const due = await db.process((tx) => tx.execute(sql`SELECT id FROM app.due_closures(100) AS id`))
  for (const row of due.rows) {
    const id = z.uuid().parse(row.id)
    for (let state = 'erasing'; state === 'erasing';) {
      if (signal?.aborted || Date.now() >= end) return
      state = (
        await db.process((tx) =>
          read(tx, Step, sql`SELECT app.erase_step(${id},${size}::integer) AS value`),
        )
      ).state
    }
  }
}
