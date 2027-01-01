import { plainName } from './names.ts'
import type { View } from './spec.ts'
import type { Tone } from './parts.ts'

// The names of all audit rules and their categories come from the app's own catalog. An
// answer names them in the language it was asked in, which may be another one.
// The test in tests/fast/displays.test.ts compares this list with the rules of the audit.
export const ruleCatalog = [
  ...([
    'asset_broken',
    'asset_large',
    'asset_empty',
    'asset_type',
    'asset_cache',
    'asset_slow',
  ] as const),
  ...(['title_missing', 'title_multiple', 'title_duplicate', 'title_long', 'title_short'] as const),
  ...(['heading_missing', 'heading_multiple', 'heading_duplicate', 'title_heading_same'] as const),
  ...(['description_missing', 'description_multiple', 'description_duplicate'] as const),
  ...(['description_long', 'description_short', 'language_missing', 'alt_missing'] as const),
  ...(['noindex', 'canonical_multiple', 'canonical_target', 'canonical_missing'] as const),
  ...(['jsonld_malformed', 'http_error', 'soft_404'] as const),
  ...(['hreflang_target', 'hreflang_return'] as const),
  ...(['hreflang_invalid', 'hreflang_self', 'hreflang_duplicate', 'hreflang_default'] as const),
  ...(['hreflang_canonical', 'content_duplicate', 'content_thin', 'content_short'] as const),
  ...(['content_script_only', 'redirect_chain', 'meta_refresh', 'text_encoding'] as const),
  ...(['robots_nofollow', 'sitemap_noindex', 'sitemap_canonical', 'sitemap_missing'] as const),
  ...(['sitemap_redirect', 'sitemap_error', 'sitemap_blocked', 'sitemap_unreadable'] as const),
  ...(['html_large', 'dom_large', 'link_broken', 'link_redirect', 'link_noindex'] as const),
  ...(['link_canonical', 'link_nofollow', 'link_body_missing', 'link_script'] as const),
  ...(['link_environment', 'link_redirect_broken', 'link_self', 'link_http_internal'] as const),
  ...(['links_orphan', 'links_weak', 'links_dead_end', 'links_navigation_only'] as const),
  ...(['anchor_empty', 'anchor_generic', 'anchor_conflict', 'depth_high'] as const),
  ...(['external_link_broken', 'external_link_redirect', 'external_link_insecure'] as const),
  ...(['external_anchor_empty', 'image_unsized', 'mixed_content', 'form_insecure'] as const),
  ...(['structured_fields', 'structured_untyped', 'hsts_missing', 'security_headers'] as const),
  ...(['response_slow', 'response_very_slow', 'viewport_missing', 'viewport_fixed'] as const),
  ...(['rendered_content_delta', 'rendered_metadata_delta', 'rendered_links_delta'] as const),
  ...(['render_script_error', 'render_resource_blocked', 'http_redirect_missing'] as const),
  ...(['http_redirect_temporary', 'device_content_delta', 'device_metadata_delta'] as const),
  ...(['device_structured_missing', 'device_links_missing', 'mobile_alternate_invalid'] as const),
] as const
type RuleWord = (typeof ruleCatalog)[number]
const known = (rule: string): rule is RuleWord => (ruleCatalog as readonly string[]).includes(rule)
export const ruleName = ({ t }: View<RuleWord>, rule: string, given?: string) =>
  known(rule) ? t(rule) : (given ?? plainName(rule))

export type Level = 'error' | 'warning' | 'notice'
export const levelTone = (level: Level): Tone =>
  level === 'error' ? 'bad' : level === 'warning' ? 'warn' : 'plain'

// Whether an answer of the audit tools speaks the language of the display.
export const speaks = ({ locale, input }: View) => (input.language ?? 'en') === locale
