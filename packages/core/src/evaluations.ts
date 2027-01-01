import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AskEvaluation,
  BuyEvaluation,
  EvaluationItem,
  EvaluationOrder,
  EvaluationOrdered,
  EvaluationQuote,
  type CandidatesInput,
  type CheckedFilter,
  type CheckMarks,
  type CheckPage,
  type CheckPoints,
  type CheckQuery,
  type EvaluationKind,
  type EvaluationOrders,
  type EvaluationTrash,
  type ProfileBoard,
  type ProfileQuery,
  type ReviewPage,
  type ReviewQuery,
  type Trend,
  type TrendCourse,
  type TrendPage,
  type TrendQuery,
} from '@crawlfoundry/contracts/evaluations'
import { bulkLimit, checkNumber, type BulkSave } from '@crawlfoundry/contracts/agent/bulk-checks'
import { LocalBusinessId } from '@crawlfoundry/contracts/documents'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  keywordDiscovery,
  settings,
  targetChecks,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { decimal, units } from './amount.ts'
import {
  businessBoard,
  businessReviews,
  type BusinessBoard,
  type BusinessListing,
} from './business-details.ts'
import { checkCandidates } from './check-sources.ts'
import { dataOrders, type DataKind, type DataOffer } from './data-orders.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'
import { linkInsightService } from './link-insights.ts'
import { comparedAttributes, openDays, profileDetails } from './listing-steps.ts'
import { moduleQuery } from './modules.ts'
import { release } from './purchase-release.ts'
import { sold } from './purchases/data.ts'
import { evaluationOrders, evaluationSpecs } from './purchases/evaluations.ts'
import { searchTrend, searchTrends, type SearchTrend } from './search-trends.ts'
import { checkedTargets, resolveCheckList, saveCheck } from './target-checks.ts'
import { trashService } from './trash.ts'

// Market data without a research, bought and read by a person in the browser.

const day = 86400000
const kinds = Object.fromEntries(
  Object.values(evaluationSpecs).map(({ order, kind }) => [order, kind]),
) as Partial<Record<DataKind, EvaluationKind>>
// Whoever only reads the website sees what was found, not what it cost.
async function requireBuying(tx: Tx, s: Scope) {
  if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
}
// What is bought, with the service that knows what is there already.
function wishOf(ask: AskEvaluation, deps: DiscoveryDeps) {
  switch (ask.kind) {
    case 'research.trends':
      return evaluationSpecs[ask.kind].wish(evaluationOrders[ask.kind](withoutKind(ask)), deps)
    case 'domains.check':
      return evaluationSpecs[ask.kind].wish(evaluationOrders[ask.kind](withoutKind(ask)), deps)
    case 'local.profiles':
      return evaluationSpecs[ask.kind].wish(evaluationOrders[ask.kind](withoutKind(ask)), deps)
    case 'local.reviews':
      return evaluationSpecs[ask.kind].wish(evaluationOrders[ask.kind](withoutKind(ask)), deps)
  }
}
function withoutKind<A extends { kind: string }>({ kind, ...ask }: A) {
  void kind
  return ask
}
// A line of its own for the fee, so all of them add up to the total.
function linesOf(offer: DataOffer): NonNullable<EvaluationQuote['offer']>['lines'] {
  return offer.lines.flatMap(({ item: name, quantity, unitPrice, fee }, n) => {
    const item = EvaluationItem.parse(name)
    if (!offer.usd) {
      const { unitPrice, cents } = sold(offer, n)
      return { item, fee: false, quantity, unitPrice, amount: decimal(BigInt(cents), 100n) }
    }
    const amount = decimal(units(unitPrice) * BigInt(quantity))
    const own = { item, fee: false, quantity, unitPrice, amount }
    return fee === null ? own : [own, { item, fee: true, quantity: 1, unitPrice: fee, amount: fee }]
  })
}

const Plan = z.object({
  subject: z.string().nullish(),
  keys: z.array(z.unknown()).optional(),
  check: z.object({ targets: z.array(z.unknown()) }).optional(),
  businesses: z.array(z.unknown()).optional(),
})
function described(task: keywordDiscovery.TaskRow): EvaluationOrder[] {
  const kind = kinds[task.kind as DataKind]
  if (!kind || task.accepted_at === null) return []
  const { subject = null, keys, check, businesses } = Plan.parse(task.plan)
  return [
    EvaluationOrder.parse({
      id: task.id,
      kind,
      state: task.state,
      subject,
      asked: (check?.targets ?? keys ?? businesses ?? []).length,
      maximumCents: task.maximum_cents,
      chargedCents: task.charged_cents,
      heldCents: task.held_cents,
      heldUntil: task.held_until,
      acceptedAt: task.accepted_at,
      finishedAt: task.finished_at,
      issue: task.issue,
      ...task.account_issue,
      canCancel: task.can_cancel,
    }),
  ]
}
const shown = ({ keywordId, ...row }: SearchTrend): Trend => ({
  ...row,
  keywordId: keywordId === null ? null : KeywordId.parse(keywordId),
})
const own = <T>() => z.custom<T>()
const compared = ({ business, listing }: BusinessListing, history: BusinessBoard['history'] = []) => {
  const facts = listing?.facts
  const rating = history.find((row) => row.rating !== null)
  const votes = history.find((row) => row.votes !== null)
  const category = facts?.category ?? null
  return {
    ...{ id: LocalBusinessId.parse(business.id), name: business.name },
    ...{ measuredAt: listing?.at ?? null, known: !!facts },
    rating: rating?.rating ?? listing?.rating ?? null,
    votes: votes?.votes ?? listing?.votes ?? null,
    ratingAt: rating?.at ?? null,
    votesAt: votes?.at ?? null,
    ...{ photos: facts?.photos ?? null, category, openDays: openDays(facts) },
    ...profileDetails(facts),
    otherCategories: (facts?.categories ?? []).filter((name) => name !== category),
    ...{ described: !!facts?.description, website: facts?.website ?? null },
  }
}
// The newest rating of every day, oldest first. A listing and its reviews both bring one.
function daily(history: BusinessBoard['history']) {
  const days = new Map<number, { at: number; rating: number }>()
  for (const { at, rating } of history) {
    const date = Math.floor(at / day)
    if (rating !== null && !days.has(date)) days.set(date, { at, rating })
  }
  return [...days.values()].reverse()
}
const everything = { limit: bulkLimit, offset: 0 }

export function evaluationService(db: Database, deps: DiscoveryDeps) {
  const orders = dataOrders(db, deps)
  const allowed = (actor: Principal, site: WorkspaceId) =>
    moduleQuery('keywords', db, actor, site, z.null(), async (tx, s) => {
      await requireBuying(tx, s)
      return null
    })
  return {
    async quote(actor: Principal, site: WorkspaceId, raw: AskEvaluation): Promise<EvaluationQuote> {
      const ask = AskEvaluation.parse(raw)
      await allowed(actor, site)
      const found = await orders.quote(actor, site, wishOf(ask, deps))
      const { payer, availableCents, running, times, offer } = found
      return EvaluationQuote.parse({
        ...{ kind: ask.kind, payer, running: running.length },
        availableCents: payer === 'wallet' ? availableCents : (offer?.leftCents ?? null),
        reused: {
          count: times.length,
          oldest: times.length ? times.reduce((a, b) => Math.min(a, b)) : null,
        },
        offer: offer && {
          ...{ id: offer.id, maximumCents: offer.maximumCents, priceVersion: offer.priceVersion },
          ...{ expiresAt: offer.expiresAt, usd: offer.usd, limit: offer.limit, blocked: offer.blocked },
          lines: linesOf(offer),
        },
      })
    },
    async buy(actor: Principal, site: WorkspaceId, key: string, raw: BuyEvaluation) {
      const { kind, ...consent } = BuyEvaluation.parse(raw)
      await allowed(actor, site)
      const { order, accepted } = evaluationSpecs[kind]
      const bought = await orders.confirm(actor, site, order, key, consent, accepted)
      return EvaluationOrdered.parse(bought)
    },
    orders: (actor: Principal, site: WorkspaceId) =>
      moduleQuery('keywords', db, actor, site, own<EvaluationOrders>(), async (tx, s) => {
        if (!(await settings.preferences(tx, s)).canBuy) return { orders: [] }
        const names = Object.keys(kinds) as DataKind[]
        const rows = await keywordDiscovery.recent(tx, s, names, Date.now() - day)
        return { orders: rows.flatMap(described) }
      }),

    // The first part of the answer is the same for every page of a file.
    async trends(actor: Principal, site: WorkspaceId, query: TrendQuery): Promise<TrendPage> {
      const { text, show, sort, page, pageSize, file } = query
      if (file) await release(db, { actor, owner: { site } }, 'search_trends')
      const filter = {
        ...(text !== undefined && { q: text }),
        ...(show === 'soon' && { soon: true }),
        ...(show === 'growing' && { growing: true }),
        ...(sort && { sort }),
      }
      const range = { limit: pageSize, offset: (page - 1) * pageSize }
      const found = await searchTrends(db, actor, site, filter, range)
      const { total, all, soon, growing, oldestAt, measuredAt, oldestThrough, through, places } = found
      return {
        ...{ month: found.month, total, counts: { all, soon, growing } },
        ...{ oldestAt, measuredAt, oldestThrough, through, places, rows: found.rows.map(shown) },
      }
    },
    async trend(actor: Principal, site: WorkspaceId, id: string): Promise<TrendCourse> {
      const { months, years, ...row } = await searchTrend(db, actor, site, id)
      // Those are for programs, the browser draws them from the months.
      void years
      return { ...shown(row), months }
    },
    async checks(actor: Principal, site: WorkspaceId, query: CheckQuery): Promise<CheckPage> {
      const { page, pageSize, file, ...wish } = query
      if (file) await release(db, { actor, owner: { site } }, 'target_check')
      const range = { limit: pageSize, offset: (page - 1) * pageSize }
      const found = await checkedTargets(db, actor, site, wish, range)
      const { total, all, lists, rows, newest } = found
      return { total, all, lists, rows, measuredAt: newest }
    },
    // Only targets with both figures have a place. minAuthority and minTraffic leave the others out.
    async points(actor: Principal, site: WorkspaceId, filter: CheckedFilter): Promise<CheckPoints> {
      const placed = { minAuthority: 0, minTraffic: 0, ...filter }
      const { total, rows } = await checkedTargets(db, actor, site, placed, everything)
      return {
        total,
        points: rows.flatMap(({ target, traffic, authority, spamScore, marked }) =>
          traffic === null || authority === null
            ? []
            : [{ target, traffic, authority, spamScore, marked }],
        ),
      }
    },
    async targets(actor: Principal, site: WorkspaceId, filter: CheckedFilter) {
      const { total, rows } = await checkedTargets(db, actor, site, filter, everything)
      return { total, targets: rows.map(({ target }) => target) }
    },
    async candidates(actor: Principal, site: WorkspaceId, wish: CandidatesInput) {
      const found = await checkCandidates(db, actor, site, wish, everything)
      if (found === 'no_right') throw new Fault('forbidden')
      return { total: found.total, rows: found.rows }
    },
    // From current figures, so it costs nothing.
    async save(actor: Principal, site: WorkspaceId, wish: BulkSave) {
      const { fresh, ...order } = evaluationOrders['domains.check'](wish)
      void fresh
      const { check, missing } = await saveCheck(db, actor, site, order)
      return { number: check.number, missing }
    },
    // The same mark as in the link gaps and the link profile.
    async mark(actor: Principal, site: WorkspaceId, { domains, marked }: CheckMarks) {
      const change = { domains, flag: marked ? ('important' as const) : null }
      const { changed } = await linkInsightService(db).mark(actor, site, change)
      return { changed }
    },
    // One business beside others, chosen by their keys in the address.
    async profiles(actor: Principal, site: WorkspaceId, query: ProfileQuery): Promise<ProfileBoard> {
      const { business, against } = query
      const named = (key: string | null | undefined) => (row: BusinessListing) =>
        !!key && row.business.key === key
      const found = await businessBoard(db, actor, site, {
        ...(business !== undefined && { chosen: named(business) }),
        ...(against && { against: (row) => against.some((key) => named(key)(row)) }),
      })
      const { all, chosen, reviews } = found
      const times = [chosen, ...found.against].flatMap((row) => row?.listing?.at ?? [])
      return {
        businesses: all.map(({ business: { id, ...rest }, own, listing }) => ({
          ...{ ...rest, id: LocalBusinessId.parse(id), own, measuredAt: listing?.at ?? null },
        })),
        chosen: chosen && {
          ...compared(chosen, found.history),
          key: chosen.business.key,
          ours: chosen.own || !all.some((row) => row.own),
          stars: chosen.listing?.votesByStar ?? null,
          topics: (chosen.listing?.facts?.topics ?? []).toSorted((a, b) => b.reviews - a.reviews),
          history: daily(found.history),
          reviews: reviews && {
            ...{ stored: reviews.stored, unanswered: reviews.unanswered },
            ...{ critical: reviews.critical, low: reviews.low },
          },
        },
        comparedAttributes: comparedAttributes(
          [chosen, ...found.against].map((row) => row?.listing?.facts),
        ),
        against: found.against.map((row) => compared(row)),
        steps: found.steps,
        measuredAt: times.length ? Math.max(...times) : null,
      }
    },
    async reviews(actor: Principal, site: WorkspaceId, query: ReviewQuery): Promise<ReviewPage> {
      const { businessId, show, text, page, pageSize, file } = query
      if (file) await release(db, { actor, owner: { site } }, 'business_reviews')
      const filter = {
        ...{ businessId, ...(text !== undefined && { q: text }) },
        ...(show === 'open' && { answered: false }),
        ...(show === 'low' && { maxRating: 2 }),
      }
      const range = { limit: pageSize, offset: (page - 1) * pageSize }
      const { total, rows } = await businessReviews(db, actor, site, filter, range)
      return {
        total,
        rows: rows.map(({ id, at, rating, text, answer, answeredAt }) => ({
          ...{ id, at, rating, text, answer, answeredAt },
        })),
      }
    },
    async remove(actor: Principal, site: WorkspaceId, input: EvaluationTrash) {
      const trash = trashService(db)
      const gone =
        input.kind === 'research.trend'
          ? await trash.put(actor, site, input)
          : await trash.putFound(actor, site, input.kind, async (tx, s) => {
              let key = input.list
              if (checkNumber.test(key)) {
                const { lists } = await targetChecks.lists(tx, s)
                key = resolveCheckList(key, new Set(lists.map(({ name }) => name)))
              }
              const numbers = await targetChecks.ofList(tx, s, key)
              if (!numbers.length) throw new Fault('not_found')
              return numbers.map(String)
            })
      return { ids: gone.map(({ id }) => id) }
    },
    async restore(actor: Principal, site: WorkspaceId, ids: string[]) {
      const trash = trashService(db)
      let restored = 0
      for (let from = 0; from < ids.length; from += 100)
        restored += (await trash.restore(actor, site, { ids: ids.slice(from, from + 100) })).length
      return { restored }
    },
  }
}
export type EvaluationService = ReturnType<typeof evaluationService>
