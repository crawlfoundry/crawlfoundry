import type { ContentBriefBody, ContentGap } from '@crawlfoundry/contracts/agent/content'
import { foreignNote, foreignText } from '@crawlfoundry/contracts/content-signals'

// A briefing as a file for people and agents. What websites and searches say, the titles of
// the own pages included, is quoted: one line of plain text in quotation marks.
type Locale = 'de' | 'en'
const labels = {
  de: {
    briefing: 'Briefing',
    page: 'Seite',
    market: 'Markt',
    intent: 'Suchabsicht',
    volume: 'Suchvolumen',
    monthly: 'Suchen im Monat',
    notes: 'Notizen',
    outline: 'Gliederung',
    questions: 'Fragen',
    related: 'Verwandte Suchen',
    results: 'Gespeicherte Suchergebnisse',
    facts: 'Eigene Fakten',
    links: 'Linkziele',
    overlaps: 'Eigene Seiten zum selben Begriff',
    open: 'Offene Punkte',
    missing: 'Fehlende Daten',
    sources: 'Datenstand',
    asOf: 'Stand',
    impressions: 'Impressionen',
    position: 'Position',
  },
  en: {
    briefing: 'Briefing',
    page: 'Page',
    market: 'Market',
    intent: 'Search intent',
    volume: 'Search volume',
    monthly: 'searches a month',
    notes: 'Notes',
    outline: 'Outline',
    questions: 'Questions',
    related: 'Related searches',
    results: 'Stored search results',
    facts: 'Own facts',
    links: 'Link targets',
    overlaps: 'Own pages for the same term',
    open: 'Open points',
    missing: 'Missing data',
    sources: 'Data status',
    asOf: 'as of',
    impressions: 'impressions',
    position: 'position',
  },
}
const open: Record<Locale, Record<ContentBriefBody['open'][number], string>> = {
  de: {
    fetch_results: 'Suchergebnisse abrufen',
    fetch_metrics: 'Suchvolumen und Suchabsicht abrufen',
    connect_search: 'Search Console verbinden',
    run_audit: 'Website prüfen',
    confirm_company: 'Unternehmensprofil bestätigen',
    review_facts: 'Ungeprüfte Notizen prüfen',
    choose_page: 'Entscheiden, welche Seite für den Begriff stehen soll',
    answer_questions: 'Festlegen, welche Fragen die Seite beantwortet',
  },
  en: {
    fetch_results: 'Fetch the search results',
    fetch_metrics: 'Fetch search volume and intent',
    connect_search: 'Connect Search Console',
    run_audit: 'Check the website',
    confirm_company: 'Confirm the company profile',
    review_facts: 'Review unreviewed notes',
    choose_page: 'Decide which page stands for the term',
    answer_questions: 'Decide which questions the page answers',
  },
}
type Part = ContentGap['part'] | ContentBriefBody['sources'][number]['part']
const partNames: Record<Locale, Record<Part, string>> = {
  de: {
    audit: 'Website-Prüfung',
    search: 'Search Console',
    pages: 'Eigene Seiten',
    links: 'Linkziele',
    results: 'Suchergebnisse',
    intent: 'Suchabsicht',
    volume: 'Suchvolumen',
    questions: 'Fragen',
    facts: 'Eigene Fakten',
    overlaps: 'Eigene Seiten zum selben Begriff',
  },
  en: {
    audit: 'Website check',
    search: 'Search Console',
    pages: 'Own pages',
    links: 'Link targets',
    results: 'Search results',
    intent: 'Search intent',
    volume: 'Search volume',
    questions: 'Questions',
    facts: 'Own facts',
    overlaps: 'Own pages for the same term',
  },
}
const reasons: Record<Locale, Record<ContentGap['reason'], string>> = {
  de: {
    not_measured: 'noch nicht gemessen',
    not_connected: 'nicht verbunden',
    not_shared: 'gekauft und nur in der App sichtbar',
    no_right: 'kein Zugriff auf diesen Bereich',
    expired: 'abgelaufen',
    not_delivered: 'nicht geliefert',
  },
  en: {
    not_measured: 'not measured yet',
    not_connected: 'not connected',
    not_shared: 'bought and only visible in the app',
    no_right: 'no access to this area',
    expired: 'expired',
    not_delivered: 'not delivered',
  },
}
// The words the app uses for them.
const intents: Record<Locale, Record<NonNullable<ContentBriefBody['intent']>['value'], string>> = {
  de: {
    informational: 'Wissen',
    navigational: 'Marke',
    commercial: 'Vergleich',
    transactional: 'Kauf',
  },
  en: {
    informational: 'Informational',
    navigational: 'Brand',
    commercial: 'Comparison',
    transactional: 'Purchase',
  },
}
const categories: Record<Locale, Partial<Record<string, string>>> = {
  de: {
    ...{ brand: 'Marke', audience: 'Zielgruppe', offer: 'Angebot', tone: 'Tonalität' },
    ...{ decision: 'Entscheidungen', fact: 'Fakten', rule: 'Richtlinie', other: 'Sonstiges' },
  },
  en: {
    ...{ brand: 'Brand', audience: 'Audience', offer: 'Offering', tone: 'Tone of voice' },
    ...{ decision: 'Decisions', fact: 'Facts', rule: 'Guideline', other: 'Other' },
  },
}
const plain = (value: string) =>
  value
    .replace(/\s+/g, ' ')
    .replace(/[\\`*_[\]<>#|]/g, '\\$&')
    .trim()
const quoted = (value: string) => plain(foreignText(value))
const day = (at: number) => new Date(at).toISOString().slice(0, 10)

export function briefMarkdown(body: ContentBriefBody, locale: Locale) {
  const t = labels[locale]
  const parts: string[] = [`# ${t.briefing}: ${plain(body.keyword)}`]
  const add = (title: string, rows: string[], at?: number) => {
    if (rows.length) parts.push(`## ${title}${at ? ` (${day(at)})` : ''}`, rows.join('\n'))
  }
  const { market, results, intent, volume, questions, notes, outline } = body
  parts.push(
    [
      ...(body.url ? [`${t.page}: <${body.url}>`] : []),
      `${t.market}: ${[market.market, market.language, market.device, market.location].filter(Boolean).join(', ')}`,
      ...(volume
        ? [`${t.volume}: ${volume.value.toLocaleString(locale)} ${t.monthly} (${day(volume.at)})`]
        : []),
      ...(intent ? [`${t.intent}: ${intents[locale][intent.value]} (${day(intent.at)})`] : []),
    ].join('  \n'),
  )
  if (
    [results, questions].some(Boolean) ||
    [body.related, body.linkTargets, body.overlaps].some((rows) => rows.length)
  )
    parts.push(`> ${foreignNote[locale]}`)
  if (notes) parts.push(`## ${t.notes}`, notes)
  add(
    t.outline,
    outline.map(
      ({ heading, level = 2, note }) =>
        `${level === 3 ? '  ' : ''}- ${plain(heading)}${note ? ': ' + plain(note) : ''}`,
    ),
  )
  add(
    t.questions,
    (questions?.items ?? []).map((row) => '- ' + quoted(row)),
    questions?.at,
  )
  add(
    t.related,
    body.related.map((row) => '- ' + quoted(row)),
  )
  add(
    t.results,
    (results?.items ?? []).map(
      ({ position, title, url }) => `${position}. ${title === null ? '' : quoted(title) + ' '}<${url}>`,
    ),
    results?.at,
  )
  // Own notes keep their Markdown, one heading level below the briefing.
  // Goals of the client, such as clicks to win, are no matter of the author.
  const facts = body.facts.filter(({ category }) => category !== 'goal')
  if (facts.length)
    parts.push(
      `## ${t.facts}`,
      ...facts.map(
        ({ title, category, text, origin, at }) =>
          `### ${plain(title)} (${categories[locale][category] ?? category}, ${[origin && plain(origin), day(at)].filter(Boolean).join(', ')})\n\n${text}`,
      ),
    )
  add(
    locale === 'de' ? 'Wörter, die du vermeiden solltest' : 'Words to avoid',
    (body.words ?? []).map(({ avoid, use }) =>
      use ? '- ' + quoted(avoid) + ' → ' + quoted(use) : '- ' + quoted(avoid),
    ),
  )
  add(
    t.links,
    body.linkTargets.map(
      ({ url, title, anchor }) =>
        `- ${quoted(anchor)}: ${title === null || title === anchor ? '' : quoted(title) + ' '}<${url}>`,
    ),
  )
  add(
    t.overlaps,
    body.overlaps.map(
      ({ url, query, impressions, position }) =>
        `- <${url}>: ${quoted(query)}, ${impressions} ${t.impressions}${position === null ? '' : `, ${t.position} ${Math.round(position * 10) / 10}`}`,
    ),
  )
  add(
    t.open,
    body.open.map((point) => `- [ ] ${open[locale][point]}`),
  )
  add(
    t.missing,
    body.missing.map(({ part, reason }) => `- ${partNames[locale][part]}: ${reasons[locale][reason]}`),
  )
  add(
    t.sources,
    body.sources.map(({ part, at }) => `- ${partNames[locale][part]}: ${t.asOf} ${day(at)}`),
  )
  return parts.join('\n\n') + '\n'
}
