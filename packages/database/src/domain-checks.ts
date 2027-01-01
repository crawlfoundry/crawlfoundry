import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  CheckAccepted,
  CheckAdopted,
  CheckEntry,
  CheckList,
  CheckPage,
  CheckOffer,
  CheckQuote,
  CheckStock,
  type CheckKind,
  type CheckModule,
} from '@crawlfoundry/contracts/domain-checks'
import type { Tx } from './connection.ts'

// Access is decided inside the functions, from the session and the organization.
// Someone without access gets the same answer as for a check that does not exist.
async function value(tx: Tx, query: SQL) {
  return (await tx.execute<{ value: unknown }>(query)).rows[0]?.value ?? null
}

export type Subject = {
  kind: CheckKind
  domain: string | null
  market: string
  scope: { modules: { module: string }[] } & Record<string, unknown>
  simulated: boolean
  account?: string
  fresh?: boolean
  extends?: number
  // The website a question belongs to, or the one links are asked for. The server fills it.
  site?: string
  // Whose check it becomes, chosen by a person who starts it without a website.
  customer?: string
}
export async function stock(tx: Tx, team: string, subject: Subject) {
  const modules = subject.kind === 'links' ? subject.scope.modules.map((item) => item.module) : []
  const input = JSON.stringify(subject)
  const current = await value(tx, sql`SELECT data.current_check(${team},${input}::jsonb) AS value`)
  const websites: Record<string, unknown> = {}
  for (const module of modules) {
    const found = await value(
      tx,
      sql`SELECT data.reusable_delivery(${team},${subject.domain},${module},${subject.simulated},
        data.check_client(${team},${input}::jsonb)) AS value`,
    )
    if (found) websites[module] = found
  }
  return CheckStock.parse({ current, websites })
}
// Orders under way for the links of this domain and customer. A second one would buy them twice.
export async function running(tx: Tx, team: string, subject: Pick<Subject, 'domain' | 'site'>) {
  return z
    .array(z.uuid())
    .parse(
      await value(
        tx,
        sql`SELECT data.running_checks(${team},${JSON.stringify(subject)}::jsonb) AS value`,
      ),
    )
}
// Full subjects ask for the visible check number. Agent lookups above keep their order IDs.
export async function active(tx: Tx, team: string, subject: Subject) {
  const found = await value(
    tx,
    sql`SELECT data.running_checks(${team},${JSON.stringify(subject)}::jsonb)->0 AS value`,
  )
  return found === null ? null : CheckOffer.options[0].or(CheckAccepted.options[1]).parse(found)
}
// The offer of purchaseOffer, frozen together with what it buys.
export type CheckTerms = {
  payer: 'operator' | 'wallet'
  channel: 'selfhost' | 'cloud'
  scope: string
  priceVersion: number
  eurPerUsd: string
  externalUsd: string
  maximumCents: number
  // Only for an own supplier account: the most it may spend a day.
  dailyCents?: number
  expiresAt: number
  extends?: number
  reuse?: CheckModule[]
}
export async function quote(tx: Tx, team: string, subject: Subject, offer: CheckTerms) {
  const input = JSON.stringify(subject)
  return CheckQuote.parse(
    await value(
      tx,
      sql`SELECT jobs.quote_check(${team},${input}::jsonb,${JSON.stringify(offer)}::jsonb) AS value`,
    ),
  )
}
const Terms = z.strictObject({
  mayBuy: z.boolean(),
  availableCents: z.int().nullable(),
  blocked: CheckQuote.shape.blocked,
})
// site: only a program has to name it.
export async function terms(
  tx: Tx,
  team: string,
  kind: CheckKind,
  channel: string,
  scope: string,
  site?: string,
) {
  return Terms.parse(
    await value(
      tx,
      sql`SELECT jobs.check_terms(${team},${kind},${channel},${scope},${site ?? null}) AS value`,
    ),
  )
}
// The scope of the account in use now. Another one than that of the offer is a conflict.
export async function accept(
  tx: Tx,
  team: string,
  order: string,
  cents: number,
  version: number,
  scope: string | null,
) {
  return CheckAccepted.parse(
    await value(
      tx,
      sql`SELECT jobs.accept_check(${team},${order},${cents},${version},${scope}) AS value`,
    ),
  )
}
export async function stop(tx: Tx, team: string, number: number) {
  return z
    .boolean()
    .nullable()
    .parse(await value(tx, sql`SELECT jobs.stop_check(${team},${number}) AS value`))
}
// With a website: only the questions asked there. Without: the checks of the tools.
export async function list(
  tx: Tx,
  team: string,
  page: number,
  {
    site = null,
    kind = null,
    number = null,
    size = 25,
  }: { site?: string | null; kind?: CheckKind | null; number?: number | null; size?: number } = {},
) {
  const found = await value(
    tx,
    sql`SELECT data.list_checks(${team},${size},${(page - 1) * size},${site},${kind},${number}) AS value`,
  )
  // Whoever may not use the tools here gets no list at all.
  if (found === null) return null
  const { items, total } = z
    .object({ total: z.int(), items: z.array(z.object({ number: z.int() }).loose()) })
    .parse(found)
  const numbers = items.map((item) => item.number)
  const costs = numbers.length
    ? z
        .record(z.string(), CheckEntry.shape.cost)
        .parse(
          await value(
            tx,
            sql`SELECT jobs.check_costs(${team},${sql.param(numbers)}::integer[]) AS value`,
          ),
        )
    : {}
  return CheckList.parse({
    organizationId: team,
    total,
    items: items.map((item) => ({ ...item, cost: costs[item.number] ?? null })),
  })
}
// A continuous series needs just the first month. Gaps keep their explicit dates.
const firstMonth = z.string().regex(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/)
function monthAt(first: string, offset: number) {
  const index = Number(first.slice(5)) - 1 + offset
  const year = Number(first.slice(0, 4)) + Math.floor(index / 12)
  return String(year) + '-' + String((index % 12) + 1).padStart(2, '0')
}
function compactMonths(key: string, value: unknown) {
  if (key !== 'monthKeys' || !Array.isArray(value)) return value
  const first = firstMonth.safeParse(value[0]).data
  return first && value.every((month, i) => month === monthAt(first, i)) ? first : value
}
const dated = z.looseObject({
  rows: z.array(
    z.looseObject({ months: z.array(z.number()).max(24), monthKeys: z.unknown().optional() }),
  ),
})

export async function readPage(tx: Tx, team: string, number: number, module: string, page: number) {
  const found = CheckPage.nullable().parse(
    await value(tx, sql`SELECT data.read_check_page(${team},${number},${module},${page}) AS value`),
  )
  if (module === 'storedAnswers' && found?.body) {
    const stored = dated.safeParse(found.body.stored).data
    if (stored) {
      for (const row of stored.rows) {
        // Keep older questions without text readable. Purchase validation stays strict.
        row.answer ??= ''
        const first = firstMonth.safeParse(row.monthKeys).data
        if (first) row.monthKeys = row.months.map((_, i) => monthAt(first, i))
      }
      found.body.stored = stored
    }
  }
  return found
}
// Whether every saved page of one part may leave in a file. Null: not visible.
export async function released(tx: Tx, team: string, number: number, module: string) {
  return z
    .boolean()
    .nullable()
    .parse(await value(tx, sql`SELECT data.check_released(${team},${number},${module}) AS value`))
}

// Null: not visible. False: the check still runs.
const Adopted = CheckAdopted.omit({ workspaceId: true })
export async function adopt(tx: Tx, team: string, number: number, site: string) {
  return z
    .union([Adopted, z.literal(false)])
    .nullable()
    .parse(await value(tx, sql`SELECT data.adopt_check(${team},${number},${site}) AS value`))
}

// ---- Worker ----
const amount = z.string().regex(/^\d+(\.\d+)?$/)
const Order = z.strictObject({
  id: z.uuid(),
  state: z.enum(['quoted', 'accepted', 'settled']),
  kind: z.enum(['links', 'mentions', 'brand', 'prompt']),
  input: z.record(z.string(), z.unknown()),
  scope: z.string(),
  channel: z.string(),
  simulated: z.boolean(),
  externalUsd: amount,
  connect: z
    .strictObject({
      active: z.boolean(),
      maximumCents: z.int().positive(),
      priceVersion: z.int().positive(),
    })
    .nullish(),
  acceptedAt: z.int().nullable(),
  stopped: z.boolean(),
  check: z.uuid().nullable(),
  calls: z.array(
    z.strictObject({
      id: z.uuid(),
      module: z.string(),
      step: z.int(),
      state: z.enum(['sent', 'stored', 'refused', 'unresolved']),
      sentAt: z.int(),
      usd: amount,
    }),
  ),
  pages: z.array(
    z.strictObject({
      module: z.string(),
      page: z.int(),
      rows: z.int(),
      total: z.int().nullable(),
      cursor: z.string().nullable(),
      strength: z.boolean().default(false),
    }),
  ),
})
export async function openOrders(tx: Tx, size = 20) {
  return (
    await tx.execute<{ id: string }>(sql`SELECT x AS id FROM jobs.open_checks(${size}) x`)
  ).rows.map((row) => row.id)
}
export async function readOrder(tx: Tx, order: string) {
  return Order.nullable().parse(await value(tx, sql`SELECT jobs.read_check_order(${order}) AS value`))
}
const Send = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('send'), id: z.uuid(), part: z.int().positive().optional() }),
  z.strictObject({
    state: z.enum(['closed', 'cancelled', 'expired', 'sent', 'wait', 'access', 'ceiling', 'blocked']),
  }),
])
// Commit this before the request leaves. Only 'send' allows one.
export async function send(
  tx: Tx,
  order: string,
  module: string,
  step: number,
  usd: string,
  mark: string,
) {
  return Send.parse(
    await value(
      tx,
      sql`SELECT jobs.send_check(${order},${module},${step},${usd}::numeric,${mark}) AS value`,
    ),
  )
}
export type StoredPage = {
  questions?: { idx: number; key: string; word: string | null; place: number | null }[]
  body: Record<string, unknown>
  rows: number
  total: number | null
  cursor?: string
  figures?: Record<string, unknown>
}
export async function receive(
  tx: Tx,
  call: string,
  usd: string | null,
  task: string | null,
  page: StoredPage | null,
) {
  return z
    .boolean()
    .parse(
      await value(
        tx,
        sql`SELECT jobs.receive_check(${call},${usd}::numeric,${task},${page && JSON.stringify(page, page.body.kind === 'storedAnswers' ? compactMonths : undefined)}::jsonb) AS value`,
      ),
    )
}
// Null while an answer is still open.
export async function settle(
  tx: Tx,
  order: string,
  outcome: 'complete' | 'partial' | 'failed' | 'cancelled',
  reason: string | null,
) {
  return z
    .int()
    .nullable()
    .parse(await value(tx, sql`SELECT jobs.settle_check(${order},${outcome},${reason}) AS value`))
}
// The stored answers of a brand check, for the one request that reads them.
export async function answers(tx: Tx, order: string) {
  return z
    .array(z.strictObject({ module: z.string(), body: z.record(z.string(), z.unknown()) }))
    .parse(await value(tx, sql`SELECT jobs.check_answers(${order}) AS value`))
}
const Notice = z
  .strictObject({ reason: z.string(), day: z.iso.date(), operator: z.string().max(254).nullable() })
  .nullable()
export async function notice(tx: Tx, order: string, reason: string) {
  return Notice.parse(await value(tx, sql`SELECT jobs.check_notice(${order},${reason}) AS value`))
}
export async function maintain(tx: Tx) {
  return z.int().parse(await value(tx, sql`SELECT data.maintain_checks() AS value`))
}

export async function questionTarget(
  tx: Tx,
  team: string,
  site: string,
  domain: string,
  market: string,
  research?: number,
) {
  return (
    (await value(
      tx,
      sql`SELECT data.question_target(${team},${site},${domain},${market},${research ?? null}) AS value`,
    )) === true
  )
}
export async function attachQuestions(
  tx: Tx,
  team: string,
  site: string,
  number: number,
  research: number,
) {
  return (
    (await value(
      tx,
      sql`SELECT data.attach_questions(${team},${site},${number},${research}) AS value`,
    )) === true
  )
}
