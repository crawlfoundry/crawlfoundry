import { z } from 'zod'
import { AuditId, UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AuditPerformance,
  AuditPerformanceQuery,
  desktopLabProfile,
  PerformanceSettings,
  PerformanceSettingsInput,
  labPages,
  LabMeasurement,
  labStatus,
  performancePageSize,
  resourceKeys,
  type Distribution,
  type PageResources,
  type PerformanceRow,
  type PerformanceSummary,
} from '@crawlfoundry/contracts/audit-performance'
import { pathOnly } from '@crawlfoundry/contracts/fetch'
import { AuditDevices } from '@crawlfoundry/contracts/audit-devices'
import { auditPerformance as stored, type Database, type Principal } from '@crawlfoundry/database'
import { workspaceCommand, workspaceQuery, Fault, requireAccess } from './access.ts'
import { personOrGrant } from './person-or-grant.ts'

// Resource counts of one HTML document without parsing it into a tree. Comments
// and script or style bodies are skipped. A crawl keeps only these numbers.
const tags =
  /<!--[\s\S]*?(?:-->|$)|<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)(?:<\/\1\s*>|$)|<(link|img|iframe|body|\/head)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi
const attributes = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g
function read(text: string) {
  const values = new Map<string, string>()
  for (const [, name, double, single, bare] of text.matchAll(attributes))
    if (name && !values.has(name.toLowerCase()))
      values.set(name.toLowerCase(), double ?? single ?? bare ?? '')
  return values
}
const javascript =
  /^(?:|module|text\/javascript|application\/javascript|text\/ecmascript|application\/ecmascript)$/
const fontFile = /\.(?:woff2?|ttf|otf|eot)(?:$|[?#])/i

export function pageResources(html: string, origin: string): PageResources {
  const host = new URL(origin).host
  const counts: PageResources = {
    scripts: 0,
    inlineScripts: 0,
    stylesheets: 0,
    inlineStyles: 0,
    images: 0,
    fonts: 0,
    iframes: 0,
    thirdParty: 0,
    blockingScripts: 0,
    blockingStyles: 0,
    preloads: 0,
  }
  const foreign = (value: string | undefined) => {
    if (!value) return false
    const url = URL.parse(value.trim(), origin + '/')
    return !!url && (url.protocol === 'https:' || url.protocol === 'http:') && url.host !== host
  }
  let head = true
  function countLink(values: ReturnType<typeof read>) {
    const rel = (values.get('rel') ?? '').toLowerCase().split(/\s+/)
    const href = values.get('href')
    if (rel.includes('stylesheet') && !rel.includes('alternate') && href) {
      counts.stylesheets++
      if (foreign(href)) counts.thirdParty++
      const media = (values.get('media') ?? 'all').trim().toLowerCase()
      if (head && !values.has('disabled') && (media === '' || media === 'all' || media === 'screen'))
        counts.blockingStyles++
    }
    if (rel.includes('preload') || rel.includes('modulepreload')) {
      counts.preloads++
      if (values.get('as')?.toLowerCase() === 'font' || (href && fontFile.test(href))) counts.fonts++
    }
  }
  for (const match of html.matchAll(tags)) {
    const element = (match[1] ?? match[4])?.toLowerCase()
    if (!element) continue
    const values = read(match[2] ?? match[5] ?? '')
    if (element === 'body' || element === '/head') head = false
    else if (element === 'script') {
      const type = (values.get('type') ?? '').trim().toLowerCase()
      if (!javascript.test(type)) continue
      const src = values.get('src')
      if (src === undefined) {
        counts.inlineScripts++
        continue
      }
      counts.scripts++
      if (foreign(src)) counts.thirdParty++
      if (head && type !== 'module' && !values.has('async') && !values.has('defer'))
        counts.blockingScripts++
    } else if (element === 'style') {
      counts.inlineStyles++
      counts.fonts += (match[3] ?? '').match(/@font-face\b/gi)?.length ?? 0
    } else if (element === 'link') {
      countLink(values)
    } else {
      head = false
      if (element === 'img') counts.images++
      else counts.iframes++
      if (foreign(values.get('src'))) counts.thirdParty++
    }
  }
  for (const key of resourceKeys) counts[key] = Math.min(32767, counts[key])
  return counts
}

// A page type from its path: the homepage, pages one level deep, and deeper
// pages by their first segment and depth. Numbers never form their own type.
export function templateOf(path: string) {
  // A query never forms its own type: /list?page=2 belongs to /list.
  const parts = pathOnly(path).split('/').filter(Boolean)
  if (!parts.length) return '/'
  if (parts.length === 1) return '/*'
  const first = /^\d+$/.test(parts[0] ?? '') ? ':n' : decodeSafe(parts[0] ?? '').slice(0, 80)
  return '/' + first + '/*'.repeat(Math.min(parts.length - 1, 6))
}
function decodeSafe(part: string) {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

// The homepage (or the first page), then one page per type from the most frequent
// type down, then further pages of the same types. Pages keep crawl order, so the
// first page of a type is the one found earliest from the homepage.
export function labSample(paths: readonly string[], limit: number) {
  const groups = new Map<string, string[]>()
  for (const path of paths) {
    const key = templateOf(path)
    const group = groups.get(key)
    if (group) group.push(path)
    else groups.set(key, [path])
  }
  const ordered = [...groups.values()].sort((a, b) => b.length - a.length)
  const first = paths.includes('/') ? '/' : paths[0]
  const picked = new Set(first ? [first] : [])
  for (let round = 0; picked.size < limit; round++) {
    let added = false
    for (const group of ordered) {
      const path = group[round]
      if (path === undefined) continue
      added = true
      if (picked.size < limit) picked.add(path)
    }
    if (!added) break
  }
  return [...picked]
}

// Lighthouse 10 scoring: log-normal curves (mobile) and weights. Speed Index is
// not measured, so FCP 10, LCP 25, TBT 30 and CLS 25 are scaled to their sum.
const curves = {
  fcp: { p10: 1800, median: 3000, weight: 10 },
  lcp: { p10: 2500, median: 4000, weight: 25 },
  tbt: { p10: 200, median: 600, weight: 30 },
  cls: { p10: 0.1, median: 0.25, weight: 25 },
} as const
function erf(x: number) {
  const sign = Math.sign(x)
  const v = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * v)
  const y =
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
  return sign * (1 - y * Math.exp(-v * v))
}
export function curveScore(metric: keyof typeof curves, value: number) {
  if (value <= 0) return 1
  const { p10, median } = curves[metric]
  const standardized = (Math.log(value / median) * 0.9061938024368232) / -Math.log(p10 / median)
  return Math.min(1, Math.max(0, (1 - erf(standardized)) / 2))
}
export function labScore(values: { fcp: number | null; lcp: number | null; tbt: number; cls: number }) {
  let total = 0
  let weights = 0
  for (const metric of ['fcp', 'lcp', 'tbt', 'cls'] as const) {
    const value = values[metric]
    if (value === null) continue
    total += curveScore(metric, value) * curves[metric].weight
    weights += curves[metric].weight
  }
  return weights ? Math.round((total / weights) * 100) : 0
}

// Largest session window of unexpected layout shifts: gaps below 1 s, at most 5 s.
export function cumulativeShift(shifts: readonly (readonly [number, number])[]) {
  let best = 0
  let current = 0
  let start = 0
  let last = -Infinity
  for (const [at, value] of [...shifts].sort((a, b) => a[0] - b[0])) {
    if (at - last > 1000 || at - start > 5000) {
      current = 0
      start = at
    }
    current += value
    last = at
    best = Math.max(best, current)
  }
  return Math.round(best * 1000) / 1000
}
// Long task time above 50 ms between FCP and TTI (or the end of observation).
export function blockingTime(tasks: readonly (readonly [number, number])[], fcp: number, end: number) {
  let sum = 0
  for (const [start, duration] of tasks) {
    const clipped = Math.min(start + duration, end) - Math.max(start, fcp)
    if (clipped > 50) sum += clipped - 50
  }
  return Math.round(sum)
}
// Time to Interactive as in Lighthouse: the first window of 5 s after FCP with no
// long task and at most two requests in flight. TTI is the end of the last long
// task before that window, or FCP. Undefined until such a window was observed.
export function interactiveAt(
  fcp: number,
  tasks: readonly (readonly [number, number])[],
  requests: readonly (readonly [number, number])[],
  observed: number,
) {
  const ends = tasks.map(([start, duration]) => start + duration).filter((end) => end > fcp)
  for (const begin of [fcp, ...ends.sort((a, b) => a - b)]) {
    const until = begin + 5000
    if (until > observed) return undefined
    if (tasks.some(([start, duration]) => start < until && start + duration > begin)) continue
    const points = requests
      .filter(([start, end]) => start < until && end > begin)
      .flatMap(([start, end]): [number, number][] => [
        [Math.max(start, begin), 1],
        [Math.min(end, until), -1],
      ])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let busy = 0
    let quiet = true
    for (const [, step] of points) if ((busy += step) > 2) quiet = false
    if (quiet) return Math.round(begin)
  }
  return undefined
}

// Five buckets: at most bounds[0], ..., above bounds[3].
export function distribution(
  values: readonly (number | null)[],
  bounds: readonly number[],
): Distribution {
  const measured = values.filter((value): value is number => value !== null).sort((a, b) => a - b)
  const counts = [0, 0, 0, 0, 0]
  for (const value of measured) {
    const index = bounds.findIndex((bound) => value <= bound)
    counts[index < 0 ? 4 : index]!++
  }
  const rank = (q: number) => (measured.length ? measured[Math.ceil(q * measured.length) - 1]! : null)
  return { bounds: [...bounds], counts, median: rank(0.5), p75: rank(0.75), measured: measured.length }
}
const bounds = {
  elapsed: [200, 500, 1000, 2000],
  htmlBytes: [50_000, 100_000, 250_000, 500_000],
  blocking: [0, 1, 3, 6],
  lcp: [2500, 4000, 6000, 10000],
  cls: [0.1, 0.25, 0.5, 1],
  tbt: [200, 600, 1000, 2000],
  fcp: [1800, 3000, 4500, 6000],
  ttfb: [800, 1800, 3000, 5000],
} as const

type Loaded = NonNullable<Awaited<ReturnType<typeof stored.rows>>>
type Transfer = LabMeasurement['transfer']
const transferOf = (lab: Loaded['rows'][number][6]): Transfer | null =>
  (lab?.[0] === 'measured' && LabMeasurement.shape.transfer.safeParse(lab[7]).data) || null
function toRows(data: Loaded): PerformanceRow[] {
  return data.rows.map(([urlId, path, status, elapsed, htmlBytes, counts, lab]) => ({
    urlId: UrlId.parse(urlId),
    path,
    status,
    template: templateOf(path),
    elapsed,
    htmlBytes,
    resources: counts ? stored.resources(counts) : null,
    lab: lab && {
      state: lab[0],
      score: lab[1],
      lcp: lab[2],
      cls: lab[3],
      tbt: lab[4],
      fcp: lab[5],
      ttfb: lab[6],
      weight: transferOf(lab)?.total ?? null,
      // Ninth element since crawl_leniency.sql: when the result was measured.
      measuredAt: z
        .int()
        .positive()
        .nullable()
        .catch(null)
        .parse(lab[8] ?? null),
    },
  }))
}
// Mean bytes per measured page and resource type over the lab sample.
function meanTransfer(data: Loaded): Transfer | null {
  const measured = data.rows.flatMap((row) => {
    const transfer = transferOf(row[6])
    return transfer ? [transfer] : []
  })
  if (!measured.length) return null
  const keys = Object.keys(measured[0]!) as (keyof Transfer)[]
  return Object.fromEntries(
    keys.map((key) => [
      key,
      Math.round(measured.reduce((sum, transfer) => sum + transfer[key], 0) / measured.length),
    ]),
  ) as Transfer
}
const blockingOf = (row: PerformanceRow) =>
  row.resources ? row.resources.blockingScripts + row.resources.blockingStyles : null

export function summarize(data: Loaded, rows = toRows(data)): PerformanceSummary {
  const recorded = rows.filter((row) => row.resources)
  const resources = Object.fromEntries(
    resourceKeys.map((key) => [
      key,
      recorded.length
        ? Math.round(
            (recorded.reduce((sum, row) => sum + (row.resources?.[key] ?? 0), 0) / recorded.length) * 10,
          ) / 10
        : 0,
    ]),
  ) as Record<keyof PageResources, number>
  const groups = new Map<string, number[]>()
  for (const row of rows) {
    const group = groups.get(row.template) ?? []
    group.push(row.elapsed ?? -1)
    groups.set(row.template, group)
  }
  const templates = [...groups]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 20)
    .map(([template, times]) => ({
      template,
      pages: times.length,
      elapsed: distribution(
        times.map((time) => (time < 0 ? null : time)),
        bounds.elapsed,
      ).median,
    }))
  const measured = rows.filter((row) => row.lab?.state === 'measured')
  const failed = rows.filter((row) => row.lab?.state === 'failed').length
  const scores = measured.map((row) => row.lab?.score ?? null)
  const score = distribution(scores, [0, 0, 0, 0]).median
  const lab = data.run
  return {
    pages: rows.length,
    recorded: recorded.length,
    elapsed: distribution(
      rows.map((row) => row.elapsed),
      bounds.elapsed,
    ),
    htmlBytes: distribution(
      rows.map((row) => row.htmlBytes),
      bounds.htmlBytes,
    ),
    blocking: distribution(rows.map(blockingOf), bounds.blocking),
    resources,
    templates,
    lab: {
      state: lab?.state ?? 'disabled',
      pages: lab?.pages ?? data.setting ?? labPages.standard,
      browser: lab?.browser ?? null,
      measured: measured.length,
      failed,
      score,
      status: score === null ? null : labStatus(score),
      lcp: distribution(
        measured.map((row) => row.lab?.lcp ?? null),
        bounds.lcp,
      ),
      cls: distribution(
        measured.map((row) => row.lab?.cls ?? null),
        bounds.cls,
      ),
      tbt: distribution(
        measured.map((row) => row.lab?.tbt ?? null),
        bounds.tbt,
      ),
      fcp: distribution(
        measured.map((row) => row.lab?.fcp ?? null),
        bounds.fcp,
      ),
      ttfb: distribution(
        measured.map((row) => row.lab?.ttfb ?? null),
        bounds.ttfb,
      ),
      transfer: meanTransfer(data),
    },
  }
}

const sorters: Record<string, (row: PerformanceRow) => number | string | null> = {
  elapsed: (row) => row.elapsed,
  html: (row) => row.htmlBytes,
  blocking: blockingOf,
  resources: (row) =>
    row.resources
      ? row.resources.scripts + row.resources.stylesheets + row.resources.images + row.resources.fonts
      : null,
  score: (row) => (row.lab?.score == null ? null : -row.lab.score),
  lcp: (row) => row.lab?.lcp ?? null,
  path: (row) => row.path,
}
// Slowest or heaviest first. Pages without a value follow in report order.
export function sortRows(rows: PerformanceRow[], sort: keyof typeof sorters) {
  const key = sorters[sort] ?? sorters.elapsed!
  return rows
    .map((row, index) => ({ row, index, value: key(row) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null)
        return a.value === b.value ? a.index - b.index : a.value === null ? 1 : -1
      if (typeof a.value === 'string' || typeof b.value === 'string')
        return String(a.value).localeCompare(String(b.value)) || a.index - b.index
      return sort === 'score' ? a.value - b.value : b.value - a.value || a.index - b.index
    })
    .map(({ row }) => row)
}

// The desktop lab values in place of the mobile ones (rule set 13). The crawl values
// stay: the crawl fetched every page as mobile.
function desktopView(data: Loaded): Loaded {
  return {
    ...data,
    rows: data.rows.map((row) => {
      const copy = [...row] as Loaded['rows'][number]
      copy[6] = row[7] ?? null
      return copy
    }),
  }
}

// The figures of one run as the app shows them, mobile unless asked otherwise.
export function performanceSummary(loaded: Loaded, desktop: boolean) {
  const summary = summarize(desktop ? desktopView(loaded) : loaded)
  if (desktop) summary.lab = { ...summary.lab, profile: desktopLabProfile }
  if (loaded.run) summary.lab.desktop = loaded.run.desktop ?? 'none'
  return summary
}
export const performanceRows = (loaded: Loaded, desktop: boolean) =>
  toRows(desktop ? desktopView(loaded) : loaded)

// Signed-in session reads of one run. The database checks scope and publication again.
export async function getAuditPerformance(
  db: Database,
  actor: Principal,
  target: { workspaceId: string; auditId: string },
  params: unknown,
) {
  requireAccess(actor)
  const workspaceId = WorkspaceId.parse(target.workspaceId)
  const auditId = AuditId.parse(target.auditId)
  const query = AuditPerformanceQuery.parse(params)
  return workspaceQuery(db, actor, workspaceId, AuditPerformance, async (tx, s) => {
    const loaded = await stored.rows(tx, s, auditId)
    if (!loaded) return undefined
    const desktop = query.device === 'desktop'
    if (query.part === 'summary')
      return {
        part: query.part,
        workspaceId,
        auditId,
        summary: performanceSummary(loaded, desktop),
      }
    const rows = performanceRows(loaded, desktop)
    const labState = loaded.run?.state ?? 'disabled'
    if (query.part === 'sample') {
      const ids = rows.filter((row) => row.lab?.state === 'measured').map((row) => row.urlId)
      const details = await stored.sample(tx, s, auditId, ids, desktop)
      const measured = details.map(({ urlId, detail }) => {
        if (detail == null) throw new Fault('not_found')
        return { urlId: UrlId.parse(urlId), detail: LabMeasurement.parse(detail) }
      })
      return { part: query.part, workspaceId, auditId, labState, measured }
    }
    if (query.part === 'page') {
      const row = rows.find((candidate) => candidate.urlId === query.urlId)
      if (!row) return undefined
      return {
        part: query.part,
        workspaceId,
        auditId,
        row,
        labState,
        detail: await (desktop ? stored.labDesktop : stored.lab)(tx, s, auditId, row.urlId),
      }
    }
    const page = Number(query.page ?? 1)
    const listed = sortRows(query.lab ? rows.filter((row) => row.lab) : rows, query.sort ?? 'elapsed')
    const slice = listed.slice((page - 1) * performancePageSize, page * performancePageSize)
    if (!slice.length && page > 1) return undefined
    return { part: query.part, workspaceId, auditId, labState, page, total: listed.length, rows: slice }
  })
}

// The desktop view of one run for the Site Audit (rule set 13): the device summary,
// per rule how many pages differ on desktop and the differing desktop values.
export async function getAuditDevices(
  db: Database,
  actor: Principal,
  target: { workspaceId: string; auditId: string },
) {
  requireAccess(actor)
  const workspaceId = WorkspaceId.parse(target.workspaceId)
  const auditId = AuditId.parse(target.auditId)
  return workspaceQuery(db, actor, workspaceId, AuditDevices, async (tx, s) => {
    const value = await stored.devices(tx, s, auditId)
    return value == null ? undefined : AuditDevices.parse(value)
  })
}

export async function getPerformanceSettings(db: Database, actor: Principal, workspaceId: string) {
  personOrGrant(actor)
  const id = WorkspaceId.parse(workspaceId)
  return workspaceQuery(db, actor, id, PerformanceSettings, async (tx, s) => ({
    workspaceId: id,
    labPages: await stored.labPages(tx, s),
  }))
}

// Members who may start crawls change the lab sample for later runs.
export async function setPerformanceSettings(
  db: Database,
  actor: Principal,
  workspaceId: string,
  body: unknown,
) {
  personOrGrant(actor)
  const id = WorkspaceId.parse(workspaceId)
  const { labPages: pages } = PerformanceSettingsInput.parse(body)
  return workspaceCommand(db, actor, id, async (tx, s) => {
    if (!s.writable) throw new Fault('forbidden')
    return PerformanceSettings.parse({
      workspaceId: id,
      labPages: await stored.setLabPages(tx, s, pages),
    })
  })
}
