import { type Rule, ruleCategory, ruleLevel } from '@crawlfoundry/contracts/evidence'
import type { Label } from './messages.ts'
import type { Search } from './context.ts'
import { advice } from './evidence.tsx'

export type Level = NonNullable<Search['auditSeverity']>
export type IssueRow = {
  key: string
  title: Label
  why: Label
  fix: Label
  severity: Level
  count: number
  kind: Label
  priority?: Label
  rank?: number
  delta?: number
  rule: Rule
  hidden?: boolean
}
const why = {
  title_missing: 'auWhy_title_missing',
  title_multiple: 'auWhy_title_multiple',
  heading_missing: 'auWhy_heading_missing',
  heading_multiple: 'auWhy_heading_multiple',
  description_missing: 'auWhyMeta',
  description_multiple: 'auWhy_description_multiple',
  language_missing: 'auWhy_language_missing',
  alt_missing: 'auWhyAlt',
  noindex: 'auWhy_noindex',
  canonical_multiple: 'auWhy_canonical_multiple',
  http_error: 'auWhy_http_error',
  jsonld_malformed: 'auWhy_jsonld_malformed',
  canonical_target: 'auWhy_canonical_target',
  hreflang_target: 'auWhy_hreflang_target',
  hreflang_return: 'auWhy_hreflang_return',
  title_duplicate: 'auWhy_title_duplicate',
  description_duplicate: 'auWhy_description_duplicate',
  heading_duplicate: 'auWhy_heading_duplicate',
  content_duplicate: 'auWhy_content_duplicate',
  redirect_chain: 'auWhy_redirect_chain',
  meta_refresh: 'auWhy_meta_refresh',
  content_thin: 'auWhy_content_thin',
  title_long: 'auWhy_title_long',
  title_short: 'auWhy_title_short',
  description_long: 'auWhy_description_long',
  description_short: 'auWhy_description_short',
  title_heading_same: 'auWhy_title_heading_same',
  text_encoding: 'auWhy_text_encoding',
  robots_nofollow: 'auWhy_robots_nofollow',
  canonical_missing: 'auWhy_canonical_missing',
  hreflang_invalid: 'auWhy_hreflang_invalid',
  hreflang_self: 'auWhy_hreflang_self',
  sitemap_noindex: 'auWhy_sitemap_noindex',
  sitemap_canonical: 'auWhy_sitemap_canonical',
  html_large: 'auWhy_html_large',
  link_broken: 'auWhy_link_broken',
  link_redirect: 'auWhy_link_redirect',
  link_noindex: 'auWhy_link_noindex',
  link_canonical: 'auWhy_link_canonical',
  link_nofollow: 'auWhy_link_nofollow',
  anchor_empty: 'auWhy_anchor_empty',
  anchor_generic: 'auWhy_anchor_generic',
  anchor_conflict: 'auWhy_anchor_conflict',
  link_body_missing: 'auWhy_link_body_missing',
  links_orphan: 'auWhy_links_orphan',
  links_weak: 'auWhy_links_weak',
  image_unsized: 'auWhy_image_unsized',
  mixed_content: 'auWhy_mixed_content',
  form_insecure: 'auWhy_form_insecure',
  link_script: 'auWhy_link_script',
  structured_fields: 'auWhy_structured_fields',
  structured_untyped: 'auWhy_structured_untyped',
  hsts_missing: 'auWhy_hsts_missing',
  security_headers: 'auWhy_security_headers',
  response_slow: 'auWhy_response_slow',
  response_very_slow: 'auWhy_response_very_slow',
  viewport_missing: 'auWhy_viewport_missing',
  sitemap_missing: 'auWhy_sitemap_missing',
  links_dead_end: 'auWhy_links_dead_end',
  content_short: 'auWhy_content_short',
  content_script_only: 'auWhy_content_script_only',
  external_link_broken: 'auWhy_external_link_broken',
  external_link_redirect: 'auWhy_external_link_redirect',
  external_link_insecure: 'auWhy_external_link_insecure',
  external_anchor_empty: 'auWhy_external_anchor_empty',
  link_environment: 'auWhy_link_environment',
  link_redirect_broken: 'auWhy_link_redirect_broken',
  link_self: 'auWhy_link_self',
  links_navigation_only: 'auWhy_links_navigation_only',
  depth_high: 'auWhy_depth_high',
  sitemap_redirect: 'auWhy_sitemap_redirect',
  sitemap_error: 'auWhy_sitemap_error',
  sitemap_blocked: 'auWhy_sitemap_blocked',
  sitemap_unreadable: 'auWhy_sitemap_unreadable',
  hreflang_duplicate: 'auWhy_hreflang_duplicate',
  hreflang_default: 'auWhy_hreflang_default',
  hreflang_canonical: 'auWhy_hreflang_canonical',
  dom_large: 'auWhy_dom_large',
  rendered_content_delta: 'auWhy_rendered_content_delta',
  rendered_metadata_delta: 'auWhy_rendered_metadata_delta',
  rendered_links_delta: 'auWhy_rendered_links_delta',
  render_script_error: 'auWhy_render_script_error',
  render_resource_blocked: 'auWhy_render_resource_blocked',
  http_redirect_missing: 'auWhy_http_redirect_missing',
  http_redirect_temporary: 'auWhy_http_redirect_temporary',
  link_http_internal: 'auWhy_link_http_internal',
  device_content_delta: 'auWhy_device_content_delta',
  device_metadata_delta: 'auWhy_device_metadata_delta',
  device_structured_missing: 'auWhy_device_structured_missing',
  device_links_missing: 'auWhy_device_links_missing',
  mobile_alternate_invalid: 'auWhy_mobile_alternate_invalid',
  viewport_fixed: 'auWhy_viewport_fixed',
} as const satisfies Record<Rule, Label>
export function auditRule(rule: Rule, count: number): IssueRow {
  return {
    key: rule,
    title: rule,
    why: why[rule],
    fix: advice(rule),
    // Notices are stored as warnings. The list groups them as review hints.
    severity: ruleLevel(rule),
    count,
    rule,
    kind: `auCat_${ruleCategory(rule)}`,
  }
}
