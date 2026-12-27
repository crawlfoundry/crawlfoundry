import { z } from 'zod'
import { reasonEnum } from './errors.ts'
import { AuditId, UrlId, WorkspaceId } from './access.ts'
import { CrawlPath, ownedPageLimit } from './fetch.ts'

// Site Audit performance (16 Dec 2026). Every crawled HTML page keeps a few
// resource counts read from its markup at no extra request. A small sample of
// pages is then loaded once in a lab browser with a mobile profile.
const count = z.int().min(0).max(32767)
const ms = z.int().min(0).max(600_000)
const bytes = z.int().min(0).max(2_000_000_000)

// Counted in the received HTML. Render-blocking means a script without async,
// defer or module type, or a stylesheet for all media, inside the head.
export const PageResources = z.strictObject({
  scripts: count,
  inlineScripts: count,
  stylesheets: count,
  inlineStyles: count,
  images: count,
  fonts: count,
  iframes: count,
  thirdParty: count,
  blockingScripts: count,
  blockingStyles: count,
  preloads: count,
})
export type PageResources = z.infer<typeof PageResources>
export const resourceKeys = [
  'scripts',
  'inlineScripts',
  'stylesheets',
  'inlineStyles',
  'images',
  'fonts',
  'iframes',
  'thirdParty',
  'blockingScripts',
  'blockingStyles',
  'preloads',
] as const satisfies readonly (keyof PageResources)[]

// Pages measured in the lab per run. The workspace setting raises the sample.
export const labPages = { standard: 10, minimum: 1, maximum: 100 } as const
export const LabPages = z.int().min(labPages.minimum).max(labPages.maximum)
// One mobile profile: 412x823 at 1.75x, 4x CPU slowdown, 562 ms request latency,
// 1.47 Mbit/s down and 0.68 Mbit/s up (DevTools applied slow 4G as in Lighthouse).
export const labProfile = 'mobile-slow4g-v1'
// Rule set 13. The desktop profile measured after every mobile page when instances
// and budget allow: 1350x940 at 1x, no CPU slowdown, 40 ms request latency, 10 Mbit/s
// down and up (Lighthouse desktop preset). Scored with the desktop curves.
export const desktopLabProfile = 'desktop-dense4g-v1'
export const LabProfile = z.enum([labProfile, desktopLabProfile])
export type LabProfile = z.infer<typeof LabProfile>
// Whether the desktop profile of a lab run was measured, cut by the run budget, or
// not measured (no instance, or a run before rule set 13).
export const DesktopLabState = z.enum(['measured', 'partial', 'budget', 'none'])
export type DesktopLabState = z.infer<typeof DesktopLabState>

export const ResourceType = z.enum([
  'document',
  'script',
  'stylesheet',
  'image',
  'font',
  'media',
  'fetch',
  'other',
])
export type ResourceType = z.infer<typeof ResourceType>
// A path of the audited host without query. Null when the path looked private.
const LabPath = z.string().min(1).max(160).nullable()
const Phases = z.strictObject({ ttfb: ms, loadDelay: ms, loadDuration: ms, renderDelay: ms })

// A later run of the same website reuses a measurement (measuredAt) younger than
// this for the same path instead of measuring it again (crawl_leniency.sql).
export const labReuseAge = 86_400_000
export const LabMeasurement = z.strictObject({
  state: z.literal('measured'),
  measuredAt: z.int().positive(),
  // 0-100 from FCP, LCP, TBT and CLS with the Lighthouse 10 curves and weights.
  // Speed Index is not measured, so the four weights are scaled to 100.
  score: z.int().min(0).max(100),
  ttfb: ms.nullable(),
  fcp: ms.nullable(),
  lcp: ms.nullable(),
  cls: z.number().min(0).max(100),
  tbt: ms,
  // Null when the page never stayed quiet for five seconds within the time limit.
  tti: ms.nullable(),
  domContentLoaded: ms.nullable(),
  load: ms.nullable(),
  mainThread: z.strictObject({ total: ms, script: ms, layout: ms, style: ms }),
  longTasks: count,
  domElements: z.int().min(0).max(10_000_000),
  requests: count,
  // Requests to other hosts are not loaded. They are only counted.
  blocked: count,
  transfer: z.strictObject({
    total: bytes,
    document: bytes,
    script: bytes,
    stylesheet: bytes,
    image: bytes,
    font: bytes,
    media: bytes,
    fetch: bytes,
    other: bytes,
  }),
  document: z.strictObject({
    status: z.int().min(100).max(599),
    transfer: bytes,
    html: bytes,
    encoding: z.string().max(40).nullable(),
    cacheControl: z.string().max(200).nullable(),
    protocol: z.string().max(20).nullable(),
  }),
  lcpElement: z.strictObject({ tag: z.string().max(20), path: LabPath }).nullable(),
  lcpPhases: Phases.nullable(),
  diagnostics: z.strictObject({
    renderBlocking: z
      .array(
        z.strictObject({ path: LabPath, type: z.enum(['script', 'stylesheet', 'other']), ms, bytes }),
      )
      .max(20),
    // Static files of the audited host cached for less than 30 days. Null means no lifetime header.
    cache: z
      .array(
        z.strictObject({ path: LabPath, type: ResourceType, bytes, ttl: z.int().min(0).nullable() }),
      )
      .max(20),
    images: z
      .array(
        z.strictObject({
          path: LabPath,
          bytes,
          issue: z.enum(['format', 'oversized', 'lazyLcp']),
          saving: bytes.nullable(),
        }),
      )
      .max(20),
  }),
})
export type LabMeasurement = z.infer<typeof LabMeasurement>
export const labFailureFamily = {
  timeout: 'site',
  blocked: 'site',
  navigation: 'site',
  status: 'site',
  unavailable: 'transient',
  interrupted: 'transient',
} as const
export const LabFailure = reasonEnum(labFailureFamily)
export type LabFailure = z.infer<typeof LabFailure>
export const LabFailed = z.strictObject({ state: z.literal('failed'), reason: LabFailure })
export const LabResult = z.discriminatedUnion('state', [LabMeasurement, LabFailed])
export type LabResult = z.infer<typeof LabResult>
// queued: waiting for the lab browser. running: measuring, page results appear one
// by one. pending: waiting or running, only runs before crawl_leniency.sql.
// disabled: no lab browser at this installation.
export const LabState = z.enum([
  'pending',
  'queued',
  'running',
  'measured',
  'partial',
  'failed',
  'disabled',
  'interrupted',
])
export type LabState = z.infer<typeof LabState>

export const labStatus = (score: number) => (score >= 90 ? 'good' : score >= 50 ? 'improve' : 'poor')
export const LabStatus = z.enum(['good', 'improve', 'poor'])

// Five ordered buckets per distribution. The bounds are part of the response.
const Distribution = z.strictObject({
  bounds: z.array(z.number()).length(4),
  counts: z.array(z.int().min(0).max(ownedPageLimit)).length(5),
  median: z.number().nullable(),
  p75: z.number().nullable(),
  measured: z.int().min(0).max(ownedPageLimit),
})
export type Distribution = z.infer<typeof Distribution>

export const PerformanceRow = z.strictObject({
  urlId: UrlId,
  path: CrawlPath,
  status: z.int(),
  template: z.string().max(200),
  elapsed: ms.nullable(),
  htmlBytes: bytes.nullable(),
  resources: PageResources.nullable(),
  lab: z
    .strictObject({
      state: z.enum(['measured', 'failed']),
      score: z.int().min(0).max(100).nullable(),
      lcp: ms.nullable(),
      cls: z.number().nullable(),
      tbt: ms.nullable(),
      fcp: ms.nullable(),
      ttfb: ms.nullable(),
      // Page weight: every byte the lab transferred for the page. Null when
      // not measured or stored before audit_live_template.sql.
      weight: bytes.nullable(),
      // When this result was measured (UTC ms), possibly by an earlier run of the
      // same website within 24 hours. Null before crawl_leniency.sql.
      measuredAt: z.int().positive().nullable().optional(),
    })
    .nullable(),
})
export type PerformanceRow = z.infer<typeof PerformanceRow>

const Lab = z.strictObject({
  state: LabState,
  pages: LabPages,
  browser: z.string().max(80).nullable(),
  measured: z.int().min(0).max(labPages.maximum),
  failed: z.int().min(0).max(labPages.maximum),
  score: z.int().min(0).max(100).nullable(),
  status: LabStatus.nullable(),
  lcp: Distribution,
  cls: Distribution,
  tbt: Distribution,
  fcp: Distribution,
  ttfb: Distribution,
  // Mean bytes per measured page by resource type over the lab sample. Null
  // without a measured page that recorded them.
  transfer: LabMeasurement.shape.transfer.nullable(),
  // Rule set 13. The profile these values belong to (absent: mobile) and how far the
  // run's desktop pass got. Without a desktop pass the desktop view shows 'none'.
  profile: LabProfile.optional(),
  desktop: DesktopLabState.optional(),
})

export const PerformanceSummary = z.strictObject({
  pages: z.int().min(0).max(ownedPageLimit),
  recorded: z.int().min(0).max(ownedPageLimit),
  elapsed: Distribution,
  htmlBytes: Distribution,
  blocking: Distribution,
  // Mean per recorded page.
  resources: z.record(z.enum(resourceKeys), z.number().min(0)),
  templates: z
    .array(
      z.strictObject({ template: z.string().max(200), pages: z.int().min(1), elapsed: ms.nullable() }),
    )
    .max(20),
  lab: Lab,
})
export type PerformanceSummary = z.infer<typeof PerformanceSummary>

export const performanceSorts = [
  'elapsed',
  'html',
  'blocking',
  'resources',
  'score',
  'lcp',
  'path',
] as const
export const PerformanceSort = z.enum(performanceSorts)
export const performancePageSize = 100
// device: the desktop lab values (rule set 13). Absent means mobile.
const device = z.literal('desktop').optional()
export const AuditPerformanceQuery = z.discriminatedUnion('part', [
  z.strictObject({ part: z.literal('summary'), device }),
  z.strictObject({ part: z.literal('sample'), device }),
  z.strictObject({
    part: z.literal('pages'),
    sort: PerformanceSort.optional(),
    page: z
      .string()
      .regex(/^(?:[1-9][0-9]?)$/)
      .optional(),
    lab: z.literal('1').optional(),
    device,
  }),
  z.strictObject({ part: z.literal('page'), urlId: UrlId, device }),
])
export type AuditPerformanceQuery = z.infer<typeof AuditPerformanceQuery>

const Base = z.strictObject({
  workspaceId: WorkspaceId,
  auditId: AuditId,
  labState: LabState.optional(),
})
export const AuditPerformance = z.discriminatedUnion('part', [
  Base.extend({ part: z.literal('summary'), summary: PerformanceSummary }),
  Base.extend({
    part: z.literal('sample'),
    measured: z.array(z.strictObject({ urlId: UrlId, detail: LabMeasurement })).max(labPages.maximum),
  }),
  Base.extend({
    part: z.literal('pages'),
    page: z.int().min(1),
    total: z.int().min(0).max(ownedPageLimit),
    rows: z.array(PerformanceRow).max(performancePageSize),
  }),
  Base.extend({
    part: z.literal('page'),
    row: PerformanceRow,
    detail: LabResult.nullable(),
  }),
])
export type AuditPerformance = z.infer<typeof AuditPerformance>

export const PerformanceSettings = z.strictObject({ workspaceId: WorkspaceId, labPages: LabPages })
export type PerformanceSettings = z.infer<typeof PerformanceSettings>
export const PerformanceSettingsInput = z.strictObject({ labPages: LabPages })

export function labWorking(state: LabState | undefined) {
  return state === 'pending' || state === 'queued' || state === 'running'
}

export function blockingFiles(sample: { urlId: UrlId; detail: Pick<LabMeasurement, 'diagnostics'> }[]) {
  const files = new Map<
    string,
    {
      type: string
      bytes: number
      first: UrlId
      delays: Map<UrlId, number>
    }
  >()
  for (const { urlId, detail } of sample) {
    for (const item of detail.diagnostics.renderBlocking) {
      const key = item.path ?? ''
      const entry = files.get(key) ?? {
        type: item.type,
        bytes: item.bytes,
        first: urlId,
        delays: new Map<UrlId, number>(),
      }
      entry.delays.set(urlId, Math.max(item.ms, entry.delays.get(urlId) ?? 0))
      files.set(key, entry)
    }
  }
  const rows = [...files]
    .map(([path, { delays, ...file }]) => {
      const ms = [...delays.values()].sort((a, b) => a - b)
      return { ...file, path, pages: ms.length, median: ms[Math.floor((ms.length - 1) / 2)]! }
    })
    .sort((a, b) => b.pages - a.pages || b.median - a.median)
  const hidden = rows.find((row) => !row.path)
  return hidden && rows.indexOf(hidden) >= 6 ? [...rows.slice(0, 5), hidden] : rows.slice(0, 6)
}
