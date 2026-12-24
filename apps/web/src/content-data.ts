import { ruleLevel, ruleVersion, type Finding, type Rule } from '@crawlfoundry/contracts/evidence'
import type { GoogleReport, SearchResult } from '@crawlfoundry/contracts/monitoring'
import type { Result } from '@crawlfoundry/contracts/keywords'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { publicInspectionPage } from '@crawlfoundry/contracts/google'
import { comparableClicks, searchCoverage, searchLoss } from '@crawlfoundry/contracts/content-signals'
export { comparableClicks }

// Match only observed pages of this site, preserving distinct URL paths and trailing slashes.
export function sitePath(value: string, domain: string, origin?: string | null) {
  const raw = value.trim()
  if (/[?#\\\s]/u.test(raw)) return
  const url = URL.parse(raw)
  if (origin && (!url || url.origin !== URL.parse(origin)?.origin)) return
  if (
    url &&
    (!/^https?:$/.test(url.protocol) ||
      url.hostname !== domain ||
      url.port ||
      url.username ||
      url.password)
  )
    return
  const path = PagePath.safeParse(url?.pathname ?? raw)
  return path.success ? path.data : undefined
}

// Search Console can list HTTP and HTTPS versions of the same path under
// different queries. Resolve ambiguity across both tables before using either.
export function searchPages(report: GoogleReport, domain: string, origin?: string | null) {
  const pages = new Map<string, SearchResult | null>()
  const origins = new Map<string, string>()
  function observe(name: string, row?: SearchResult) {
    const path = sitePath(name, domain, origin)
    if (!path) return
    const observed = URL.parse(name)?.origin
    if (observed) {
      const first = origins.get(path)
      if (first && first !== observed) pages.set(path, null)
      origins.set(path, observed)
    }
    if (row) pages.set(path, pages.has(path) ? null : row)
  }
  for (const row of report.groups.page ?? []) observe(row.name, row)
  for (const row of report.queryPages ?? []) observe(row.page)
  return pages
}

// The action names one original, unambiguous row by index. The server verifies
// the binding, period, permission and loss again against its own snapshot.
export function searchWorkIndex(
  report: GoogleReport,
  group: 'page' | 'queryPage',
  row: SearchResult,
  domain: string,
  origin?: string | null,
) {
  if (
    !comparableClicks(report) ||
    !searchCoverage(report, group) ||
    (report.partial && report.totals !== 'direct') ||
    !searchLoss(row, row.previous).lost
  )
    return
  const rows: readonly (SearchResult & { page?: string })[] =
    (group === 'page' ? report.groups.page : report.queryPages) ?? []
  const index = rows.indexOf(row)
  const selected = rows[index]
  if (!selected) return
  const page = selected.page ?? selected.name
  if (publicInspectionPage(page, domain, origin || 'sc-domain:' + domain) !== page) return
  if (rows.some((item, i) => i !== index && item.name === selected.name && item.page === selected.page))
    return
  return index
}

// Lower ranks come first. Every rule needs a rank.
const rank: Record<Rule, number> = {
  http_error: 0,
  title_missing: 1,
  canonical_multiple: 2,
  canonical_target: 3,
  noindex: 4,
  redirect_chain: 5,
  meta_refresh: 6,
  jsonld_malformed: 7,
  heading_missing: 8,
  title_multiple: 9,
  heading_multiple: 10,
  description_missing: 11,
  description_multiple: 12,
  content_thin: 13,
  content_duplicate: 14,
  title_duplicate: 15,
  description_duplicate: 16,
  heading_duplicate: 17,
  hreflang_target: 18,
  hreflang_return: 19,
  alt_missing: 20,
  language_missing: 21,
  link_broken: 22,
  form_insecure: 23,
  sitemap_noindex: 24,
  sitemap_canonical: 25,
  link_redirect: 26,
  link_noindex: 27,
  link_canonical: 28,
  links_orphan: 29,
  mixed_content: 30,
  structured_fields: 31,
  structured_untyped: 32,
  text_encoding: 33,
  html_large: 34,
  anchor_empty: 35,
  canonical_missing: 36,
  robots_nofollow: 37,
  hreflang_invalid: 38,
  hreflang_self: 39,
  links_weak: 40,
  link_body_missing: 41,
  link_nofollow: 42,
  anchor_generic: 43,
  anchor_conflict: 44,
  title_long: 45,
  title_short: 46,
  description_long: 47,
  description_short: 48,
  title_heading_same: 49,
  image_unsized: 50,
  link_script: 51,
  response_very_slow: 52,
  content_script_only: 53,
  viewport_missing: 54,
  hsts_missing: 55,
  links_dead_end: 56,
  response_slow: 57,
  sitemap_missing: 58,
  content_short: 59,
  security_headers: 60,
  external_link_broken: 61,
  link_redirect_broken: 62,
  link_environment: 63,
  sitemap_error: 64,
  sitemap_unreadable: 65,
  sitemap_blocked: 66,
  sitemap_redirect: 67,
  hreflang_duplicate: 68,
  hreflang_canonical: 69,
  external_link_redirect: 70,
  external_link_insecure: 71,
  external_anchor_empty: 72,
  links_navigation_only: 73,
  depth_high: 74,
  hreflang_default: 75,
  dom_large: 76,
  link_self: 77,
  rendered_metadata_delta: 78,
  rendered_content_delta: 79,
  rendered_links_delta: 80,
  render_resource_blocked: 81,
  render_script_error: 82,
  http_redirect_missing: 83,
  link_http_internal: 84,
  http_redirect_temporary: 85,
  device_metadata_delta: 86,
  device_content_delta: 87,
  device_structured_missing: 88,
  device_links_missing: 89,
  mobile_alternate_invalid: 90,
  viewport_fixed: 91,
}

export function firstIssue(issues: Rule[]) {
  return issues.toSorted((a, b) => rank[a] - rank[b])[0]
}

// Every rule set from version 2 to the current one checks the seven HTML checks
// alike (audit-stats comparableRules). Additional findings and notices, such as a
// missing self-referencing canonical, can be actionable without changing this score.
const htmlChecks = new Set([
  'title',
  'heading',
  'description',
  'language',
  'alt',
  'noindex',
  'canonical',
])
export function assessPage(findings: Finding[], version: number | null) {
  const ordered = [...findings].sort((a, b) => rank[a.rule] - rank[b.rule])
  const checks = new Set(
    ordered
      .filter(({ rule }) => ruleLevel(rule) !== 'info')
      .map(({ rule }) => rule.replace(/_(missing|multiple)$/, '')),
  )
  const passed =
    version !== null && version >= 2 && version <= ruleVersion && !checks.has('http_error')
      ? [...htmlChecks].filter((check) => !checks.has(check)).length
      : null
  return { ordered, passed }
}

export const minimumWords = 120
export const words = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []

// Only literal evidence in the checked metadata. Titles cannot establish
// whether an article answers the question, or whether the answer is correct.
export function titleEvidence(rows: Result[], target: string, title: string | null, phrase: string) {
  const organic = rows.filter((item) => item.organic !== null)
  const rank = organic.find((item) => !item.cut && item.url === target)?.organic ?? null
  const preceding = organic.filter((item) => !rank || (item.organic && item.organic < rank)).slice(0, 5)
  const questions = preceding.filter((item) => item.title?.includes('?'))
  const query = words(phrase).join(' ')
  return {
    rank,
    titleMatch: title && query ? hasPhrase(title, query) : null,
    checked: preceding.filter((item) => item.title).length,
    total: preceding.length,
    questions,
  }
}

function hasPhrase(text: string, phrase: string) {
  return (' ' + words(text).join(' ') + ' ').includes(' ' + phrase + ' ')
}
export function readingChecks(
  count: number,
  sentences: number,
  paragraphs: number,
  paragraphWords: number | undefined,
) {
  const sentence = sentences ? count / sentences : null
  const paragraph = paragraphs && paragraphWords !== undefined ? paragraphWords / paragraphs : null
  return [
    {
      label: 'ctSentence',
      value: sentence,
      pass: count >= minimumWords && sentence !== null ? sentence <= 22 : null,
      fix: 'ctShorten',
    },
    {
      label: 'ctParagraph',
      value: paragraph,
      pass: count >= minimumWords && paragraph !== null ? paragraph <= 120 : null,
      fix: 'ctSplit',
    },
  ] as const
}

export function assessText(text: string, title: string, term: string, locale: string) {
  // Inspect syntax only. A link near a number is a review aid, never a proof.
  const link = /(?<!!)\[([^\]\n]{0,300})\]\(((?:https?:\/\/|\/)[^\s)]{1,1000})\)/giu
  const lines = text.trim().split(/\r?\n/)
  const headings = lines.filter((line) => /^#{1,6}\s+\S/.test(line.trim())).length
  const bullet = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\S/
  const lists = lines.filter((line, i) => bullet.test(line) && !bullet.test(lines[i - 1] ?? '')).length
  const blocks = lines
    .map((line) => (/^#{1,6}\s/.test(line.trim()) ? '' : line.replace(/^\s*\d{1,9}[.)]\s+/u, '')))
    .join('\n')
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
  const links = [...text.matchAll(link)]
  const unlinkedNumbers: number[] = []
  const paragraphs = blocks.map((raw, i) => {
    const visible = raw.replace(/!?\[([^\]\n]{0,300})\]\([^\s)]{1,1000}\)/gu, '$1')
    if (/\p{N}/u.test(visible) && !raw.match(link)) unlinkedNumbers.push(i + 1)
    return visible
  })
  const lengths = paragraphs.map((p) => words(p).length)
  const count = lengths.reduce((sum, n) => sum + n, 0)
  const segments = new Intl.Segmenter(locale, { granularity: 'sentence' })
  const sizes = paragraphs
    .flatMap((p) => Array.from(segments.segment(p), (s) => words(s.segment).length))
    .filter(Boolean)
  const sentences = sizes.length
  const longestParagraph = Math.max(0, ...lengths)
  const longestSentence = Math.max(0, ...sizes)
  const phrase = words(term).join(' ')
  const anchors = links.filter(
    ([, label]) => label && words(label).length && !/^https?:\/\//i.test(label.trim()),
  )
  const checks = [
    ...readingChecks(count, sentences, paragraphs.length, count),
    {
      label: 'ctStructure',
      value: headings,
      pass: count > 400 ? headings > 0 : null,
      fix: 'ctHeadings',
    },
    {
      label: 'ctTermTitle',
      value: null,
      pass: phrase && title.trim() ? hasPhrase(title, phrase) : null,
      fix: 'ctTitleHint',
    },
    {
      label: 'ctTermIntro',
      value: null,
      pass: phrase && paragraphs[0] ? hasPhrase(paragraphs[0], phrase) : null,
      fix: 'ctIntroHint',
    },
    {
      label: 'ctLinks',
      value: anchors.length,
      pass: links.length ? links.length === anchors.length : null,
      fix: 'ctAnchorHint',
    },
  ] as const
  const measured = checks.filter((check) => check.pass !== null)
  const passed = measured.filter((check) => check.pass).length
  return {
    count,
    checks,
    passed,
    total: measured.length,
    sentences,
    longestSentence,
    paragraphs: paragraphs.length,
    longestParagraph,
    links: links.length,
    lists,
    headings,
    unlinkedNumbers,
    shortParagraphs: lengths.length ? lengths.filter((n) => n < 100).length / lengths.length : null,
    breaks: count ? ((headings + lists) * 500) / count : null,
  }
}
