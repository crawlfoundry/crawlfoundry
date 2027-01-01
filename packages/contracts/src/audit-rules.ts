import { z } from 'zod'

export const fileRules = [
  'asset_broken',
  'asset_large',
  'asset_empty',
  'asset_type',
  'asset_cache',
  'asset_slow',
] as const
export type FileRule = (typeof fileRules)[number]
export const fileRule = (rule: string): rule is FileRule => fileRules.some((key) => key === rule)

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
  // Rule set 14. Local files.
  ...fileRules,
  // Rule set 15. Pages that answer 200 with a repeated error text.
  'soft_404',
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
// device_content_delta on (rule_set_thirteen.sql). They compare from version 13.
// Rule set 14 checks local files from the response headers.
// Rule set 15 starts a new comparison series for page-level measurements.
// Rule set 16 includes accessible heading names in page text and comparisons.
export const ruleVersion = 16
export const largeAssetBytes = 1_000_000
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
export const Severity = z.enum(['error', 'warning'])

// First version comparable to the current rule. Null means only equal versions compare.
// Two rules also have a previous interval in data.rule_matches.
type Definition = readonly [
  category: RuleCategory,
  level: RuleLevel,
  comparableFrom: number | null,
  previous?: readonly [first: number, last: number],
]
const definitions: Record<Rule, Definition> = {
  http_error: ['reach', 'error', 2],
  redirect_chain: ['reach', 'warning', 4],
  meta_refresh: ['reach', 'warning', 4],
  html_large: ['reach', 'warning', 5],
  noindex: ['index', 'warning', 3],
  robots_nofollow: ['index', 'info', 5],
  canonical_multiple: ['index', 'error', 2],
  canonical_target: ['index', 'error', 4],
  canonical_missing: ['index', 'info', 5],
  hreflang_target: ['index', 'warning', 4],
  hreflang_return: ['index', 'warning', 4],
  hreflang_invalid: ['index', 'info', 5],
  hreflang_self: ['index', 'info', 5],
  sitemap_noindex: ['index', 'warning', 5],
  sitemap_canonical: ['index', 'warning', 5],
  title_missing: ['meta', 'error', 2],
  title_multiple: ['meta', 'warning', 2],
  title_duplicate: ['meta', 'warning', 4],
  title_long: ['meta', 'info', 5],
  title_short: ['meta', 'info', 5],
  title_heading_same: ['meta', 'info', 5],
  description_missing: ['meta', 'warning', 2],
  description_multiple: ['meta', 'warning', 2],
  description_duplicate: ['meta', 'warning', 4],
  description_long: ['meta', 'info', 5],
  description_short: ['meta', 'info', 5],
  language_missing: ['meta', 'warning', 2],
  text_encoding: ['meta', 'warning', 5],
  heading_missing: ['content', 'warning', 2],
  heading_multiple: ['content', 'warning', 2],
  heading_duplicate: ['content', 'warning', 4],
  content_duplicate: ['content', 'warning', 4],
  content_thin: ['content', 'warning', 6, [4, 5]],
  link_broken: ['links', 'error', 6],
  link_redirect: ['links', 'warning', 6],
  link_noindex: ['links', 'warning', 6],
  link_canonical: ['links', 'warning', 6],
  link_nofollow: ['links', 'info', 6],
  anchor_empty: ['links', 'warning', 5],
  anchor_generic: ['links', 'info', 5],
  anchor_conflict: ['links', 'info', 5],
  link_body_missing: ['links', 'info', 5],
  links_orphan: ['links', 'warning', 5],
  links_weak: ['links', 'info', 5],
  alt_missing: ['images', 'warning', 2],
  image_unsized: ['images', 'info', 5],
  jsonld_malformed: ['structured', 'warning', 3],
  structured_fields: ['structured', 'warning', 5],
  structured_untyped: ['structured', 'warning', 5],
  mixed_content: ['security', 'warning', 5],
  form_insecure: ['security', 'error', 5],
  link_script: ['security', 'info', 5],
  hsts_missing: ['security', 'warning', 9],
  security_headers: ['security', 'info', 9],
  response_slow: ['reach', 'warning', 9],
  response_very_slow: ['reach', 'error', 9],
  viewport_missing: ['meta', 'warning', 9],
  sitemap_missing: ['index', 'info', 10],
  links_dead_end: ['links', 'warning', 9],
  content_short: ['content', 'info', 9],
  content_script_only: ['content', 'warning', 9],
  external_link_broken: ['links', 'warning', 10],
  external_link_redirect: ['links', 'info', 10],
  external_link_insecure: ['security', 'info', 12, [10, 11]],
  external_anchor_empty: ['links', 'info', 10],
  link_environment: ['links', 'warning', 10],
  link_redirect_broken: ['reach', 'warning', 10],
  link_self: ['links', 'info', 10],
  links_navigation_only: ['links', 'info', 10],
  depth_high: ['links', 'info', 10],
  sitemap_redirect: ['index', 'warning', 10],
  sitemap_error: ['index', 'warning', 10],
  sitemap_blocked: ['index', 'warning', 10],
  sitemap_unreadable: ['index', 'warning', 10],
  hreflang_duplicate: ['index', 'warning', 10],
  hreflang_default: ['index', 'info', 10],
  hreflang_canonical: ['index', 'warning', 10],
  dom_large: ['reach', 'info', 10],
  rendered_content_delta: ['content', 'warning', 11],
  rendered_metadata_delta: ['index', 'warning', 11],
  rendered_links_delta: ['links', 'warning', 11],
  render_script_error: ['reach', 'warning', 11],
  render_resource_blocked: ['reach', 'warning', 11],
  http_redirect_missing: ['security', 'warning', 12],
  http_redirect_temporary: ['security', 'info', 12],
  link_http_internal: ['security', 'warning', 12],
  device_content_delta: ['content', 'warning', 13],
  device_metadata_delta: ['index', 'warning', 13],
  device_structured_missing: ['structured', 'warning', 13],
  device_links_missing: ['links', 'warning', 13],
  mobile_alternate_invalid: ['index', 'warning', 13],
  viewport_fixed: ['meta', 'info', 13],
  asset_broken: ['reach', 'error', 14],
  asset_large: ['content', 'warning', 14],
  asset_empty: ['content', 'warning', 14],
  asset_type: ['content', 'warning', 14],
  asset_cache: ['content', 'warning', 14],
  asset_slow: ['reach', 'warning', 14],
  soft_404: ['reach', 'warning', 15],
}
export const ruleCategory = (rule: Rule) => definitions[rule]?.[0]
export function ruleAvailable(rule: Rule, version: number | null) {
  const [, , since, previous] = definitions[rule]
  return version !== null && version >= (previous?.[0] ?? since ?? ruleVersion)
}
export const ruleLevel = (rule: Rule): RuleLevel => definitions[rule]?.[1] ?? 'warning'
export const ruleSeverity = (rule: Rule): z.infer<typeof Severity> =>
  ruleLevel(rule) === 'error' ? 'error' : 'warning'

// Compare the same rule across runs, including keys from a newer server.
// tests/db/audit-notice-phase.test.ts checks every rule and version pair against SQL.
export function ruleComparable(
  earlier: number | null | undefined,
  later: number | null | undefined,
  rule: string,
) {
  if (earlier == null || later == null) return false
  if (earlier === later) return true
  const known = Rule.safeParse(rule).data
  if (!known) return false
  const first = Math.min(earlier, later)
  const last = Math.max(earlier, later)
  if ((first < 15 && last >= 15) || (first < 16 && last >= 16)) return false
  const [, , since, previous] = definitions[known]
  if (previous && first >= previous[0] && last <= previous[1]) return true
  return since !== null && first >= since && last <= ruleVersion
}
