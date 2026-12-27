import { randomUUID } from 'node:crypto'
import { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { AiCheck, CheckScope, placeOf } from '@crawlfoundry/contracts/domain-checks'
import { AiBody, checkResult } from '@crawlfoundry/contracts/domain-check-result'
import { firstMention } from '@crawlfoundry/contracts/ai-tools-report'
import type { LinkReport } from '@crawlfoundry/contracts/link-report'
import { domainChecks, type Database } from '@crawlfoundry/database'
import { aiSteps, askedOf, type AiStep } from './ai-check-plan.ts'
import { decimal, units } from './amount.ts'
import { nextRequest, type CheckRequest, type HeldModules } from './domain-check-plan.ts'
import { logError, logEvent, withLogContext } from './log.ts'
import { terms } from './market-plan.ts'
import { noticeOperator } from './operator-notice.ts'
import { askAi, findAiReceipt } from './providers/ai-check-account.ts'
import type { CheckAccount } from './providers/check-account.ts'
import {
  judgementRequest,
  readJudgement,
  readLiveAnswer,
  readStoredAnswers,
  readWebMood,
  type AiToolRequest,
} from './providers/dataforseo-ai-tools.ts'
import { accountFunds, dataAccount } from './providers/dataforseo-client.ts'
import { findReceipts } from './providers/dataforseo-lookup.ts'
import { nativeMarket } from './providers/dataforseo-market.ts'
import { products } from './providers/dataforseo-products.ts'
import { purchasing, untilStop, type Purchase } from './purchase-stop.ts'

// Fulfils bought checks (docs/domain-checks.md). Everything needed to go on lies in the
// database, so a restart continues behind the last stored page. A request is recorded
// before it leaves and never repeated, unless the supplier stated that it cost nothing.
// A stopping service stores the answers under way (purchase-stop.ts) and sends nothing new.
type Order = NonNullable<Awaited<ReturnType<typeof domainChecks.readOrder>>>
type Call = Order['calls'][number]
type Outcome = Parameters<typeof domainChecks.settle>[2]
type Gate = Awaited<ReturnType<typeof domainChecks.send>>
// more: goes on at once in the next turn. rest: something has to happen elsewhere first.
type Turn = 'more' | 'done' | { rest: number }

const dayMs = 86400000
// Longer than any request can take, so an answer under way is never taken for a lost one.
const answerMs = 90_000
const turnRequests = 5
const parallelOrders = 4
const parallelAnswers = 4

// A step that will bring nothing more: lost, refused at a cost, or refused three times.
function finished(calls: Call[]) {
  const [last] = calls.filter((call) => call.state !== 'refused' || units(call.usd) !== 0n)
  if (last) return last.state === 'stored' ? 'stored' : last.state === 'sent' ? 'open' : 'lost'
  return calls.length >= 3 ? 'lost' : null
}

export function checkRunner(db: Database, source: () => CheckAccount | undefined, stop: AbortSignal) {
  const resting = new Map<string, number>()
  // Why a part is missing. Only the wording of the result depends on it.
  const reasons = new Map<string, string>()
  const blame = (id: string, reason: string) => {
    if (!reasons.has(id)) reasons.set(id, reason)
  }

  async function settle(order: Order, outcome: Outcome, reason: string | null): Promise<Turn> {
    const charged = await db.process((tx) => domainChecks.settle(tx, order.id, outcome, reason))
    // An answer is still open. It counts for at most a day.
    if (charged === null) return { rest: answerMs }
    reasons.delete(order.id)
    if (reason) logEvent('warn', 'check.incomplete', { code: reason })
    const known = MarketFailure.safeParse(reason)
    if (known.success)
      await noticeOperator(db, order.id, known.data, domainChecks.notice).catch((error: unknown) =>
        logError('operator.notice_failed', error, { code: known.data }),
      )
    return 'done'
  }
  // Every part was tried. What arrived is a result, even when something is missing.
  const conclude = (order: Order, whole: boolean, reason?: string) =>
    whole
      ? settle(order, 'complete', null)
      : settle(order, 'failed', reason ?? reasons.get(order.id) ?? 'rejected')

  // Records a request right before it leaves. The rules of the purchase can still refuse.
  function gate(order: Order, purchase: Purchase, module: string, step: number, usd: string) {
    const id = randomUUID()
    const state: { answer?: Gate } = {}
    let left = false
    const authorize = async () => {
      // Once recorded it leaves even if the service stops now. It would stay unclear otherwise.
      if (!state.answer) {
        if (stop.aborted || !purchase.leave()) return false
        left = true
        state.answer = await db.process((tx) => domainChecks.send(tx, order.id, module, step, usd, id))
      }
      return state.answer.state === 'send'
    }
    // Null when the service stopped before the request left.
    const answered = <T>(work: Promise<T>) => untilStop(work, purchase.stop, null, () => left)
    return { id, state, authorize, answered }
  }
  function refused(order: Order, answer: Exclude<Gate['state'], 'send'>): Promise<Turn> | Turn {
    if (answer === 'closed') return 'done'
    if (answer === 'wait' || answer === 'sent') return { rest: 5000 }
    if (answer === 'cancelled') return stopped(order)
    const reason = { expired: 'late', access: 'revoked', ceiling: 'ceiling', blocked: 'blocked' }[answer]
    return settle(order, 'failed', reason)
  }
  const stopped = (order: Order) =>
    settle(order, order.pages.length ? 'partial' : 'cancelled', 'stopped')
  const receive = (id: string, usd: string, task: string | null, page: domainChecks.StoredPage | null) =>
    db.process((tx) => domainChecks.receive(tx, id, usd, task, page))

  // ---- Links ----
  const held = (order: Order): HeldModules => {
    const modules: HeldModules = {}
    for (const page of order.pages) {
      const before = modules[page.module as keyof HeldModules]
      modules[page.module as keyof HeldModules] = {
        pages: page.page,
        received: (before?.received ?? 0) + page.rows,
        total: page.total,
        ...(page.cursor && { token: page.cursor }),
      }
    }
    return modules
  }
  function linkPlan(order: Order, request: CheckRequest, account: CheckAccount) {
    const day = new Date().toISOString().slice(0, 10)
    const { module, rows, position } = request
    const plain = module === 'links' || module === 'lostLinks'
    const strength =
      module === 'links' &&
      (request.page === 1 ||
        order.pages.some((part) => part.module === module && part.page === 1 && part.strength))
    return terms(
      {
        selection: {
          kind: 'marketLinks',
          domain: String(order.input.domain),
          // Links are counted worldwide. The market only completes the shape.
          market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
          page: 1,
          from: day,
          to: day,
        },
        refresh: true,
        rows,
        ...(strength && { order: 'strength' as const }),
        ...(!plain && { report: { type: module } }),
        ...(position && { position }),
        ...(module === 'lostLinks' && { lost: true as const }),
      },
      account.config,
      day,
    )
  }
  async function links(order: Order, account: CheckAccount): Promise<Turn> {
    const { modules } = CheckScope.parse({
      modules: (order.input.scope as { modules: unknown }).modules,
    })
    const pages = held(order)
    const state = (module: string) => {
      const calls = order.calls.filter((call) => call.module === module)
      const at = (pages[module as keyof HeldModules]?.pages ?? 0) + 1
      return finished(calls.filter((call) => call.step >= at))
    }
    const open = modules.filter(({ module }) => state(module) === null)
    const spent = order.calls.reduce((sum, call) => sum + units(call.usd), 0n)
    const money = { committedUsd: decimal(spent), maximumUsd: order.externalUsd }
    const next = nextRequest({ modules: open }, pages, money, account.config.marketLinks?.rows)
    if (!next || 'stop' in next) {
      if (modules.some(({ module }) => state(module) === 'open')) return { rest: answerMs }
      if (next) return conclude(order, false, next.stop)
      return conclude(order, open.length === modules.length)
    }
    const before = pages[next.request.module]?.received ?? 0
    return purchasing(db, (purchase) => fetchLinks(order, account, next.request, before, purchase))
  }
  async function fetchLinks(
    order: Order,
    account: CheckAccount,
    request: CheckRequest,
    before: number,
    purchase: Purchase,
  ): Promise<Turn> {
    const { module, page, maximumUsd } = request
    const { id, state: asked, authorize, answered } = gate(order, purchase, module, page, maximumUsd)
    const plan = linkPlan(order, request, account)
    const result = await answered(
      nativeMarket(account.config, id, plan, null, false, authorize, account.send),
    )
    if (!result) return { rest: 0 }
    if (!asked.answer) {
      // Nothing left. A supplier that is only busy gets another try until the day is over.
      if (result.state !== 'failed' || result.reason === 'busy') return { rest: 60_000 }
      return conclude(order, false, result.reason)
    }
    if (asked.answer.state !== 'send') return refused(order, asked.answer.state)
    if (result.state === 'pending') return { rest: answerMs }
    if (result.state === 'unbilled' || !('externalUsd' in result)) {
      blame(order.id, 'rejected')
      await receive(id, '0', null, null)
      return { rest: 10_000 }
    }
    if (result.state === 'failed') {
      blame(order.id, result.reason)
      await receive(id, result.externalUsd, result.taskId, null)
      return 'more'
    }
    const { body, list } = result
    const rows = 'report' in body ? body.report.rows.length : 'links' in body ? body.links.length : 0
    const received = list?.received ?? rows
    const sum = before + received
    // A short page ends the list, whatever total the supplier names for it.
    const ended = received < request.rows
    const single = module === 'linkTotals' || module === 'linkHistory'
    const totals =
      'report' in body && body.report.type === 'linkTotals' ? body.report.rows[0] : undefined
    await receive(id, result.externalUsd, result.taskId, {
      body: { ...body, delivery: 'purchase' },
      rows: received,
      total: single || ended ? sum : (list?.total ?? sum),
      ...(list?.token && !ended && { cursor: list.token }),
      ...(module === 'links' && page === 1 && { figures: { order: plan.order } }),
      ...(totals && {
        figures: { rank: totals.rank ?? null, links: totals.links, domains: totals.domains ?? null },
      }),
    })
    return 'more'
  }

  // ---- AI tools ----
  const checkOf = ({ kind, input }: Order) =>
    AiCheck.parse({ kind, domain: input.domain ?? null, ...askedOf(input.scope) })
  function read(check: AiCheck, step: AiStep, value: unknown): domainChecks.StoredPage | null {
    const about = { domain: check.domain, date: new Date().toISOString().slice(0, 10) }
    const single = (body: AiBody, figures?: Record<string, unknown>) => ({
      body: AiBody.parse(body),
      rows: 1,
      total: 1,
      ...(figures && { figures }),
    })
    if (step.module === 'storedAnswers') {
      const { report, unreadable } = readStoredAnswers(value, check.domain)
      if (!report.rows.length && (unreadable || report.total)) return null
      const cited = report.rows.filter((row) =>
        row.sources.some((item) => check.domain && belongsTo(item.domain, check.domain)),
      ).length
      return {
        body: AiBody.parse({ ...about, kind: 'storedAnswers', stored: report }),
        rows: report.rows.length,
        total: report.total,
        figures: { answers: report.rows.length, cited },
      }
    }
    if (step.module === 'webMood') return single({ ...about, kind: 'webMood', mood: readWebMood(value) })
    if (!step.engine) return null
    const answer = readLiveAnswer(step.engine, value)
    if (check.kind !== 'prompt') return single({ ...about, kind: 'liveAnswer', answer })
    const named = !!check.brand && !!answer.answer && firstMention(answer.answer, check.brand) >= 0
    const cited = answer.sources.some((item) => check.domain && belongsTo(item.domain, check.domain))
    return single(
      { ...about, kind: 'liveAnswer', answer },
      {
        engine: step.engine,
        answered: !!answer.answer,
        ...((check.brand || check.domain) && { named: named || cited }),
      },
    )
  }
  type Parse = (value: unknown) => domainChecks.StoredPage | null
  const ask = (
    order: Order,
    account: CheckAccount,
    step: AiStep,
    request: AiToolRequest,
    parse: Parse,
  ) => purchasing(db, (purchase) => fetchAnswer(order, account, step, request, parse, purchase))
  async function fetchAnswer(
    order: Order,
    account: CheckAccount,
    step: AiStep,
    request: AiToolRequest,
    parse: Parse,
    purchase: Purchase,
  ): Promise<Turn> {
    const { module, page: number, maximumUsd } = step
    const { id, state, authorize, answered } = gate(order, purchase, module, number, maximumUsd)
    const reply = await answered(askAi(account.config, request, id, authorize, account.send))
    if (!reply) return { rest: 0 }
    if (!state.answer) return { rest: 60_000 }
    if (state.answer.state !== 'send') return refused(order, state.answer.state)
    if (reply.state === 'unclear') return { rest: answerMs }
    if (reply.state === 'unbilled') {
      blame(order.id, 'rejected')
      await receive(id, '0', null, null)
      return { rest: 10_000 }
    }
    let page: domainChecks.StoredPage | null = null
    if (reply.state === 'answered')
      try {
        page = parse(reply.value ?? {})
      } catch (error) {
        logError('check.unreadable', error, { code: module })
      }
    if (!page) blame(order.id, reply.state === 'rejected' ? 'rejected' : 'unreadable')
    await receive(id, reply.usd, reply.task, page)
    return 'more'
  }
  async function ai(order: Order, account: CheckAccount): Promise<Turn> {
    const check = checkOf(order)
    const place = placeOf(String(order.input.market))
    if (!place) return conclude(order, false, 'rejected')
    const steps = aiSteps(check, place, order.id)
    const state = (step: AiStep) =>
      finished(order.calls.filter((call) => call.module === step.module && call.step === step.page))
    const asked = steps.filter((step) => step.request !== null)
    const open = asked.filter((step) => state(step) === null)
    if (open.length) {
      const needed = decimal(open.reduce((sum, step) => sum + units(step.maximumUsd), 0n))
      const funds = accountFunds(account.config.dataforseo!, needed, account.send)
      const refusal = await untilStop(funds, stop, 'busy' as const)
      if (refusal === 'busy') return { rest: 60_000 }
      if (refusal) return conclude(order, false, refusal)
      const turns = await Promise.all(
        open
          .slice(0, parallelAnswers)
          .map((step) => ask(order, account, step, step.request!, (value) => read(check, step, value))),
      )
      // One lost answer never holds back the others.
      return (
        turns.find((turn) => turn === 'done') ??
        (open.length > parallelAnswers ? 'more' : (turns.find((turn) => turn !== 'more') ?? 'more'))
      )
    }
    if (asked.some((step) => state(step) === 'open')) return { rest: answerMs }
    const judge = steps.find((step) => step.request === null)
    if (judge && check.kind === 'brand') {
      const judged = state(judge)
      if (judged === 'open') return { rest: answerMs }
      if (judged === null) {
        const bodies = await db.process((tx) => domainChecks.answers(tx, order.id))
        const asked = askedOf(order.input.scope)
        const pages = bodies.map((item, index) => ({ ...item, page: index + 1, day: '', total: null }))
        const found = checkResult({ kind: 'brand', domain: check.domain, asked }, pages)
        const data = found?.kind === 'brand' ? found.data : null
        if (data && Object.values(data.answers).some((list) => list.some((row) => row.answer)))
          return ask(
            order,
            account,
            judge,
            judgementRequest(data, place.language, order.id),
            (value) => {
              const judgement = readJudgement(value, data)
              return (
                judgement && {
                  body: AiBody.parse({
                    domain: check.domain,
                    date: new Date().toISOString().slice(0, 10),
                    kind: 'brandJudgement',
                    judgement,
                  }),
                  rows: 1,
                  total: 1,
                  figures: {
                    wrong: judgement.facts.filter((row) => row.verdict === 'wrong').length,
                    checked: judgement.facts.length,
                  },
                }
              )
            },
          )
      }
    }
    return conclude(
      order,
      steps.every((step) => state(step) === 'stored'),
    )
  }

  // ---- One order ----
  // An answer that never arrived. Its receipt says what it cost, not what it said.
  async function recover(order: Order, account: CheckAccount) {
    for (const call of order.calls) {
      if (call.state !== 'sent' || Date.now() - call.sentAt < answerMs) continue
      const authorize = () => Promise.resolve(!stop.aborted)
      let proof: { usd: string; task: string } | null | undefined
      if (order.kind === 'links') {
        const kind = call.module === 'links' || call.module === 'lostLinks' ? 'marketLinks' : call.module
        const product = kind as 'marketLinks' | LinkReport['type']
        const review = dataAccount(account.config, account.send).review(product, authorize)
        const [row] = (await findReceipts(review, products[product].path, [call.id], call.sentAt)) ?? []
        proof = row && { usd: row.costUsd, task: row.id }
      } else {
        const place = placeOf(String(order.input.market))
        const step =
          place &&
          aiSteps(checkOf(order), place, order.id).find(
            (item) => item.module === call.module && item.page === call.step,
          )
        // Only the judgement has no request of its own here.
        const path = step?.request?.path ?? 'ai_optimization/chat_gpt/llm_responses/live'
        proof = await findAiReceipt(account.config, path, call.id, call.sentAt, authorize, account.send)
      }
      if (!proof) continue
      blame(order.id, 'late')
      await receive(call.id, proof.usd, proof.task, null)
    }
  }
  async function turn(id: string): Promise<Turn> {
    const load = () => db.process((tx) => domainChecks.readOrder(tx, id))
    let order = await load()
    if (order?.state !== 'accepted') return 'done'
    const account = source()
    const expired = Date.now() - (order.acceptedAt ?? 0) >= dayMs
    if (order.calls.some((call) => call.state === 'sent') && account?.scope === order.scope) {
      await recover(order, account)
      order = await load()
      if (order?.state !== 'accepted') return 'done'
    }
    if (order.stopped || !order.check) return stopped(order)
    if (expired) return conclude(order, false, account ? 'late' : 'tariff')
    // Without an account the check waits for the operator. Another account never pays it.
    if (!account) return { rest: 60_000 }
    if (account.scope !== order.scope) return conclude(order, false, 'tariff')
    return order.kind === 'links' ? links(order, account) : ai(order, account)
  }
  const run = (id: string) =>
    withLogContext({ operationId: id }, async () => {
      for (let step = 0; step < turnRequests && !stop.aborted; step++) {
        const next = await turn(id)
        if (next === 'more') continue
        if (next === 'done') resting.delete(id)
        else resting.set(id, Date.now() + next.rest)
        return
      }
    })

  return async () => {
    const orders = await db.process((tx) => domainChecks.openOrders(tx, 100))
    for (const id of resting.keys()) if (!orders.includes(id)) resting.delete(id)
    const due = orders.filter((id) => (resting.get(id) ?? 0) <= Date.now())
    await Promise.all(
      due.slice(0, parallelOrders).map((id) =>
        run(id).catch((error: unknown) => {
          resting.set(id, Date.now() + 60_000)
          logError('check.failed', error, { operationId: id })
        }),
      ),
    )
  }
}

export const maintainChecks = (db: Database) => db.process((tx) => domainChecks.maintain(tx))
