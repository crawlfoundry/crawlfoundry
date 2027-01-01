import { z } from 'zod'
import { foldWhitespace } from './whitespace.ts'
import { AuditId, WorkspaceId, Site, Revision, PackageId, UrlId } from './access.ts'
import { AuditSummary } from './audit.ts'
import { PageRelations, proofLimit } from './page-relations.ts'
import { RenderFailure } from './render.ts'
export { RenderGroup, RenderMode, RenderReason, RenderSummary, renderGroupLimit } from './render.ts'
import {
  CrawlPath,
  ExternalUrl,
  PagePath,
  PageResponse,
  RobotDirectives,
  ProofPath,
  ownedPageLimit,
  pageHtmlBytes,
} from './fetch.ts'
import { siteHostLimit } from './site-hosts.ts'
import { SearchValue, Window } from './analytics.ts'
import { DashboardSpan, PeriodBinding, SearchResult } from './monitoring.ts'
import { PeriodSelection } from './sources.ts'
import { Phrase, PublicPage, SerpType } from './keywords.ts'
import { WebsiteDomain } from './settings.ts'
import { AgentWork } from './agents.ts'

import { Rule, Severity, ruleSeverity } from './audit-rules.ts'
export * from './audit-rules.ts'
import { StructuredFacts, StructuredType, pageCountLimit } from './structured-facts.ts'
export * from './structured-facts.ts'

export const Placement = z.enum(['navigation', 'footer', 'content'])
export type Placement = z.infer<typeof Placement>
// Excerpts are untrusted public text. Omit links, credentials, query strings and long identifiers.
export function safeExcerpt(value: string | undefined) {
  if (!value) return null
  const text = foldWhitespace(value.normalize('NFKC'), 'excerpt').trim()
  if (
    !text ||
    /[@=]|(?:https?|mailto|tel|data):|\?\S|%[0-9a-f]{2}|\b(?:token|secret|password|passwort|api[ _-]?key|bearer|session|signature)\b|[A-Za-z0-9_-]{32}|\d{10}/i.test(
      text,
    )
  )
    return null
  return (
    text
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd() || null
  )
}
const snippet = z
  .string()
  .max(160)
  .refine((v) => v === safeExcerpt(v))
const issueData = z.strictObject({ rule: Rule, severity: Severity })
export const Issue = issueData.refine((v) => v.severity === ruleSeverity(v.rule))
export type Issue = z.infer<typeof Issue>
const count = z.int().min(0).max(pageCountLimit)
export const technicalCounters = [
  'alternates',
  'invalidAlternates',
  'duplicateAlternates',
  'images',
  'emptyAlt',
  'unsizedImages',
  'lazyImages',
  'scripts',
  'stylesheets',
  'mixed',
  'forms',
  'scriptLinks',
] as const
export const TechnicalFacts = z
  .strictObject({
    canonical: z.enum(['none', 'self', 'internal', 'external', 'multiple', 'unresolved']),
    canonicalPath: CrawlPath.nullable(),
    canonicalProblem: z.enum(['invalid', 'outside', 'unchecked']).optional(),
    invalidLanguage: z.literal(true).optional(),
    alternateSources: z
      .array(z.enum(['html', 'http', 'sitemap']))
      .max(3)
      .optional(),
    incompleteAlternates: z.literal(true).optional(),
    lang: z
      .string()
      .regex(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/)
      .nullable(),
    alternates: count,
    invalidAlternates: count,
    defaultAlternate: z.boolean(),
    nofollow: z.boolean(),
    robots: z
      .strictObject({
        meta: RobotDirectives.optional(),
        header: RobotDirectives.optional(),
      })
      .optional(),
    viewport: z.boolean(),
    viewportWidth: z.enum(['missing', 'invalid']).optional(),
    invalidRefresh: z.literal(true).optional(),
    misplacedTitles: count.positive().optional(),
    misplacedDescriptions: count.positive().optional(),
    images: count,
    fallbackImages: count.positive().optional(),
    assetsIncomplete: z.literal(true).optional(),
    clipped: z.array(z.enum(technicalCounters)).min(1).max(technicalCounters.length).optional(),
    emptyAlt: count,
    unsizedImages: count,
    lazyImages: count,
    scripts: count,
    stylesheets: count,
    titleChars: z.int().nonnegative(),
    descriptionChars: z.int().nonnegative(),
    // Rule set 4 records a meta refresh. Older parsers never set it.
    refresh: z.literal(true).optional(),
    // Rule set 5. Absent counters and flags mean zero or false for that parser
    // and unknown for an older one. The byte size is always recorded.
    bytes: z.int().min(0).max(pageHtmlBytes).optional(),
    titleHeading: z.literal(true).optional(),
    encoding: z.literal(true).optional(),
    selfAlternate: z.literal(true).optional(),
    // On an HTTPS page: subresources requested over HTTP and forms posting to HTTP.
    mixed: count.positive().optional(),
    forms: count.positive().optional(),
    // Script addresses and navigation without an address.
    clickLinks: count.positive().optional(),
    scriptLinks: count.positive().optional(),
    // Crawl log. Milliseconds from the page request to its complete answer, and the
    // security checks: 1 HSTS, 2 CSP, 4 nosniff, 8 frame protection,
    // 16 Referrer-Policy. Absent for older runs and non-HTTP sources.
    elapsed: z.int().min(0).max(86_400_000).optional(),
    headers: z.int().min(0).max(31).optional(),
    // The final answer of a public crawl (see PageResponse). Absent for older runs.
    response: PageResponse.optional(),
    previousTtfb: z.int().nonnegative().optional(),
    // Rule set 10. Language codes with two or more different alternate URLs, and
    // the number of elements in the document, stored only above largeDomElements.
    duplicateAlternates: count.positive().optional(),
    elements: z.int().min(0).max(400_000).optional(),
    // Rule set 13. A numeric viewport width, and a link
    // rel=alternate with a media query naming the separate mobile address of the page.
    viewportFixed: z.literal(true).optional(),
    mobileAlternate: z.literal(true).optional(),
  })
  .refine(
    (f) =>
      (f.canonical === 'internal') === (f.canonicalPath !== null) &&
      Math.max(f.emptyAlt, f.unsizedImages, f.lazyImages) <= f.images,
  )
export type TechnicalFacts = z.infer<typeof TechnicalFacts>
export const pageLinkLimit = 1_000
const linkCount = z.int().positive().max(pageLinkLimit)
// Rule set 6. A repeated link is one that a page carries only in navigation or
// footer, or a content link to a target that at least a fifth of the pages
// (minimum three) link from their content, such as a cookie notice.
export const repeatedLinkShare = 0.2
export const repeatedLinkMinimum = 3
export const repeatedLinkLimit = 10
export const RepeatedLinkState = z.enum(['broken', 'redirect', 'noindex', 'canonical', 'nofollow'])
export type RepeatedLinkState = z.infer<typeof RepeatedLinkState>
// A problem target of a repeated link and the number of pages that carry it.
export const RepeatedLink = z.strictObject({
  path: ProofPath,
  pages: z.int().min(2).max(ownedPageLimit),
  states: z
    .array(RepeatedLinkState)
    .min(1)
    .max(RepeatedLinkState.options.length)
    .refine((items) => new Set(items).size === items.length),
})
// Rule set 5. Internal link counts of one page. `body` exists only when every
// in-scope link of the page was captured, so a zero is conclusive. Target
// counts compare distinct link addresses with the measured pages of the run.
// `incoming` counts distinct measured source pages and exists only when every
// measured page kept its complete link list. The start page has none.
// Repeated targets and the first nofollow declaration are grouped separately.
// nofollowOccurrences keeps the source count before grouping. incomingMinimum
// is a lower bound when not all possible sources were measured.
export const LinkFacts = z.strictObject({
  body: z.int().min(0).max(pageLinkLimit).optional(),
  targetsChecked: z.literal(true).optional(),
  other: z.literal(true).optional(),
  empty: linkCount.optional(),
  generic: linkCount.optional(),
  nofollow: linkCount.optional(),
  nofollowOccurrences: linkCount.optional(),
  conflicts: linkCount.optional(),
  broken: linkCount.optional(),
  redirected: linkCount.optional(),
  noindex: linkCount.optional(),
  canonical: linkCount.optional(),
  incoming: z.int().min(0).max(ownedPageLimit).optional(),
  incomingMinimum: z.int().min(0).max(ownedPageLimit).optional(),
  repeated: z.array(RepeatedLink).min(1).max(repeatedLinkLimit).optional(),
  // Rule set 9. The complete link list of an unscoped run holds no link to another page.
  none: z.literal(true).optional(),
  // Rule set 10. Targets whose redirect failed (loop, more than five hops, no
  // target or another website), counted like `broken`. Content links to the page
  // itself. Set with `incoming` when every measured link to the page sits in
  // navigation or footer.
  loops: linkCount.optional(),
  self: linkCount.optional(),
  navigationOnly: z.literal(true).optional(),
  // Rule set 12. Distinct links to pages of the site itself over plain http.
  http: linkCount.optional(),
})
export type LinkFacts = z.infer<typeof LinkFacts>
// Stored link observations per run, about 50 per page at the largest page limit.
// Shared menu and footer blocks are stored once per batch, so this bounds memory
// and the publication document rather than the logical graph. The derived link
// analysis (data.link_graph_of in audit_link_metrics.sql) reads these blocks as up
// to 2,000,000 logical links, 400 per page at the largest page limit. Both bounds
// are deliberate: this one caps what a run captures, that one what one read expands.
export const runLinkLimit = 250_000
// Rule set 10. External link targets of one page after the run's status check.
// `links`: distinct external addresses of the page, `checked`: with a measured
// answer. Absent `checked` means the check did not run. Counts without a check
// (insecure, environment, empty) come from the parser.
const externalState = z.enum(['broken', 'redirect', 'insecure', 'environment', 'unverified'])
export const ExternalProof = z.strictObject({
  url: ExternalUrl,
  state: externalState,
  reason: z.enum(['loop', 'missing', 'open', 'dns', 'robots', 'policy']).optional(),
  measuredAt: z.int().nonnegative().optional(),
  status: z.int().min(100).max(599).optional(),
})
export type ExternalProof = z.infer<typeof ExternalProof>
export const ExternalFacts = z
  .strictObject({
    links: z.int().min(0).max(pageLinkLimit),
    checked: z.int().min(0).max(pageLinkLimit).optional(),
    oldestMeasurement: z.int().nonnegative().optional(),
    broken: linkCount.optional(),
    redirected: linkCount.optional(),
    unverified: linkCount.optional(),
    insecure: linkCount.optional(),
    environment: linkCount.optional(),
    empty: linkCount.optional(),
    proof: z.array(ExternalProof).min(1).max(proofLimit).optional(),
  })
  .refine(
    (f) =>
      (f.checked ?? 0) + (f.unverified ?? 0) <= f.links &&
      (f.broken ?? 0) + (f.redirected ?? 0) <= (f.checked ?? 0),
  )
export type ExternalFacts = z.infer<typeof ExternalFacts>
// Rule set 10. Sitemap entries of the run, stored on the homepage: listed URLs that
// answered with an error or failed, listed URLs robots.txt blocks, and declared or
// child sitemap files that could not be read. Up to proofLimit example paths each.
export const SitemapAudit = z.strictObject({
  errors: z
    .int()
    .min(0)
    .max(ownedPageLimit * 2),
  blocked: z
    .int()
    .min(0)
    .max(ownedPageLimit * 2),
  files: z.int().min(0).max(1000),
  transport: z.int().positive().max(ownedPageLimit).optional(),
  unknownPolicy: z.int().positive().max(ownedPageLimit).optional(),
  otherScheme: z.int().positive().optional(),
  errorPaths: z.array(ProofPath).max(proofLimit).optional(),
  blockedPaths: z.array(ProofPath).max(proofLimit).optional(),
  filePaths: z.array(ProofPath).max(proofLimit).optional(),
})
export type SitemapAudit = z.infer<typeof SitemapAudit>
// Rule set 11. Why a site crawl rendered a page: a sample of its template, its template
// needed rendering, a control sample of a template that did not, a quick rule (empty
// app shell, text only from scripts, noscript notice, framework marker) or every page.
export const RenderWhy = z.enum(['sample', 'template', 'control', 'quick', 'all'])
export type RenderWhy = z.infer<typeof RenderWhy>
const renderCount = z.int().positive().max(1_000_000)
// Rule set 11. Raw HTML against the rendered DOM of one page. A rendered value is
// stored only where it differs from the raw facts of the page, so an unchanged page
// keeps a few bytes. Never rendered markup or text beyond the usual excerpts.
// `added`: internal link targets only in the rendered DOM, `unknown` of those the run
// never checked. `blocked`: same-site scripts robots.txt refused. `unserved`: requests
// the networkless replay could not answer, such as other hosts or API calls.
export const RenderFacts = z.strictObject({
  why: RenderWhy,
  failure: RenderFailure.optional(),
  ms: z.int().min(0).max(600_000).optional(),
  deadline: z.literal(true).optional(),
  rawElements: z.int().min(0).max(400_000).optional(),
  elements: z.int().min(0).max(400_000).optional(),
  incomplete: z.literal(true).optional(),
  linksLimited: z.literal(true).optional(),
  structuredLimited: z.literal(true).optional(),
  removed: linkCount.optional(),
  title: snippet.nullable().optional(),
  titles: z.int().min(0).max(1000).optional(),
  noindex: z.boolean().optional(),
  canonical: z.enum(['none', 'self', 'internal', 'external', 'multiple', 'unresolved']).optional(),
  canonicalPath: CrawlPath.nullable().optional(),
  headings: z.int().min(0).max(50_000).optional(),
  words: z.int().min(0).max(10_000_000).optional(),
  links: z.int().min(0).max(pageLinkLimit).optional(),
  added: linkCount.optional(),
  addedPaths: z.array(ProofPath).min(1).max(proofLimit).optional(),
  unknown: linkCount.optional(),
  structured: z.int().min(0).max(8192).optional(),
  redirect: z.literal(true).optional(),
  errors: renderCount.optional(),
  hydration: renderCount.optional(),
  blocked: renderCount.optional(),
  blockedPaths: z.array(ProofPath).min(1).max(proofLimit).optional(),
  unserved: renderCount.optional(),
})
export type RenderFacts = z.infer<typeof RenderFacts>
// Rule set 12. The plain http address of a page, checked once per run (http-probe.ts)
// for the homepage of each crawled host and for pages other pages link over http.
// 'redirect': a permanent redirect (301, 308) to https of the site. 'temporary': a
// 302, 303 or 307 to https. 'served': the http address answers itself. 'elsewhere':
// it leads to another http address or another website. 'unverified': no usable answer.
export const HttpFacts = z.strictObject({
  state: z.enum(['redirect', 'temporary', 'served', 'elsewhere', 'unverified']),
  status: z.int().min(100).max(599).optional(),
})
export type HttpFacts = z.infer<typeof HttpFacts>
// Rule set 13. Why the crawl also fetched the desktop version of a page: a sample
// of its template, its template differed, a control sample, the page answered with
// Vary: User-Agent, or the mobile request was redirected to another host (a separate
// mobile address) and the page facts are those of the desktop version.
export const DeviceWhy = z.enum(['sample', 'template', 'control', 'vary', 'separate'])
export type DeviceWhy = z.infer<typeof DeviceWhy>
// Rule set 13. The desktop version of one page against the mobile version the page
// facts describe. Only differing desktop values are kept, like RenderFacts, so a page
// whose versions agree stores a few bytes and both devices read the same facts.
// `added`: internal link targets only the desktop version has (missing on mobile).
// `gained`/`lost`: rules the desktop version raises or clears against the mobile one,
// for the desktop view of counts. `failure`: the desktop request gave no page.
export const DeviceFacts = z.strictObject({
  why: DeviceWhy,
  failure: z.enum(['unreachable', 'redirect', 'robots', 'oversize', 'unsupported']).optional(),
  status: z.int().min(200).max(599).optional(),
  linksLimited: z.literal(true).optional(),
  structuredLimited: z.literal(true).optional(),
  missingType: StructuredType.optional(),
  contentLimited: z.literal(true).optional(),
  missingWords: z.int().positive().max(8192).optional(),
  importantLink: z.literal(true).optional(),
  title: snippet.nullable().optional(),
  titles: z.int().min(0).max(1000).optional(),
  description: snippet.nullable().optional(),
  noindex: z.boolean().optional(),
  canonical: z.enum(['none', 'self', 'internal', 'external', 'multiple', 'unresolved']).optional(),
  canonicalPath: CrawlPath.nullable().optional(),
  headings: z.int().min(0).max(50_000).optional(),
  words: z.int().min(0).max(10_000_000).optional(),
  links: z.int().min(0).max(pageLinkLimit).optional(),
  added: linkCount.optional(),
  addedPaths: z.array(ProofPath).min(1).max(proofLimit).optional(),
  structured: z.int().min(0).max(8192).optional(),
  viewport: z.boolean().optional(),
  gained: z.array(Rule).min(1).max(Rule.options.length).optional(),
  lost: z.array(Rule).min(1).max(Rule.options.length).optional(),
})
export type DeviceFacts = z.infer<typeof DeviceFacts>
export const Observations = z.strictObject({
  http: HttpFacts.optional(),
  // Rule set 15. The page answers 200 with the text of an error page, like at least one
  // other page of the run. `errorText`: no other page of the run repeats it.
  soft404: z.literal(true).optional(),
  errorText: z.literal(true).optional(),
  failedRedirects: z
    .strictObject({
      chains: count,
      listed: count,
      examples: z
        .array(
          z.strictObject({
            path: ProofPath,
            hops: z.int().min(1).max(5),
            status: z.int().min(400).max(599),
            listed: z.boolean(),
          }),
        )
        .max(proofLimit),
    })
    .optional(),
  // Rule set 13. Present only for a page the crawl also fetched as desktop.
  device: DeviceFacts.optional(),
  // Absent means captured with an older parser. An empty set is an observation.
  relations: PageRelations.optional(),
  renderFailure: RenderFailure.optional(),
  // Rule set 11. Present only for a page the site crawl rendered.
  render: RenderFacts.optional(),
  sitemap: z.enum(['added', 'unchanged', 'limited', 'unavailable']).optional(),
  fromSitemap: z.literal(true).optional(),
  // The page or a path redirecting to it is listed in a sitemap the run read.
  inSitemap: z.literal(true).optional(),
  // Rule set 9. The run read complete sitemaps with entries and neither this page nor a
  // path redirecting to it is listed. Set by the crawl next to inSitemap.
  unlisted: z.literal(true).optional(),
  // Rule set 10. Click depth from the homepage of a links run, only for a page its
  // links reached. Listed paths that redirect to this page. Sitemap entries on the
  // homepage. External link targets.
  depth: z.int().min(0).max(100).optional(),
  listedRedirects: z
    .int()
    .positive()
    .max(ownedPageLimit * 2)
    .optional(),
  listing: SitemapAudit.optional(),
  sitemapTargetsChecked: z.boolean().optional(),
  external: ExternalFacts.optional(),
  structured: StructuredFacts.optional(),
  technical: TechnicalFacts.optional(),
  links: LinkFacts.optional(),
  content: z
    .strictObject({
      words: z.int().nonnegative(),
      sentences: z.int().nonnegative(),
      paragraphs: z.int().nonnegative(),
      paragraphWords: z.int().nonnegative().optional(),
      longestParagraph: z.int().nonnegative(),
      subheadings: z.int().nonnegative(),
      lists: z.int().nonnegative(),
      // The counters cover a declared main area only.
      main: z.literal(true).optional(),
      uncertainWords: z.literal(true).optional(),
    })
    .optional(),
  titles: z.int().nonnegative(),
  title: snippet.nullable(),
  headings: z.int().nonnegative(),
  heading: snippet.nullable().optional(),
  descriptions: z.int().nonnegative(),
  description: snippet.nullable(),
  language: z.boolean(),
  missingAlt: z.int().nonnegative(),
  noindex: z.boolean(),
  canonicals: z.int().nonnegative(),
})
export type Observations = z.infer<typeof Observations>

export function indexable(facts: Observations) {
  const canonical = facts.technical?.canonical
  return !facts.noindex && (!canonical || canonical === 'none' || canonical === 'self')
}
export const PageRecord = z
  .strictObject({
    path: CrawlPath,
    // Plan 13a. The page lies on CrawlData.hosts[host - 1], absent on the run's own
    // origin. Paths inside the facts of such a page are paths of that host.
    host: z.int().min(1).max(siteHostLimit).optional(),
    status: z.int().min(200).max(599),
    facts: Observations.nullable(),
    outgoing: z.int().min(0).max(pageLinkLimit),
    issues: z.array(Issue).max(Rule.options.length),
  })
  .refine(
    (p) =>
      new Set(p.issues.map((i) => i.rule)).size === p.issues.length &&
      (p.status === 200
        ? p.facts !== null && !p.issues.some((i) => i.rule === 'http_error')
        : (p.status === 204 || p.status >= 400) &&
          p.facts === null &&
          p.outgoing === 0 &&
          p.issues.length === Number(p.status !== 204) &&
          p.issues.every((i) => i.rule === 'http_error')),
  )
export type PageRecord = z.infer<typeof PageRecord>
// Large reports pass through several checks. Keep the parsed record immutable
// so unchanged pages can be shared. A changed page always goes through PageRecord.
const checkedPages = new WeakSet<PageRecord>()
function freezeRecord(value: unknown) {
  if (!value || typeof value !== 'object') return
  for (const child of Object.values(value)) freezeRecord(child)
  Object.freeze(value)
}
const reportPages = z
  .array(z.union([z.custom<PageRecord>((value) => checkedPages.has(value as PageRecord)), PageRecord]))
  .min(1)
  .max(ownedPageLimit)
  .transform((pages) => {
    if (pages.length > auditDetailPages)
      for (const page of pages) {
        if (checkedPages.has(page)) continue
        freezeRecord(page)
        checkedPages.add(page)
      }
    return pages
  })
export const Occurrence = z.strictObject({
  flags: z.int().min(0).max(7),
  anchor: snippet.nullable(),
  // Older observations conflate hidden and empty labels. Only the parser
  // can confirm the absence of both text and an alternative label.
  emptyAnchor: z.boolean().nullable().optional(),
  requested: CrawlPath.nullable(),
})
export type Occurrence = z.infer<typeof Occurrence>
export const Edge = z.strictObject({
  from: z.int().nonnegative(),
  to: z.int().nonnegative(),
  placement: Placement,
  occurrences: z.array(Occurrence).min(1).max(pageLinkLimit),
})
export type Edge = z.infer<typeof Edge>
// Check each edge before keeping it. Only these immutable lists can be shared
// by the crawl, its checkpoints and the receipt. JSON always takes the full schema.
const checkedEdges = new WeakSet<Edge[]>()
export function checkedLinks(edges: Iterable<Edge>) {
  const links: Edge[] = []
  const singles = new Map<number, Occurrence[]>()
  for (const value of edges) {
    const edge = Edge.parse(value)
    const single = edge.occurrences.length === 1 && edge.occurrences[0]
    const known = singles.get(edge.to)
    const prior = known?.[0]
    if (
      single &&
      known &&
      prior &&
      prior.flags === single.flags &&
      prior.anchor === single.anchor &&
      prior.requested === single.requested &&
      prior.emptyAnchor === single.emptyAnchor
    )
      edge.occurrences = known
    else {
      for (const occurrence of edge.occurrences) Object.freeze(occurrence)
      Object.freeze(edge.occurrences)
      if (single) singles.set(edge.to, edge.occurrences)
    }
    Object.freeze(edge)
    links.push(edge)
  }
  Object.freeze(links)
  if (links.length <= runLinkLimit) checkedEdges.add(links)
  return links
}

function validLinks(links: Edge[], pages: number) {
  const keys = new Set<number>()
  const placements = Placement.options
  let total = 0
  for (const edge of links) {
    total += edge.occurrences.length
    if (total > runLinkLimit || edge.from >= pages || edge.to >= pages) return false
    const pair = edge.from * pages + edge.to
    keys.add(pair * placements.length + placements.indexOf(edge.placement))
  }
  return keys.size === links.length
}

export const CrawlData = z
  .strictObject({
    rendering: z.enum(['rendered', 'fallback']).optional(),
    ruleVersion: z.int().positive(),
    normalization: z.int().positive(),
    // Plan 13a. Further hosts of a crawl across subdomains, numbered from 1.
    hosts: z
      .array(
        z
          .string()
          .max(253)
          .regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/),
      )
      .min(1)
      .max(siteHostLimit - 1)
      .optional(),
    pages: reportPages,
    links: z.union([
      z.custom<Edge[]>((value) => checkedEdges.has(value as Edge[])),
      z.array(Edge).max(runLinkLimit),
    ]),
  })
  .refine(
    (d) =>
      new Set(d.pages.map((p) => (p.host ?? 0) + ' ' + p.path)).size === d.pages.length &&
      new Set(d.hosts).size === (d.hosts?.length ?? 0) &&
      d.pages.every((p) => p.host === undefined || p.host <= (d.hosts?.length ?? 0)) &&
      validLinks(d.links, d.pages.length),
  )
export type CrawlData = z.infer<typeof CrawlData>
export const AuditProfiles = z.array(z.string().max(5000).nullable()).max(ownedPageLimit)
export const ExportAnalysis = z.strictObject({
  details: CrawlData,
  profiles: AuditProfiles.optional(),
  coverage: AuditSummary.shape.coverage,
})
export type ExportAnalysis = z.infer<typeof ExportAnalysis>
export const Finding = issueData.extend({
  urlId: UrlId,
  path: CrawlPath,
  // A static export establishes availability of a file, never a remote HTTP response.
  status: z.int().min(200).max(599).nullable(),
  from: CrawlPath.nullable(),
  fromUrlId: UrlId.nullable().default(null),
  requested: CrawlPath.nullable().default(null),
  placement: Placement.nullable(),
  count: z.int().nonnegative(),
  excerpt: snippet.nullable(),
})
export type Finding = z.infer<typeof Finding>
export const PageHost = z
  .string()
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/)
  .optional()
export function pageAddress({ host, path }: { host?: string | undefined; path: string }) {
  return host ? 'https://' + host + path : path
}
export const CheckedPage = z.strictObject({
  urlId: UrlId,
  host: PageHost,
  path: CrawlPath,
  status: Finding.shape.status,
  incoming: z.int().nonnegative(),
  outgoing: z.int().nonnegative(),
  findings: z.array(Finding).max(Rule.options.length),
})
export const auditDetailPages = 100
export const AuditDetails = z.strictObject({
  summary: AuditSummary,
  expiresAt: z.int().positive(),
  ruleVersion: z.int().positive(),
  normalization: z.int().positive(),
  // A bounded first page in crawl order. Larger runs use the paginated URL list.
  pages: z.array(CheckedPage).min(1).max(auditDetailPages),
})
export type AuditDetails = z.infer<typeof AuditDetails>
export const ListTarget = z.strictObject({ workspaceId: WorkspaceId })
export const PackageTarget = z.strictObject({ workspaceId: WorkspaceId, packageId: PackageId })
export type PackageTarget = z.infer<typeof PackageTarget>
export const CreatePackage = z.strictObject({ auditId: AuditId, urlId: UrlId, rule: Rule })
export type CreatePackage = z.infer<typeof CreatePackage>
export const Decision = z.enum(['applied', 'declined'])
export type Decision = z.infer<typeof Decision>
export const DecidePackage = z.strictObject({ decision: Decision, revision: Revision.optional() })
export type DecidePackage = z.infer<typeof DecidePackage>
export const ChangeExample = z.strictObject({
  field: z.enum(['title', 'description']),
  value: z
    .string()
    .trim()
    .min(1)
    .max(150)
    .regex(/^[^<>\p{Cc}]+$/u),
})
export type ChangeExample = z.infer<typeof ChangeExample>
export const Updated = z.strictObject({ workspaceId: WorkspaceId, revision: Revision })
export const ProofValue = Finding.extend({
  host: PageHost,
  domain: Site.shape.domain,
  source: AuditSummary.shape.source,
  coverage: AuditSummary.shape.coverage,
  ruleVersion: z.int().positive(),
  normalization: z.int().positive(),
  pageLimit: AuditSummary.shape.pageLimit,
  criterion: z.enum(['valid_response', 'rule_passes']),
})
export type ProofValue = z.infer<typeof ProofValue>
const proofTime = { evidenceId: z.uuid(), expiresAt: z.int().positive() }
const Outcome = z.enum(['baseline', 'fixed', 'still_present', 'not_checked', 'not_comparable'])
export type Outcome = z.infer<typeof Outcome>
const RepairGroup = z.strictObject({
  pageCount: z.int().min(2),
  pages: z.array(z.string()).min(2).max(5),
  remaining: z.int().nonnegative().optional(),
})
export type RepairGroup = z.infer<typeof RepairGroup>
export const Evidence = z.discriminatedUnion('state', [
  z.strictObject({ ...proofTime, state: z.literal('expired') }),
  z.strictObject({
    ...proofTime,
    state: z.literal('retained'),
    auditId: AuditId,
    checkedAt: z.int().positive(),
    outcome: Outcome,
    group: RepairGroup.optional(),
    snapshot: ProofValue.nullable(),
  }),
])
export type Evidence = z.infer<typeof Evidence>
export const WorkPackage = z.strictObject({
  requiresNewBaseline: z.literal(true).optional(),
  packageId: PackageId,
  workspaceId: WorkspaceId,
  revision: Revision,
  createdAt: z.int().positive(),
  decision: Decision.nullable(),
  decidedAt: z.int().positive().nullable(),
  before: Evidence,
  after: Evidence.nullable(),
  state: z.enum([
    'open',
    'declined',
    'waiting',
    'fixed',
    'still_present',
    'not_checked',
    'not_comparable',
    'expired',
  ]),
})
export type WorkPackage = z.infer<typeof WorkPackage>
// Open work packages per website across audit, Search Console and data work.
// Applied and declined packages do not count. A list shows every open package
// first and fills the remainder with the most recent decisions.
export const openWorkLimit = 200
export const workListLimit = 300
export const WorkList = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision,
  packages: z.array(WorkPackage).max(workListLimit),
})
export type WorkList = z.infer<typeof WorkList>

// Only interactive workspace sessions may see the team and Search Console rows.
// Audit readers keep the narrower WorkPackage and WorkList contracts above.
const member = z.strictObject({ id: z.uuid(), name: z.string().min(1).max(150) })
export const WorkTeam = z.strictObject({
  workspaceId: WorkspaceId,
  members: z.array(member),
})
export const ManageWork = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('assign'), member: member.shape.id, revision: Revision }),
  z.strictObject({ action: z.literal('approve'), revision: Revision }),
  z.strictObject({ action: z.literal('measure'), revision: Revision }),
])
export type ManageWork = z.infer<typeof ManageWork>
export const WorkAssignment = z.strictObject({
  name: member.shape.name.nullable(),
  approvedBy: member.shape.name.nullable(),
  approvedAt: z.int().positive().nullable(),
  mine: z.boolean(),
})
export const CreateSearchWork = z
  .strictObject({
    key: PeriodBinding,
    span: DashboardSpan,
    period: Window,
    selection: PeriodSelection.extend({ group: z.enum(['page', 'queryPage']) }),
  })
  .refine(({ selection, span }) => !selection.saved || selection.saved.span === span)
export type CreateSearchWork = z.infer<typeof CreateSearchWork>
const searchChange = z.enum(['improved', 'unchanged', 'worse'])
const searchSnapshot = z.strictObject({
  url: z
    .string()
    .max(1024)
    .refine((value) => {
      const url = URL.parse(value)
      return (
        !!url &&
        url.href === value &&
        /^https?:$/.test(url.protocol) &&
        !url.search &&
        !url.hash &&
        !url.port &&
        !url.username &&
        !url.password &&
        PagePath.safeParse(url.pathname).success
      )
    }),
  query: SearchResult.shape.name.nullable(),
  criterion: z.enum(['clicks', 'position']),
  span: DashboardSpan,
  period: Window,
  values: SearchValue,
  previous: z.strictObject({ period: Window, values: SearchValue }).nullable(),
})
export const SearchEvidence = z.discriminatedUnion('state', [
  z.strictObject({ ...proofTime, state: z.literal('expired') }),
  z.strictObject({
    ...proofTime,
    state: z.literal('retained'),
    checkedAt: z.int().positive(),
    outcome: z.union([z.literal('baseline'), searchChange]),
    snapshot: searchSnapshot,
  }),
])
export type SearchEvidence = z.infer<typeof SearchEvidence>
export const SearchWorkPackage = WorkPackage.omit({ requiresNewBaseline: true }).extend({
  kind: z.literal('search'),
  assignment: WorkAssignment,
  before: SearchEvidence,
  after: SearchEvidence.nullable(),
  state: z.union([z.enum(['open', 'declined', 'waiting', 'expired']), searchChange]),
  agentWork: AgentWork.optional(),
})
export type SearchWorkPackage = z.infer<typeof SearchWorkPackage>
export const ActionPackage = z.union([
  WorkPackage.extend({
    kind: z.literal('audit').optional(),
    assignment: WorkAssignment.optional(),
    agentWork: AgentWork.optional(),
  }),
  SearchWorkPackage,
])
export type ActionPackage = z.infer<typeof ActionPackage>
export const ActionList = WorkList.extend({ packages: z.array(ActionPackage).max(workListLimit) })
export type ActionList = z.infer<typeof ActionList>

// Work derived from data the workspace already stored. Reading it never
// purchases anything. A follow-up reads a newer stored observation of the
// same subject. A null position or URL records that the subject was no
// longer found in that observation.
export const DataSource = z.enum([
  'ranking',
  'gap',
  'link',
  'market',
  'spam',
  'answer_lab',
  'study',
  'comparison',
])
export type DataSource = z.infer<typeof DataSource>
const rank = z.int().min(1).max(100)
export const StudyFinding = z.strictObject({
  source: z.literal('study'),
  url: PublicPage,
  rival: WebsiteDomain,
  subject: z.string().min(1).max(80),
  strategy: z.string().min(1).max(200),
  check: z.string().min(1).max(1200),
  evidence: z
    .array(
      z.strictObject({
        url: PublicPage,
        day: z.iso.date(),
        label: z.string().min(1).max(300),
        value: z.number().nullable(),
        // Estimated visits a month, or keywords in the top ten where no estimate exists.
        unit: z.enum(['visits', 'terms']).nullable(),
      }),
    )
    .min(1)
    .max(5),
})
export type StudyFinding = z.infer<typeof StudyFinding>
export const DataSnapshot = z.discriminatedUnion('source', [
  StudyFinding,
  z.strictObject({
    source: z.literal('comparison'),
    number: z.int().positive(),
    url: PublicPage.nullable(),
    question: z.string().min(1).max(80),
    topic: z.string().min(1).max(64),
  }),
  z.strictObject({
    source: z.literal('answer_lab'),
    number: z.int().positive(),
    url: PublicPage,
    question: z.string().min(1).max(400),
    speaker: z.string().max(200).nullable(),
    search: z.string().min(1).max(400),
    gap: z.enum(['open', 'amount', 'duration', 'unclear', 'long', 'evidence', 'date']),
    rank: z.int().positive().nullable(),
    passage: z.string().max(200),
    cited: z.boolean().nullable(),
  }),
  z.strictObject({
    source: z.literal('ranking'),
    keyword: Phrase,
    url: PublicPage.nullable(),
    position: rank.nullable(),
  }),
  z.strictObject({
    source: z.literal('gap'),
    keyword: Phrase,
    rival: WebsiteDomain,
    url: PublicPage.nullable(),
    position: rank.nullable(),
    volume: z.int().nonnegative().nullable(),
  }),
  z.strictObject({
    source: z.literal('link'),
    url: PublicPage,
    status: z.int().min(100).max(599),
    links: z.int().nonnegative(),
  }),
  // A keyword of the own domain profile: positions 4 to 10 (striking), page two,
  // result page elements that push the top-ten result down (feature) or a
  // linking strength below the result page average (authority, Page rank 0-1000).
  z.strictObject({
    source: z.literal('market'),
    signal: z.enum(['striking', 'pageTwo', 'feature', 'authority']),
    keyword: Phrase,
    url: PublicPage.nullable(),
    position: rank.nullable(),
    volume: z.int().nonnegative().optional(),
    traffic: z.int().nonnegative().optional(),
    features: z.array(SerpType).max(12).optional(),
    own: z.number().min(0).max(1000).optional(),
    average: z.number().min(0).max(1000).optional(),
  }),
  // A referring domain with a supplier spam score of 60 or more (0-100).
  z.strictObject({
    source: z.literal('spam'),
    domain: WebsiteDomain,
    spam: z.int().min(0).max(100).nullable(),
    links: z.int().nonnegative(),
  }),
])
export type DataSnapshot = z.infer<typeof DataSnapshot>
const dataChange = z.enum(['improved', 'unchanged', 'worse'])
export const DataEvidence = z.discriminatedUnion('state', [
  z.strictObject({ ...proofTime, state: z.literal('expired') }),
  // The purchase does not cover the way a program reads it. The app shows it.
  z.strictObject({ ...proofTime, state: z.literal('withheld') }),
  z.strictObject({
    ...proofTime,
    state: z.literal('retained'),
    checkedAt: z.int().positive(),
    outcome: z.union([z.literal('baseline'), dataChange]),
    snapshot: DataSnapshot,
  }),
])
export type DataEvidence = z.infer<typeof DataEvidence>
const targetPage = PublicPage.optional()
export const DataWorkPackage = WorkPackage.omit({ requiresNewBaseline: true }).extend({
  kind: z.literal('data'),
  targetPage,
  review: z.enum(['obsolete', 'changed']).nullable().optional(),
  source: DataSource,
  before: DataEvidence,
  after: DataEvidence.nullable(),
  state: z.union([z.enum(['open', 'declined', 'waiting', 'expired']), dataChange]),
  agentWork: AgentWork.optional(),
})
export type DataWorkPackage = z.infer<typeof DataWorkPackage>
export const DataSuggestion = z.strictObject({
  ref: z.string().regex(/^[a-f0-9]{64}$/),
  checkedAt: z.int().positive(),
  finding: DataSnapshot,
  targetPage,
  loss: z
    .strictObject({
      clicks: z.int().nonnegative(),
      previousClicks: z.int().nonnegative(),
      position: z.number(),
      previousPosition: z.number(),
      from: z.iso.date(),
      to: z.iso.date(),
      previousFrom: z.iso.date(),
      previousTo: z.iso.date(),
    })
    .optional(),
  support: z
    .array(z.strictObject({ checkedAt: z.int().positive(), finding: DataSnapshot }))
    .max(20)
    .optional(),
  benefit: z.enum(['low', 'medium', 'high']).optional(),
})
export const DataPreview = DataSuggestion.extend({
  benefit: DataSuggestion.shape.benefit.unwrap(),
  action: z.string().min(1),
  rationale: z.string().min(1),
})
export type DataPreview = z.infer<typeof DataPreview>
export const DataWorkList = WorkList.extend({
  suggestions: z.array(DataPreview).optional(),
  packages: z.array(DataWorkPackage).max(workListLimit),
  created: z.int().nonnegative().max(openWorkLimit).optional(),
})
export type DataWorkList = z.infer<typeof DataWorkList>
export const CreateDataWork = z.strictObject({
  refs: z
    .array(DataSuggestion.shape.ref)
    .min(1)
    .max(openWorkLimit)
    .refine((refs) => new Set(refs).size === refs.length)
    .optional(),
})
export const ChangeDataWork = z.strictObject({
  action: z.enum(['applied', 'declined', 'measure']),
  revision: Revision,
})
export type ChangeDataWork = z.infer<typeof ChangeDataWork>
