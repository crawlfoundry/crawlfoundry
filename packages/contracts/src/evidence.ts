import { z } from 'zod'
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
  ProofPath,
  auditPageLimit,
  pageHtmlBytes,
} from './fetch.ts'
import { siteHostLimit } from './site-hosts.ts'
import { SearchValue, Window } from './analytics.ts'
import { DashboardSpan, PeriodBinding, SearchResult } from './monitoring.ts'
import { PeriodSelection } from './sources.ts'
import { Phrase, PublicPage, SerpType } from './keywords.ts'
import { WebsiteDomain } from './settings.ts'

export const Rule = z.enum([
  'title_missing',
  'title_multiple',
  'heading_missing',
  'heading_multiple',
  'description_missing',
  'description_multiple',
  'language_missing',
  'alt_missing',
  'noindex',
  'canonical_multiple',
  'jsonld_malformed',
  'http_error',
  // Rule set 4. Relations between measured pages of the same run.
  'canonical_target',
  'hreflang_target',
  'hreflang_return',
  'title_duplicate',
  'description_duplicate',
  'heading_duplicate',
  'content_duplicate',
  'redirect_chain',
  'meta_refresh',
  'content_thin',
  // Rule set 5. Derived from the fetched page, its robots header and the
  // measured pages of the same run. No additional request.
  'title_long',
  'title_short',
  'description_long',
  'description_short',
  'title_heading_same',
  'text_encoding',
  'robots_nofollow',
  'canonical_missing',
  'hreflang_invalid',
  'hreflang_self',
  'sitemap_noindex',
  'sitemap_canonical',
  'html_large',
  'link_broken',
  'link_redirect',
  'link_noindex',
  'link_canonical',
  'link_nofollow',
  'anchor_empty',
  'anchor_generic',
  'anchor_conflict',
  'link_body_missing',
  'links_orphan',
  'links_weak',
  'image_unsized',
  'mixed_content',
  'form_insecure',
  'link_script',
  'structured_fields',
  'structured_untyped',
  // Rule set 9. Response headers, answer time, viewport, sitemap membership,
  // outgoing links and text amount of the stored observation. No additional request.
  'hsts_missing',
  'security_headers',
  'response_slow',
  'response_very_slow',
  'viewport_missing',
  'sitemap_missing',
  'links_dead_end',
  'content_short',
  'content_script_only',
  // Rule set 10. Status of external link targets (one bounded check per run),
  // sitemap entries, click depth, link graph and more parser counts.
  'external_link_broken',
  'external_link_redirect',
  'external_link_insecure',
  'external_anchor_empty',
  'link_environment',
  'link_redirect_broken',
  'link_self',
  'links_navigation_only',
  'depth_high',
  'sitemap_redirect',
  'sitemap_error',
  'sitemap_blocked',
  'sitemap_unreadable',
  'hreflang_duplicate',
  'hreflang_default',
  'hreflang_canonical',
  'dom_large',
  // Rule set 11. Raw HTML against the rendered DOM of pages a site crawl rendered
  // (render-rules.ts). Only pages with render facts can raise them.
  'rendered_content_delta',
  'rendered_metadata_delta',
  'rendered_links_delta',
  'render_script_error',
  'render_resource_blocked',
  // Rule set 12. Plain http pages of the crawled hosts (host-rules.ts): the http
  // address answers or leads elsewhere instead of redirecting to https, the redirect
  // is temporary, and links to the site's own pages over http.
  'http_redirect_missing',
  'http_redirect_temporary',
  'link_http_internal',
  // Rule set 13. The mobile version Google indexes against the desktop version of the
  // same page (device-rules.ts). Only pages the crawl also fetched as desktop carry
  // device facts, the viewport rule reads the page itself.
  'device_content_delta',
  'device_metadata_delta',
  'device_structured_missing',
  'device_links_missing',
  'mobile_alternate_invalid',
  'viewport_fixed',
])
export type Rule = z.infer<typeof Rule>
// Earlier versions remain comparable for unchanged rules. See audit_rule_template.sql.
// Rule set 6 counts repeated links once and reports main text below 150 words.
// Rule set 7 keeps the rules and widens the evidence: id-like paths and punctuation,
// assets with a cut query, 50 assets per kind and every language alternate.
// Rule set 8 also checks page URLs with a normalized query (pageLink) and resolves
// canonical and language links with a query. Every rule stays comparable.
// Rule set 9 adds the rules from hsts_missing on. Earlier runs could not check them,
// so a comparison leaves them out (rule_set_nine.sql). Every other rule stays comparable.
// Rule set 10 adds the rules from external_link_broken on (rule_set_ten.sql) and
// judges a page that fell back from rendering by its delivered HTML.
// Rule set 11 adds the rules from rendered_content_delta on (rule_set_eleven.sql).
// They compare only between runs of rule set 11. Every other rule stays comparable.
// Rule set 12 adds the rules from http_redirect_missing on (rule_set_twelve.sql) and
// counts http links to the site itself as link_http_internal instead of
// external_link_insecure. Those three compare only between runs of rule set 12.
// Rule set 13 fetches pages with a mobile user agent and adds the rules from
// device_content_delta on (rule_set_thirteen.sql). They compare only between runs of
// rule set 13. Every other rule stays comparable.
export const ruleVersion = 13
// Rule set 10. Clicks from the homepage from which a page counts as deep. Common
// guidance keeps important pages within three clicks.
export const deepClicks = 4
// Rule set 10. Elements of one document. Lighthouse flags a DOM above 1,400 elements.
export const largeDomElements = 1400
// Rule set 9. Time to the first byte of the HTML answer, measured by the crawler.
// web.dev rates up to 800 ms good and above 1,800 ms poor.
export const slowResponseMs = { warning: 800, error: 1800 } as const
// Rule set 9. Indexable text below this many words is a notice when it is not thin.
export const shortContentWords = 300
// Review thresholds in Unicode code points and UTF-8 bytes. Character counts
// alone do not prove a truncated search result.
export const titleRange = { min: 10, max: 60 } as const
export const descriptionRange = { min: 50, max: 160 } as const
export const largeHtmlBytes = 500_000
// A notice is stored and counted as a warning. It only groups review hints.
export const RuleLevel = z.enum(['error', 'warning', 'info'])
export type RuleLevel = z.infer<typeof RuleLevel>
const notices = new Set<Rule>([
  'title_long',
  'title_short',
  'description_long',
  'description_short',
  'title_heading_same',
  'robots_nofollow',
  'canonical_missing',
  'hreflang_invalid',
  'hreflang_self',
  'link_nofollow',
  'anchor_generic',
  'anchor_conflict',
  'link_body_missing',
  'links_weak',
  'image_unsized',
  'link_script',
  'security_headers',
  'sitemap_missing',
  'content_short',
  'external_link_redirect',
  'external_link_insecure',
  'external_anchor_empty',
  'link_self',
  'links_navigation_only',
  'depth_high',
  'hreflang_default',
  'dom_large',
  'http_redirect_temporary',
  'viewport_fixed',
])
export const RuleCategory = z.enum([
  'reach',
  'index',
  'meta',
  'content',
  'links',
  'images',
  'structured',
  'security',
])
export type RuleCategory = z.infer<typeof RuleCategory>
const categories: Record<Rule, RuleCategory> = {
  http_error: 'reach',
  redirect_chain: 'reach',
  meta_refresh: 'reach',
  html_large: 'reach',
  noindex: 'index',
  robots_nofollow: 'index',
  canonical_multiple: 'index',
  canonical_target: 'index',
  canonical_missing: 'index',
  hreflang_target: 'index',
  hreflang_return: 'index',
  hreflang_invalid: 'index',
  hreflang_self: 'index',
  sitemap_noindex: 'index',
  sitemap_canonical: 'index',
  title_missing: 'meta',
  title_multiple: 'meta',
  title_duplicate: 'meta',
  title_long: 'meta',
  title_short: 'meta',
  title_heading_same: 'meta',
  description_missing: 'meta',
  description_multiple: 'meta',
  description_duplicate: 'meta',
  description_long: 'meta',
  description_short: 'meta',
  language_missing: 'meta',
  text_encoding: 'meta',
  heading_missing: 'content',
  heading_multiple: 'content',
  heading_duplicate: 'content',
  content_duplicate: 'content',
  content_thin: 'content',
  link_broken: 'links',
  link_redirect: 'links',
  link_noindex: 'links',
  link_canonical: 'links',
  link_nofollow: 'links',
  anchor_empty: 'links',
  anchor_generic: 'links',
  anchor_conflict: 'links',
  link_body_missing: 'links',
  links_orphan: 'links',
  links_weak: 'links',
  alt_missing: 'images',
  image_unsized: 'images',
  jsonld_malformed: 'structured',
  structured_fields: 'structured',
  structured_untyped: 'structured',
  mixed_content: 'security',
  form_insecure: 'security',
  link_script: 'security',
  hsts_missing: 'security',
  security_headers: 'security',
  response_slow: 'reach',
  response_very_slow: 'reach',
  viewport_missing: 'meta',
  sitemap_missing: 'index',
  links_dead_end: 'links',
  content_short: 'content',
  content_script_only: 'content',
  external_link_broken: 'links',
  external_link_redirect: 'links',
  external_link_insecure: 'security',
  external_anchor_empty: 'links',
  link_environment: 'links',
  link_redirect_broken: 'reach',
  link_self: 'links',
  links_navigation_only: 'links',
  depth_high: 'links',
  sitemap_redirect: 'index',
  sitemap_error: 'index',
  sitemap_blocked: 'index',
  sitemap_unreadable: 'index',
  hreflang_duplicate: 'index',
  hreflang_default: 'index',
  hreflang_canonical: 'index',
  dom_large: 'reach',
  rendered_content_delta: 'content',
  rendered_metadata_delta: 'index',
  rendered_links_delta: 'links',
  render_script_error: 'reach',
  render_resource_blocked: 'reach',
  http_redirect_missing: 'security',
  http_redirect_temporary: 'security',
  link_http_internal: 'security',
  device_content_delta: 'content',
  device_metadata_delta: 'index',
  device_structured_missing: 'structured',
  device_links_missing: 'links',
  mobile_alternate_invalid: 'index',
  viewport_fixed: 'meta',
}
export const ruleCategory = (rule: Rule) => categories[rule]
export const Placement = z.enum(['navigation', 'footer', 'content'])
export type Placement = z.infer<typeof Placement>
// Excerpts are untrusted public text. Omit links, credentials, query strings and long identifiers.
export function safeExcerpt(value: string | undefined) {
  if (!value) return null
  const text = value
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim()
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
export const Severity = z.enum(['error', 'warning'])
export const ruleSeverity = (rule: Rule) =>
  rule === 'title_missing' ||
  rule === 'canonical_multiple' ||
  rule === 'http_error' ||
  rule === 'canonical_target' ||
  rule === 'link_broken' ||
  rule === 'form_insecure' ||
  rule === 'response_very_slow'
    ? ('error' as const)
    : ('warning' as const)
export const ruleLevel = (rule: Rule): RuleLevel => (notices.has(rule) ? 'info' : ruleSeverity(rule))
const issueData = z.strictObject({ rule: Rule, severity: Severity })
export const Issue = issueData.refine((v) => v.severity === ruleSeverity(v.rule))
export type Issue = z.infer<typeof Issue>
// Only vocabulary labels from this list may cross the capture boundary.
// Custom types, property values, identifiers and contexts stay in the document.
export const StructuredType = z.enum([
  'Article',
  'BlogPosting',
  'NewsArticle',
  'BreadcrumbList',
  'ListItem',
  'ItemList',
  'WebPage',
  'WebSite',
  'CollectionPage',
  'ContactPage',
  'AboutPage',
  'ProfilePage',
  'Organization',
  'LocalBusiness',
  'OnlineStore',
  'Restaurant',
  'Hotel',
  'Store',
  'Brand',
  'Person',
  'PostalAddress',
  'GeoCoordinates',
  'Place',
  'Product',
  'ProductGroup',
  'Offer',
  'AggregateOffer',
  'MerchantReturnPolicy',
  'OfferShippingDetails',
  'Review',
  'AggregateRating',
  'Rating',
  'Service',
  'FAQPage',
  'QAPage',
  'Question',
  'Answer',
  'HowTo',
  'HowToStep',
  'Recipe',
  'Event',
  'Course',
  'JobPosting',
  'ImageObject',
  'VideoObject',
  'AudioObject',
  'SoftwareApplication',
  'MobileApplication',
  'Book',
  'Movie',
  'CreativeWork',
  'Dataset',
  'SearchAction',
  'ContactPoint',
  'MedicalWebPage',
  'TouristTrip',
])
export type StructuredType = z.infer<typeof StructuredType>
// A profile check is a local field hint. It cannot change an audit finding
// or satisfy a recheck. Property values and object references never cross
// this boundary.
export const FieldHint = z.enum([
  'Product.name',
  'Product.offers',
  'Product.offers.price',
  'Product.offers.priceCurrency',
  'BreadcrumbList.itemListElement',
  'BreadcrumbList.position',
  'BreadcrumbList.name',
  'BreadcrumbList.item',
  'Event.name',
  'Event.location',
  'Event.startDate',
  'Event.previousStartDate',
  'Recipe.name',
  'Recipe.image',
  'VideoObject.name',
  'VideoObject.thumbnailUrl',
  'VideoObject.uploadDate',
  'LocalBusiness.name',
  'LocalBusiness.address',
])
export type FieldHint = z.infer<typeof FieldHint>
export const supportedProfiles = [
  'Product',
  'BreadcrumbList',
  'Event',
  'Recipe',
  'VideoObject',
  'LocalBusiness',
] as const satisfies readonly StructuredType[]
const profileCount = z
  .int()
  .min(0)
  .max(8192 * supportedProfiles.length)
export const FieldChecks = z
  .strictObject({
    version: z.literal(1),
    checked: profileCount,
    limited: profileCount,
    affected: profileCount,
    hints: z.partialRecord(FieldHint, profileCount.positive()),
  })
  .refine((value) => {
    const counts = Object.values(value.hints)
    return (
      value.affected <= value.checked + value.limited &&
      counts.every((n) => n <= value.affected) &&
      counts.reduce((sum, n) => sum + n, 0) >= value.affected
    )
  })
export type FieldChecks = z.infer<typeof FieldChecks>
export const StructuredFacts = z
  .strictObject({
    blocks: z.int().min(0).max(50000),
    malformed: z.int().min(0).max(64),
    untyped: z.int().min(0).max(64),
    skipped: z.int().min(0).max(50000),
    entities: z.int().min(0).max(8192),
    unknown: z.int().min(0).max(8192),
    types: z.array(StructuredType).max(StructuredType.options.length),
    profiles: FieldChecks.optional(),
    // Typed entities per listed type. An entity with two listed types counts
    // for both. Absent for pages measured by an older parser.
    counts: z.partialRecord(StructuredType, z.int().min(1).max(8192)).optional(),
  })
  .refine(
    (f) =>
      (!f.counts ||
        (Object.keys(f.counts).length === f.types.length &&
          f.types.every((type) => f.counts?.[type] !== undefined))) &&
      f.malformed + f.untyped + f.skipped <= f.blocks &&
      f.unknown <= f.entities &&
      (!f.profiles ||
        (((!f.profiles.checked && !f.profiles.affected) || (!f.malformed && !f.skipped)) &&
          f.profiles.checked + f.profiles.limited <=
            (f.entities - f.unknown) *
              supportedProfiles.filter((type) => f.types.includes(type)).length &&
          Object.keys(f.profiles.hints).every((key) =>
            f.types.some((type) => key.startsWith(type + '.')),
          ))) &&
      new Set(f.types).size === f.types.length,
  )
export type StructuredFacts = z.infer<typeof StructuredFacts>
const count = z.int().min(0).max(50000)
export const TechnicalFacts = z
  .strictObject({
    canonical: z.enum(['none', 'self', 'internal', 'external', 'multiple', 'unresolved']),
    canonicalPath: CrawlPath.nullable(),
    lang: z
      .string()
      .regex(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/)
      .nullable(),
    alternates: count,
    invalidAlternates: count,
    defaultAlternate: z.boolean(),
    nofollow: z.boolean(),
    viewport: z.boolean(),
    images: count,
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
    // Links with a javascript:, vbscript: or data: address.
    scriptLinks: count.positive().optional(),
    // Crawl log. Milliseconds from the page request to its complete answer, and the
    // security headers present: 1 HSTS, 2 CSP, 4 nosniff, 8 X-Frame-Options,
    // 16 Referrer-Policy. Absent for older runs and non-HTTP sources.
    elapsed: z.int().min(0).max(86_400_000).optional(),
    headers: z.int().min(0).max(31).optional(),
    // The final answer of a public crawl (see PageResponse). Absent for older runs.
    response: PageResponse.optional(),
    // Rule set 10. Language codes with two or more different alternate URLs, and
    // the number of elements in the document, stored only above largeDomElements.
    duplicateAlternates: count.positive().optional(),
    elements: z.int().min(0).max(400_000).optional(),
    // Rule set 13. A viewport meta tag without width=device-width, and a link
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
  pages: z.int().min(2).max(auditPageLimit),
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
// Rule set 6. A repeated link enters the target and nofollow counts only of the
// first page in crawl order that carries it. That page lists its problem
// targets in `repeated` with the number of pages that carry the same link.
export const LinkFacts = z.strictObject({
  body: z.int().min(0).max(pageLinkLimit).optional(),
  empty: linkCount.optional(),
  generic: linkCount.optional(),
  nofollow: linkCount.optional(),
  conflicts: linkCount.optional(),
  broken: linkCount.optional(),
  redirected: linkCount.optional(),
  noindex: linkCount.optional(),
  canonical: linkCount.optional(),
  incoming: z.int().min(0).max(auditPageLimit).optional(),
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
  status: z.int().min(100).max(599).optional(),
})
export type ExternalProof = z.infer<typeof ExternalProof>
export const ExternalFacts = z
  .strictObject({
    links: z.int().min(0).max(pageLinkLimit),
    checked: z.int().min(0).max(pageLinkLimit).optional(),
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
    .max(auditPageLimit * 2),
  blocked: z
    .int()
    .min(0)
    .max(auditPageLimit * 2),
  files: z.int().min(0).max(1000),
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
    .max(auditPageLimit * 2)
    .optional(),
  listing: SitemapAudit.optional(),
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
    })
    .optional(),
  titles: z.int().nonnegative(),
  title: snippet.nullable(),
  headings: z.int().nonnegative(),
  descriptions: z.int().nonnegative(),
  description: snippet.nullable(),
  language: z.boolean(),
  missingAlt: z.int().nonnegative(),
  noindex: z.boolean(),
  canonicals: z.int().nonnegative(),
})
export type Observations = z.infer<typeof Observations>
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
        : p.status >= 400 &&
          p.facts === null &&
          p.outgoing === 0 &&
          p.issues.length === 1 &&
          p.issues[0]?.rule === 'http_error'),
  )
export type PageRecord = z.infer<typeof PageRecord>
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
    pages: z.array(PageRecord).min(1).max(auditPageLimit),
    links: z.array(Edge).max(runLinkLimit),
  })
  .refine(
    (d) =>
      new Set(d.pages.map((p) => (p.host ?? 0) + ' ' + p.path)).size === d.pages.length &&
      new Set(d.hosts).size === (d.hosts?.length ?? 0) &&
      d.pages.every((p) => p.host === undefined || p.host <= (d.hosts?.length ?? 0)) &&
      d.links.reduce((total, e) => total + e.occurrences.length, 0) <= runLinkLimit &&
      new Set(d.links.map((e) => e.from + '/' + e.to + '/' + e.placement)).size === d.links.length &&
      d.links.every((e) => e.from < d.pages.length && e.to < d.pages.length),
  )
export type CrawlData = z.infer<typeof CrawlData>
export const ExportAnalysis = z.strictObject({
  details: CrawlData,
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
export const CheckedPage = z.strictObject({
  urlId: UrlId,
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
export const Evidence = z.discriminatedUnion('state', [
  z.strictObject({ ...proofTime, state: z.literal('expired') }),
  z.strictObject({
    ...proofTime,
    state: z.literal('retained'),
    auditId: AuditId,
    checkedAt: z.int().positive(),
    outcome: Outcome,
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
})
export type SearchWorkPackage = z.infer<typeof SearchWorkPackage>
export const ActionPackage = z.union([
  WorkPackage.extend({ kind: z.literal('audit').optional(), assignment: WorkAssignment.optional() }),
  SearchWorkPackage,
])
export type ActionPackage = z.infer<typeof ActionPackage>
export const ActionList = WorkList.extend({ packages: z.array(ActionPackage).max(workListLimit) })
export type ActionList = z.infer<typeof ActionList>

// Work derived from data the workspace already stored. Reading it never
// purchases anything. A follow-up reads a newer stored observation of the
// same subject. A null position or URL records that the subject was no
// longer found in that observation.
export const DataSource = z.enum(['ranking', 'gap', 'link', 'market', 'spam'])
export type DataSource = z.infer<typeof DataSource>
const rank = z.int().min(1).max(100)
export const DataSnapshot = z.discriminatedUnion('source', [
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
  z.strictObject({
    ...proofTime,
    state: z.literal('retained'),
    checkedAt: z.int().positive(),
    outcome: z.union([z.literal('baseline'), dataChange]),
    snapshot: DataSnapshot,
  }),
])
export type DataEvidence = z.infer<typeof DataEvidence>
export const DataWorkPackage = WorkPackage.omit({ requiresNewBaseline: true }).extend({
  kind: z.literal('data'),
  source: DataSource,
  before: DataEvidence,
  after: DataEvidence.nullable(),
  state: z.union([z.enum(['open', 'declined', 'waiting', 'expired']), dataChange]),
})
export type DataWorkPackage = z.infer<typeof DataWorkPackage>
export const DataWorkList = WorkList.extend({
  packages: z.array(DataWorkPackage).max(workListLimit),
  created: z.int().nonnegative().max(openWorkLimit).optional(),
})
export type DataWorkList = z.infer<typeof DataWorkList>
export const CreateDataWork = z.strictObject({})
export const ChangeDataWork = z.strictObject({
  action: z.enum(['applied', 'declined', 'measure']),
  revision: Revision,
})
export type ChangeDataWork = z.infer<typeof ChangeDataWork>
