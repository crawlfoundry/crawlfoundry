import { z } from 'zod'
import {
  fileRule,
  indexable,
  ruleAvailable,
  ruleSeverity,
  type Observations,
  type Rule,
} from './evidence.ts'
import { assetIssue, contentWordMinimum, type AssetProof } from './page-relations.ts'
import { DuplicateRule, type PageInsight } from './audit-insights.ts'
import { pathOnly } from './fetch.ts'
import { foreignNote, foreignText } from './content-text.ts'

// Derived page values for the page explorer, the page detail and the agent copy.
// Everything here reads stored observations only and never guesses a value.

// Path segments below the host. "/" is 0, "/a/" and "/a.html" are 1. A query
// never adds a level.
export function urlDepth(path: string) {
  return pathOnly(path).split('/').filter(Boolean).length
}

export const Indexability = z.enum(['indexable', 'noindex', 'canonicalized', 'error', 'unknown'])
export type Indexability = z.infer<typeof Indexability>
// A page counts as indexable only with a successful status, measured facts,
// no noindex and a canonical that does not point elsewhere.
export function indexability(page: Pick<PageInsight, 'status' | 'facts'>): Indexability {
  if (page.status !== null && page.status >= 400) return 'error'
  const facts = page.facts
  if (!facts) return 'unknown'
  if (facts.noindex) return 'noindex'
  const canonical = facts.technical?.canonical
  if (canonical === 'internal' || canonical === 'external') return 'canonicalized'
  return indexable(facts) ? 'indexable' : 'unknown'
}

export const Discovery = z.enum(['start', 'link', 'sitemap', 'unknown'])
export type Discovery = z.infer<typeof Discovery>
// How the crawler reached the page. The entry page has click depth 0. Without
// the link graph, stored incoming links still prove discovery through a link.
export function discovery(page: Pick<PageInsight, 'incoming' | 'facts' | 'graph'>): Discovery {
  if (page.graph?.depth === 0) return 'start'
  if (page.graph ? page.graph.sources > 0 : page.incoming > 0) return 'link'
  if (page.facts?.fromSitemap) return 'sitemap'
  return 'unknown'
}

export function severityCounts(rules: readonly Rule[]) {
  let error = 0
  for (const rule of rules) if (ruleSeverity(rule) === 'error') error++
  return { error, warning: rules.length - error }
}

// Check groups of the page detail. The record type forces every rule of the
// catalog into exactly one group, so a new rule cannot drop out of the detail.
const ruleGroup = {
  http_error: 'crawl',
  noindex: 'crawl',
  robots_nofollow: 'crawl',
  canonical_missing: 'crawl',
  canonical_multiple: 'crawl',
  canonical_target: 'crawl',
  redirect_chain: 'crawl',
  meta_refresh: 'crawl',
  sitemap_noindex: 'crawl',
  sitemap_canonical: 'crawl',
  title_missing: 'content',
  title_multiple: 'content',
  title_duplicate: 'content',
  title_long: 'content',
  title_short: 'content',
  title_heading_same: 'content',
  description_missing: 'content',
  description_multiple: 'content',
  description_duplicate: 'content',
  description_long: 'content',
  description_short: 'content',
  heading_missing: 'content',
  heading_multiple: 'content',
  heading_duplicate: 'content',
  content_duplicate: 'content',
  content_thin: 'content',
  text_encoding: 'content',
  link_broken: 'links',
  link_redirect: 'links',
  link_noindex: 'links',
  link_canonical: 'links',
  link_nofollow: 'links',
  link_script: 'links',
  link_body_missing: 'links',
  links_orphan: 'links',
  links_weak: 'links',
  anchor_empty: 'links',
  anchor_generic: 'links',
  anchor_conflict: 'links',
  alt_missing: 'media',
  image_unsized: 'media',
  html_large: 'media',
  mixed_content: 'media',
  form_insecure: 'media',
  language_missing: 'international',
  hreflang_target: 'international',
  hreflang_return: 'international',
  hreflang_invalid: 'international',
  hreflang_self: 'international',
  jsonld_malformed: 'structured',
  structured_fields: 'structured',
  structured_untyped: 'structured',
  hsts_missing: 'crawl',
  security_headers: 'crawl',
  response_slow: 'crawl',
  response_very_slow: 'crawl',
  sitemap_missing: 'crawl',
  viewport_missing: 'content',
  links_dead_end: 'links',
  content_short: 'content',
  content_script_only: 'content',
  external_link_broken: 'links',
  external_link_redirect: 'links',
  external_link_insecure: 'links',
  external_anchor_empty: 'links',
  link_environment: 'links',
  link_redirect_broken: 'links',
  link_self: 'links',
  links_navigation_only: 'links',
  depth_high: 'links',
  sitemap_redirect: 'crawl',
  sitemap_error: 'crawl',
  sitemap_blocked: 'crawl',
  sitemap_unreadable: 'crawl',
  hreflang_duplicate: 'international',
  hreflang_default: 'international',
  hreflang_canonical: 'international',
  dom_large: 'media',
  rendered_content_delta: 'content',
  rendered_metadata_delta: 'crawl',
  rendered_links_delta: 'links',
  render_script_error: 'crawl',
  render_resource_blocked: 'crawl',
  http_redirect_missing: 'crawl',
  http_redirect_temporary: 'crawl',
  link_http_internal: 'links',
  device_content_delta: 'content',
  device_metadata_delta: 'crawl',
  device_structured_missing: 'structured',
  device_links_missing: 'links',
  mobile_alternate_invalid: 'crawl',
  viewport_fixed: 'content',
  soft_404: 'crawl',
  asset_broken: 'media',
  asset_large: 'media',
  asset_empty: 'media',
  asset_type: 'media',
  asset_cache: 'media',
  asset_slow: 'media',
} as const satisfies Record<Rule, string>
export type CheckGroup = (typeof ruleGroup)[Rule]
export const checkGroupOrder: readonly CheckGroup[] = [
  'crawl',
  'content',
  'links',
  'media',
  'international',
  'structured',
]
// A recorded finding is evidence even when the remaining sample was incomplete.
// For a pass, require the rule's own inputs. Keep data.rule_measured in sync.
export const ruleChecked = (rule: Rule, version: number | null, rendered = true) =>
  ruleAvailable(rule, version) && (!rule.startsWith('render') || rendered)

type CheckFacts = Pick<PageInsight, 'status' | 'facts' | 'issues'>
export type CheckGap = 'page' | 'headers' | 'render' | 'desktop' | 'sample' | 'scope' | 'missing'

function renderGap(rule: Rule, f: Observations): CheckGap | undefined {
  const r = f.render
  if (!r || r.failure || f.renderFailure || r.deadline || r.redirect) return 'render'
  // Missing files or a script error can hide what the page shows a visitor.
  if (r.incomplete || r.blocked || r.unserved || r.errors || r.hydration) return 'sample'
  if (rule === 'rendered_links_delta' && r.linksLimited) return 'sample'
  if (rule === 'render_script_error' && r.ms === undefined) return 'missing'
  if (rule === 'rendered_metadata_delta' && !f.technical) return 'missing'
  if (rule === 'rendered_content_delta' && (f.noindex || !f.content)) return 'scope'
  if (rule === 'rendered_links_delta' && f.links?.body === undefined) return 'sample'
  return undefined
}

function sampleGap(rule: Rule, f: Observations): CheckGap | undefined {
  if (rule.startsWith('render')) return renderGap(rule, f)
  if (rule.startsWith('device_') || rule === 'mobile_alternate_invalid') {
    const d = f.device
    if (!d || d.failure || d.status !== undefined) return 'desktop'
    if ((d.why === 'separate') !== (rule === 'mobile_alternate_invalid')) return 'scope'
    if (rule === 'device_content_delta' && (f.noindex || !f.content)) return 'scope'
    if (rule === 'mobile_alternate_invalid' && !f.technical) return 'missing'
    const cut = {
      device_content_delta: d.contentLimited,
      device_links_missing: d.linksLimited || f.links?.body === undefined,
      device_structured_missing:
        d.structuredLimited || !f.structured || f.structured.skipped || f.structured.malformed,
    }
    return rule in cut && cut[rule as keyof typeof cut] ? 'sample' : undefined
  }
  if (fileRule(rule)) {
    const files = f.relations?.assets
    return files?.length &&
      !f.technical?.assetsIncomplete &&
      files.every((file) => assetIssue(rule, file) === false)
      ? undefined
      : 'sample'
  }
  return 'missing'
}

type GapCheck = (f: Observations) => CheckGap | undefined
type GapChecks = Partial<Record<Rule, GapCheck>>
const unless = (measured: unknown, gap: CheckGap) => (measured ? undefined : gap)
const technicalGap: GapCheck = (f) => unless(f.technical, 'missing')
const always: GapCheck = () => undefined
const listedPage = (f: Observations) =>
  !f.noindex && (f.technical?.canonical === 'none' || f.technical?.canonical === 'self')

const incomingGap =
  (orphan: boolean): GapCheck =>
  (f) => {
    if (f.links?.incoming === undefined) return 'sample'
    return unless(listedPage(f) && (orphan || f.links.incoming), 'scope')
  }
const externalStatusGap: GapCheck = (f) =>
  unless(f.external?.links && f.external.checked === f.external.links, 'sample')
const externalLinkGap: GapCheck = (f) =>
  unless(f.external?.links && f.links?.body !== undefined, 'sample')
const targetGap: GapCheck = (f) => unless(f.links?.targetsChecked, 'sample')
const linkChecks: GapChecks = {
  links_orphan: incomingGap(true),
  links_weak: incomingGap(false),
  links_navigation_only: incomingGap(false),
  depth_high: (f) => unless(listedPage(f) && f.depth !== undefined, 'sample'),
  external_link_broken: externalStatusGap,
  external_link_redirect: externalStatusGap,
  external_link_insecure: externalLinkGap,
  external_anchor_empty: externalLinkGap,
  link_environment: externalLinkGap,
  link_broken: targetGap,
  link_redirect: targetGap,
  link_noindex: targetGap,
  link_canonical: targetGap,
  link_redirect_broken: targetGap,
  link_body_missing: (f) =>
    unless(listedPage(f) && (f.content?.words ?? 0) >= contentWordMinimum && f.links?.body, 'scope'),
  links_dead_end: (f) => unless(listedPage(f) && f.links?.other, 'scope'),
  link_script: technicalGap,
}
const linkGap: GapCheck = (f) => {
  const l = f.links
  if (l?.body === undefined) return 'sample'
  return unless(l.other || l.body || l.self, 'scope')
}

const lengthGap =
  (field: 'titles' | 'descriptions'): GapCheck =>
  (f) =>
    unless(f.technical && f[field] === 1, 'scope')
const duplicateGap =
  (field: 'titles' | 'descriptions' | 'headings'): GapCheck =>
  (f) =>
    unless(listedPage(f) && f[field] === 1, 'scope')
const contentChecks: GapChecks = {
  title_missing: always,
  description_missing: always,
  heading_missing: always,
  title_multiple: (f) => unless(f.titles === 1, 'scope'),
  heading_multiple: (f) => unless(f.headings === 1, 'scope'),
  description_multiple: (f) => unless(f.descriptions === 1, 'scope'),
  title_long: lengthGap('titles'),
  title_short: lengthGap('titles'),
  description_long: lengthGap('descriptions'),
  description_short: lengthGap('descriptions'),
  title_heading_same: (f) => unless(f.technical && f.titles === 1 && f.headings === 1, 'scope'),
  title_duplicate: duplicateGap('titles'),
  description_duplicate: duplicateGap('descriptions'),
  heading_duplicate: duplicateGap('headings'),
  content_duplicate: (f) =>
    unless(listedPage(f) && (f.content?.words ?? 0) >= contentWordMinimum, 'scope'),
  content_thin: (f) => {
    if (f.content?.uncertainWords) return 'sample'
    return unless(
      listedPage(f) && f.content?.main && (f.content.words || !f.technical?.scripts),
      'scope',
    )
  },
  content_short: (f) => {
    if (f.content?.uncertainWords) return 'sample'
    return unless(listedPage(f) && f.content?.words, 'scope')
  },
  content_script_only: (f) => unless(listedPage(f) && f.content?.words, 'scope'),
  viewport_fixed: (f) => {
    if (f.technical?.viewportWidth) return 'missing'
    return unless(f.technical?.viewport, 'scope')
  },
}

const headerGap: GapCheck = (f) => unless(f.technical?.headers !== undefined, 'headers')
const responseGap: GapCheck = (f) => unless(f.technical?.response?.ttfb !== undefined, 'headers')
const sitemapPageGap: GapCheck = (f) => {
  if (!f.fromSitemap) return 'scope'
  return unless(f.technical && f.technical.canonical !== 'unresolved', 'missing')
}
const sitemapRead: GapCheck = (f) => unless(f.sitemap === 'added' || f.sitemap === 'unchanged', 'sample')
const sitemapTargets: GapCheck = (f) =>
  !f.sitemapTargetsChecked || f.listing?.unknownPolicy ? 'sample' : sitemapRead(f)
const crawlChecks: GapChecks = {
  noindex: always,
  hsts_missing: headerGap,
  security_headers: headerGap,
  response_slow: responseGap,
  response_very_slow: responseGap,
  http_redirect_missing: (f) =>
    unless(f.http?.state === 'redirect' || f.http?.state === 'temporary', 'sample'),
  http_redirect_temporary: (f) => unless(f.http?.state === 'redirect', 'sample'),
  canonical_multiple: (f) =>
    unless(
      f.canonicals === 1 &&
        f.technical &&
        ['self', 'internal', 'external'].includes(f.technical.canonical),
      'scope',
    ),
  canonical_missing: (f) =>
    unless(f.technical && !f.noindex && f.technical.canonical !== 'unresolved', 'scope'),
  canonical_target: (f) =>
    unless(f.technical?.canonical === 'self' || f.relations?.canonical === 'ok', 'sample'),
  sitemap_noindex: sitemapPageGap,
  sitemap_canonical: sitemapPageGap,
  sitemap_missing: (f) => unless(f.inSitemap && listedPage(f), 'sample'),
  sitemap_redirect: (f) => unless(f.inSitemap, 'sample'),
  sitemap_error: (f) => (f.listing?.transport ? 'sample' : sitemapTargets(f)),
  sitemap_blocked: sitemapTargets,
  sitemap_unreadable: sitemapRead,
  redirect_chain: (f) => unless(f.relations?.redirects, 'sample'),
  soft_404: (f) => {
    if (!f.content?.words) return 'missing'
    return f.errorText ? 'sample' : undefined
  },
  meta_refresh: (f) => unless(f.technical && !f.technical.invalidRefresh, 'missing'),
}

const imageGap: GapCheck = (f) => unless(f.technical?.images, 'scope')
const alternateGap: GapCheck = (f) => {
  if (f.technical?.incompleteAlternates) return 'sample'
  return unless(f.technical?.alternates || f.technical?.defaultAlternate, 'scope')
}
const languageTargetGap: GapCheck = (f) =>
  unless(f.relations?.hreflang?.checked && !f.relations.unverified, 'sample')
const markupGap: GapCheck = ({ structured: s }) =>
  unless(s?.blocks && !s.skipped && !s.malformed, 'sample')
const otherChecks: GapChecks = {
  alt_missing: imageGap,
  image_unsized: imageGap,
  html_large: (f) => unless(f.technical?.bytes !== undefined, 'missing'),
  dom_large: (f) => {
    const r = f.render
    if (f.renderFailure || r?.failure || r?.deadline || r?.redirect) return 'sample'
    if (r?.errors || r?.blocked || r?.unserved) return 'sample'
    return technicalGap(f)
  },
  language_missing: always,
  hreflang_default: (f) => {
    if (f.technical?.incompleteAlternates) return 'sample'
    return unless(f.technical && f.technical.alternates > 1, 'scope')
  },
  hreflang_self: alternateGap,
  hreflang_invalid: alternateGap,
  hreflang_duplicate: alternateGap,
  hreflang_target: languageTargetGap,
  hreflang_return: languageTargetGap,
  hreflang_canonical: languageTargetGap,
  jsonld_malformed: markupGap,
  structured_untyped: markupGap,
  structured_fields: ({ structured: s }) =>
    unless(!s?.skipped && !s?.malformed && s?.profiles?.checked && !s.profiles.limited, 'sample'),
}

const gapChecks: GapChecks = { ...linkChecks, ...contentChecks, ...crawlChecks, ...otherChecks }
export function checkGap(rule: Rule, page: CheckFacts): CheckGap | undefined {
  if (page.issues.includes(rule)) return undefined
  if (rule === 'http_error') return page.status === 200 ? undefined : 'page'
  const f = page.facts
  if (!f) return 'page'
  if (rule === 'response_slow' && page.issues.includes('response_very_slow')) return 'scope'
  if (rule === 'content_short' && page.issues.includes('content_thin')) return 'scope'
  if (
    rule.startsWith('render') ||
    rule.startsWith('device_') ||
    rule === 'mobile_alternate_invalid' ||
    fileRule(rule)
  )
    return sampleGap(rule, f)
  return (gapChecks[rule] ?? (ruleGroup[rule] === 'links' ? linkGap : technicalGap))(f)
}

export function incomingCheck(page: PageInsight) {
  const count = page.facts?.links?.incoming
  if (
    page.graph?.depth === 0 ||
    (!page.host && page.path === '/') ||
    (!page.graph && count === undefined && page.facts?.depth === 0)
  )
    return 'start'
  if (count === undefined) return (page.graph?.sources ?? page.incoming) ? 'present' : 'sample'
  return count ? 'present' : 'absent'
}

export function checkGroupRules(group: CheckGroup): Rule[] {
  return (Object.keys(ruleGroup) as Rule[]).filter((rule) => ruleGroup[rule] === group)
}

// Fields compared with the same URL of the previous comparable run.
export type PageChange =
  | 'status'
  | 'title'
  | 'description'
  | 'issues'
  | 'words'
  | 'incoming'
  | 'outgoing'
  | 'canonical'
  | 'noindex'
  | 'schema'
function measuredOpposite(rule: Rule, source: PageInsight, other: PageInsight) {
  if (!fileRule(rule)) return !checkGap(rule, other)
  const affected = source.facts?.relations?.assets?.filter((file) => assetIssue(rule, file))
  if (!affected?.length) return false
  const key = (file: AssetProof) => (rule === 'asset_type' ? file.kind + ':' + file.path : file.path)
  const clear = new Set(
    other.facts?.relations?.assets?.filter((file) => assetIssue(rule, file) === false).map(key),
  )
  return affected.every((file) => clear.has(key(file)))
}

export function pageIssueComparison(before: PageInsight, after: PageInsight) {
  const count = (source: PageInsight, other: PageInsight) => {
    const changed = source.issues.filter((rule) => !other.issues.includes(rule))
    const measured = changed.filter((rule) => {
      const duplicate = DuplicateRule.safeParse(rule)
      return duplicate.success
        ? before.comparedDuplicates?.includes(duplicate.data)
        : measuredOpposite(rule, source, other)
    })
    return { changed: measured.length > 0, gap: measured.length !== changed.length }
  }
  const earlier = count(before, after)
  const later = count(after, before)
  return { changed: earlier.changed || later.changed, gap: earlier.gap || later.gap }
}

export function pageChanges(before: PageInsight, after: PageInsight): PageChange[] {
  const changed: PageChange[] = []
  const a = before.facts,
    b = after.facts
  if (before.status !== after.status) changed.push('status')
  if (a && b && a.title !== b.title) changed.push('title')
  if (a && b && a.description !== b.description) changed.push('description')
  if (pageIssueComparison(before, after).changed) changed.push('issues')
  if (a?.content && b?.content && a.content.words !== b.content.words) changed.push('words')
  if (before.incoming !== after.incoming) changed.push('incoming')
  if (before.outgoing !== after.outgoing) changed.push('outgoing')
  if (a?.technical && b?.technical && a.technical.canonical !== b.technical.canonical)
    changed.push('canonical')
  if (a && b && a.noindex !== b.noindex) changed.push('noindex')
  const types = (f: Observations | null) => f?.structured?.types.join(',')
  if (a?.structured && b?.structured && types(a) !== types(b)) changed.push('schema')
  return changed
}

const said = (value: string | null, count: number) =>
  value === null ? (count === 0 ? 'missing' : 'not captured') : foreignText(value)
// A compact, factual Markdown brief for an AI agent in one fixed language with
// stable rule identifiers. Public page facts of this run only.
export function agentBrief({
  url,
  page,
  checkedAt,
}: {
  url: string
  page: PageInsight
  checkedAt: number
}) {
  const f = page.facts
  const lines = [
    `# Site Audit: ${url}`,
    '',
    `- Checked: ${new Date(checkedAt).toISOString()}`,
    `- HTTP status: ${page.status ?? 'not measured'}`,
    `- Indexability: ${indexability(page)}`,
  ]
  if (f?.title || f?.description) lines.splice(1, 0, '', foreignNote.en)
  if (f) {
    lines.push(`- Title: ${said(f.title, f.titles)}`)
    lines.push(`- Meta description: ${said(f.description, f.descriptions)}`)
    lines.push(`- H1 count: ${f.headings}`)
    if (f.content) lines.push(`- Words: ${f.content.words}`)
    if (f.technical) {
      lines.push(
        `- Canonical: ${f.technical.canonical}${f.technical.canonicalPath ? ` (${f.technical.canonicalPath})` : ''}`,
      )
      lines.push(
        `- Language: ${f.technical.lang ?? 'missing'}, hreflang alternates: ${f.technical.alternates}`,
      )
      lines.push(
        `- Images: ${f.technical.clipped?.includes('images') ? 'at least ' : ''}${f.technical.images}, missing alt: ${f.missingAlt}`,
      )
    }
    if (f.structured) lines.push(`- JSON-LD types: ${f.structured.types.join(', ') || 'none'}`)
  }
  lines.push(`- Internal links: ${page.incoming} incoming, ${page.outgoing} outgoing`)
  if (page.graph) {
    lines.push(
      `- Click depth: ${page.graph.depth ?? 'unreachable'}, linking pages: ${page.graph.sources}`,
    )
    if (page.graph.authority != null)
      lines.push(`- Internal authority percentile: ${page.graph.authority}`)
  }
  lines.push('', '## Findings', '')
  if (!page.issues.length) lines.push('No findings.')
  for (const rule of page.issues) lines.push(`- ${ruleSeverity(rule)}: ${rule}`)
  return lines.join('\n')
}
