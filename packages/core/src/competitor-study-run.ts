import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import {
  Features,
  StudyInput,
  StudyJob,
  RivalKeyword,
  type StudyPage,
  type StudySource,
  type StudyReason,
  type SitemapPage,
} from '@crawlfoundry/contracts/competitor-study'
import {
  localLink,
  PublicHttpsOrigin,
  type FetchPage,
  type StudyFetch,
} from '@crawlfoundry/contracts/fetch'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  domainTraffic,
  gapKeywords,
  historyRows,
  linkSummary,
  pageKey,
  pageList,
  type PageRow,
} from '@crawlfoundry/contracts/domain-view'
import { domainProfile, studySources, studyWork as work, type Database } from '@crawlfoundry/database'
import { digest } from './access.ts'
import { savedDomain } from './domain-insights.ts'
import { noticeOperator } from './operator-notice.ts'
import { withinPageBudget } from './page-parser.ts'
import { measure, evaluate } from './study/index.ts'
import { ratedPages } from './study/page-standing.ts'
import { terms } from './study/page-subjects.ts'

type Data = studySources.Inputs
type Ref = studySources.Ref
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const language = (d: Data) => (d.scope.market.language === 'de' ? 'de' : 'en')
const rankDay = (d: Data) => day(Math.max(...d.refs.ranks.map((r) => r.day)) * 86400000)
const sourceKey = (d: Data, r: Ref) =>
  r.side + '-' + r.part + '-' + d.refs.docs.findIndex((x) => x.id === r.id)
export function sourceList(d: Data, partial: boolean) {
  const sources: StudySource[] = d.refs.docs.map((r) => ({
    key: sourceKey(d, r),
    day: r.day,
    kind: r.kind,
    partial: !r.whole || (r.side === 'rival' && partial),
  }))
  if (d.refs.ranks.length)
    sources.push({ key: 'observed', day: rankDay(d), kind: 'rankings', partial: d.refs.truncated })
  const dates = d.refs.ranks.flatMap((r) => (r.prior ? [r.prior[0]] : []))
  if (dates.length)
    sources.push({
      key: 'observed-prior',
      day: day(Math.max(...dates) * 86400000),
      kind: 'rankings',
      partial: d.refs.truncated,
    })
  for (const kind of d.refs.features)
    if (kind !== 'backlinks') sources.push({ key: kind, kind, day: day(d.createdAt), partial: false })
  return sources
}
function eligible(host: string, url: string) {
  const origin = 'https://' + host
  return (
    PublicHttpsOrigin.safeParse(origin).success &&
    url.startsWith(origin + '/') &&
    !url.includes('#') &&
    !!localLink(url, origin, '/')
  )
}

function listed(host: string, url: string) {
  return PublicPage.safeParse(url).success && marketDomain(new URL(url).hostname) === marketDomain(host)
}

function lists(d: Data, side: Ref['side'], prior?: Ref) {
  const domain = marketDomain(side === 'own' ? d.own : d.scope.host)
  const refs = d.refs.docs.filter(
    (r) => r.side === side && (!prior || (r.list === prior.list && r.part === prior.part)),
  )
  const rows = refs.flatMap((r) => {
    const doc = d.docs.find((x) => x.id === r.id)
    return doc ? [{ ...doc, body: domainProfile.named(doc.body) }] : []
  })
  const get = (rows: Data['docs']) => savedDomain(rows, domain, d.scope.market)
  const { docs } = get(rows)
  const first = (part: string) => refs.find((r) => r.part === part)
  const primary = first('pages') ?? first('ranked')
  const selected = refs.filter((r) => r.part === primary?.part && r.list === primary?.list)
  const pages = new Map<string, PageRow>()
  const keywords: RivalKeyword[] = []
  const ranked: ReturnType<typeof savedDomain>['ranked'] = []
  for (const ref of refs) {
    if (!['pages', 'ranked'].includes(ref.part) || first(ref.part)?.list !== ref.list) continue
    const part = get(rows.filter((r) => r.id === ref.id || r.kind === 'linkReport'))
    if (selected.includes(ref) && ref.part === 'pages') {
      for (const row of part.pages) {
        const key = pageKey(row.url)
        if ((pages.get(key)?.traffic ?? -1) < (row.traffic ?? -1) || !pages.has(key)) pages.set(key, row)
      }
    }
    ranked.push(...part.ranked)
    for (const r of part.ranked) {
      const value = RivalKeyword.safeParse({
        phrase: r.phrase,
        url: r.url,
        position: r.position,
        visits: r.traffic,
        volume: r.volume,
        difficulty: r.difficulty,
        intent: r.intent,
      })
      if (value.success) keywords.push(value.data)
    }
  }
  const items = primary?.part === 'ranked' ? pageList(docs, ranked) : [...pages.values()]
  return { primary, pages: items, docs, keywords }
}
const unknownFeatures = Features.parse(
  Object.fromEntries(Object.keys(Features.shape).map((k) => [k, null])),
)
const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null)
// On a complete own list a missing page has no ranking. On any other it was not measured.
function ownPages(d: Data, list: PageRow[], complete: boolean) {
  const missing = complete ? 0 : null
  const held = new Map(list.map((row) => [pageKey(row.url), row]))
  const rows = new Map<string, StudyInput['ownPages'][number]>()
  for (const p of d.ownPages) {
    const url = 'https://' + d.own + p.path
    if (!listed(d.own, url)) continue
    const row = held.get(pageKey(url))
    const words = count(p.words)
    rows.set(pageKey(url), {
      url,
      title: p.title,
      incoming: p.incoming,
      article: (words ?? 0) >= 300 || /\/(?:blog|news|ratgeber)\//i.test(p.path),
      visits: row ? row.traffic : missing,
      keywords: row ? row.keywords : missing,
      features: {
        ...unknownFeatures,
        words,
        images: count(p.images),
        textLinks: count(p.links),
        titleChars: p.title?.length ?? null,
      },
    })
  }
  for (const [key, row] of held) {
    if (!rows.has(key) && listed(d.own, row.url))
      rows.set(key, {
        url: row.url,
        title: null,
        incoming: null,
        article: /\/(?:blog|news|ratgeber)\//i.test(row.path),
        visits: row.traffic,
        keywords: row.keywords,
        features: unknownFeatures,
      })
  }
  return [...rows.values()].slice(0, 5000)
}
function observed(d: Data) {
  const groups = Map.groupBy(
    d.hits.filter((h) => listed(d.scope.host, h.url)),
    (h) => pageKey(h.url),
  )
  return [...groups.values()].map((group) => {
    const url = group[0]!.url
    return {
      url,
      path: new URL(url).pathname,
      traffic: null,
      keywords: new Set(group.map((h) => h.phrase)).size,
      top10: new Set(group.filter((h) => h.position <= 10).map((h) => h.phrase)).size,
      links: null,
      up: null,
      down: null,
      valueUsd: null,
    }
  })
}
function keywordRows(d: Data, list: RivalKeyword[], own: ReturnType<typeof lists>) {
  const result = new Map<string, RivalKeyword>()
  const add = (r: RivalKeyword) => {
    const key = r.phrase.toLowerCase()
    if (listed(d.scope.host, r.url) && !result.has(key)) result.set(key, r)
  }
  for (const r of list) add(r)
  for (const r of gapKeywords(own.docs, [marketDomain(d.scope.host)]).best) {
    const kw = RivalKeyword.safeParse({
      phrase: r.phrase,
      url: r.url,
      position: r.position,
      visits: r.traffic,
      volume: r.volume,
      difficulty: r.difficulty,
      intent: r.intent,
    })
    if (kw.success) add(kw.data)
  }
  for (const h of d.hits)
    if (h.phrase.length <= 200) add({ ...h, visits: null, volume: null, difficulty: null, intent: null })
  return [...result.values()].slice(0, 5000)
}
function complete({ primary, pages }: ReturnType<typeof lists>) {
  if (!primary?.whole || !pages.length) return false
  return primary.part !== 'pages' || primary.total === null || primary.total <= pages.length
}
export function project(d: Data, prior?: Ref) {
  const rival = lists(d, 'rival', prior)
  const own = lists(d, 'own')
  const primary = rival.primary
  const tracked = prior ? [] : observed(d)
  const rows = primary ? rival.pages : tracked
  const top = new Map(tracked.map((p) => [pageKey(p.url), p.top10]))
  const basis = rows.some((p) => p.traffic !== null)
    ? 'visits'
    : rows.some((p) => p.top10 !== null || top.has(pageKey(p.url)))
      ? 'top10'
      : 'unknown'
  const keys = d.refs.docs
    .filter((x) => x.side === 'rival' && (x.list === primary?.list || x.part === 'linkPages'))
    .map((r) => sourceKey(d, r))
  const pageFacts: StudyInput['pageFacts'] = {}
  const pages = rows
    .filter((p) => listed(d.scope.host, p.url))
    .slice(0, 1000)
    .map((p) => {
      const key = pageKey(p.url)
      const observed = top.get(key)
      pageFacts[key] = {
        links: p.links,
        top10Terms: p.top10 ?? observed ?? null,
        quote: null,
        sourceKeys: observed !== undefined ? [...keys, 'observed'] : keys,
      }
      return {
        url: p.url,
        visits: p.traffic,
        keywords: p.keywords,
        top10: p.top10,
        risen: p.up,
        fallen: p.down,
      }
    })
  const partial =
    (primary ? !primary.whole : d.refs.truncated) ||
    pages.length < rows.length ||
    (primary?.part === 'pages' && primary.total !== null && primary.total > pages.length)
  const date = primary?.day ?? (d.refs.ranks.length ? rankDay(d) : day(d.createdAt))
  // Twelve months show a course. A longer period shows all of it.
  const { from, to } = d.scope.period
  const history = historyRows(rival.docs).filter((r) => r.month <= to)
  const shown = history.filter((r) => r.month >= from).length
  const input = StudyInput.parse({
    rival: d.scope.host,
    own: d.own,
    today: day(d.createdAt),
    basis,
    fitTerms: [...new Set(d.offers.flatMap((t) => [...terms(t)]))].slice(0, 500),
    listing: {
      day: date,
      total: primary?.part === 'pages' ? primary.total : null,
      visits: domainTraffic(rival.docs) ?? null,
      byKeywords:
        pages.length > 1 &&
        pages.every((p, i) => p.keywords !== null && (!i || p.keywords <= pages[i - 1]!.keywords!)),
    },
    pages,
    pageFacts,
    sitemap: [],
    read: [],
    keywords: keywordRows(d, rival.keywords, own),
    ownPages: ownPages(d, own.pages, complete(own)),
    history: history.slice(-Math.min(120, Math.max(12, shown))).map((r) => ({
      month: r.month,
      visits: r.organic?.traffic ?? null,
      keywords: r.organic?.keywords ?? null,
    })),
    authority: {
      rival: linkSummary(rival.docs)?.domains ?? null,
      own: linkSummary(own.docs)?.domains ?? null,
    },
  })
  return { input, primary, partial }
}
function previous(d: Data, now: ReturnType<typeof project>): StudyPage[] {
  if (d.previous.length) return d.previous
  const primary = now.primary
  if (now.partial) return []
  if (!primary) {
    if (!d.priorHits.length || !d.refs.ranks.every((r) => r.prior)) return []
    const older = project({ ...d, hits: d.priorHits })
    return older.partial || older.input.basis !== now.input.basis
      ? []
      : ratedPages(older.input, []).pages
  }
  const prior = d.refs.docs.find(
    (x) => x.side === 'rival' && x.part === primary.part && x.day < primary.day && x.whole,
  )
  if (!prior) return []
  const older = project(d, prior)
  if (older.partial || older.input.basis !== now.input.basis) return []
  if (
    primary.part === 'ranked' &&
    JSON.stringify(older.input.keywords.map((k) => k.phrase).sort()) !==
      JSON.stringify(now.input.keywords.map((k) => k.phrase).sort())
  )
    return []
  return ratedPages(older.input, []).pages
}

export function sample(input: StudyInput) {
  const { pages } = ratedPages(input, [])
  const selected: StudyPage[] = []
  const grouped = Map.groupBy(
    pages.filter((p) => eligible(input.rival, p.url)),
    (p) => p.standing,
  )
  const quota = { strong: 80, weak: 80, middle: 20, unlisted: 20, unknown: 0 }
  for (const [name, group] of grouped) {
    group.sort((a, b) => digest(a.url).localeCompare(digest(b.url)))
    const topics = [...Map.groupBy(group, (p) => p.topic).values()]
    group.length = 0
    while (topics.some((t) => t.length))
      for (const topic of topics) if (topic.length) group.push(topic.shift()!)
    selected.push(...group.splice(0, quota[name]))
  }
  // A closing slash makes no folder of its own.
  const folder = (url: string) => new URL(url).pathname.split('/').filter(Boolean).slice(0, -1).join('/')
  const known = new Set(input.pages.map((p) => pageKey(p.url)))
  const parents = new Set(pages.filter((p) => p.article).map((p) => folder(p.url)))
  const extra = input.sitemap
    .filter((p) => !known.has(pageKey(p.url)) && parents.has(folder(p.url)))
    .map((p) => ({ p, hash: digest(p.url) }))
    .sort((a, b) => a.hash.localeCompare(b.hash))
    .slice(0, 20)
    .map(({ p }) => p)
  while (selected.length + extra.length < 200 && [...grouped.values()].some((g) => g.length)) {
    for (const group of grouped.values())
      if (group.length && selected.length + extra.length < 200) selected.push(group.shift()!)
  }
  return [
    ...selected.map((p) => ({ url: p.url, sitemap: null })),
    ...extra.map((p) => ({ url: p.url, sitemap: p })),
  ].map((p, i) => ({ ...p, key: pageKey(p.url), slot: i + 1 }))
}

type Run = { db: Database; job: StudyJob; fetch: FetchPage; signal: AbortSignal; data: Data }
async function request(r: Run, path: string, resource?: 'robots' | 'sitemap', slot?: number) {
  const { db, job, signal, data } = r
  const host = data.scope.host
  const limit = AbortSignal.any([signal, AbortSignal.timeout(20000)])
  // No question at all means that the fetch service itself is away, not the website.
  let asked = false
  let sent = false
  const permit = async (req?: StudyFetch) => {
    asked = true
    if (!req || req.host !== host || limit.aborted) return false
    while (!limit.aborted) {
      const ms = await work.step(db, job, 'permit', { ...req, slot })
      if (ms === 0) {
        if (req.kind === 'page') sent = true
        return true
      }
      if (typeof ms !== 'number' || ms < 1) return false
      await delay(ms, undefined, { signal: limit })
    }
    return false
  }
  const result = await r.fetch(
    {
      run: job.runId,
      origin: 'https://' + host,
      path,
      study: true,
      binding: {
        kind: 'public',
        workspaceId: job.workspaceId,
        organizationId: job.organizationId,
        approvalId: job.runId,
      },
      ...(resource
        ? { resource }
        : data.scope.market.device === 'desktop'
          ? { device: 'desktop' as const }
          : {}),
    },
    limit,
    permit,
  )
  return { result, sent, asked }
}

function mapEntries(xml: string, host: string, queue: Set<string>, pages: Map<string, SitemapPage>) {
  const nested = /<sitemapindex[\s>]/i.test(xml)
  for (const entry of xml.split(nested ? /<\/sitemap\s*>/i : /<\/url\s*>/i, 20001)) {
    const loc = /<loc>\s*([^<]{1,2048})<\/loc>/i.exec(entry)?.[1]?.trim().replaceAll('&amp;', '&')
    if (!loc || !eligible(host, loc)) continue
    if (nested) {
      if (queue.size < 5) queue.add(loc)
      continue
    }
    const changed =
      z.iso.date().safeParse(/<lastmod>\s*(\d{4}-\d\d-\d\d)/i.exec(entry)?.[1]).data ?? null
    pages.set(pageKey(loc), {
      url: loc,
      images: entry.match(/<image:image[\s>]/gi)?.length ?? 0,
      changed,
    })
    if (pages.size === 20000) break
  }
}
async function sitemap(r: Run, input: StudyInput): Promise<StudyReason | null> {
  if (
    r.data.automatic ||
    r.data.maps ||
    !PublicHttpsOrigin.safeParse('https://' + r.data.scope.host).success ||
    !(await work.step(r.db, r.job, 'maps'))
  )
    return null
  const { result, asked } = await request(r, '/robots.txt', 'robots')
  if (!result.ok)
    return result.reason === 'throttled'
      ? 'throttled'
      : result.reason === 'unreachable' && !asked
        ? 'gateway_off'
        : 'robots'
  const host = r.data.scope.host
  const queue = new Set(result.html.split('\n').filter((url) => eligible(host, url)))
  if (!queue.size) queue.add('https://' + host + '/sitemap.xml')
  const pages = new Map<string, SitemapPage>()
  let n = 0
  for (const url of queue) {
    if (n++ >= 5 || pages.size >= 20000) break
    const { result: map } = await request(r, new URL(url).pathname, 'sitemap')
    if (!map.ok) {
      if (map.reason === 'robots' || map.reason === 'denied') return 'robots'
      if (map.reason === 'throttled') return 'throttled'
      continue
    }
    if (map.status === 403) return 'robots'
    if (map.status !== 200) continue
    mapEntries(map.html, host, queue, pages)
  }
  input.sitemap = [...pages.values()]
  return null
}

async function readOne(r: Run, p: z.infer<typeof work.Batch>[number]) {
  if (!eligible(r.data.scope.host, p.url)) return 'invalid_response'
  const { result, sent, asked } = await request(r, new URL(p.url).pathname, undefined, p.slot)
  const { db, job, data } = r
  const slot = p.slot
  if (!result.ok) {
    if (!sent && p.attempt < 2 && ['busy', 'dns', 'unreachable'].includes(result.reason)) {
      await work.advance(db, job, { slot }, 5 * (p.attempt + 1))
      return 'retry'
    }
    if (result.reason === 'robots' || result.reason === 'denied') return 'robots'
    if (result.reason === 'throttled') return 'throttled'
    if (result.reason === 'unreachable' && !sent) return asked ? 'robots' : 'gateway_off'
  } else if (result.status === 403 || result.status === 401) return 'robots'
  if (result.ok && sent && result.status === 200) {
    const finalUrl = 'https://' + data.scope.host + result.path
    if (
      !eligible(data.scope.host, finalUrl) ||
      /<meta\b[^>]*(?:noai|noindex|nosnippet|noarchive|noimageai|tdm-reservation)/i.test(result.html)
    )
      return 'robots'
    const page = withinPageBudget(() => measure(result.html, finalUrl, day(data.createdAt)))
    if (page) {
      await work.step(db, job, 'page', { slot, measurement: { ...page, url: p.url } })
      return null
    }
  }
  await work.step(db, job, 'page', { slot, reason: 'invalid_response' })
  return null
}

async function publish(r: Run, why: StudyReason | null) {
  const { db, job } = r
  const next = await work.advance(db, job, { reason: why })
  if (!next) return
  const d = next.inputs
  const now = project(d)
  const { input, partial } = now
  const sources = sourceList(d, partial)
  const publicDays = new Set<string>()
  input.sitemap = next.sitemap
  for (const { measurement, at } of next.sample) {
    if (!measurement || at === null) continue
    const { quote, ...page } = measurement
    input.read.push(page)
    const key = pageKey(page.url)
    const fact = input.pageFacts[key] ?? { quote: null, sourceKeys: [], links: null, top10Terms: null }
    const date = day(at)
    publicDays.add(date)
    input.pageFacts[key] = { ...fact, quote, sourceKeys: [...fact.sourceKeys, 'public-' + date] }
  }
  for (const date of publicDays)
    sources.push({ kind: 'public', day: date, key: 'public-' + date, partial: !!d.reason })
  const before = previous(d, now)
  const { result, pages } = evaluate(input, before, sources, language(d))
  result.previousId = d.previousId
  if (!d.previousId || d.reason || partial) result.newWinners = []
  if (
    Buffer.byteLength(JSON.stringify(result)) > 1000000 ||
    pages.some((p) => Buffer.byteLength(JSON.stringify(p)) > 7900)
  ) {
    await work.step(db, job, 'fail', { reason: 'invalid_response' })
    return
  }
  await work.step(db, job, 'publish', {
    result,
    partial,
    pages: pages.map((value) => ({ key: pageKey(value.url), value })),
  })
}

async function run(r: Run) {
  const { db, job, data } = r
  const { input } = project(data)
  if (!input.pages.length) {
    await work.step(db, job, 'fail', { reason: 'no_data' })
    return
  }
  const stop = input.pages.some((p) => eligible(input.rival, p.url)) ? await sitemap(r, input) : null
  if (
    !(await work.step(db, job, 'sample', {
      pages: sample(input),
      sitemap: input.sitemap.map((entry) => ({ key: pageKey(entry.url), entry })),
    }))
  )
    return
  if (stop) return publish(r, stop)
  const batch = work.Batch.nullable().parse(await work.step(db, job, 'batch'))
  if (!batch) return
  for (const p of batch) {
    if (r.signal.aborted) return
    if (data.deadline <= Date.now() + 21000) return publish(r, 'deadline')
    const reason = await readOne(r, p)
    if (reason === 'retry') return
    if (reason) return publish(r, reason)
  }
  await publish(r, null)
}

export async function processStudy(
  db: Database,
  job: StudyJob,
  fetch: FetchPage,
  signal: AbortSignal,
): Promise<void> {
  StudyJob.parse(job)
  if (signal.aborted) return
  const raw = await work.step(db, job, 'claim')
  if (!raw) return
  const controller = new AbortController()
  const pulse = setInterval(() => {
    work
      .step(db, job, 'pulse')
      .then((ok) => {
        if (!ok) controller.abort()
      })
      .catch(() => controller.abort())
  }, 30000)
  try {
    const data = studySources.Inputs.parse(raw)
    await run({ db, job, data, fetch, signal: AbortSignal.any([signal, controller.signal]) })
  } catch (error) {
    if (error instanceof z.ZodError) await work.step(db, job, 'fail', { reason: 'invalid_response' })
    else if (!signal.aborted) throw error
  } finally {
    clearInterval(pulse)
  }
}
export async function maintainStudies(db: Database) {
  await work.maintain(db)
  await noticeOperator(db, 'study')
}
