import { setTimeout as sleep } from 'node:timers/promises'
import {
  CrawlData,
  DeviceFacts,
  ruleLevel,
  type DeviceWhy,
  type RenderReason,
  type Rule,
} from '@crawlfoundry/contracts/evidence'
import {
  DeviceReason,
  DeviceSummary,
  deviceGroupLimit,
  type DeviceGroup,
} from '@crawlfoundry/contracts/devices'
import {
  ProofPath,
  ownedPageLimit,
  variesByAgent,
  type CrawlScope,
  type FetchJob,
  type FetchPage,
  type Fetched,
} from '@crawlfoundry/contracts/fetch'
import {
  comparisonView,
  PageBudgetExceeded,
  check,
  compareDevices,
  deviceRules,
  rawSignals,
  RenderPlanner,
  type DeviceView,
} from '@crawlfoundry/core/worker'

type Page = Extract<Fetched, { ok: true }>
// Desktop requests of one run in flight at once. They share the host's pool and rate
// with the crawl, so a wider gate would only queue in the gateway.
const parallel = 2
// Mobile documents kept for templates whose samples have not come back yet, so a
// template that turns out to differ needs only its desktop requests afterwards.
const heldBytes = 32 * 1024 * 1024
// Pages of the first this many templates are compared first. When twice as many pages
// matched on mobile and desktop and none differed, nor any page answered
// Vary: User-Agent, a site serves one version: further templates start
// as identical and only the control sample (5 %) and Vary pages check them. A control
// page that differs still turns its whole template to desktop.
const sameSite = 8
// A throttled desktop request is asked again at most this often within the budget.
const throttleTries = 3

export type DeviceCrawlOptions = {
  origin: string
  run: string
  fetch: FetchPage
  signal: AbortSignal
  scope?: CrawlScope | undefined
  stopAt?: number | undefined
  now?: () => number
}
type Result = {
  facts: DeviceFacts
  differs: boolean
}

// Mobile and desktop per crawl (rule set 13). page() wraps the crawl's page fetch: the
// crawl keeps its mobile pages, and the planner of render-sampling.ts picks which pages
// are also fetched as desktop: three samples per template, every page of a template
// whose samples differ, a control sample and pages answering Vary: User-Agent while
// their template is open. A page whose mobile request leaves for another host (a
// separate mobile address) is taken from its desktop request. finish() fetches the
// desktop version of templates decided late, stores the differing desktop values on
// the pages and returns the run summary.
export function deviceCrawl(options: DeviceCrawlOptions) {
  const { origin, run, signal } = options
  const now = options.now ?? Date.now
  const started = now()
  const until = options.stopAt === undefined ? Infinity : options.stopAt - 15_000
  const budget =
    until === Infinity
      ? signal
      : AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, until - started))])
  // A separate seed keeps the control sample apart from the render sample.
  const planner = new RenderPlanner({ mode: 'auto', seed: run + '/device', quick: false })
  const results = new Map<string, Result>()
  const held = new Map<string, Page>()
  // Pages of templates beyond the first `sameSite` ones, kept until the site shows
  // whether its versions differ at all. Then they are sampled or start as identical.
  const deferred = new Map<string, { reply: Page; signals: ReturnType<typeof rawSignals> }>()
  const sampled = new Set<object>()
  let deferredSize = 0
  let gate: 'open' | 'same' | undefined
  const pending = new Set<Promise<void>>()
  const waiting: (() => void)[] = []
  let active = 0
  let heldSize = 0
  let requests = 0
  let vary = 0
  let separate = 0
  let stop: DeviceSummary['stop']
  let desktopMs = 0

  const view = (reply: Page): DeviceView => {
    if (reply.status !== 200 || !reply.html) return { status: reply.status }
    return {
      status: 200,
      view: comparisonView(reply.html, origin, reply.path, {
        robots: reply.robots,
        scope: options.scope,
        headLinks: reply.headLinks,
      }),
    }
  }
  // The desktop version of one path through the same gateway. A throttled host is asked
  // again after its pause while the budget lasts. Undefined when the run must stop.
  async function desktop(path: string): Promise<Fetched | undefined> {
    const job: FetchJob = {
      origin,
      run,
      path,
      device: 'desktop',
      ...(options.scope && { scope: options.scope }),
    }
    for (let tries = 0; ; tries++) {
      if (budget.aborted) {
        if (!signal.aborted) stop ??= 'time'
        return undefined
      }
      const began = now()
      requests++
      const reply = await options.fetch(job, budget).catch(() => undefined)
      desktopMs += now() - began
      if (!reply) return undefined
      if (!reply.ok && reply.reason === 'denied') {
        stop ??= 'denied'
        return undefined
      }
      if (reply.ok || reply.reason !== 'throttled' || tries + 1 >= throttleTries) return reply
      await sleep(Math.min(30_000, reply.retryAfter ?? 1000), undefined, { signal: budget }).catch(
        () => undefined,
      )
    }
  }
  const failure = (reply: Extract<Fetched, { ok: false }>): DeviceFacts['failure'] =>
    reply.reason === 'redirect' ||
    (reply.reason === 'robots' && !reply.unreadable) ||
    reply.reason === 'oversize' ||
    reply.reason === 'unsupported'
      ? reply.reason
      : 'unreachable'
  async function compare(mobile: Page, why: DeviceWhy) {
    const other = await desktop(mobile.path)
    if (!other) return planner.cancel(mobile.path)
    if (!other.ok) {
      results.set(mobile.path, { facts: { why, failure: failure(other) }, differs: false })
      return planner.record(mobile.path, { failed: true, reasons: [] })
    }
    // The desktop request moved to another page of the site: the versions differ in
    // their address, the content is not comparable.
    if (other.path !== mobile.path) {
      results.set(mobile.path, { facts: { why, failure: 'redirect' }, differs: true })
      return planner.record(mobile.path, { failed: false, reasons: ['status' as RenderReason] })
    }
    const first = view(mobile)
    const second = view(other)
    if (!first.view || (second.status === 200 && !second.view)) {
      results.set(mobile.path, { facts: { why, failure: 'unsupported' }, differs: false })
      return planner.record(mobile.path, { failed: true, reasons: [] })
    }
    const delta = compareDevices(first, second)
    const facts = { why, ...delta.facts }
    const { gained, lost } = deviceRules(first.view.facts, facts, check, delta.meta)
    const added = delta.added.filter((path) => ProofPath.safeParse(path).success)
    results.set(mobile.path, {
      facts: {
        ...facts,
        ...(added.length && { addedPaths: added.slice(0, 4) }),
        ...(gained.length && { gained }),
        ...(lost.length && { lost }),
      },
      differs: delta.reasons.length > 0,
    })
    // The planner keeps the reasons per template. Device reasons share its vocabulary
    // where they overlap and add status, viewport and the hints.
    planner.record(mobile.path, { failed: false, reasons: delta.reasons as RenderReason[] })
    settle()
  }
  function start(mobile: Page, why: DeviceWhy) {
    const task = (async () => {
      while (active >= parallel) await new Promise<void>((resolve) => waiting.push(resolve))
      active++
      try {
        if (stop) return planner.cancel(mobile.path)
        await compare(mobile, why)
      } catch (error) {
        // An unparsable page fails its own comparison, never the crawl.
        const failure = error instanceof PageBudgetExceeded ? 'oversize' : 'unsupported'
        results.set(mobile.path, { facts: { why, failure }, differs: false })
        planner.record(mobile.path, { failed: true, reasons: [] })
      } finally {
        active--
        waiting.shift()?.()
      }
    })()
    pending.add(task)
    task.finally(() => pending.delete(task)).catch(() => undefined)
  }
  const hold = (reply: Page) => {
    if (heldSize + reply.html.length > heldBytes) return
    held.set(reply.path, reply)
    heldSize += reply.html.length
  }
  const release = () => {
    for (const [path, reply] of held) {
      const decision = planner.group(path)?.decision
      if (decision && decision !== 'render') {
        held.delete(path)
        heldSize -= reply.html.length
      }
    }
  }
  // Ask the planner for a page now. A sample of a new template counts towards the
  // first `sameSite` templates.
  const ask = (reply: Page, signals: ReturnType<typeof rawSignals>, eager = false) => {
    const why = planner.want(reply.path, signals, eager)
    const group = planner.group(reply.path)
    if (why === 'sample' && group) sampled.add(group)
    if (why) start(reply, why === 'quick' ? 'vary' : (why as DeviceWhy))
    else if (!group?.decision) hold(reply)
  }
  const flush = () => {
    for (const { reply, signals } of deferred.values()) ask(reply, signals)
    deferred.clear()
    deferredSize = 0
  }
  // The site shows its kind: a difference or a Vary page opens sampling for every
  // template, `sameSite` matching templates let the rest start as identical.
  function settle() {
    if (gate) return
    let compared = 0
    let differs = false
    for (const result of results.values())
      if (!result.facts.failure) {
        compared++
        differs ||= result.differs
      }
    if (vary || separate || differs || planner.decided().differing) gate = 'open'
    else if (compared >= sameSite * 2) {
      gate = 'same'
      planner.narrow(0)
    } else return
    flush()
  }
  const page: FetchPage = async (job, jobSignal, authorize) => {
    const reply = await options.fetch(job, jobSignal, authorize)
    if (job.resource || job.device || job.origin !== origin || stop) return reply
    // A mobile request redirected to another host: the site keeps a separate mobile
    // address. The page is crawled in its desktop version and judged for its annotation.
    if (!reply.ok && reply.reason === 'redirect' && reply.redirectCause === 'away' && reply.targetHash) {
      const other = await desktop(job.path)
      if (
        other?.ok &&
        other.status === 200 &&
        other.path === job.path &&
        other.html &&
        !results.has(other.path)
      ) {
        separate++
        results.set(other.path, { facts: { why: 'separate' }, differs: true })
        return { ...other, mobileTarget: reply.targetHash }
      }
      return reply
    }
    if (!reply.ok || reply.status !== 200 || !reply.html) return reply
    // A page fetched again by the renderer or a later round is already known.
    if (planner.group(reply.path) || results.has(reply.path)) return reply
    let signals
    try {
      signals = rawSignals(reply.html)
    } catch {
      return reply
    }
    planner.observe(reply.path, signals)
    const varies = variesByAgent(reply.response)
    if (varies) vary++
    if (varies) settle()
    const group = planner.group(reply.path)
    if (
      !gate &&
      !varies &&
      group &&
      !group.decision &&
      !sampled.has(group) &&
      sampled.size >= sameSite &&
      heldSize + deferredSize + reply.html.length <= heldBytes
    ) {
      deferred.set(reply.path, { reply, signals })
      deferredSize += reply.html.length
    } else ask(reply, signals, varies)
    release()
    return reply
  }
  async function finish(details: CrawlData) {
    await Promise.allSettled([...pending])
    // A small site without a verdict samples its remaining templates as usual.
    if (!gate) {
      gate = 'open'
      flush()
      await Promise.allSettled([...pending])
    }
    // Templates that differed after their pages were crawled, and control pages of
    // templates that closed late. A held mobile document saves its second request.
    const tried = new Set<string>()
    for (let round = true; round && !stop;) {
      round = false
      for (const path of planner.finish()) {
        if (stop || budget.aborted) break
        if (tried.has(path)) continue
        tried.add(path)
        const why = planner.catchUp(path)
        if (!why) continue
        round = true
        let mobile = held.get(path)
        if (!mobile) {
          requests++
          const again = await options
            .fetch({ origin, run, path, ...(options.scope && { scope: options.scope }) }, budget)
            .catch(() => undefined)
          if (!again?.ok || again.status !== 200 || !again.html || again.path !== path) {
            planner.cancel(path)
            continue
          }
          mobile = again
        }
        start(mobile, why as DeviceWhy)
        while (pending.size >= parallel * 2) await Promise.race(pending).catch(() => undefined)
      }
      await Promise.allSettled([...pending])
    }
    held.clear()
    signal.throwIfAborted()
    if (budget.aborted && !stop) stop = 'time'
    planner.finish()
    const version = details.ruleVersion
    // Page counts of the desktop view against the mobile ones, as the overview counts.
    const shift = { errors: 0, affected: 0, noindex: 0, broken: 0 }
    const pages = details.pages.map((record) => {
      const result = record.host ? undefined : results.get(record.path)
      if (!record.facts || !result) return record
      const device = DeviceFacts.safeParse(result.facts)
      if (!device.success) return record
      const facts = { ...record.facts, device: device.data }
      const issues = check(facts, version)
      const mobile = issues.map((issue) => issue.rule)
      const desktop = new Set(mobile)
      for (const rule of device.data.lost ?? []) desktop.delete(rule)
      for (const rule of device.data.gained ?? []) desktop.add(rule)
      const error = (rules: Iterable<Rule>) => [...rules].some((rule) => ruleLevel(rule) === 'error')
      shift.errors += Number(error(desktop)) - Number(error(mobile))
      shift.affected += Number(desktop.size > 0) - Number(mobile.length > 0)
      if (device.data.noindex !== undefined)
        shift.noindex += Number(device.data.noindex) - Number(!!record.facts.noindex)
      if (device.data.status !== undefined)
        shift.broken += Number(device.data.status !== 200) - Number(record.status !== 200)
      return { ...record, facts, issues }
    })
    const templates = planner.templates()
    let checked = 0
    let failed = 0
    let observed = 0
    let control = 0
    let controlHits = 0
    for (const template of templates) {
      observed += template.pages
      checked += template.checked
      failed += template.failed
    }
    for (const result of results.values()) {
      if (result.facts.why === 'control') {
        control++
        if (result.differs) controlHits++
      }
    }
    const list: DeviceGroup[] = templates.slice(0, deviceGroupLimit).map((template) => ({
      pattern: template.pattern,
      pages: Math.min(template.pages, ownedPageLimit),
      checked: Math.min(template.checked, ownedPageLimit),
      differing: Math.min(template.differing, template.checked, ownedPageLimit),
      decision:
        template.decision === 'render'
          ? 'desktop'
          : template.decision === 'html'
            ? 'same'
            : template.decision,
      reasons: template.reasons.filter(
        (reason): reason is DeviceReason => DeviceReason.safeParse(reason).success,
      ),
    }))
    const differing = [...results.values()].filter(
      (result) => result.differs && result.facts.why !== 'separate',
    ).length
    const summary = DeviceSummary.safeParse({
      state: stop ? 'partial' : 'complete',
      ...(stop && { stop }),
      pages: Math.min(observed + separate, ownedPageLimit),
      checked: Math.min(checked, ownedPageLimit),
      differing: Math.min(differing, checked, ownedPageLimit),
      failed: Math.min(failed, ownedPageLimit),
      requests: Math.min(requests, ownedPageLimit),
      groups: Math.min(templates.length, ownedPageLimit),
      control: Math.min(control, ownedPageLimit),
      controlHits: Math.min(controlHits, control, ownedPageLimit),
      vary: Math.min(vary, ownedPageLimit),
      separate: Math.min(separate, ownedPageLimit),
      ms: Math.min(Math.round(desktopMs), 86_400_000),
      list,
      ...(Object.values(shift).some(Boolean) && { desktop: shift }),
    })
    return { details: CrawlData.parse({ ...details, pages }), summary: summary.data }
  }
  return { page, finish }
}
