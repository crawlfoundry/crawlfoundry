import { z } from 'zod'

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
