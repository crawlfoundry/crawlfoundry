import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type AiCheck,
  CheckAdopted,
  type CheckList,
  CheckNamed,
  CheckOffer,
  type CheckPage,
  CheckPageQuery,
  CheckPurchase,
  CheckQuery,
  CheckRequest,
  CheckScope,
  CheckStarted,
  CheckTerms,
  checkModules,
  checkPageSize,
  extensionDeadline,
  oldestCheckDay,
  placeKey,
  roundUp,
  type CheckEntry,
  type CheckKind,
  type CheckModule,
} from '@crawlfoundry/contracts/domain-checks'
import { aiEngines } from '@crawlfoundry/contracts/ai-tools'
import { reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import {
  domainChecks,
  trash,
  visibilityQuestions,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { aiScope, aiSteps, aiUnitUsd } from './ai-check-plan.ts'
import { checkLines, unitUsd, type HeldModules } from './domain-check-plan.ts'
import { Fault } from './fault.ts'
import { moduleCommand } from './modules.ts'
import { organizationReach } from './organizations.ts'
import { limitCode } from './spending.ts'
import { markupPercent, purchaseOffer } from './wallet-purchase.ts'
import type { CheckAccount } from './providers/check-account.ts'

// Checks of any domain without a website (docs/domain-checks.md). They belong to the
// paying organization. Rights and money are decided in SQL, this service only prices.
export type CheckAccounts = (team: string) => CheckAccount | undefined
type Line = { id: string; rows: number; lines: { id: string; quantity: number; unitPrice: string }[] }
type AiRequest = CheckRequest & { check: AiCheck }
const [Current, Offer] = CheckOffer.options

const sizeOf = (account: CheckAccount) => account.config.marketLinks?.rows ?? checkPageSize
const ready = (account: CheckAccount | undefined, kind: CheckKind): account is CheckAccount =>
  !!account && (kind === 'links' ? account.links : account.ai)
const rateOf = (account: CheckAccount) => account.config.dataforseo!.eurPerUsd
// Customer price of one dollar at the supplier, in cents and unrounded.
const factor = (account: CheckAccount) =>
  Number(rateOf(account)) * (100 + markupPercent[account.channel])

function prices(account: CheckAccount, kind: CheckKind): CheckTerms['prices'] {
  const each = factor(account)
  const units =
    kind === 'links'
      ? checkModules.map((module) => [module, unitUsd(module)] as const)
      : ([...aiEngines, 'storedAnswers', 'brandJudgement', 'webMood'] as const).map(
          (id) => [id, aiUnitUsd(id)] as const,
        )
  return Object.fromEntries(
    units.map(([id, { baseUsd, rowUsd }]) => [
      id,
      {
        base: Number(baseUsd) * each,
        row: Number(rowUsd) * each,
        ...(kind === 'links' && sizeOf(account) !== checkPageSize && { pageSize: sizeOf(account) }),
      },
    ]),
  )
}

// What a check already holds, as the plan of the next requests reads it.
function heldOf(entry: CheckEntry): HeldModules {
  return Object.fromEntries(
    Object.entries(entry.modules ?? {}).map(([module, { pages, rows, total, next }]) => [
      module,
      { pages, received: rows, total, ...(next && { token: 'known to the worker' }) },
    ]),
  )
}
const covers = (part: { rows: number; total: number | null } | undefined, rows: number) =>
  !!part && part.rows >= Math.min(rows, part.total ?? rows)

// Null: the person cannot see this check. False: it is not in the right state for that.
function done(number: number, changed: boolean | null) {
  if (changed === null) throw new Fault('not_found')
  if (!changed) throw new Fault('conflict')
  return { number, done: true as const }
}

export function domainCheckService(db: Database, accounts: CheckAccounts) {
  const read = <T>(actor: Principal, team: OrganizationId, load: (tx: Tx) => Promise<T>) =>
    db.read(actor, async (tx) => {
      await organizationReach(tx, actor, team)
      return load(tx)
    })
  const write = <T>(actor: Principal, team: OrganizationId, run: (tx: Tx) => Promise<T>) =>
    db.write(actor, async (tx) => {
      await organizationReach(tx, actor, team)
      return run(tx)
    })
  const one = async (tx: Tx, team: OrganizationId, number: number, site: string | null = null) =>
    (await domainChecks.list(tx, team, 1, { number, site, size: 1 }))?.items[0]
  const running = async (tx: Tx, team: OrganizationId, subject: domainChecks.Subject) => {
    const found = await domainChecks.active(tx, team, subject)
    if (found?.state === 'conflict') throw new Fault('conflict', { reason: 'already_running' })
    return found
  }

  async function links(tx: Tx, team: OrganizationId, request: CheckRequest, account: CheckAccount) {
    const { check, fresh, site, customer } = request
    if (check.kind !== 'links') throw new Fault('invalid_request')
    // The supplier knows link months since 2019. More cannot be asked for.
    const months = reportRowLimit('linkHistory', 1000, new Date().toISOString().slice(0, 10))
    let wanted = check.modules.map((item) =>
      item.module === 'linkHistory' ? { ...item, rows: Math.min(item.rows, months) } : item,
    )
    let number = request.extends
    let candidate: CheckEntry | undefined
    const subject: domainChecks.Subject = {
      kind: 'links',
      domain: check.domain,
      market: 'global',
      scope: { modules: wanted },
      simulated: account.simulated,
      ...(site && { site }),
      ...(customer && { customer }),
    }
    if (!fresh || number !== undefined) {
      const active = await running(tx, team, {
        ...subject,
        ...(number && { extends: number }),
      })
      if (active) return { current: active }
    }
    const stock = await domainChecks.stock(tx, team, subject)
    if (number === undefined && !fresh && stock.current) {
      const { modules } = stock.current
      if (wanted.every(({ module, rows }) => covers(modules[module], rows)))
        return {
          current: {
            number: stock.current.number,
            day: wanted.map(({ module }) => modules[module]!.day).toSorted()[0]!,
          },
        }
      // A smaller current check grows. Only the difference is bought.
      candidate = await one(tx, team, stock.current.number)
      if (candidate && extensionDeadline(candidate.modules) > Date.now()) number = candidate.number
    }
    let held: HeldModules = {}
    const free: { id: string; rows: number; day: string }[] = []
    const reuse: CheckModule[] = []
    if (number !== undefined) {
      candidate ??= await one(tx, team, number)
      const entry = candidate
      if (!entry || entry.kind !== 'links' || entry.domain !== check.domain) throw new Fault('not_found')
      if (extensionDeadline(entry.modules) <= Date.now()) throw new Fault('conflict')
      held = heldOf(entry)
      const rows = new Map<string, number>()
      for (const item of [...entry.wanted, ...wanted])
        rows.set(item.module, Math.max(rows.get(item.module) ?? 1, item.rows ?? 1))
      wanted = CheckScope.parse({
        modules: [...rows].map(([module, amount]) => ({ module, rows: amount })),
      }).modules
      for (const [id, part] of Object.entries(entry.modules ?? {}))
        free.push({ id, rows: part.rows, day: part.day })
    } else if (!fresh)
      for (const { module, rows } of wanted) {
        const found = stock.websites[module]
        // The totals are always bought. They date the check and cost the least.
        if (module === 'linkTotals' || !found || !covers(found, rows)) continue
        reuse.push(module)
        free.push({ id: module, rows: found.rows, day: found.day })
      }
    const scope = { modules: wanted }
    const parts = wanted.flatMap(({ module, rows }): Line[] => {
      if (reuse.includes(module)) return []
      const lines = checkLines({ modules: [{ module, rows }] }, held, sizeOf(account))
      return lines.length ? [{ id: module, rows: lines[1]!.quantity, lines }] : []
    })
    if (!parts.length && candidate && number !== undefined)
      return { current: { number, day: oldestCheckDay(candidate.modules ?? {})! } }
    return { subject: { ...subject, scope }, parts, free, reuse, number }
  }

  async function ai(tx: Tx, team: OrganizationId, request: AiRequest, account: CheckAccount) {
    const { check, place, fresh, site, customer } = request
    if (!place) throw new Fault('invalid_request')
    const steps = aiSteps(check, place, 'price')
    const subject: domainChecks.Subject = {
      kind: check.kind,
      domain: check.domain,
      market: placeKey(place),
      scope: aiScope(check, steps),
      simulated: account.simulated,
      ...(site && { site }),
      ...(customer && { customer }),
    }
    if (!fresh) {
      const active = await running(tx, team, subject)
      if (active) return { current: active }
    }
    const { current } = fresh ? { current: null } : await domainChecks.stock(tx, team, subject)
    // A check with missing answers is no reason to open it instead of asking again.
    if (current?.state === 'complete' && steps.every(({ module }) => current.modules[module])) {
      const days = Object.values(current.modules).map((part) => part.day)
      return { current: { number: current.number, day: days.toSorted()[0]! } }
    }
    const parts = new Map<string, Line>()
    for (const step of steps) {
      const id = step.engine ?? step.module
      const part = parts.get(id) ?? { id, rows: 0, lines: [] }
      const rows = check.kind === 'mentions' ? check.rows : 1
      part.rows += rows
      part.lines.push({
        id: step.module + '.' + String(step.page),
        quantity: 1,
        unitPrice: step.maximumUsd,
      })
      parts.set(id, part)
    }
    return { subject, parts: [...parts.values()], free: [], reuse: [], number: undefined }
  }

  async function terms(
    actor: Principal,
    team: OrganizationId,
    kind: CheckKind,
    site?: WorkspaceId,
  ): Promise<CheckTerms> {
    const account = accounts(team)
    return read(actor, team, async (tx) => {
      const open = ready(account, kind)
      const channel = account?.channel ?? 'selfhost'
      const scope = account?.scope ?? '0'.repeat(64)
      const found = await domainChecks.terms(tx, team, kind, channel, scope, site)
      return CheckTerms.parse({
        organizationId: team,
        blocked: open ? found.blocked : 'offline',
        mayBuy: found.mayBuy,
        payer: channel === 'selfhost' ? 'operator' : 'wallet',
        simulated: account?.simulated ?? false,
        availableCents: found.availableCents,
        prices: open ? prices(account, kind) : {},
      })
    })
  }

  // Freezes one price for five minutes. Nothing is reserved before the confirmation. The units
  // behind it are for programs (purchases/checks.ts), a person sees the parts.
  async function offered(actor: Principal, team: OrganizationId, input: CheckRequest) {
    const request = CheckRequest.parse(input)
    const account = accounts(team)
    if (!ready(account, request.check.kind)) {
      const { mayBuy } = await terms(actor, team, request.check.kind, request.site)
      throw new Fault(mayBuy ? 'not_configured' : 'forbidden')
    }
    return write(actor, team, async (tx) => {
      const plan =
        request.check.kind === 'links'
          ? await links(tx, team, request, account)
          : await ai(tx, team, request as AiRequest, account)
      if (plan.current)
        return { offer: Current.parse({ state: 'current', ...plan.current }), units: null }
      const { subject, parts, free, reuse, number } = plan
      // Everything asked for is already there or the supplier has nothing more.
      if (!parts.length) throw new Fault('conflict')
      const offer = purchaseOffer({
        channel: account.channel,
        payer: account.channel === 'selfhost' ? 'operator' : 'wallet',
        priceVersion: account.config.priceVersion,
        eurPerUsd: rateOf(account),
        lines: parts.flatMap((part) => part.lines),
        funds: null,
        blocked: null,
        validUntil: account.config.validUntil,
      })
      const selected = {
        ...subject,
        ...(request.fresh && !number && { fresh: true }),
      }
      const quote = await domainChecks.quote(tx, team, selected, {
        payer: offer.payer === 'wallet' ? 'wallet' : 'operator',
        channel: account.channel,
        scope: account.scope,
        priceVersion: offer.priceVersion,
        eurPerUsd: offer.eurPerUsd,
        externalUsd: offer.externalUsd,
        maximumCents: offer.maximumCents,
        ...(offer.payer !== 'wallet' &&
          !account.simulated && { dailyCents: account.config.dailyBudgetCents }),
        expiresAt: offer.expiresAt,
        ...(number !== undefined && { extends: number }),
        reuse,
      })
      const cents = (part: Line) =>
        roundUp(
          part.lines.reduce((sum, item) => sum + Number(item.unitPrice) * item.quantity, 0) *
            factor(account),
        )
      const shown = Offer.parse({
        state: 'offer',
        quote,
        cents: offer.payer === 'wallet' ? offer.maximumCents : offer.externalMaximumCents,
        payer: offer.payer,
        lines: parts.map((part) => ({ id: part.id, rows: part.rows, cents: cents(part) })),
        free,
        extends: number ?? null,
      })
      const { externalUsd, eurPerUsd } = offer
      return { offer: shown, units: { externalUsd, eurPerUsd, parts } }
    })
  }

  return {
    terms,
    offered,
    quote: async (...asked: Parameters<typeof offered>): Promise<CheckOffer> =>
      (await offered(...asked)).offer,

    async buy(actor: Principal, team: OrganizationId, input: CheckPurchase): Promise<CheckStarted> {
      const { id, maximumCents, priceVersion } = CheckPurchase.parse(input)
      const scope = accounts(team)?.scope ?? null
      return write(actor, team, async (tx) => {
        const answer = await domainChecks.accept(tx, team, id, maximumCents, priceVersion, scope)
        if (answer.state === 'ok') return CheckStarted.parse({ number: answer.number })
        if (answer.state === 'conflict')
          throw new Fault('conflict', answer.reason ? { reason: answer.reason } : {})
        if (answer.state === 'blocked') throw new Fault('not_configured')
        throw new Fault(await limitCode(tx, maximumCents))
      })
    },

    async list(actor: Principal, team: OrganizationId, input: CheckQuery): Promise<CheckList> {
      const { kind, page, site } = CheckQuery.parse(input)
      const found = await read(actor, team, (tx) => domainChecks.list(tx, team, page, { kind, site }))
      if (!found) throw new Fault('forbidden')
      return found
    },
    async entry(actor: Principal, team: OrganizationId, input: CheckNamed): Promise<CheckEntry> {
      const { number, site } = CheckNamed.parse(input)
      const found = await read(actor, team, (tx) => one(tx, team, number, site))
      if (!found) throw new Fault('not_found')
      return found
    },
    async page(actor: Principal, team: OrganizationId, input: CheckPageQuery): Promise<CheckPage> {
      const { number, module, page } = CheckPageQuery.parse(input)
      return read(actor, team, async (tx) => {
        const found = await domainChecks.readPage(tx, team, number, module, page)
        if (found) return found
        // A program sees that the check exists, not what was bought for the app.
        const { modules } = (await one(tx, team, number)) ?? {}
        const held = actor.kind !== 'session' && page <= (modules?.[module]?.pages ?? 0)
        throw new Fault(held ? 'not_shared' : 'not_found')
      })
    },
    // A request that already left is still stored and paid.
    async stop(actor: Principal, team: OrganizationId, number: number) {
      return done(number, await write(actor, team, (tx) => domainChecks.stop(tx, team, number)))
    },
    // A check goes into the trash with everything it found.
    async remove(actor: Principal, team: OrganizationId, number: number) {
      const removed = await write(actor, team, async (tx) => {
        // A check of one website is only found there.
        const home = await visibilityQuestions.checkHome(tx, team, number)
        const kind = (await one(tx, team, number, home))?.kind
        if (!kind) return null
        const area = kind === 'links' ? 'backlinks.check' : 'ai_visibility.check'
        const gone = await trash.put(tx, { org: team }, area, String(number))
        if ('error' in gone) throw new Fault(gone.error)
        return true
      })
      return done(number, removed)
    },
    // Copies the paid lists to a website of the same organization, for its own links or
    // those of a competitor. Nothing is bought again.
    adopt(actor: Principal, site: WorkspaceId, number: number): Promise<CheckAdopted> {
      return moduleCommand('backlinks', db, actor, site, async (tx, s) => {
        const taken = await domainChecks.adopt(tx, s.org, number, s.site)
        if (taken === null) throw new Fault('not_found')
        if (!taken) throw new Fault('conflict')
        return CheckAdopted.parse({ workspaceId: s.site, ...taken })
      })
    },
  }
}
