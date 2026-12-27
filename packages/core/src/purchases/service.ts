import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ApprovalPrice,
  ApprovePurchase,
  PurchaseApproval,
  PurchaseApprovals,
} from '@crawlfoundry/contracts/agent/budgets'
import {
  BacklinkConsent,
  BacklinkOffer,
  type BacklinkPackageQuery,
} from '@crawlfoundry/contracts/agent/market-data'
import { ConfirmMarket } from '@crawlfoundry/contracts/market-orders'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  ApprovalText,
  lineNotes,
  Purchase,
  PurchasePreview,
  type ApprovalReason,
  type BudgetLeft,
  type PreviewState,
} from '@crawlfoundry/contracts/agent/purchases'
import type { ConflictReason } from '@crawlfoundry/contracts/errors'
import { agentPurchases as records, type Database, type Principal } from '@crawlfoundry/database'
import { requireBuyer, resolveScope, workspaceCommand, workspaceQuery } from '../access.ts'
import { appUrl, organizationPath, sitePaths, workspacePath } from '../addresses.ts'
import { eurOfUsd } from '../amount.ts'
import { backlinkService } from '../backlinks.ts'
import { digest } from '../digest.ts'
import { Fault } from '../fault.ts'
import { secondUnconfirmed, withCause } from './consent.ts'
import { joined, tried } from './joined.ts'
import { purchaseSources } from './sources.ts'
import {
  shortPrice,
  type Offered,
  type PurchaseCall,
  type PurchaseDeps,
  type PurchaseSource,
} from './source.ts'

const refusals = {
  not_found: 'not_found',
  expired: 'detail_expired',
  conflict: 'conflict',
  limit_reached: 'limit_reached',
  not_shared: 'not_shared',
} as const
function given<T extends object>(result: T | records.Refused, conflict?: ConflictReason): T {
  if (!('error' in result)) return result
  if (result.supplier === 'seranking') throw secondUnconfirmed()
  // The price is a few minutes old, or access changed since. A new preview helps.
  const reason = result.error === 'expired' ? 'preview_expired' : conflict
  throw new Fault(refusals[result.error], { ...(reason && { reason }) })
}
// The source looks at the price once more. Nothing of the purchase stays when it refuses.
const outdated = (error: unknown) =>
  error instanceof Fault && error.code === 'conflict' && !error.details.reason
    ? new Fault('conflict', { reason: 'preview_outdated' })
    : error
const left = (budget: records.StoredLeft | null): BudgetLeft | null =>
  budget && {
    ...budget,
    periodEndsAt: instant(budget.periodEndsAt),
    endsAt: instant(budget.endsAt),
  }
export const ownBudget = async (db: Database, actor: Principal) =>
  left(await db.read(actor, (tx) => records.ownBudget(tx)))
type Shown = Omit<
  z.input<typeof PurchasePreview>,
  'previewId' | 'state' | 'reason' | 'budget' | 'expiresAt' | 'link' | 'missingCents' | 'fitted'
>
// Money that is only spent when a second look is needed or an answer turns out longer.
const reserves = new Set(['second_measurement', 'longer_answers'])
const heldBack = (items: Offered<unknown>['items']) =>
  items.reduce((sum, { item, cents }) => sum + (reserves.has(item) ? cents : 0), 0)
function shown(source: PurchaseSource, offer: Offered<unknown>): Shown {
  const { times, count } = offer.reused
  return {
    kind: source.kind,
    payer: offer.payer,
    currency: 'EUR',
    items: offer.items,
    reused: {
      count,
      oldestAt: times.length ? instant(Math.min(...times)) : null,
      newestAt: times.length ? instant(Math.max(...times)) : null,
    },
    running: offer.running.slice(0, 50),
    maximumCents: offer.maximumCents,
    expectedCents: offer.expectedCents ?? Math.max(0, offer.maximumCents - heldBack(offer.items)),
    supplierUsd: offer.supplierUsd,
    ...(offer.analysis && { analysis: offer.analysis }),
    ...(offer.newKeywords && { newKeywords: offer.newKeywords }),
    ...(offer.unsuited && { unsuited: offer.unsuited }),
    // An own account has a daily limit, but no balance to show.
    availableCents: offer.payer === 'supplier' ? null : offer.availableCents,
    schedule: offer.plan
      ? {
          perRunCents: offer.plan.perRunCents,
          perMonthCents: offer.plan.perMonthCents,
          totalCents: offer.plan.totalCents,
          endsAt: instant(offer.plan.endsAt),
        }
      : null,
  }
}
function stateOf(offer: Offered<unknown>, reason: ApprovalReason | null): PreviewState {
  if (offer.order === null) return 'nothing_to_buy'
  if (offer.blocked) return offer.blocked === 'balance' ? 'insufficient_funds' : 'limit_reached'
  return reason ? 'needs_approval' : 'ready'
}
// Asks for fresh data although current data is there or on its way.
const Fresh = z.looseObject({ fresh: z.literal(true) })
async function wasteful(source: PurchaseSource, call: PurchaseCall, input: unknown) {
  const wanted = Fresh.safeParse(input)
  if (!wanted.success) return false
  const { reused, running } = await source.offer(call, { ...wanted.data, fresh: false })
  return reused.count > 0 || running.length > 0
}

export type PurchaseService = ReturnType<typeof purchaseService>
// Purchases of programs. An area prices its data in a source. Everything a budget, an
// approval or a repetition decides happens here and once more in SQL (agent_offers.sql).
export function purchaseService(db: Database, deps: PurchaseDeps, origin: string) {
  const sources = purchaseSources(deps)
  function sourceOf(kind: string) {
    const source = sources.get(kind)
    if (!source) throw new Error('A purchase without a source')
    return source
  }
  // On Connect the connected organization pays in euros, whatever the rates say.
  async function offered(source: PurchaseSource, call: PurchaseCall, input: unknown) {
    const offer = await source.offer(call, input)
    // What the supplier charges is only for an operator who pays it with their own account.
    if (offer.payer !== 'supplier') return { ...offer, supplierUsd: null }
    if (offer.certain) return offer
    if (!(await db.read(call.actor, records.throughConnect))) return offer
    const { eurPerUsd: rate } = offer
    if (offer.supplierUsd !== null && !rate) throw new Error('A price in US dollars without its rate')
    const euros = (usd: string) => (rate ? shortPrice(eurOfUsd(usd, rate)) : usd)
    const items = offer.items.map((line) => ({
      ...line,
      unitPrice: euros(line.unitPrice),
      fee: line.fee && euros(line.fee),
    }))
    return { ...offer, items, payer: 'connect' as const, supplierUsd: null }
  }
  // What the source offers now, and the same for the database.
  async function priced(source: PurchaseSource, call: PurchaseCall, raw: unknown) {
    const input = source.input.parse(raw)
    const offer = await offered(source, call, input)
    const buys = offer.order !== null && offer.blocked === null
    const stored: records.Offer = {
      kind: source.kind,
      fingerprint: digest(JSON.stringify([source.kind, call.site, input])),
      input,
      order: buys ? offer.order : null,
      quotes: offer.quotes,
      needs: offer.needs,
      shown: shown(source, offer),
      payer: offer.payer,
      maximumCents: offer.maximumCents,
      supplierUsd: offer.supplierUsd,
      fresh: buys && (await wasteful(source, call, input)),
      plan: offer.plan ?? null,
      expiresAt: offer.expiresAt,
    }
    return { offer, stored }
  }
  async function preview(
    call: Omit<PurchaseCall, 'db'>,
    offer: Offered<unknown>,
    source: PurchaseSource,
    saved: {
      id?: string | null
      reason?: ApprovalReason | null
      expiresAt?: number | undefined
      budget: records.StoredLeft | null
    },
  ): Promise<PurchasePreview> {
    const reason = saved.reason ?? null
    const state = stateOf(offer, reason)
    // A schedule starts with the money of its next run. What is missing for all of them shows as well.
    const lacks = offer.maximumCents - (offer.availableCents ?? offer.maximumCents)
    const missing = state === 'insufficient_funds' || (offer.plan && lacks > 0) ? lacks : null
    const notes: Partial<Record<string, string>> = lineNotes
    return PurchasePreview.parse({
      ...shown(source, offer),
      items: offer.items.map((line) => ({
        ...line,
        note: notes[line.item] ?? (line.fee === null ? undefined : lineNotes.fee),
      })),
      previewId: saved.id ?? null,
      state,
      reason,
      missingCents: missing,
      budget: left(saved.budget),
      expiresAt: saved.expiresAt ? instant(saved.expiresAt) : null,
      link:
        state === 'insufficient_funds'
          ? appUrl(origin, await organizationPath(db, call.actor, call.site, '/funds'))
          : offer.analysis && ['no_audit', 'no_pages'].includes(offer.analysis.status)
            ? appUrl(origin, await workspacePath(db, call.actor, call.site, sitePaths.audit))
            : null,
    })
  }
  async function result(actor: Principal, view: records.StoredPurchase): Promise<Purchase> {
    const { id, workspaceId, kind, state, reason, runs, maximumCents, chargedCents, payer } = view
    const { number, openUntil, scheduleId } = view
    const url = async (n: number) =>
      appUrl(origin, await workspacePath(db, actor, workspaceId, sitePaths.approval(n)))
    return Purchase.parse({
      previewId: id,
      kind,
      state,
      afterSeconds: null,
      reason,
      runs,
      scheduleId,
      maximumCents,
      chargedCents,
      payer,
      budget: left(view.budget),
      approval:
        number && openUntil ? { number, url: await url(number), expiresAt: instant(openUntil) } : null,
    })
  }
  // The area decides which right of the connection a preview needs, so it comes first.
  async function open(
    { actor, site }: { actor: Principal; site: WorkspaceId },
    id: string,
    enter: (area: records.StoredPlace['area']) => Principal,
  ) {
    const place = await db.read(actor, (tx) => records.place(tx, z.uuid().parse(id)))
    if (!place || place.workspaceId !== site) throw new Fault('not_found')
    return { actor: enter(place.area), place }
  }
  type Entered = Parameters<typeof open>
  // The same wish at this moment. Null: it can no longer be priced, for example without its keywords.
  async function today(call: PurchaseCall, { kind, input }: records.StoredPlace) {
    const source = sourceOf(kind)
    try {
      return await tried(call, (inside) => offered(source, inside, source.input.parse(input)))
    } catch (error) {
      if (error instanceof Fault) return null
      throw error
    }
  }

  return {
    backlinkPackages(actor: Principal, site: WorkspaceId, domain: string) {
      return backlinkService(db, deps.marketSupplier).packageStates(actor, site, { domain })
    },
    async previewBacklinks(actor: Principal, site: WorkspaceId, input: BacklinkPackageQuery) {
      if (actor.kind !== 'session') throw new Fault('forbidden')
      requireBuyer(actor)
      const wish = await backlinkService(db).packages(actor, site, input)
      const source = sourceOf('backlinks.data')
      const offer = await offered(source, { db, actor, site }, wish)
      const state = stateOf(offer, null)
      const orders = state === 'ready' ? z.array(ConfirmMarket).parse(offer.order) : []
      return BacklinkOffer.strip().parse({
        ...shown(source, offer),
        budgetCents: offer.budgetCents ?? null,
        state,
        expiresAt: offer.expiresAt || null,
        orders: orders.map(({ id, priceVersion, maximumCents, externalUsd }) => ({
          id,
          priceVersion,
          maximumCents,
          ...(offer.payer === 'supplier' && externalUsd && { externalUsd }),
        })),
      })
    },
    async buyBacklinks(
      actor: Principal,
      site: WorkspaceId,
      input: z.input<typeof BacklinkConsent>,
      quietCents?: number,
    ) {
      if (actor.kind !== 'session') throw new Fault('forbidden')
      requireBuyer(actor)
      const { orders, maximumCents } = BacklinkConsent.parse(input)
      const first = orders[0]
      if (!first) throw new Fault('invalid_request')
      // Every order is checked alone later. What the person allowed is meant for all of them.
      if (quietCents !== undefined && quietCents < maximumCents) throw new Fault('conflict')
      await db.write(actor, (tx, queue) =>
        sourceOf('backlinks.data').accept(
          { db: joined(db, tx, queue), actor, site, quietCents },
          orders.map((order) => ({ ...order, confirmed: true })),
          first.id,
        ),
      )
      return { orders: orders.map(({ id }) => id), maximumCents }
    },
    // For the capability …preview of an area.
    async preview(call: Omit<PurchaseCall, 'db'>, kind: string, input: unknown) {
      const { actor, site } = call
      requireBuyer(actor)
      const source = sourceOf(kind)
      const inside = { db, actor, site }
      const wanted = (await source.prepare?.(inside, input)) ?? input
      const { offer, stored } = await priced(source, inside, wanted)
      const saved = given(
        await workspaceCommand(db, actor, site, (tx) => records.save(tx, site, stored)),
      )
      return preview(call, offer, source, saved)
    },
    // The largest of these choices within the limit, the dearest one first. at names it. Null: not
    // even the last one fits, so its price is shown and nothing can be confirmed.
    async previewWithin(
      call: Omit<PurchaseCall, 'db'>,
      kind: string,
      choices: readonly (() => unknown)[],
      maxCents: number,
    ) {
      const { actor, site } = call
      requireBuyer(actor)
      const source = sourceOf(kind)
      const inside = { db, actor, site }
      const fits = async (at: number) => {
        const input = source.input.parse(await choices[at]?.())
        return (await tried(inside, (call) => source.offer(call, input))).maximumCents <= maxCents
      }
      const last = choices.length - 1
      let at: number | null = (await fits(0)) ? 0 : last > 0 && (await fits(last)) ? last : null
      if (at)
        for (let dear = 0; at - dear > 1;) {
          const middle = Math.floor((dear + at) / 2)
          if (await fits(middle)) at = middle
          else dear = middle
        }
      const found = await priced(source, inside, await choices[at ?? last]?.())
      // Prices may change between two looks. Then nothing fits as well.
      if (found.offer.maximumCents > maxCents) at = null
      const stored = at === null ? { ...found.stored, order: null } : found.stored
      const offer = at === null ? { ...found.offer, blocked: 'limit' as const } : found.offer
      const saved = given(
        await workspaceCommand(db, actor, site, (tx) => records.save(tx, site, stored)),
      )
      return { at, preview: await preview(call, offer, source, saved) }
    },
    // The one way to buy for a program. Inside its budget it orders, outside it asks a person.
    async confirm(...[call, id, enter]: Entered): Promise<Purchase> {
      const { actor, place } = await open(call, id, enter)
      const { site } = call
      const buying = db.write(actor, async (tx, queue) => {
        await resolveScope(tx, site, 'start')
        const taken = given(await records.take(tx, site, id), 'already_bought')
        if (!('take' in taken)) return taken
        const source = sourceOf(taken.kind)
        const inside = { db: joined(db, tx, queue), actor, site }
        await source.accept(inside, taken.take, id).catch((error: unknown) => {
          throw outdated(error)
        })
        await resolveScope(tx, site, 'start')
        return records.done(tx, site)
      })
      const view = await buying.catch(async (error: unknown) => {
        if (!(error instanceof Fault) || error.code !== 'limit_reached') throw error
        const offer = await today({ db, actor, site }, place)
        // Somebody spent the balance since the preview. No limit is in the way.
        throw offer?.blocked === 'balance'
          ? new Fault('limit_reached', { reason: 'insufficient_funds' })
          : error
      })
      // A person cannot allow any more what was bought since the question.
      if (view.state === 'waiting_approval') {
        const offer = await today({ db, actor, site }, place)
        const known = offer && (offer.reused.count > 0 || offer.running.length > 0)
        if (known && offer.order === null && !offer.plan && !offer.blocked)
          throw new Fault('conflict', { reason: 'already_bought' })
      }
      return result(actor, view)
    },
    async ask(...[call, id, enter, words]: [...Entered, string]): Promise<Purchase> {
      const { actor } = await open(call, id, enter)
      const text = ApprovalText.parse(words)
      const view = given(
        await workspaceCommand(db, actor, call.site, (tx) => records.ask(tx, call.site, id, text)),
      )
      return result(actor, view)
    },
    async withdraw(...[call, id, enter]: Entered): Promise<Purchase> {
      const { actor } = await open(call, id, enter)
      const view = given(
        await workspaceCommand(db, actor, call.site, (tx) => records.withdraw(tx, call.site, id)),
      )
      return result(actor, view)
    },

    // The questions of programs, for people in the app.
    async approvals(actor: Principal, site: WorkspaceId) {
      const found = await read(actor, site, null)
      return PurchaseApprovals.parse({ items: found.map(approval) })
    },
    async approval(actor: Principal, site: WorkspaceId, number: number) {
      return approval(await single(actor, site, number))
    },
    // A question is a few hours old. The person decides on the price of now.
    async price(actor: Principal, site: WorkspaceId, number: number): Promise<ApprovalPrice> {
      const { kind, input, state } = await single(actor, site, number)
      if (state !== 'waiting_approval') throw new Fault('conflict')
      const source = sourceOf(kind)
      const { offer, stored } = await priced(source, { db, actor, site }, input)
      const saved = await explained(actor, async () =>
        given(await workspaceCommand(db, actor, site, (tx) => records.price(tx, site, number, stored))),
      )
      return ApprovalPrice.parse({
        offerId: saved.id,
        preview: await preview({ actor, site }, offer, source, {
          budget: null,
          expiresAt: saved.expiresAt,
        }),
      })
    },
    async approve(
      actor: Principal,
      site: WorkspaceId,
      number: number,
      raw: z.input<typeof ApprovePurchase>,
    ) {
      const consent = ApprovePurchase.parse(raw)
      await explained(actor, () =>
        db.write(actor, async (tx, queue) => {
          await resolveScope(tx, site, 'start')
          const taken = given(await records.takeApproval(tx, site, number, consent))
          if ('done' in taken) return
          const source = sourceOf(taken.kind)
          await source.accept({ db: joined(db, tx, queue), actor, site }, taken.take, taken.id)
          await resolveScope(tx, site, 'start')
          await records.done(tx, site)
        }),
      )
      return approval(await single(actor, site, number))
    },
    async decline(actor: Principal, site: WorkspaceId, number: number) {
      const outcome = await workspaceCommand(db, actor, site, (tx) => records.decline(tx, site, number))
      if (outcome !== 'ok') throw new Fault(outcome)
      return approval(await single(actor, site, number))
    },
  }
  // A person decides here, so a refusal also names what a person can do about it.
  async function explained<T>(actor: Principal, run: () => Promise<T>) {
    try {
      return await run()
    } catch (error) {
      throw await withCause(db, actor, error)
    }
  }
  function read(actor: Principal, site: WorkspaceId, number: number | null) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return workspaceQuery(db, actor, site, z.array(z.custom<records.StoredApproval>()), (tx) =>
      records.approvals(tx, site, number),
    )
  }
  async function single(actor: Principal, site: WorkspaceId, number: number) {
    const [found] = await read(actor, site, z.int().positive().parse(number))
    if (!found) throw new Fault('not_found')
    return found
  }
  function approval(stored: records.StoredApproval): PurchaseApproval {
    const { number, workspaceId, connection, kind, state, reason, note, requestedAt } = stored
    return PurchaseApproval.parse({
      number,
      workspaceId,
      connection,
      kind,
      state,
      reason,
      text: note,
      requestedAt,
      expiresAt: stored.openUntil,
      shown: {
        // Rows from before this figure existed name only the most it costs.
        expectedCents: (stored.shown as Shown).maximumCents,
        ...(stored.shown as Omit<Shown, 'expectedCents'> & Partial<Shown>),
        previewId: stored.id,
        state: 'needs_approval',
        reason,
        missingCents: null,
        budget: left(stored.budget),
        expiresAt: instant(stored.expiresAt),
        link: null,
      },
      decides: stored.decides,
      person: stored.person,
      runs: stored.runs,
    })
  }
}
