import { z } from 'zod'
import {
  type Result,
  comparisonLimits as limits,
  type Answer,
  type ComparisonJob,
  type ComparisonReason,
  type ComparisonMethod,
  type GooglePage,
} from '@crawlfoundry/contracts/content-comparison'
import { Answer as DocumentAnswer } from '@crawlfoundry/contracts/documents'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { PublicPage, Results } from '@crawlfoundry/contracts/keywords'
import { ExplorationProviderResult } from '@crawlfoundry/contracts/visibility'
import { contentComparison as records, StorageError, type Database } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import type { ClosestPage } from './closest-pages.ts'
import {
  evaluateComparison,
  type ComparisonInput,
  type ComparisonModel,
} from './content-comparison-topics.ts'
import { familyOf } from '@crawlfoundry/contracts/reasons'
import { noticeOperator } from './operator-notice.ts'
import { readPage, type PageReading } from './page-reading.ts'
import { labText } from './passages.ts'
import { terms } from './passage-rank.ts'

type Part = records.WorkPart
type Work = records.Work
type Page = records.WorkPage
type Context = {
  db: Database
  job: ComparisonJob
  signal: AbortSignal
  orders: ComparisonOrders | undefined
  work: Work
}
type Receipt =
  | { state: 'waiting' }
  | { state: 'unknown' | 'failed'; reason: ComparisonReason }
  | { state: 'ready'; sourceId: string; sourceVersion: number | null }

// Receipt reads are by the original order only, including after a lost response.
// T4 also reconciles sent operations and releases unused holds after terminal transitions.
type Request = Parameters<ComparisonModel['ask']>[1]
export type ComparisonText = {
  model?: string
  storage: ComparisonModel['storage']
  // Bind each call to the order, number and request. Never resend a dispatched call.
  // undefined means never sent, null means a terminal call without usable text.
  read(call: number, request: Request): Promise<string | null | undefined | { pending: true }>
  send(call: number, request: Request, permit: () => Promise<boolean>): Promise<void>
  settle(): Promise<'ready' | 'unknown' | 'failed'>
  // Why the supplier refused, as far as it is known. Never its own words.
  refusal?(): Promise<ComparisonReason | null>
}
export type ComparisonOrders = {
  text: (job: ComparisonJob, part: Part, signal: AbortSignal) => Promise<ComparisonText | null>
  receipt(job: ComparisonJob, part: Part, signal: AbortSignal): Promise<Receipt>
  // Only the stored overview of this exact lookup. Never issue an AI Mode request.
  overview(
    job: ComparisonJob,
    part: Part,
    signal: AbortSignal,
  ): Promise<z.infer<typeof exploration> | null>
  maintain(db: Database): Promise<void>
}

export async function maintainComparisons(db: Database, orders?: ComparisonOrders) {
  await records.maintain(db)
  await orders?.maintain(db)
}

const forOperator = (reason: ComparisonReason) => familyOf('comparison', reason) === 'operator'
const pending = (part: Part) => part.state === 'waiting' || part.state === 'unknown'
const left = (work: Work) => work.startedAt + limits.deadlineMs - Date.now()

async function asking(ctx: Context) {
  const { db, job, work, orders, signal } = ctx
  const deadline = work.startedAt + limits.askingMs
  let waiting = false
  for (const part of work.parts) {
    if (part.kind === 'text' || !pending(part)) continue
    signal.throwIfAborted()
    const { operationId } = part
    let receipt: Receipt = { state: 'waiting' }
    if (orders && Date.now() < deadline) {
      const bound = AbortSignal.timeout(Math.max(1, Math.min(5000, deadline - Date.now())))
      try {
        receipt = await orders.receipt(job, part, AbortSignal.any([signal, bound]))
      } catch (error) {
        if (!bound.aborted && !(error instanceof Fault && error.code === 'unavailable')) throw error
      }
    }
    if (receipt.state === 'waiting' || receipt.state === 'unknown') {
      if (Date.now() < deadline) waiting = true
      else receipt = { state: 'unknown', reason: 'timeout' }
    }
    if (
      receipt.state === 'waiting' ||
      (receipt.state === 'unknown' && part.state === 'unknown' && part.reason === receipt.reason)
    )
      continue
    signal.throwIfAborted()
    const resolution =
      receipt.state === 'ready'
        ? { ...receipt, reason: null }
        : { ...receipt, sourceId: null, sourceVersion: null }
    if (!(await records.step(db, job, 'part', { operationId, ...resolution }))) return
    if (resolution.reason && forOperator(resolution.reason))
      await noticeOperator(db, { kind: 'comparison', operationId })
  }
  const seconds = Math.max(0, Math.min(5, Math.ceil((deadline - Date.now()) / 1000)))
  await records.step(db, job, 'next', { state: waiting ? 'asking' : 'reading' }, waiting ? seconds : 0)
}

const storedResults = Results.or(z.strictObject({ ...Results.shape, results: z.tuple([]) }))
const exploration = ExplorationProviderResult.pick({
  response: true,
  citations: true,
  sources: true,
  followUps: true,
})

function answerData(part: Part, overview: unknown) {
  const data = part.measurement?.value
  if (part.provider === 'google_ai_overview') {
    const serp = storedResults.safeParse(data).data
    // A feature flag is not an answer. Missing metadata is not evidence of absence.
    if (serp?.features?.ai === 'absent') return { noOverview: true } as const
    return exploration.safeParse(overview).data
  }
  return part.sourceVersion === null
    ? exploration.safeParse(data).data
    : DocumentAnswer.safeParse(data).data
}

function measured(part: Part, provider: Answer['provider'], overview: unknown) {
  const data = answerData(part, overview)
  const noOverview = !!data && 'noOverview' in data
  const body = data && 'response' in data ? data : null
  const raw = body?.response
  const text = raw && labText(raw) ? raw : null
  const missing = !text && !noOverview
  const state = missing ? (part.state === 'unknown' ? 'unknown' : 'failed') : part.state
  const reason = missing ? (part.reason ?? 'supplier') : part.reason
  const at = part.measurement?.at ?? null
  const answer: Answer = {
    provider,
    state,
    reason,
    noOverview,
    text,
    sources: [],
    measuredAt: at,
    mentionedAt:
      body && 'mentionRank' in body && typeof body.mentionRank === 'number' ? body.mentionRank : null,
  }
  const links = body && text ? [...body.citations, ...body.sources] : []
  return { answer, links, followUps: body && text ? body.followUps : [] }
}

async function measurements({ work, orders, job, signal }: Context) {
  const serp = work.parts.find((part) => part.kind === 'serp')
  const result = storedResults.safeParse(serp?.measurement?.value).data
  const hits =
    result?.results.filter((row) => row.organic !== null && row.organic <= limits.results) ?? []
  const parts = work.parts.filter((part) => part.kind === 'answer')
  const google = parts.find(
    (p) =>
      p.provider === 'google_ai_overview' &&
      p.measurement &&
      p.sourceId &&
      p.sourceId === serp?.sourceId,
  )
  let overview: z.infer<typeof exploration> | null = null
  if (orders && google && result && result.features?.ai !== 'absent') {
    try {
      overview = await orders.overview(job, google, signal)
    } catch (error) {
      if (!(error instanceof Fault && error.code === 'unavailable')) throw error
    }
  }
  const answers = parts.flatMap((part) =>
    part.provider ? [measured(part, part.provider, overview)] : [],
  )
  return { hits, result, answers, serp }
}

type Inputs = Awaited<ReturnType<typeof measurements>>
const bare = (host: string) => host.replace(/^www\./, '')
const ownHosts = ({ domain, origin }: Pick<Work, 'domain' | 'origin'>) => {
  const url = origin ? URL.parse(origin) : null
  return new Set([bare(domain), ...(url ? [bare(url.hostname)] : [])])
}
function pagePlan(work: Work, inputs: Inputs) {
  const pages = new Map<string, records.PageSeed>()
  const own = new Map<string, ClosestPage>()
  const chosen = work.run.ownChoice ? new URL(work.run.ownChoice).href : null
  const hosts = ownHosts(work)
  function add(raw: string, role: records.PageSeed['role'], place: number | null, hint?: ClosestPage) {
    if (!PublicPage.safeParse(raw).success) return
    const target = new URL(raw)
    const { href: url, hostname: host } = target
    if (target.protocol !== 'https:' || url.length > 2099) return
    const existing = pages.get(url)
    if (existing) {
      if (place !== null && existing.place === null) existing.place = place
      return
    }
    if (hosts.has(bare(host)) && (!chosen || chosen === url) && own.size < limits.own) {
      const known = hint ?? work.selection?.candidates.find((item) => item.url === url)
      role = 'own'
      own.set(url, {
        url,
        how: chosen ? 'chosen' : (hint?.how ?? 'search'),
        rank: own.size + 1,
        has: known?.has ?? [],
        lacks: known?.lacks ?? terms(work.run.phrase).slice(0, 80),
      })
    } else if (role === 'own') return
    if (role === 'cited' && [...pages.values()].filter((p) => p.role === 'cited').length >= limits.cited)
      return
    pages.set(url, { url, urlKey: digest(url), host, role, place })
  }
  if (chosen) add(chosen, 'own', null)
  for (const row of inputs.hits) if (!row.cut) add(row.url, 'result', row.organic)
  for (const { links } of inputs.answers) for (const url of links) add(url, 'cited', null)
  for (const hint of work.selection?.candidates ?? []) add(hint.url, 'own', null, hint)
  return { pages: [...pages.values()], candidates: [...own.values()], chosen }
}

async function readOne(ctx: Context, page: Page, fetch: FetchPage) {
  const { db, job, signal, work } = ctx
  signal.throwIfAborted()
  const { id } = page
  const attempt = await records.step(db, job, 'take', { id })
  if (attempt === null) return false
  const limit = AbortSignal.timeout(15_000)
  const bounded = AbortSignal.any([signal, limit])
  const permit = async () =>
    !bounded.aborted &&
    (await records.step(db, job, 'permit', { id, attempt })) === true &&
    !bounded.aborted
  let reading: PageReading
  try {
    reading = await readPage({
      url: page.url,
      key: id,
      language: work.run.language,
      run: id,
      approvalId: job.id,
      workspaceId: job.workspaceId,
      organizationId: job.organizationId,
      fetch,
      signal: bounded,
      permit,
    })
  } catch (error) {
    if (error instanceof StorageError || error instanceof Fault || signal.aborted) throw error
    reading = { ok: false, reason: 'status' }
  }
  signal.throwIfAborted()
  if (limit.aborted) reading = { ok: false, reason: 'timeout' }
  if (reading.ok) {
    const { whole, facts, passages } = reading
    await records.step(db, job, 'save', {
      id,
      attempt,
      state: 'ready',
      whole,
      facts,
      passages,
      reason: null,
    })
  } else {
    const { reason } = reading
    const retry = attempt < limits.attempts && (reason === 'timeout' || reason === 'status')
    await records.step(db, job, 'save', {
      id,
      attempt,
      state: retry ? 'waiting' : 'failed',
      whole: false,
      facts: null,
      passages: null,
      reason,
    })
  }
  return true
}

function readingBatch(pages: Page[]) {
  const batch = new Map<string, Page>()
  const now = Date.now()
  for (const page of pages) {
    if (page.state !== 'waiting' && page.state !== 'reading') continue
    if (page.leaseUntil && page.leaseUntil > now) continue
    if (page.readAt && page.readAt + limits.hostMs > now) continue
    const host = bare(page.host)
    if (!batch.has(host)) batch.set(host, page)
    if (batch.size === limits.parallel) break
  }
  return [...batch.values()]
}

async function reading(ctx: Context, fetch: FetchPage) {
  const { db, job, work } = ctx
  if (!work.pages.length) {
    const plan = pagePlan(work, await measurements(ctx))
    if (plan.pages.length) {
      try {
        if (!(await records.step(db, job, 'pages', { pages: plan.pages }))) return
      } catch (error) {
        if (!(error instanceof StorageError && error.code === 'limit_reached')) throw error
        return match(ctx, 'limit')
      }
      const picked = plan.pages.find((p) => p.url === plan.chosen)
      const own = picked && { url: picked.url, title: null, how: 'chosen' as const, place: picked.place }
      await records.step(db, job, 'next', { state: 'reading', ...(own && { own }) })
      return
    }
  }
  const pending = work.pages.some((page) => page.state === 'waiting' || page.state === 'reading')
  if (!pending || left(work) <= 60_000) {
    await records.step(db, job, 'next', { state: 'matching' })
    return
  }
  const batch = await Promise.allSettled(
    readingBatch(work.pages).map((page) => readOne(ctx, page, fetch)),
  )
  for (const result of batch) if (result.status === 'rejected') throw result.reason
  const progress = batch.some((result) => result.status === 'fulfilled' && result.value)
  await records.step(db, job, 'next', { state: 'reading' }, progress ? 0 : 2)
}

async function material(ctx: Context) {
  const { work } = ctx
  const inputs = await measurements(ctx)
  const { candidates, chosen } = pagePlan(work, inputs)
  const ids = new Map(work.pages.map((p) => [p.url, p.id]))
  const answers = inputs.answers.map(({ answer, links }) => {
    const references = links.flatMap((url) => ids.get(new URL(url).href) ?? [])
    return { ...answer, sources: [...new Set(references)] }
  })
  const pages = work.pages.map((page): Page =>
    page.state === 'reading' || page.state === 'waiting'
      ? { ...page, state: 'failed', whole: false, reason: 'timeout', passages: null }
      : page,
  )
  const google = googlePage(work, inputs, pages)
  const input: ComparisonInput = {
    google,
    phrase: work.run.phrase,
    language: work.run.language,
    pages,
    answers,
    questions: inputs.result?.questions ?? [],
    searches: inputs.answers.flatMap(({ followUps }) => followUps),
    candidates,
    ownChoice: chosen,
    hasInventory: work.selection?.hasInventory ?? false,
    asOf: Math.max(
      work.startedAt,
      ...pages.map((p) => p.readAt ?? work.startedAt),
      ...answers.map((a) => a.measuredAt ?? work.startedAt),
    ),
  }
  const places = new Set(
    pages.filter((p) => p.state === 'ready' && p.passages?.length && p.place).map((p) => p.place),
  )
  const useful = places.size >= 3 || answers.some((a) => !!a.text)
  const missing =
    inputs.hits.some((row) => !places.has(row.organic)) ||
    inputs.result?.unknown?.some((place) => place <= limits.results)
  const issue: ComparisonReason | null =
    answers.find((a) => a.reason === 'timeout')?.reason ??
    answers.find((a) => a.reason)?.reason ??
    inputs.serp?.reason ??
    (google.state === 'failed' || google.state === 'open' ? 'supplier' : null) ??
    (pages.some((p) => p.reason === 'timeout')
      ? 'timeout'
      : google.state === 'empty'
        ? 'no_results'
        : missing || pages.some((p) => p.state !== 'ready' || !p.whole)
          ? 'too_few_pages'
          : null)
  return { input, issue, useful }
}

// A place counts as known with the website that holds it. An own page nobody could plan to read has
// no place in the result, so its place stays open too.
function googlePage(work: Work, { serp, result, hits }: Inputs, pages: Page[]): GooglePage {
  const all = Array.from({ length: limits.results }, (_, i) => i + 1)
  if (!result) {
    if (serp?.reason === 'no_results') return { state: 'empty', unknown: [] }
    const open = serp && pending(serp)
    return { state: open ? 'open' : 'failed', unknown: all }
  }
  const gaps = new Set(result.unknown)
  const planned = new Set(pages.map(({ url }) => url))
  const own = ownHosts(work)
  for (const { url, organic, cut } of hits) {
    const { hostname, href } = new URL(url)
    if (organic && own.has(bare(hostname)) && (cut || !planned.has(href))) gaps.add(organic)
  }
  // The supplier confirmed the end of a shorter list. Otherwise nobody looked further.
  const end = result.ended || result.whole ? limits.results : result.depth
  const unknown = all.filter((n) => gaps.has(n) || n > end)
  return { state: hits.length || unknown.length ? 'ready' : 'empty', unknown }
}

type Evaluation = { result: Result; method: ComparisonMethod }
async function finish(ctx: Context, value: Evaluation, reason: ComparisonReason | null) {
  const { db, job } = ctx
  const incomplete = value.result.sources.some(
    (source) =>
      source.role === 'answer' &&
      !source.whole &&
      value.result.answers.some((a) => a.provider === source.provider && !a.noOverview),
  )
  const why = reason ?? (incomplete ? 'supplier' : null)
  await records.step(db, job, 'finish', { ...value, state: why ? 'partial' : 'ready', reason: why })
}

// T2 deterministically rebuilds the requests. Replay stored replies until one new
// call is needed, then resume on a fresh delivery, also after a process restart.
class Resume extends Error {}
async function modelStep(ctx: Context, part: Part, text: ComparisonText, input: ComparisonInput) {
  const { db, job, signal } = ctx
  const { operationId } = part
  const model: ComparisonModel = {
    model: text.model,
    storage: text.storage,
    async ask(call, request) {
      signal.throwIfAborted()
      if (!Number.isInteger(call) || call < 1 || call > limits.calls) throw new Fault('invalid_request')
      const previous = await text.read(call, request)
      if (previous && typeof previous === 'object') throw new Resume()
      if (previous !== undefined) return previous
      if (part.state !== 'waiting') return null
      const allowed = async () =>
        !signal.aborted &&
        (await records.step(db, job, 'model', { operationId })) === true &&
        !signal.aborted
      if (!(await allowed())) throw new Fault('forbidden')
      let sent = false
      await text.send(call, request, async () => {
        if (sent) return false
        sent = true
        return allowed()
      })
      throw new Resume()
    },
  }
  return evaluateComparison({ ...input, method: 'model' }, model)
}

async function match(ctx: Context, forced?: ComparisonReason) {
  const { db, job, work, orders, signal } = ctx
  const { input, useful, issue } = await material(ctx)
  if (!useful) {
    await records.step(db, job, 'fail', { reason: forced ?? issue ?? 'too_few_pages' })
    return
  }
  const saved = work.result && work.result.asOf >= work.startedAt ? work.result : null
  const words = saved ? { result: saved, method: 'words' as const } : await evaluateComparison(input)
  signal.throwIfAborted()
  if (forced || left(work) <= (saved ? 0 : 60_000)) return finish(ctx, words, forced ?? 'timeout')
  if (!saved) {
    await records.step(db, job, 'next', { state: 'matching', result: words.result })
    return
  }
  if (work.run.method === 'words') return finish(ctx, words, issue)
  const part = work.parts.find((p) => p.kind === 'text')
  if (!part || !orders || (part.state !== 'waiting' && part.state !== 'ready'))
    return finish(ctx, words, part?.reason ?? 'model_unusable')
  const { text: prepareText } = orders
  const text = await prepareText(job, part, signal)
  if (!text || (text.storage !== 'none' && text.storage !== 'abuse'))
    return finish(ctx, words, 'model_unusable')
  let value: Evaluation
  try {
    value = await modelStep(ctx, part, text, input)
  } catch (error) {
    if (error instanceof Resume) {
      await records.step(db, job, 'next', { state: 'matching' }, 2)
      return
    }
    if (error instanceof Fault && error.code === 'forbidden') {
      await records.step(db, job, 'finish', { ...words, state: 'stopped', reason: 'stopped' })
      return
    }
    if (!(error instanceof z.ZodError)) throw error
    value = words
  }
  signal.throwIfAborted()
  const state = part.state === 'ready' ? 'ready' : await text.settle()
  const reason =
    state !== 'ready'
      ? ((await text.refusal?.()) ?? 'supplier')
      : value.method !== 'model'
        ? 'model_unusable'
        : null
  if (part.state === 'waiting') {
    const saved = await records.step(db, job, 'part', {
      operationId: part.operationId,
      state,
      reason,
      sourceId: null,
      sourceVersion: null,
    })
    if (!saved) return
    if (reason && forOperator(reason))
      await noticeOperator(db, { kind: 'comparison', operationId: part.operationId })
  }
  await finish(ctx, state === 'ready' ? value : words, reason ?? issue)
}

async function advance(ctx: Context, fetch: FetchPage) {
  const { db, job, work } = ctx
  switch (work.run.state) {
    case 'queued':
      await records.step(db, job, 'next', { state: 'asking' })
      return
    case 'asking':
      return asking(ctx)
    case 'reading':
      return reading(ctx, fetch)
    case 'matching':
      return match(ctx)
    case 'failed':
    case 'partial':
    case 'ready':
    case 'stopped':
      throw new Error('Unexpected active comparison state')
  }
}

export async function runComparisonJob(
  db: Database,
  job: ComparisonJob,
  fetch: FetchPage,
  signal: AbortSignal,
  last: boolean,
  orders?: ComparisonOrders,
) {
  let work: Work | null = null
  try {
    signal.throwIfAborted()
    work = await records.step(db, job, 'claim', {})
    if (!work) return
    if (work.run.id !== job.id) throw new Error('Unexpected comparison identity')
    signal.throwIfAborted()
    await advance({ db, job, work, signal, orders }, fetch)
  } catch (error) {
    if (!last) {
      if (work) await records.step(db, job, 'release', {})
      throw error
    }
    const reason = signal.aborted ? 'timeout' : 'operator'
    const result = work?.result
    const done =
      work && result && result.asOf >= work.startedAt
        ? await records.step(db, job, 'finish', { state: 'partial', reason, method: 'words', result })
        : await records.step(db, job, 'fail', { reason })
    if (done && reason === 'operator')
      await noticeOperator(db, { kind: 'comparison', operationId: job.id })
  }
}
