import { isDeepStrictEqual } from 'node:util'
import { linksFor, linkTotals, type LinkList, type Report } from '@crawlfoundry/contracts/documents'
import {
  buildChapters,
  reportText,
  reportTitle,
  summaryChapter,
} from '@crawlfoundry/contracts/shared-reports'
import { documents, type Scope, type Tx } from '@crawlfoundry/database'
import { readSnapshot } from './report-readings.ts'

type Section = Report['sections'][number]

// The app sends reports it composed in the browser, so nobody knows where their figures come from.
// A section about links only counts as the website's own if it shows nothing but an imported list
// of that day. Every other one stays without an origin and leaves like bought data.
export async function withLinkOrigin(tx: Tx, s: Scope, title: string, body: Report): Promise<Report> {
  const sections: Section[] = []
  for (const { ...section } of body.sections) {
    delete section.links
    const lists =
      section.chapter === 'links' || section.part === 'backlinks'
        ? await documents.linkLists(tx, s, section.date)
        : []
    const own = lists.some((list) => showsOnly(list, section, s.domain, body.language ?? 'de'))
    sections.push({ ...section, ...(own && { links: 'own' as const }) })
  }
  const report = { ...body, sections }
  report.generatedText = await originalText(tx, s, title, report)
  return report
}

function matches(section: Section, source: Section) {
  return (
    section.text === source.text &&
    section.heading === source.heading &&
    section.next === source.next &&
    isDeepStrictEqual(section.metrics, source.metrics) &&
    isDeepStrictEqual(section.table, source.table) &&
    isDeepStrictEqual(section.chart, source.chart)
  )
}

// Rebuild the summary only from chapters that matched the stored readings.
async function originalText(tx: Tx, s: Scope, title: string, body: Report) {
  const { language = 'de', period, rival, sections } = body
  if (title !== reportTitle(language, body.theme, period)) return false
  if (body.intro !== reportText(language)('rpDefaultIntro', { domain: s.domain })) return false
  if (sections.some((section) => !section.chapter && !section.part)) return false
  const { site, readings } = await readSnapshot(tx, s, { period, ...(rival && { rival }) })
  const originals = buildChapters(
    site,
    readings,
    language,
    body.depth ?? 'full',
    body.theme ?? 'seo',
    body.compare,
  )
  const chosen = []
  for (const section of sections) {
    if (section.chapter === 'summary') continue
    const original = originals.find(
      ({ chapter, section: source }) =>
        (section.chapter ? section.chapter === chapter : section.part === source.part) &&
        matches(section, source),
    )
    if (!original) return false
    chosen.push(original)
  }
  const summary = chosen.length > 1 && summaryChapter(chosen, language, period)
  return sections.every((s) => s.chapter !== 'summary' || (summary && matches(s, summary.section)))
}

function showsOnly(
  list: LinkList,
  { metrics = [], table, chart }: Section,
  host: string,
  language: 'de' | 'en',
) {
  const t = reportText(language)
  const rows = linksFor(list, { host, path: '' })
  const all = linkTotals(rows)
  // What was lost before the period of the report is not in its figures.
  const active = linkTotals(rows.filter((row) => !row.lost))
  const between = new Map([
    [t('rpBlDomains'), [active.domains, all.domains]],
    [t('rpBlActive'), [all.active, all.active]],
    [t('rpBlNew'), [0, rows.length]],
    [t('rpBlLost'), [0, all.lost]],
  ])
  const domains = new Set(rows.map((row) => row.domain))
  const states = [t('rsNew'), t('rsLost')]
  return (
    !chart &&
    metrics.every(({ label, value, previous }) => {
      const [least = 1, most = 0] = between.get(label) ?? []
      const count = Number(value.replace(/\D/gu, ''))
      return !previous && count >= least && count <= most && count.toLocaleString(language) === value
    }) &&
    (!table ||
      (table.columns.join() === [t('rsDomain'), t('rsState'), t('rsDate')].join() &&
        table.rows.every(
          ([domain = '', state = '', date = '', ...rest]) =>
            !rest.length &&
            domains.has(domain) &&
            states.includes(state) &&
            /^\d{4}-\d\d-\d\d$/u.test(date),
        )))
  )
}
