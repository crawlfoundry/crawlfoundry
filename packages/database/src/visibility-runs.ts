import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, Revision, WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, Prompt, type Answer } from '@crawlfoundry/contracts/documents'
import type { VisibilityFailure } from '@crawlfoundry/contracts/orders'
import { operatorReasons } from '@crawlfoundry/contracts/reasons'
import {
  Exploration,
  SharedExploration,
  type ExplorationProviderResult,
  VisibilityProvider,
  VisibilityState,
  VisibilityWallet,
  type VisibilityAction,
  VisibilityOffer,
  type VisibilityTerms,
} from '@crawlfoundry/contracts/visibility'
import { VisibilityOverview, VisibilityRunDetail } from '@crawlfoundry/contracts/visibility-schedule'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { files } from './history.ts'

export const supported = files.includes('visibility_providers.sql')
type Schedule = Extract<VisibilityAction, { action: 'schedule' | 'pause' }>
type Run = Extract<VisibilityAction, { action: 'run' }>
const Ticket = z.strictObject({
  id: DocumentId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  customerId: z.uuid(),
  prompt: DocumentId,
  provider: VisibilityProvider,
  model: z.string(),
  profile: z.string(),
  maximumCents: z.int().nonnegative(),
  priceVersion: z.int().positive().nullable(),
  eurPerUsd: z.string().nullable(),
  input: Prompt,
})
export type Ticket = z.infer<typeof Ticket>

export type Outcome =
  | (Pick<Answer, 'response' | 'citations' | 'sources'> & {
      followUps?: Answer['followUps'] | undefined
      chargedCents?: number | undefined
      actualUsd?: string | null | undefined
      receipt?: Record<string, unknown> | null | undefined
    })
  | {
      issue: Exclude<VisibilityFailure, 'unresolved' | 'empty'>
      confirmedUnbilled?: boolean | undefined
      receipt?: Record<string, unknown> | null | undefined
    }
  | 'invalid'
  | 'unavailable'
  | 'interrupted'
  | 'revoked'

export type Resolution =
  | (Pick<Answer, 'response' | 'citations' | 'sources'> & {
      status: 'completed'
      followUps?: Answer['followUps'] | undefined
      chargedCents?: number | undefined
      actualUsd?: string | null | undefined
      receipt?: Record<string, unknown> | null | undefined
    })
  | {
      status: 'failed'
      actualUsd?: string | null | undefined
      receipt?: Record<string, unknown> | null | undefined
    }

export async function wallet(tx: Tx, s: Scope) {
  const r = await tx.execute(sql`SELECT data.visibility_wallet(${s.site}) AS value`)
  return VisibilityWallet.nullable().parse(r.rows[0]?.value ?? null)
}

export async function recover(tx: Tx) {
  const r = await tx.execute(sql`SELECT data.recover_visibility() AS count`)
  return z.int().nonnegative().parse(r.rows[0]?.count)
}

export async function duePriceVersions(tx: Tx) {
  const r = await tx.execute(sql`SELECT data.due_visibility_wallets() AS versions`)
  return z.array(z.int().positive()).parse(r.rows[0]?.versions ?? [])
}

// Suppliers whose answers the balance cannot buy at the moment. With a purchase, a closing at the same
// time waits for its end, and a purchase that was accepted earlier meets no closed supplier.
// account: the hash of the account that sends the app questions, null when there is none.
export async function closedSuppliers(
  tx: Tx,
  s: Scope,
  account: string | null = null,
  purchase?: string,
) {
  const r = await tx.execute(
    sql`SELECT jobs.visibility_closed_suppliers(${s.site},${purchase ?? null},${account}) AS closed`,
  )
  return z.array(z.string()).parse(r.rows[0]?.closed)
}

export async function status(tx: Tx, s: Scope, prompt: DocumentId, offers: readonly VisibilityOffer[]) {
  const r = await tx.execute(
    sql`SELECT data.visibility_status(${s.site},${prompt},${JSON.stringify(offers)}::jsonb) AS state`,
  )
  return VisibilityState.omit({ offer: true, offers: true, issue: true })
    .nullable()
    .parse(r.rows[0]?.state ?? null)
}

export async function schedule(
  tx: Tx,
  s: Scope,
  input: Schedule,
  provider: VisibilityProvider,
  offer: VisibilityOffer | null,
) {
  const enabled = input.action === 'schedule'
  const r = await tx.execute(sql`SELECT data.set_visibility_plan(
    ${s.site},${input.prompt},${input.version},${input.previous},${provider},
    ${offer?.profile ?? null},${offer?.model ?? null},${offer?.maximumCents ?? 0},
    ${offer?.priceVersion ?? null},${enabled ? input.days : null},${enabled ? input.runs : 0}) AS status`)
  return z.enum(['ok', 'conflict', 'quota']).parse(r.rows[0]?.status ?? 'conflict')
}

export async function claim(
  tx: Tx,
  offers: readonly VisibilityOffer[],
  manual?: { scope: Scope; input: Run; offer: VisibilityOffer },
  // The account that fetches the answers of Google. It is stored with the answer and never shown.
  account?: string,
) {
  const known = offers.map((o) => (o.provider.startsWith('google_') ? { ...o, account } : o))
  const r = await tx.execute(sql`SELECT data.take_visibility(
    ${JSON.stringify(known)}::jsonb,
    ${manual?.scope.site ?? null},
    ${manual?.input.prompt ?? null},
    ${manual?.input.version ?? null},
    ${manual?.offer.provider ?? null},
    ${manual?.offer.profile ?? null},
    ${manual?.offer.model ?? null},
    ${manual?.offer.maximumCents ?? null},
    ${manual?.offer.priceVersion ?? null},
    ${manual?.offer.eurPerUsd ?? null},
    ${manual?.offer.maximumUsd ?? null},
    ${manual?.input.request ?? null}) AS ticket`)
  return Ticket.or(z.enum(['quota', 'busy', 'replay', 'balance', 'limit', 'conflict']))
    .nullable()
    .parse(r.rows[0]?.ticket ?? null)
}

export async function markSent(tx: Tx, id: DocumentId, profile: string) {
  const r = await tx.execute(sql`SELECT data.send_visibility(${id},${profile}) AS ok`)
  return r.rows[0]?.ok === true
}

export async function active(tx: Tx, id: DocumentId, profile: string) {
  const r = await tx.execute(sql`SELECT data.continue_visibility(${id},${profile}) AS ok`)
  return r.rows[0]?.ok === true
}

export async function finish(tx: Tx, id: DocumentId, profile: string, outcome: Outcome) {
  const issue = typeof outcome === 'string' ? outcome : 'issue' in outcome ? outcome.issue : null
  const payload =
    typeof outcome === 'string'
      ? null
      : 'issue' in outcome
        ? {
            confirmedUnbilled: Boolean(outcome.confirmedUnbilled),
            ...(outcome.receipt ? { receipt: outcome.receipt } : {}),
          }
        : outcome
  const r = await tx.execute(sql`SELECT data.finish_visibility(
    ${id},${profile},${payload ? JSON.stringify(payload) : null}::jsonb,${issue}) AS ok`)
  return r.rows[0]?.ok === true
}

const RunReceipt = z.strictObject({
  profile: z.string(),
  id: DocumentId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  customerId: z.uuid(),
  prompt: DocumentId,
  request: z.uuid().nullable(),
  provider: VisibilityProvider,
  model: z.string(),
  maximumCents: z.int().nonnegative(),
  eurPerUsd: z.string().nullable(),
  startedAt: z.int().positive(),
  sentAt: z.int().positive().nullable(),
  failure: z.string().nullable(),
  receipt: z.record(z.string(), z.unknown()).nullable(),
  input: Prompt.nullable(),
})
export type RunReceipt = z.infer<typeof RunReceipt>

export async function readReceipt(tx: Tx, s: Scope, runId: DocumentId) {
  const r = await tx.execute(sql`SELECT data.visibility_run_receipt(${s.site},${runId}) AS row`)
  return RunReceipt.nullable().parse(r.rows[0]?.row ?? null)
}

export async function reconcile(
  tx: Tx,
  s: Pick<Scope, 'site'>,
  runId: DocumentId,
  resolution: Resolution,
) {
  const r = await tx.execute(
    sql`SELECT data.reconcile_visibility(${s.site},${runId},${JSON.stringify(resolution)}::jsonb) AS ok`,
  )
  return r.rows[0]?.ok === true
}

// ---- One run for many questions (jobs.visibility_batch) ----
const internalOverview = VisibilityOverview.extend({
  plans: z.array(
    VisibilityOverview.shape.plans.element.extend({
      profile: z.string(),
      model: z.string(),
    }),
  ),
})

export async function overview(
  tx: Tx,
  s: Scope,
  account: string | null = null,
  offers?: readonly VisibilityOffer[],
): Promise<VisibilityOverview> {
  const r = await tx.execute(sql`SELECT jobs.visibility_overview(${s.site},${account}) AS value`)
  const { plans, ...page } = internalOverview.parse(r.rows[0]?.value)
  return {
    ...page,
    plans: plans.map(({ profile, model, ...plan }) => {
      if (!offers || !model.includes('/')) return plan
      const current = offers.filter((o) => o.provider === plan.provider)
      if (current.some((o) => o.model === model && o.profile === profile)) return plan
      return { ...plan, reason: current.length ? 'price_changed' : 'prices_unavailable' }
    }),
  }
}

export async function detail(tx: Tx, s: Scope, run: string) {
  const r = await tx.execute(sql`SELECT jobs.visibility_run(${s.site},${run}) AS value`)
  return VisibilityRunDetail.optional().parse(r.rows[0]?.value ?? undefined)
}

export async function startBatch(
  tx: Tx,
  s: Scope,
  request: string,
  prompts: readonly { prompt: DocumentId; version: number }[],
  terms: VisibilityTerms,
  maximumCents: number,
  account: string | null,
) {
  const r = await tx.execute(sql`SELECT jobs.start_visibility_batch(
    ${s.site},${request},${JSON.stringify(prompts)}::jsonb,${JSON.stringify(terms)}::jsonb,${maximumCents},${account}) AS status`)
  return z.enum(['ok', 'replay', 'conflict', 'limit', 'balance', 'closed']).parse(r.rows[0]?.status)
}

// Whether this order was confirmed before: by the same person for the same website, or by another one.
export async function batchKnown(tx: Tx, s: Scope, request: string) {
  const r = await tx.execute(sql`SELECT jobs.visibility_batch_known(${s.site},${request}) AS known`)
  return z
    .enum(['replay', 'conflict'])
    .nullable()
    .parse(r.rows[0]?.known ?? null)
}

// Current answers to these questions, as far as the caller may read them, and runs that still ask.
const Asked = z.array(
  z.strictObject({
    ...{ prompt: DocumentId, version: Revision },
    answers: z.array(z.strictObject({ provider: VisibilityProvider, at: z.int() })),
    open: z.array(z.strictObject({ provider: VisibilityProvider, run: z.uuid() })),
  }),
)
export async function asked(tx: Tx, s: Scope, prompts: readonly DocumentId[], since: number) {
  const r = await tx.execute(
    sql`SELECT data.visibility_asked(${s.site},${sql.param([...prompts])}::uuid[],${since}) AS value`,
  )
  return Asked.parse(r.rows[0]?.value)
}

// Ends the single plans of a website in the transaction that saves its schedule.
export async function retirePlans(tx: Tx, s: Scope) {
  const r = await tx.execute(sql`SELECT jobs.retire_visibility_plans(${s.site}) AS count`)
  return z.int().nonnegative().parse(r.rows[0]?.count)
}

const OpenBatch = z.strictObject({
  id: z.uuid(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  customerId: z.uuid(),
  priceVersion: z.int().positive(),
})
export async function nextBatch(tx: Tx, supplier: string, providers: readonly VisibilityProvider[]) {
  const r = await tx.execute(
    sql`SELECT jobs.next_visibility_batch(${supplier},${sql.param([...providers])}::text[]) AS value`,
  )
  return OpenBatch.nullable().parse(r.rows[0]?.value ?? null)
}

// 'next': this run has nothing to send right now. Null: the account is busy or paused.
export async function takeAsk(
  tx: Tx,
  supplier: string,
  run: string,
  offers: readonly (Pick<
    VisibilityOffer,
    'provider' | 'model' | 'profile' | 'priceVersion' | 'eurPerUsd' | 'maximumUsd'
  > & {
    payer: VisibilityTerms['payer']
    maximumMicros: number
    account?: string
    scheduleProfile?: string
    tariffAt?: number | undefined
  })[],
) {
  const r = await tx.execute(
    sql`SELECT jobs.take_visibility_ask(${supplier},${run},${JSON.stringify(offers)}::jsonb) AS ticket`,
  )
  return Ticket.or(z.literal('next'))
    .nullable()
    .parse(r.rows[0]?.ticket ?? null)
}

export async function settleBatch(tx: Tx) {
  const r = await tx.execute(sql`SELECT jobs.settle_visibility_batch() AS id`)
  return z
    .uuid()
    .nullable()
    .parse(r.rows[0]?.id ?? null)
}

export async function nextReceipt(tx: Tx) {
  const r = await tx.execute(sql`SELECT jobs.next_visibility_receipt() AS row`)
  return RunReceipt.nullable().parse(r.rows[0]?.row ?? null)
}

export async function explorerStatus(
  tx: Tx,
  s: Scope,
  input?: Extract<VisibilityAction, { action: 'explorer-status' }>,
) {
  const r = await tx.execute(
    input?.page || input?.search
      ? sql`SELECT data.explorer_status(${s.site}, ${input.page ?? 1}, ${input.search ?? ''}) AS state`
      : sql`SELECT data.explorer_status(${s.site}) AS state`,
  )
  return VisibilityState.omit({ offer: true, offers: true, issue: true })
    .nullable()
    .parse(r.rows[0]?.state ?? null)
}

export function explorerItem(tx: Tx, s: Scope, id: DocumentId): Promise<Exploration | null>
export function explorerItem(
  tx: Tx,
  s: Scope,
  id: DocumentId,
  shared: true,
): Promise<SharedExploration | null>
export async function explorerItem(tx: Tx, s: Scope, id: DocumentId, shared = false) {
  const r = await tx.execute(sql`SELECT data.explorer_item(${s.site},${id}) AS item`)
  return (shared ? SharedExploration : Exploration).nullable().parse(r.rows[0]?.item ?? null)
}

export async function explorationState(tx: Tx, s: Scope, id: DocumentId) {
  const r = await tx.execute(sql`SELECT data.exploration_state(${s.site},${id}) AS state`)
  return Exploration.shape.state.optional().parse(r.rows[0]?.state ?? undefined)
}

export async function startExploration(
  tx: Tx,
  s: Scope,
  input: {
    request: string
    text: string
    brand: string
    market: string
    language: string
    selection: Array<{
      provider: VisibilityProvider
      label: string
      model: string
      profile: string
      maximumCents: number
      maximumUsd?: string | null
      externalMaximumCents?: number | undefined
      eurPerUsd?: string | null
    }>
    maximumCents: number
    priceVersion: number | null
    eurPerUsd: string | null
  },
) {
  const r = await tx.execute(sql`SELECT data.start_exploration(
    ${s.site},${input.request},${input.text},${input.brand},${input.market},${input.language},
    ${JSON.stringify(input.selection)}::jsonb,${input.maximumCents},${input.priceVersion},${input.eurPerUsd}
  ) AS outcome`)
  return z
    .discriminatedUnion('status', [
      z.strictObject({ status: z.literal('ok'), id: DocumentId }),
      z.strictObject({ status: z.literal('replay'), exploration: Exploration }),
      z.strictObject({ status: z.enum(['balance', 'limit', 'conflict']) }),
    ])
    .nullable()
    .parse(r.rows[0]?.outcome ?? null)
}

export async function markExplorationSent(tx: Tx, s: Scope, explorationId: DocumentId) {
  const r = await tx.execute(sql`SELECT data.mark_exploration_sent(${s.site},${explorationId}) AS ok`)
  return r.rows[0]?.ok === true
}

export async function activeExploration(tx: Tx, s: Scope, explorationId: DocumentId) {
  const r = await tx.execute(sql`SELECT data.continue_exploration(${s.site},${explorationId}) AS ok`)
  return r.rows[0]?.ok === true
}

export async function finishExploration(
  tx: Tx,
  s: Scope,
  explorationId: DocumentId,
  finalState: 'completed' | 'partial' | 'failed' | 'unresolved',
  results: z.infer<typeof ExplorationProviderResult>[],
  chargedCents: number | null,
  actualUsd: string | null,
  receipt: Record<string, unknown> | null,
) {
  const r = await tx.execute(sql`SELECT data.finish_exploration(
    ${s.site},${explorationId},${finalState},${JSON.stringify(results)}::jsonb,
    ${chargedCents},${actualUsd},${receipt ? JSON.stringify(receipt) : null}::jsonb
  ) AS ok`)
  return r.rows[0]?.ok === true
}

const ExplorationReceipt = z.strictObject({
  exploration: Exploration,
  sentAt: z.int().positive(),
  selection: z.array(
    z.object({
      provider: VisibilityProvider,
      profile: z.string(),
      externalMaximumCents: VisibilityOffer.shape.externalMaximumCents,
      eurPerUsd: VisibilityOffer.shape.eurPerUsd.optional(),
    }),
  ),
  receipt: z.record(z.string(), z.unknown()).nullable(),
})

export async function explorationReceipt(tx: Tx, s: Scope, id: DocumentId) {
  const r = await tx.execute(sql`SELECT data.exploration_receipt(${s.site},${id}) AS row`)
  return ExplorationReceipt.nullable().parse(r.rows[0]?.row ?? null)
}

export async function reconcileExploration(
  tx: Tx,
  s: Scope,
  explorationId: DocumentId,
  finalState: 'completed' | 'partial' | 'failed' | 'unresolved',
  results: z.infer<typeof ExplorationProviderResult>[],
  chargedCents: number | null,
  actualUsd: string | null,
  receipt: Record<string, unknown> | null,
) {
  const r = await tx.execute(sql`SELECT data.reconcile_exploration(
    ${s.site},${explorationId},${finalState},${JSON.stringify(results)}::jsonb,
    ${chargedCents},${actualUsd},${receipt ? JSON.stringify(receipt) : null}::jsonb
  ) AS ok`)
  return r.rows[0]?.ok === true
}

export async function saveExploration(
  tx: Tx,
  s: Scope,
  explorationId: DocumentId,
  docId: DocumentId,
  title: string,
  tracked: boolean,
) {
  const r = await tx.execute(
    sql`SELECT data.save_exploration_prompt(${s.site},${explorationId},${docId},${title},${tracked}) AS res`,
  )
  return z
    .union([
      z.strictObject({ status: z.literal('ok'), promptId: DocumentId }),
      z.strictObject({ status: z.literal('quota') }),
    ])
    .nullable()
    .parse(r.rows[0]?.res ?? null)
}

// Refusals of the last day that only the operator can fix. The activity of the organization names them.
const Refused = z.strictObject({
  provider: VisibilityProvider,
  reason: z.enum(operatorReasons('visibility')),
  day: z.string(),
  operator: z.string().nullable(),
})
export async function notices(tx: Tx) {
  const found = await tx.execute(sql`SELECT jobs.visibility_notices() AS value`)
  return Refused.array().parse(found.rows[0]?.value)
}
