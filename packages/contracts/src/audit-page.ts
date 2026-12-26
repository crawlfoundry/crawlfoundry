import { z } from 'zod'
import { Rule, ruleSeverity, type Observations } from './evidence.ts'
import type { PageInsight } from './audit-insights.ts'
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
  return 'indexable'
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
// Rule set 9 added the rules from hsts_missing on, rule set 10 those from
// external_link_broken on, rule set 11 those from rendered_content_delta on, rule
// set 12 those from http_redirect_missing on, rule set 13 those from
// device_content_delta on. An older run never checked them, so they neither pass nor
// fail there. Rule set 11 compares only pages the crawl rendered, see renderChecked.
const ninth = Rule.options.indexOf('hsts_missing')
const tenth = Rule.options.indexOf('external_link_broken')
const eleventh = Rule.options.indexOf('rendered_content_delta')
const twelfth = Rule.options.indexOf('http_redirect_missing')
const thirteenth = Rule.options.indexOf('device_content_delta')
export function ruleChecked(rule: Rule, version: number | null, rendered = true) {
  const index = Rule.options.indexOf(rule)
  if (index >= thirteenth) return version === null || version >= 13
  if (index >= twelfth) return version === null || version >= 12
  if (index >= eleventh) return (version === null || version >= 11) && rendered
  return version === null || version >= 10 || (version >= 9 ? index < tenth : index < ninth)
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
export function pageChanges(before: PageInsight, after: PageInsight): PageChange[] {
  const changed: PageChange[] = []
  const a = before.facts,
    b = after.facts
  if (before.status !== after.status) changed.push('status')
  if (a && b && a.title !== b.title) changed.push('title')
  if (a && b && a.description !== b.description) changed.push('description')
  const rules = (p: PageInsight) => [...p.issues].sort().join(',')
  if (rules(before) !== rules(after)) changed.push('issues')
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
      lines.push(`- Images: ${f.technical.images}, missing alt: ${f.missingAlt}`)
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
