import { z } from 'zod'
import { Rule } from './evidence.ts'

// Streamed downloads of one audit run. csv: one row per page and finding, or
// only the rows of `rule`. json and markdown: a compact agent brief with each
// finding, its guidance and every affected URL, optionally for one rule.
export const ExportFormat = z.enum(['csv', 'json', 'markdown'])
export type ExportFormat = z.infer<typeof ExportFormat>
export const ExportQuery = z.strictObject({
  format: ExportFormat.optional(),
  rule: Rule.optional(),
})
export type ExportQuery = z.infer<typeof ExportQuery>
// Pages read per database round trip while streaming.
export const exportBatch = 500
export const csvColumns = ['url', 'path', 'status', 'rule', 'finding', 'severity', 'level'] as const

// English title and next step per rule for exports and agents. The app shows
// its own localized copy.
export const ruleGuidance: Record<Rule, readonly [title: string, guidance: string]> = {
  title_missing: [
    'Missing page title',
    'Add a short, descriptive title in the page head. It also labels the browser tab.',
  ],
  title_multiple: ['Multiple page titles', 'Keep one descriptive page title in the template.'],
  heading_missing: [
    'Missing main heading',
    'Add a visible H1 above the main content that describes the page.',
  ],
  heading_multiple: [
    'Multiple main headings',
    'Review the structure. Use an H1 for the page heading and nest subheadings below it.',
  ],
  description_missing: [
    'Missing meta description',
    'Add a concise summary to the description meta tag. Search engines may use it in search results.',
  ],
  description_multiple: [
    'Multiple meta descriptions',
    'Remove duplicate descriptions from the template and keep one relevant summary.',
  ],
  language_missing: [
    'Missing page language',
    'Set the lang attribute on the html element, for example lang="en", so screen readers can choose a pronunciation.',
  ],
  alt_missing: [
    'Missing image alt attribute',
    'Describe meaningful images in the alt attribute. Use an empty alt attribute for decorative images.',
  ],
  noindex: [
    'Indexing disabled',
    'Check whether this page should appear in search results before removing noindex.',
  ],
  canonical_multiple: [
    'Multiple canonical URLs',
    'Choose the preferred URL for this page. Keep only the corresponding canonical link in the HTML.',
  ],
  jsonld_malformed: [
    'Malformed JSON-LD',
    'Check the JSON-LD blocks in the delivered HTML. Correct quotes, commas and brackets in the template and check the page again.',
  ],
  http_error: [
    'Page returned an error',
    'Check the destination and its referring link. Restore the page at the linked address or update the link.',
  ],
  canonical_target: [
    'Invalid canonical target',
    'Point the canonical link to the final, directly reachable and indexable URL or to the page itself. Then check the page again.',
  ],
  hreflang_target: [
    'Invalid hreflang targets',
    'Point the hreflang annotations directly to the final, indexable language versions. Then check the page again.',
  ],
  hreflang_return: [
    'Missing hreflang return links',
    'Add an hreflang link to this page on the named language version. Then check again.',
  ],
  title_duplicate: [
    'Duplicate page title',
    'Write a distinct title for each page. Merge true duplicates or point them to the main page with a canonical link.',
  ],
  description_duplicate: [
    'Duplicate meta description',
    'Write a distinct description for each page that summarizes its content.',
  ],
  heading_duplicate: ['Duplicate H1 heading', 'Give each page its own H1 that names its topic.'],
  content_duplicate: [
    'Identical main text',
    'Merge the pages, redirect one version or point to the main page with a canonical link. Alternatively add distinct content.',
  ],
  redirect_chain: [
    'Redirect chain',
    'Redirect the requested address to this page in a single step and link internally to the final destination.',
  ],
  meta_refresh: [
    'Meta refresh',
    'Replace the meta refresh with a server-side 301 redirect or remove it.',
  ],
  content_thin: [
    'Empty or thin main content',
    'Add helpful content to the main area, merge the page with a related one or set it to noindex if it should not be found.',
  ],
  title_long: ['Title is long', 'Shorten the title and put the most important terms first.'],
  title_short: ['Title is short', 'Extend the title with the topic and benefit of the page.'],
  description_long: [
    'Meta description is long',
    'Shorten the description and lead with the key message.',
  ],
  description_short: [
    'Meta description is short',
    'Describe the content and benefit of the page in one or two sentences.',
  ],
  title_heading_same: [
    'Title and H1 are identical',
    'Keep the wording if it fits. Otherwise write the title as a concise search result variant.',
  ],
  text_encoding: [
    'Garbled characters in title or description',
    'Save title and description as UTF-8 and check the server charset declaration.',
  ],
  robots_nofollow: [
    'Page blocks following its links',
    'Remove nofollow from robots meta and X-Robots-Tag if the links should be found.',
  ],
  canonical_missing: ['Self-referencing canonical missing', 'Add a canonical link to the page itself.'],
  hreflang_invalid: [
    'Invalid hreflang annotations',
    'Use valid codes such as de, de-AT or x-default and complete addresses.',
  ],
  hreflang_self: [
    'hreflang self-reference missing',
    'Add a link to this page in its own language to the hreflang annotations.',
  ],
  sitemap_noindex: ['Sitemap URL with noindex', 'Remove the URL from the sitemap or lift noindex.'],
  sitemap_canonical: ['Non-canonical URL in the sitemap', 'List the canonical URL in the sitemap.'],
  html_large: [
    'Large HTML document',
    'Remove embedded data, inline scripts and needless markup or split the page.',
  ],
  link_broken: ['Internal links to error pages', 'Link to a reachable target or restore the page.'],
  link_redirect: ['Internal links to redirects', 'Link directly to the final target of the redirect.'],
  link_noindex: [
    'Internal links to noindex pages',
    'Remove the link or link an indexable page if noindex is intended.',
  ],
  link_canonical: ['Internal links to non-canonical URLs', 'Link the canonical URL of the target page.'],
  link_nofollow: [
    'Internal links with nofollow',
    'Remove nofollow from internal links whose target should be found.',
  ],
  anchor_empty: [
    'Internal links without anchor text',
    'Give the link visible text or image text that names the target.',
  ],
  anchor_generic: ['Generic anchor text', 'Replace the text with a description of the target.'],
  anchor_conflict: [
    'Same anchor text for different targets',
    'Write a distinct anchor text for each target.',
  ],
  link_body_missing: ['No internal links in the body text', 'Link related pages from the body text.'],
  links_orphan: [
    'Page without incoming internal links',
    'Link the page from related content or menus, or remove it if it is no longer needed.',
  ],
  links_weak: ['Weakly linked page', 'Link the page from more related pages.'],
  image_unsized: ['Images without fixed dimensions', 'Set width and height for each image in the HTML.'],
  mixed_content: ['Mixed content over HTTP', 'Load all files over https://.'],
  form_insecure: ['Form submits over HTTP', 'Change the form target to https://.'],
  link_script: [
    'Links with a script address',
    'Use real addresses for navigation and buttons for actions.',
  ],
  structured_fields: [
    'Required structured data fields missing',
    'Add the missing required fields to the JSON-LD.',
  ],
  structured_untyped: ['Structured data without type', 'Give each JSON-LD block a suitable @type.'],
  hsts_missing: [
    'HSTS header missing',
    'Send Strict-Transport-Security with a max-age of at least six months, so browsers only use https://.',
  ],
  security_headers: [
    'Security headers missing',
    'Add Content-Security-Policy, X-Frame-Options or frame-ancestors, X-Content-Type-Options: nosniff and Referrer-Policy at the server or CDN.',
  ],
  response_slow: [
    'Slow server response',
    'The first byte took more than 800 ms. Check caching, the server load and slow database queries.',
  ],
  response_very_slow: [
    'Very slow server response',
    'The first byte took more than 1.8 seconds. Cache the page or speed up the server before other performance work.',
  ],
  viewport_missing: [
    'Viewport missing',
    'Add <meta name="viewport" content="width=device-width, initial-scale=1"> so the page fits mobile screens.',
  ],
  sitemap_missing: [
    'Indexable page missing from the sitemap',
    'Add the page to the XML sitemap, or set it to noindex if it should not be found.',
  ],
  links_dead_end: [
    'Page without internal links',
    'Link from this page to related pages, at least to a parent or overview page.',
  ],
  content_short: [
    'Little text',
    'Check whether the page answers its question. Add helpful text or merge it with a related page.',
  ],
  content_script_only: [
    'Text only after JavaScript',
    'Deliver the main text in the HTML, for example with server-side rendering, so search engines see it without scripts.',
  ],
  external_link_broken: [
    'Broken external link',
    'Update the link to a working address or remove it. Visitors and search engines reach a dead end.',
  ],
  external_link_redirect: [
    'External link redirects permanently',
    'Link straight to the final address the redirect leads to.',
  ],
  external_link_insecure: [
    'External link over HTTP',
    'Link to the HTTPS address when the other website offers one.',
  ],
  external_anchor_empty: [
    'External link without a label',
    'Give the link visible text or an aria-label that names the destination.',
  ],
  link_environment: [
    'Link to a development or private host',
    'Replace links to localhost, staging or private addresses with the public URL.',
  ],
  link_redirect_broken: [
    'Link to a broken redirect',
    'Fix the redirect loop or missing target, or link directly to the final page.',
  ],
  link_self: [
    'Content link to the page itself',
    'Remove the link or point it to a related page that helps the reader.',
  ],
  links_navigation_only: [
    'Linked only from navigation',
    'Link to the page from the text of related pages, so its topic gets context.',
  ],
  depth_high: [
    'Page is many clicks from the homepage',
    'Link the page from an overview or a page closer to the homepage.',
  ],
  sitemap_redirect: [
    'Sitemap lists a redirecting URL',
    'List the final URL in the sitemap instead of the redirecting one.',
  ],
  sitemap_error: [
    'Sitemap lists URLs with errors',
    'Remove the listed URLs that fail or answer with an error, or restore the pages.',
  ],
  sitemap_blocked: [
    'Sitemap lists URLs blocked by robots.txt',
    'Remove the blocked URLs from the sitemap or allow them in robots.txt.',
  ],
  sitemap_unreadable: [
    'Sitemap file cannot be read',
    'Make the sitemap files named in robots.txt or in a sitemap index reachable and valid XML.',
  ],
  hreflang_duplicate: [
    'Language code with several URLs',
    'Give each language code exactly one alternate URL.',
  ],
  hreflang_default: [
    'Language alternates without x-default',
    'Add an x-default alternate for visitors whose language has no version.',
  ],
  hreflang_canonical: [
    'Language alternate points to a canonicalized page',
    'Reference the canonical URL of each language version.',
  ],
  dom_large: [
    'Very large document',
    'Reduce the number of HTML elements, for example by loading long lists in pages.',
  ],
  rendered_content_delta: [
    'Main content appears only after JavaScript',
    'Deliver the main text and the H1 in the HTML response, for example with server-side rendering or static generation.',
  ],
  rendered_metadata_delta: [
    'JavaScript changes title, canonical or robots',
    'Send the final title, canonical link and robots directive in the HTML response and keep scripts from changing them.',
  ],
  rendered_links_delta: [
    'Internal links appear only after JavaScript',
    'Render navigation and content links as <a href> elements in the HTML response.',
  ],
  render_script_error: [
    'Script errors while rendering',
    'Fix the uncaught errors and hydration warnings so the page renders completely without user interaction.',
  ],
  render_resource_blocked: [
    'robots.txt blocks scripts needed for rendering',
    'Allow crawlers to fetch the JavaScript files of the website in robots.txt.',
  ],
  http_redirect_missing: [
    'HTTP address does not redirect to HTTPS',
    'Redirect every http:// address permanently (301 or 308) to the same page over https://.',
  ],
  http_redirect_temporary: [
    'HTTP address redirects to HTTPS only temporarily',
    'Change the redirect from http:// to https:// to a permanent 301 or 308.',
  ],
  link_http_internal: [
    'Internal links over HTTP',
    'Link pages of your own website with https:// or with relative addresses.',
  ],
  device_content_delta: [
    'Mobile version shows less content',
    'Show the same main content on phones as on desktop. Collapsing is fine, leaving it out is not.',
  ],
  device_metadata_delta: [
    'Metadata differs on mobile and desktop',
    'Serve the same title, description, robots and canonical to both devices.',
  ],
  device_structured_missing: [
    'Structured data missing on mobile',
    'Output the structured data in the mobile version too.',
  ],
  device_links_missing: [
    'Internal links missing on mobile',
    'Link important pages in the mobile version too, for example in the menu or the content.',
  ],
  mobile_alternate_invalid: [
    'Separate mobile address without annotation',
    'Add link rel=alternate with media to the mobile address on the desktop page and a canonical back there, or use one responsive page.',
  ],
  viewport_fixed: [
    'Viewport without device width',
    'Set <meta name="viewport" content="width=device-width, initial-scale=1">.',
  ],
}
