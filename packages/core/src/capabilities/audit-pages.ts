import type { Missing } from '@crawlfoundry/contracts/agent/common'
import {
  Anchors,
  AnchorsInput,
  ChangedLinks,
  ChangedLinksInput,
  ChangedPages,
  ChangedPagesInput,
  Depth,
  DepthInput,
  Devices,
  External,
  ExternalInput,
  Links,
  LinksInput,
  LinksSummary,
  Metrics,
  MetricsInput,
  PageLinksInput,
  PagePerformance,
  PagePerformanceInput,
  Pages,
  PagesInput,
  Priorities,
  PrioritiesInput,
  Repeated,
  RuleChanges,
  RunInput,
  sample,
  Structured,
  StructuredInput,
  Tree,
  TreeInput,
} from '@crawlfoundry/contracts/agent/audit-api'
import { PageField, trafficFields } from '@crawlfoundry/contracts/agent/audit'
import type { LinkInsight } from '@crawlfoundry/contracts/audit-insights'
import { pageAddress } from '@crawlfoundry/contracts/evidence'
import {
  auditAnchors,
  auditChangedPages,
  auditComparedLinks,
  auditComparedPages,
  auditComparison,
  auditDevices,
  auditExternalLinks,
  auditLinkDepth,
  auditLinks,
  auditLinkSummary,
  auditPerformancePages,
  auditPriorities,
  auditRepeatedLinks,
  auditSeenPages,
  auditStructuredData,
  auditTreeView,
} from '../index.ts'
import {
  about,
  comparedAbout,
  missingAudit,
  pageRef,
  place,
  ruleOf,
  runOf,
  time,
  trafficOf,
  windowed,
  without,
} from './audit-parts.ts'
import { wrong } from './execute.ts'
import { fitted } from './paging.ts'
import { capability, tool, type Call } from './registry.ts'

// Pages, links and the comparison of two runs.
const read = { right: 'read' } as const
const addressed = ['items.path']
// Columns that hold what stands on the page.
const pageTexts = ['title', 'description', 'canonical', 'canonicalPath', 'language', 'schema']

// Links and depth cost a look at the whole graph, so only what is answered is read.
function wanted(names: string[] | null): PageField[] {
  const known = PageField.options.filter((name) => names?.includes(name) ?? true)
  return known.length ? known : ['status']
}
const list = capability({
  id: 'audit.pages',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  paged: true,
  brief: ['path', 'status', 'title', 'indexability', 'findings'],
  title: { de: 'Seiten auflisten', en: 'List pages' },
  text: {
    de: 'Geprüfte Seiten mit Status, Titel, Indexierbarkeit und Befunden. Weitere Werte wie Wörter, Klicktiefe, Links oder clicks aus der Google-Suche über fields.',
    en: 'Checked pages with status, title, indexability and findings. fields adds words, click depth, links, clicks from Google Search and more.',
  },
  input: PagesInput,
  output: Pages,
  rest: { method: 'GET', path: '/audits/{auditId}/pages' },
  untrusted: [...addressed, ...pageTexts.map((name) => 'items.' + name)],
  example: { auditId: sample.audit, kind: 'issues' },
  async run(call, { auditId, descending, ...filter }) {
    const missing = await missingAudit(call, auditId)
    if (missing) return { data: { run: null, items: [] }, missing }
    const { fields } = call.page
    const query = {
      ...{ ...filter, audit: auditId, fields: wanted(fields) },
      clicks: trafficFields.some((name) => fields?.includes(name) ?? true),
      ...(descending !== undefined && { direction: descending ? ('desc' as const) : ('asc' as const) }),
    }
    const reader = call.as('search_console', 'read')
    const { items, first, ...page } = await windowed(call, (range) =>
      auditSeenPages(call.db, call.actor, call.site.id, { ...query, ...range }, reader),
    )
    return {
      data: { run: runOf(first.run), items: items.map(pageRef) },
      ...page,
      ...about(first.run, 'pages'),
      ...(first.traffic && trafficOf(first.traffic, ...trafficFields)),
      // A filter without effect is told, whatever columns were asked for.
      ...(filter.minClicks &&
        first.traffic &&
        'missing' in first.traffic && {
          missing: [{ fields: ['minClicks', 'items.clicks'], reason: first.traffic.missing }],
        }),
    }
  },
})
const tree = capability({
  id: 'audit.tree',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Ordner lesen', en: 'Read folders' },
  text: {
    de: 'Die Unterordner eines Ordners mit Seiten und Befunden.',
    en: 'The folders below a folder with their pages and findings.',
  },
  input: TreeInput,
  output: Tree,
  rest: { method: 'GET', path: '/audits/{auditId}/tree' },
  untrusted: ['folder', 'rows.folder'],
  example: { auditId: sample.audit },
  async run({ db, actor, site }, { auditId, folder }) {
    const { run, ...data } = await auditTreeView(db, actor, site.id, { audit: auditId, folder })
    return { data: { run: runOf(run), ...data }, ...about(run, 'pages') }
  },
})
const structured = capability({
  id: 'audit.structured_data',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Strukturierte Daten', en: 'Structured data' },
  text: {
    de: 'Gefundene Typen, Abdeckung und Seiten mit Fehlern oder fehlenden Feldern.',
    en: 'Types found, coverage and pages with errors or missing fields.',
  },
  input: StructuredInput,
  output: Structured,
  rest: { method: 'GET', path: '/audits/{auditId}/structured-data' },
  untrusted: addressed,
  example: { auditId: sample.audit },
  async run({ db, actor, site, ...call }, { auditId, schema, state }) {
    const { items, first, ...page } = await windowed(call, (range) =>
      auditStructuredData(db, actor, site.id, { audit: auditId, type: schema, state, ...range }),
    )
    const { run, coverage, types } = first
    return {
      data: { run: runOf(run), coverage, types, items: items.map(pageRef) },
      ...page,
      ...about(run, 'data'),
    }
  },
})
const performance = capability({
  id: 'audit.page_performance',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Seiten nach Leistung', en: 'Pages by performance' },
  text: {
    de: 'Antwortzeit, Größe und Laborwerte je Seite, die langsamste zuerst.',
    en: 'Answer time, size and lab values per page, the slowest first.',
  },
  input: PagePerformanceInput,
  output: PagePerformance,
  rest: { method: 'GET', path: '/audits/{auditId}/performance/pages' },
  untrusted: addressed,
  example: { auditId: sample.audit, slowest: 'elapsed' },
  async run({ db, actor, site, ...call }, { auditId, device, measuredOnly, slowest }) {
    const { items, first, ...page } = await windowed(call, (range) =>
      auditPerformancePages(db, actor, site.id, {
        ...{ audit: auditId, device, lab: measuredOnly, sort: slowest },
        ...range,
      }),
    )
    return {
      data: {
        run: runOf(first.run),
        items: items.map(({ urlId, path, status, elapsed, htmlBytes, lab }) => ({
          ...{ id: urlId, path, status, elapsed, htmlBytes },
          lab: lab && { ...lab, measuredAt: time(lab.measuredAt) },
        })),
      },
      ...page,
      ...about(first.run, 'performance'),
    }
  },
})
const devices = capability({
  id: 'audit.devices',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Desktop gegen Mobil', en: 'Desktop against mobile' },
  text: {
    de: 'Seiten, die auf dem Desktop anders antworten als mobil, mit den Unterschieden.',
    en: 'Pages that answer differently on desktop than on mobile, with the differences.',
  },
  input: RunInput,
  output: Devices,
  rest: { method: 'GET', path: '/audits/{auditId}/performance/devices' },
  untrusted: [...addressed, 'items.desktop'],
  example: { auditId: sample.audit },
  async run({ db, actor, site, ...call }, { auditId }) {
    const { items, first, ...page } = await windowed(call, (range) =>
      auditDevices(db, actor, site.id, { audit: auditId, ...range }),
    )
    const { run, summary, rules } = first
    return {
      data: {
        ...{ run: runOf(run), summary, rules },
        items: items.map(({ urlId, path, device }) => ({ id: urlId, path, desktop: device })),
      },
      ...page,
      ...about(run, 'performance'),
    }
  },
})
const priorities = capability({
  id: 'audit.priorities',
  ...read,
  title: { de: 'Was zuerst zählt', en: 'What matters first' },
  text: {
    de: 'Indexrisiken, gleiche Texte, verlorene Menülinks, langsame Vorlagen, Seiteninseln und die wichtigsten Regeln. Fehler zuerst, dann nach Google-Klicks. kind liefert alle Seiten eines Befunds.',
    en: 'Indexing risks, duplicate text, lost menu links, slow templates, isolated groups and the top rules. Errors first, then by Google clicks. kind returns all pages of one finding.',
  },
  input: PrioritiesInput,
  output: Priorities,
  rest: { method: 'GET', path: '/audits/{auditId}/priorities' },
  untrusted: ['items.pages', 'items.source', 'items.template', 'items.areas'],
  example: { auditId: sample.audit },
  async run(call, { auditId, kind }) {
    const { db, actor, site } = call
    const reader = call.as('search_console', 'read')
    const result = await auditPriorities(db, actor, site.id, auditId, reader, kind)
    const { run, before, items, traffic, indexUnchecked } = result
    return {
      data: fitted(call.channel, 'usual', kind ? 100 : 3, (rows) => ({
        run: runOf(run),
        before: before && runOf(before),
        indexUnchecked,
        items: items.map((item) =>
          item.kind === 'duplicate' ? item : { ...item, pages: item.pages.slice(0, rows) },
        ),
      })),
      ...about(run),
      ...trafficOf(
        traffic,
        'clicks',
        'pages.clicks',
        'pages.impressions',
        'clicksBefore',
        'source.clicks',
        'source.impressions',
      ),
    }
  },
})
export const auditPagesTool = tool(
  {
    name: 'audit_pages',
    title: { de: 'Seiten des Site Audits', en: 'Pages of the Site Audit' },
    text: {
      de: 'Listet geprüfte Seiten nach Kriterien, Ordnern, strukturierten Daten oder Leistung. priorities zeigt, was zuerst zählt. Eine einzelne Seite liefert page_details. Kostet nichts.',
      en: 'Lists checked pages by criterion, folder, structured data or performance. priorities shows what matters first. Use page_details for one page. Costs nothing.',
    },
  },
  { view: { list, tree, structured_data: structured, performance, devices, priorities } },
)

const linkRow = (link: LinkInsight) => ({
  from: pageAddress(link.source),
  to: pageAddress(link.target),
  anchor: link.anchor,
  placement: link.placement,
  count: link.count,
  status: link.status,
  nofollow: (link.flags & 1) > 0,
  requested: link.requested,
})
export { linkRow }
const summary = capability({
  id: 'audit.link_summary',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Interne Verlinkung im Überblick', en: 'Internal links at a glance' },
  text: {
    de: 'Zahl und Art der Links, verwaiste und schwach verlinkte Seiten, stärkste und schwächste Seiten. Weitere zeigt die Klicktiefe (depth) mit filter authorityHigh oder authorityLow.',
    en: 'Number and kinds of links, orphaned and weakly linked pages, strongest and weakest pages. The click depth (depth) with filter authorityHigh or authorityLow shows more of them.',
  },
  input: RunInput,
  output: LinksSummary,
  rest: { method: 'GET', path: '/audits/{auditId}/links/summary' },
  untrusted: ['strongest', 'weakest'],
  example: { auditId: sample.audit },
  async run({ db, actor, site, channel }, { auditId }) {
    const missing = await missingAudit({ db, actor, site }, auditId)
    if (missing)
      return {
        data: {
          run: null,
          totals: null,
          kinds: null,
          pages: null,
          structure: null,
          strongest: [],
          weakest: [],
        },
        missing,
      }
    const { run, strongest, weakest, ...data } = await auditLinkSummary(db, actor, site.id, {
      audit: auditId,
    })
    return {
      data: fitted(channel, 'usual', 10, (rows) => ({
        ...{ run: runOf(run), ...data },
        strongest: strongest.slice(0, rows).map(pageRef),
        weakest: weakest.slice(0, rows).map(pageRef),
      })),
      ...about(run, 'links'),
    }
  },
})
type LinkFilter = Omit<Parameters<typeof auditLinks>[3], 'audit' | 'limit' | 'offset'>
async function linkList(
  { db, actor, site, ...call }: Call,
  audit: string | undefined,
  filter: LinkFilter,
) {
  const { items, first, ...page } = await windowed(call, (range) =>
    auditLinks(db, actor, site.id, { ...filter, ...range, audit }),
  )
  return {
    data: {
      run: runOf(first.run),
      page: first.page && pageRef(first.page),
      occurrences: first.occurrences,
      items: items.map(linkRow),
    },
    ...page,
    ...about(first.run, 'links'),
  }
}
const linkText = ['page', 'items.from', 'items.to', 'items.anchor', 'items.requested']
const links = capability({
  id: 'audit.links',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Interne Links auflisten', en: 'List internal links' },
  text: {
    de: 'Einzelne interne Links mit Ankertext und Status, auch nur die einer Seite oder nur defekte.',
    en: 'Single internal links with anchor text and status, also those of one page or only broken ones.',
  },
  input: LinksInput,
  output: Links,
  rest: { method: 'GET', path: '/audits/{auditId}/links' },
  untrusted: linkText,
  example: { auditId: sample.audit, rel: 'all' },
  run(call, { auditId, url, ...filter }) {
    // A direction is seen from one page.
    if (filter.direction && !url) throw wrong('url', 'required')
    return linkList(call, auditId, { ...filter, ...place(url) })
  },
})
export const pageLinks = capability({
  id: 'audit.page_links',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Links einer Seite', en: 'Links of one page' },
  text: {
    de: 'Alle internen Links zu einer Seite oder von ihr.',
    en: 'All internal links to a page or from it.',
  },
  input: PageLinksInput,
  output: Links,
  rest: { method: 'GET', path: '/audits/{auditId}/pages/{pageId}/links' },
  untrusted: linkText,
  example: { auditId: sample.audit, pageId: sample.page, direction: 'in' },
  run: (call, { auditId, pageId, ...filter }) =>
    linkList(call, auditId, { ...filter, ...place(pageId) }),
})
const anchors = capability({
  id: 'audit.anchors',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Ankertexte auflisten', en: 'List anchor texts' },
  text: {
    de: 'Ankertexte interner Links mit Zahl der Quellen und Ziele, auch nur für eine Seite.',
    en: 'Anchor texts of internal links with their number of sources and targets, also for one page.',
  },
  input: AnchorsInput,
  output: Anchors,
  rest: { method: 'GET', path: '/audits/{auditId}/links/anchors' },
  untrusted: ['page', 'items.anchor', 'items.examples'],
  example: { auditId: sample.audit },
  async run({ db, actor, site, ...call }, { auditId, url, search }) {
    const { items, first, ...page } = await windowed(call, (range) =>
      auditAnchors(db, actor, site.id, { audit: auditId, search, ...place(url), ...range }),
    )
    return {
      data: {
        run: runOf(first.run),
        page: first.page && pageRef(first.page),
        items: items.map(({ text, occurrences, sources, targets, examples }) => ({
          ...{ anchor: text, links: occurrences, sources, targets },
          examples: examples.map(({ path }) => path),
        })),
      },
      ...page,
      ...about(first.run, 'links'),
    }
  },
})
const repeated = capability({
  id: 'audit.repeated_links',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Wiederkehrende Links', en: 'Repeated links' },
  text: {
    de: 'Links aus Vorlagen wie Menü und Fußzeile, die auf vielen Seiten stehen. Ein Fehler darin betrifft alle.',
    en: 'Links of templates such as menu and footer that stand on many pages. One mistake there affects all of them.',
  },
  input: RunInput,
  output: Repeated,
  rest: { method: 'GET', path: '/audits/{auditId}/links/repeated' },
  untrusted: ['links'],
  example: { auditId: sample.audit },
  async run({ db, actor, site }, { auditId }) {
    const { run, links } = await auditRepeatedLinks(db, actor, site.id, { audit: auditId })
    return { data: { run: runOf(run), links }, ...about(run, 'links') }
  },
})
const depth = capability({
  id: 'audit.link_depth',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Klicktiefe', en: 'Click depth' },
  text: {
    de: 'Seiten mit ihrem Abstand zur Startseite und ihren Impressionen, etwa zu tief verlinkte Seiten mit Nachfrage.',
    en: 'Pages with their distance from the homepage and their impressions, such as pages linked too deep that people search for.',
  },
  input: DepthInput,
  output: Depth,
  rest: { method: 'GET', path: '/audits/{auditId}/links/depth' },
  untrusted: [...addressed, 'distribution.areas.folder'],
  example: { auditId: sample.audit, minDepth: 0 },
  async run(call, { auditId, sortBy, ...filter }) {
    const { db, actor, site } = call
    const reader = call.as('search_console', 'read')
    const { items, first, ...page } = await windowed(call, (range) =>
      auditLinkDepth(
        ...([db, actor, site.id] as const),
        { ...filter, ...range, sort: sortBy, audit: auditId },
        reader,
      ),
    )
    const { run, distribution, traffic } = first
    return {
      data: {
        ...{ run: runOf(run), distribution },
        items: items.map((row) => pageRef(without(row, 'destinations'))),
      },
      ...page,
      ...about(run, 'links'),
      ...trafficOf(traffic, 'clicks', 'impressions'),
    }
  },
})
const external = capability({
  id: 'audit.external_links',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Externe Links', en: 'External links' },
  text: {
    de: 'Links zu anderen Websites mit Status, defekte zuerst. target nennt alle Seiten mit einem Link.',
    en: 'Links to other websites with their status, broken ones first. target names all pages with one link.',
  },
  input: ExternalInput,
  output: External,
  rest: { method: 'GET', path: '/audits/{auditId}/links/external' },
  untrusted: ['items.url', 'items.from'],
  example: { auditId: sample.audit },
  async run({ db, actor, site, ...call }, { auditId, target, httpStatus, ...filter }) {
    const query = { ...filter, audit: auditId, status: httpStatus, url: target }
    const found = await windowed(call, (range) =>
      auditExternalLinks(db, actor, site.id, { ...query, ...range }),
    )
    const { first } = found
    const run = runOf(first.run)
    const base = about(first.run, 'links')
    if (first.kind === 'missing')
      return {
        data: { run, domains: null, states: null, items: [] },
        missing: [{ fields: ['items'], reason: first.missing }],
        ...base,
      }
    if (first.kind === 'pages') {
      const from = found.items.flatMap((row) => ('path' in row ? [row.path] : []))
      return {
        data: { run, domains: null, states: null, items: [{ ...first.link, from }] },
        ...{ total: found.total, next: found.next },
        ...base,
      }
    }
    const items = found.items.flatMap((row) =>
      'examples' in row
        ? [
            {
              ...{ url: row.url, state: row.state, status: row.status, pages: row.pages },
              from: row.examples.map(({ path }) => path),
            },
          ]
        : [],
    )
    return {
      data: { run, domains: first.domains, states: first.states, items },
      ...{ total: found.total, next: found.next },
      ...base,
    }
  },
})
export const auditLinksTool = tool(
  {
    name: 'audit_links',
    title: { de: 'Interne und externe Links', en: 'Internal and external links' },
    text: {
      de: 'Zeigt die Verlinkung einer Website aus dem Site Audit: Überblick, einzelne Links, Ankertexte, Klicktiefe mit Impressionen und externe Links. Passende neue Links schlägt link_suggestions vor. Kostet nichts.',
      en: 'Shows how a website is linked, from the Site Audit: overview, single links, anchor texts, click depth with impressions and external links. link_suggestions proposes new ones. Costs nothing.',
    },
  },
  { view: { summary, list: links, anchors, repeated, depth, external } },
)

const metrics = capability({
  id: 'audit.compare',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  title: { de: 'Kennzahlen zweier Audits', en: 'Figures of two audits' },
  text: {
    de: 'Alle Kennzahlen vorher und nachher, dazu dieselben Werte nur über die gemeinsamen Seiten.',
    en: 'All figures before and after, and the same over the pages both audits checked.',
  },
  input: MetricsInput,
  output: Metrics,
  rest: { method: 'GET', path: '/audits/compare' },
  example: { before: sample.before, after: sample.audit },
  async run({ db, actor, site }, pair) {
    const { before, after, ...data } = await auditComparison(db, actor, site.id, pair)
    const unknown = data.metrics.flatMap((row) => (row.difference === null ? [row.metric] : []))
    const others = unknown.filter((metric) => metric !== 'orphans')
    const missing: Missing[] = [
      ...(others.length
        ? [{ fields: others.map((metric) => 'metrics.' + metric), reason: 'not_measured' as const }]
        : []),
      ...(unknown.length > others.length
        ? [
            {
              ...{ fields: ['metrics.orphans'], reason: 'not_measured' as const },
              next: 'Pages without internal links are found by comparing with the sitemap. One of the audits read none.',
            },
          ]
        : []),
      ...(data.common ? [] : [{ fields: ['common'], reason: 'no_comparison' as const }]),
    ]
    return {
      data: { before: runOf(before), after: runOf(after), ...data },
      ...comparedAbout({ before, after }),
      missing,
    }
  },
})
const rules = capability({
  id: 'audit.compare_findings',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  paged: true,
  title: { de: 'Befunde zweier Audits', en: 'Findings of two audits' },
  text: {
    de: 'Je Regel, auf wie vielen Seiten sie neu, behoben oder unverändert ist.',
    en: 'Per rule, on how many pages it is new, fixed or unchanged.',
  },
  input: MetricsInput,
  output: RuleChanges,
  rest: { method: 'GET', path: '/audits/compare/findings' },
  example: { before: sample.before, after: sample.audit },
  async run({ db, actor, site, ...call }, pair) {
    const { items, first, ...page } = await windowed(call, async (range) => {
      const found = await auditComparedPages(db, actor, site.id, { ...pair, ...range })
      if (found.kind !== 'rules') throw new Error('Unexpected kind of comparison')
      return found
    })
    return {
      data: { before: runOf(first.before), after: runOf(first.after), items },
      ...page,
      ...comparedAbout(first),
    }
  },
})
const changedPages = capability({
  id: 'audit.compare_pages',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  paged: true,
  title: { de: 'Veränderte Seiten', en: 'Changed pages' },
  text: {
    de: 'Seiten mit neuen oder behobenen Befunden und ihren Klicks. lostClicks zeigt nur Seiten, die Klicks verloren haben.',
    en: 'Pages with new or fixed findings and their clicks. lostClicks shows only pages that lost clicks.',
  },
  input: ChangedPagesInput,
  output: ChangedPages,
  rest: { method: 'GET', path: '/audits/compare/pages' },
  untrusted: addressed,
  example: { before: sample.before, after: sample.audit, state: 'new' },
  async run(call, { rule, ...filter }) {
    const { db, actor, site } = call
    const reader = call.as('search_console', 'read')
    const query = { ...filter, rule: rule === undefined ? undefined : ruleOf(rule) }
    const { items, first, ...page } = await windowed(call, (range) =>
      auditChangedPages(db, actor, site.id, { ...query, ...range }, reader),
    )
    return {
      data: {
        before: runOf(first.before),
        after: runOf(first.after),
        items: items.map(pageRef),
      },
      ...page,
      ...comparedAbout(first),
      ...trafficOf(first.traffic, 'clicks', 'clicksBefore', 'impressions'),
    }
  },
})
const changedLinks = capability({
  id: 'audit.compare_links',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  paged: true,
  title: { de: 'Veränderte Links', en: 'Changed links' },
  text: {
    de: 'Neue, entfernte und geänderte interne Links zwischen zwei Audits.',
    en: 'Added, removed and changed internal links between two audits.',
  },
  input: ChangedLinksInput,
  output: ChangedLinks,
  rest: { method: 'GET', path: '/audits/compare/links' },
  untrusted: ['items.from', 'items.to', 'items.before', 'items.after'],
  example: { before: sample.before, after: sample.audit },
  async run({ db, actor, site, ...call }, { change, ...filter }) {
    const { items, first, ...page } = await windowed(call, (range) =>
      auditComparedLinks(db, actor, site.id, { ...filter, state: change, ...range }),
    )
    return {
      data: {
        ...{ before: runOf(first.before), after: runOf(first.after), counts: first.counts },
        items: items.map(({ source, target, placement, state, before, after }) => ({
          ...{ from: source.path, to: target.path, placement, change: state, before, after },
        })),
      },
      ...page,
      ...comparedAbout(first),
    }
  },
})
export const comparedViews = {
  ...{ compare: metrics, compare_findings: rules },
  ...{ compare_pages: changedPages, compare_links: changedLinks },
}
