import { fromDrizzle, type PgBoss } from 'pg-boss'
import {
  AgentModelCatalog,
  ModelRules,
  ModelSelection,
} from '@crawlfoundry/contracts/agent-model-catalog'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { walletTerms, type Approval } from './chat-sale.ts'
import { chatQueue } from './queue.ts'
import { PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  Chat,
  ChatAvailability,
  ChatCursor,
  type ChatHistory,
  ChatId,
  ChatPart,
  ChatPayload,
  ChatReason,
  ChatSettings,
  ChatTier,
  ChatTurn,
  ChatTurnId,
  LocalEndpoint,
  NewChat,
  NewChatTurn,
} from '@crawlfoundry/contracts/chat'
import { bind, listScopes, type Scope } from './access.ts'
import { withheldKeywordData } from './agent-context.ts'
import { StorageError, type Principal, type Tx } from './connection.ts'

export { purchase } from './chat-sale.ts'

const columns = sql`id,organization_id AS "organizationId",workspace_id AS "workspaceId",
 title,area,tier,limit_cents AS "limitCents",retention_days AS "retentionDays",
 last_at::float8 AS "lastAt",expires_at::float8 AS "expiresAt"`
const turnColumns = sql`coalesce(t.ai_way,CASE WHEN t.model='local' THEN 'local'
 WHEN app.service_mode()='cloud' THEN 'wallet' ELSE 'own_key' END) AS way,t.id,t.chat_id AS "chatId",t.number,t.question,t.view_context AS view,
 t.state,t.reason,t.generation,t.created_at::float8 AS "createdAt",t.deadline::float8 AS deadline,
 t.finished_at::float8 AS "finishedAt",t.model,t.price_receipt AS "priceReceipt",
 t.instruction_version AS "instructionVersion",t.feedback,t.feedback_reason AS "feedbackReason"`

export async function availability(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT app.chat_availability(${s.site}) AS value`)
  const models = ChatAvailability.omit({ workspaceId: true }).nullable().parse(rows[0]?.value)
  return { workspaceId: s.site, fast: models?.fast ?? null, deep: models?.deep ?? null }
}

export async function find(tx: Tx, s: Scope, id: ChatId) {
  const result = await tx.execute(sql`SELECT ${columns} FROM app.chat
    WHERE id=${id} AND workspace_id=${s.site} AND organization_id=${s.org} AND user_id=${s.actor}`)
  return result.rows[0] && Chat.parse(result.rows[0])
}

export async function create(tx: Tx, s: Scope, input: z.input<typeof NewChat>) {
  const details = NewChat.parse(input)
  const result = await tx.execute(
    sql`SELECT app.create_chat(${s.site},${JSON.stringify(details)}::jsonb) AS id`,
  )
  const chat = await find(tx, s, ChatId.parse(result.rows[0]?.id))
  if (!chat) throw new StorageError('forbidden')
  return chat
}

export async function list(tx: Tx, s: Scope, id?: ChatId) {
  const result = await tx.execute(sql`SELECT ${columns} FROM app.chat
    WHERE organization_id=${s.org} AND workspace_id=${s.site} AND user_id=${s.actor}
    ${id ? sql`AND id=${id}` : sql``} ORDER BY last_at DESC,id`)
  return z.array(Chat).parse(result.rows)
}

export async function accept(
  tx: Tx,
  id: ChatId,
  input: z.input<typeof NewChatTurn>,
  wallet?: Approval,
  planId?: string,
  way?: PersonalWay,
) {
  const body = JSON.stringify({
    ...NewChatTurn.parse(input),
    wallet,
    ...(planId && { way: PersonalWay.parse(way), planId }),
  })
  const result = await tx.execute(sql`SELECT app.accept_chat(${id},${body}::jsonb) AS id`)
  const turn = ChatTurnId.parse(result.rows[0]?.id)
  const { rows } = await tx.execute(sql`SELECT ${turnColumns} FROM app.chat_turn t
    WHERE t.id=${turn} AND t.chat_id=${id}`)
  return ChatTurn.parse(rows[0])
}

export async function histories(tx: Tx, s: Scope, id?: ChatId, cursor?: ChatCursor) {
  const chats = await list(tx, s, id)
  const records = new Map<string, ChatHistory>()
  for (const chat of chats) records.set(chat.id, { chat, turns: [], parts: [] })
  if (!records.size) return []
  const ids = sql.param(chats.map((chat) => chat.id))
  const turns = await tx.execute(sql`SELECT ${turnColumns} FROM app.chat_turn t
    WHERE t.chat_id=ANY(${ids}::uuid[]) AND t.number>=${cursor?.turn ?? 1}
    ORDER BY t.chat_id,t.number`)
  for (const turn of z.array(ChatTurn).parse(turns.rows)) records.get(turn.chatId)!.turns.push(turn)
  const parts =
    await tx.execute(sql`SELECT t.chat_id,t.number AS turn,p.turn_id AS "turnId",p.number,p.payload
    FROM app.chat_part p JOIN app.chat_turn t ON p.turn_id=t.id
    WHERE t.chat_id=ANY(${ids}::uuid[]) AND (t.number,p.number)>=(${cursor?.turn ?? 1},${cursor?.part ?? 0})
    ORDER BY t.chat_id,t.number,p.number`)
  for (const { chat_id, turn, ...row } of parts.rows) {
    const part = ChatPart.parse(row)
    if (cursor && turn === cursor.turn && part.number === cursor.part) {
      if (part.payload.kind !== 'text') continue
      part.payload.text = part.payload.text.slice(cursor.textLength)
      if (!part.payload.text) continue
    }
    records.get(ChatId.parse(chat_id))!.parts.push(part)
  }
  return [...records.values()]
}

export async function read(tx: Tx, s: Scope, id: ChatId, cursor?: ChatCursor) {
  return (await histories(tx, s, ChatId.parse(id), cursor && ChatCursor.parse(cursor)))[0]
}

export async function display(tx: Tx, s: Scope, id: ChatId, turn: ChatTurnId, number: number) {
  const { rows } = await tx.execute(sql`SELECT p.payload FROM app.chat c
    JOIN app.chat_turn t ON t.chat_id=c.id JOIN app.chat_part p ON p.turn_id=t.id
    WHERE c.organization_id=${s.org} AND c.workspace_id=${s.site} AND c.user_id=${s.actor}
      AND c.id=${id} AND t.id=${turn} AND p.number=${number} AND p.payload->>'kind'='display'`)
  return rows[0] && ChatPayload.parse(rows[0].payload)
}

export async function personalExtract(tx: Tx) {
  const chats: ChatHistory[] = []
  for (const s of await listScopes(tx)) {
    await bind(tx, s, 'read')
    chats.push(...(await histories(tx, s)))
  }
  return chats
}

export async function stop(tx: Tx, id: ChatId, turn: ChatTurnId, generation: number) {
  const result = await tx.execute(sql`SELECT app.stop_chat(${id},${turn},${generation}) AS ok`)
  return result.rows[0]?.ok === true
}
export async function remove(tx: Tx, id: ChatId, emptyOnly = false) {
  const remove = emptyOnly ? sql`app.discard_chat` : sql`app.delete_chat`
  return (await tx.execute(sql`SELECT ${remove}(${id}) AS ok`)).rows[0]?.ok === true
}

export const Job = z.strictObject({
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  turnId: ChatTurnId,
  generation: z.int().positive(),
})
export type ChatJob = z.infer<typeof Job>
export type Lease = ChatJob & { subject: string; proof: string }
const Claim = NewChatTurn.extend({
  subject: z.string().min(1),
  chatId: ChatId,
  tier: ChatTier,
  limitCents: z.int().positive(),
  organizationMonthlyCents: z.int().positive(),
  local: LocalEndpoint.nullable(),
  number: z.int().positive(),
  deadline: z.int().positive(),
})

export async function claim(tx: Tx, job: ChatJob) {
  const { organizationId, workspaceId, turnId, generation } = Job.parse(job)
  const proof = randomBytes(32).toString('hex')
  const { rows } = await tx.execute(sql`SELECT jobs.claim_chat(${organizationId},${workspaceId},
    ${turnId},${generation},${proof}) AS value`)
  const claim = Claim.nullable().parse(rows[0]?.value)
  if (!claim) return undefined
  return { ...claim, lease: { ...job, subject: claim.subject, proof } }
}

type Reader = Extract<Principal, { kind: 'chat' }>
export function principal(lease: Lease, area: Reader['area'], capability: string): Reader {
  return { ...lease, kind: 'chat', area, capability, right: 'read' }
}

async function write(tx: Tx, lease: Lease, op: string, part: number, body: unknown) {
  const { organizationId, workspaceId, turnId, generation, subject, proof } = lease
  const { rows } =
    await tx.execute(sql`SELECT jobs.write_chat(${organizationId},${workspaceId},${turnId},
    ${generation},${subject},${proof},${op},${part},${JSON.stringify(body)}::jsonb) AS number`)
  return z.int().nonnegative().parse(rows[0]?.number)
}

export async function append(tx: Tx, lease: Lease, value: ChatPayload) {
  const payload = ChatPayload.parse(value)
  const number = await write(tx, lease, 'append', 0, payload)
  return { turnId: lease.turnId, number, payload }
}
export function extend(tx: Tx, lease: Lease, number: number, text: string) {
  return write(tx, lease, 'extend', number, text)
}
export async function finish(
  tx: Tx,
  lease: Lease,
  outcome: { state: 'done' } | { state: 'failed'; reason: ChatReason },
) {
  const body = outcome.state === 'failed' ? { reason: ChatReason.parse(outcome.reason) } : {}
  await write(tx, lease, outcome.state, 0, body)
}
export async function interruptExpired(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT jobs.interrupt_chats() AS count`)
  return z.int().nonnegative().parse(rows[0]?.count)
}
export async function keywordSharing(tx: Tx, s: Scope) {
  const kinds = await withheldKeywordData(tx, s)
  return kinds.length ? { reason: 'not_shared' as const, kinds } : undefined
}

export async function feedback(
  tx: Tx,
  id: ChatId,
  turn: ChatTurnId,
  vote: 'up' | 'down' | null,
  reason: string | null,
) {
  const result = await tx.execute(sql`SELECT app.chat_feedback(${id},${turn},${vote},${reason}) AS ok`)
  return result.rows[0]?.ok === true
}

export async function enqueue(tx: Tx, queue: PgBoss, s: Scope, turn: ChatTurn) {
  const job = Job.parse({
    organizationId: s.org,
    workspaceId: s.site,
    turnId: turn.id,
    generation: turn.generation,
  })
  const id = await queue.send(chatQueue, job, { id: turn.id, db: fromDrizzle(tx, sql) })
  if (id !== turn.id) throw new StorageError('unavailable')
}

const common = z.strictObject({
  stamp: z.hex().length(64),
  number: z.int().positive(),
  until: z.int().positive(),
  prompt: z.string().optional(),
  path: z.strictObject({ org: z.string(), site: z.string() }).optional(),
  previous: z.array(z.string()).default([]),
})
const paid = common.extend({
  models: ChatSettings.pick({ fast: true, deep: true }),
  desk: z
    .object({ catalog: AgentModelCatalog, selection: ModelSelection, rules: ModelRules })
    .nullable(),
  rules: ModelRules,
  selection: ModelSelection,
  grantId: z.uuid(),
  version: z.int().positive(),
  eurPerUsd: z.string().min(1),
  available: z.int().nonnegative(),
})
const Terms = z.union([
  z.strictObject({ reason: ChatReason }),
  common.extend({ payer: z.null() }),
  common.extend({
    payer: z.null(),
    way: PersonalWay,
    model: z.string(),
    planId: z.uuid(),
  }),
  paid.extend({ payer: z.literal('direct') }),
  paid.extend(walletTerms),
])
export type Terms = z.infer<typeof Terms>
export async function quote(tx: Tx, id: ChatId) {
  const row = await tx.execute(sql`SELECT app.chat_quote(${id}) AS value`)
  return Terms.parse(row.rows[0]?.value)
}

export async function check(tx: Tx, lease: Lease, receipt?: boolean) {
  const identity = receipt === undefined ? lease : { ...lease, check: 'only' }
  const row = await tx.execute(
    sql`SELECT jobs.chat_check(${JSON.stringify(identity)}::jsonb,${receipt ?? false}) AS value`,
  )
  return Terms.parse(row.rows[0]?.value)
}

export async function reserve(
  tx: Tx,
  lease: Lease,
  ref: string,
  round: number,
  cents: number,
  stamp: string,
  operatorMaximum?: number,
) {
  const identity = { ...lease, operatorMaximum }
  const row = await tx.execute(sql`SELECT jobs.chat_reserve(${JSON.stringify(identity)}::jsonb,${ref},
    ${round},${cents},${stamp}) AS value`)
  return z.string().parse(row.rows[0]?.value)
}

export async function account(tx: Tx, lease: Lease, ref: string, value: ProviderReceipt | number) {
  const cost = typeof value === 'number' ? value : null
  const proof = typeof value === 'number' ? null : JSON.stringify(value)
  const row = await tx.execute(sql`SELECT jobs.chat_account(${JSON.stringify(lease)}::jsonb,${ref},
    ${proof}::jsonb,${cost}) AS ok`)
  return row.rows[0]?.ok === true
}
