import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Rule } from './audit-rules.ts'
import { KeywordId, Phrase, SerpType } from './keywords.ts'
import { PagesAhead, RankingCourse, VisitEstimate } from './ranking-course.ts'

// Why a keyword or a page may have lost: what changed around a day, as stored.
// Every entry is a possible reason with its numbers, never a proven cause.

const day = z.iso.date()
const time = z.int().min(946684800000).max(8640000000000000)
const count = z.int().min(0).max(10_000_000_000)
const rank = z.int().min(1).max(100)
const url = z.string().max(2048)

export const DiagnosisQuery = z
  .strictObject({
    keywordId: KeywordId.optional(),
    // The same words in every market and on every device they are saved for.
    phrase: Phrase.optional(),
    // A page of the website with its scheme, for every keyword it ranked for.
    url: z
      .url({ protocol: /^https?$/ })
      .max(2048)
      .optional(),
    // Without a day the largest loss decides: between from and to, or of the last 90 days.
    changeDate: day.optional(),
    from: day.optional(),
    to: day.optional(),
    // How far before and after the day measurements count.
    days: z.int().min(7).max(90).default(28),
  })
  .refine((q) => [q.keywordId, q.phrase, q.url].filter((value) => value !== undefined).length === 1, {
    message: 'Either a keyword or a page',
  })
  .refine((q) => !q.from === !q.to && !(q.from && q.changeDate) && (q.from ?? '') <= (q.to ?? ''), {
    message: 'Either a day or a range of days',
  })
export type DiagnosisQuery = z.infer<typeof DiagnosisQuery>

const Measured = z
  .strictObject({ day, position: rank.nullable(), depth: rank, url: url.nullable() })
  .nullable()
export const DiagnosisStrength = z.enum(['strong', 'medium', 'weak'])
const signal = <C extends string, S extends z.ZodRawShape>(cause: C, shape: S) =>
  z.strictObject({ cause: z.literal(cause), strength: DiagnosisStrength, ...shape })
const change = { before: count, after: count }
const periods = { from: day, to: day, previousFrom: day, previousTo: day }
// The page as the first check after the day saw it.
const seen = { url, checkedAt: time }
export const DiagnosisSignal = z.discriminatedUnion('cause', [
  signal('pageFailed', { ...seen, status: z.int().min(400).max(599) }),
  signal('notIndexable', seen),
  signal('pageMissing', seen),
  // Another page of the website ranks since.
  signal('pageChanged', { from: url, to: url, keywords: count }),
  signal('wrongPage', { url, targetPage: url, keywords: count }),
  signal('severalPages', { keywords: count }),
  signal('titleChanged', {
    ...seen,
    before: z.string().max(2000).nullable(),
    after: z.string().max(2000).nullable(),
  }),
  signal('lessText', { ...seen, ...change }),
  signal('fewerLinks', { ...seen, ...change }),
  signal('newFindings', { ...seen, rules: z.array(Rule).min(1).max(50) }),
  signal('rivalsPassed', {
    items: z
      .array(
        z.strictObject({
          host: z.string().max(253),
          fixed: z.boolean(),
          keywords: count,
          // The best place on either side. Null before: not in the list.
          before: rank.nullable(),
          after: rank,
        }),
      )
      .min(1)
      .max(10),
  }),
  signal('newElements', {
    items: z
      .array(z.strictObject({ type: SerpType, keywords: count }))
      .min(1)
      .max(64),
  }),
  // Search Console, two equally long periods.
  signal('lessDemand', { ...change, ...periods }),
  // Other keywords of the website lost in the same days.
  signal('wholeWebsite', { lost: count, compared: count }),
  // Links from other websites, by the saved lists before the day and the first one from then on.
  signal('linksLost', {
    ...{ url, before: day.nullable(), after: day, domains: count },
    // The strongest ones.
    items: z
      .array(
        z.strictObject({ domain: z.string().max(253), authority: z.int().min(0).max(100).nullable() }),
      )
      .min(1)
      .max(5),
  }),
])
export type DiagnosisSignal = z.infer<typeof DiagnosisSignal>
export type DiagnosisCause = DiagnosisSignal['cause']
export const DiagnosisCause = z.enum(
  DiagnosisSignal.options.map(({ shape }) => shape.cause.value) as [DiagnosisCause, ...DiagnosisCause[]],
)

// What was looked at and speaks against a cause. Named so nobody follows only one side.
const fact = <C extends string, S extends z.ZodRawShape>(name: C, shape: S) =>
  z.strictObject({ fact: z.literal(name), ...shape })
export const DiagnosisCounter = z.discriminatedUnion('fact', [
  // The checks on both sides saw the same page.
  fact('pageSame', { url, checkedBefore: time, checkedAt: time }),
  // The same page of the website still ranks for all of these keywords.
  fact('rankingPageSame', { keywords: count }),
  fact('websiteStable', { lost: count, compared: count }),
  fact('noNewRivals', { keywords: count }),
  fact('elementsSame', { keywords: count }),
  fact('demandSame', { ...change, ...periods }),
  // Search Console shows no loss in clicks and position for the same days.
  fact('clicksSame', { ...change, ...periods }),
  // Two complete lists of links name the same links to the page.
  fact('linksSame', { url, before: day, after: day }),
])
export type DiagnosisCounter = z.infer<typeof DiagnosisCounter>
export type DiagnosisFact = DiagnosisCounter['fact']

// What the answer could not look at.
export const DiagnosisGap = z.enum([
  'noLoss',
  'noMeasurementBefore',
  'noMeasurementAfter',
  'unconfirmed',
  'noResultList',
  'noElements',
  'noCheckBefore',
  'noCheckAfter',
  // The connection may not read the audit, so nothing is said about it.
  'checksClosed',
  'searchClosed',
  'searchNotConnected',
  // Connected, but nothing is stored for the days around the loss.
  'noSearchData',
  // The days are stored, Google only names no row for this query or page.
  'noSearchRow',
  // No complete lists of links on both sides of the day.
  'noLinkLists',
  'linksClosed',
])
export type DiagnosisGap = z.infer<typeof DiagnosisGap>

export const RankingDiagnosis = z.strictObject({
  workspaceId: WorkspaceId,
  // Null without a loss to look at.
  changeDate: day.nullable(),
  // The day was found in the measurements, not given.
  detected: z.boolean(),
  days: z.int(),
  // The keywords with the largest loss, and how many were compared.
  keywords: z
    .array(z.strictObject({ id: KeywordId, phrase: Phrase, before: Measured, after: Measured }))
    .max(25),
  compared: count,
  lost: count,
  // Clicks and position from Search Console next to the measured ranks.
  search: z
    .strictObject({
      from: day,
      to: day,
      previousFrom: day,
      previousTo: day,
      clicks: z.strictObject(change),
      impressions: z.strictObject(change),
      position: z.strictObject({ before: z.number().nullable(), after: z.number().nullable() }),
    })
    .nullable(),
  // Strongest first.
  signals: z.array(DiagnosisSignal).max(15),
  against: z.array(DiagnosisCounter).max(8),
  gaps: z.array(DiagnosisGap).max(DiagnosisGap.options.length),
  // The entry to act on first, see diagnosisTexts.
  next: z.string().max(40).nullable(),
  // Only for a keyword: what was seen when, on one time axis.
  course: RankingCourse.nullable(),
  // What the change of the place may mean in visits a month. Null without a search volume.
  estimate: VisitEstimate.nullable(),
  // The pages that rank ahead against the own one, from the newest free comparison.
  ahead: PagesAhead.nullable(),
})
export type RankingDiagnosis = z.infer<typeof RankingDiagnosis>

type Text = Record<'de' | 'en', { reason: string; step: string }>
// Wording for people and agents. A reason names what was seen and stays a possibility.
export const diagnosisTexts: Record<DiagnosisCause | DiagnosisGap, Text> = {
  checksClosed: {
    de: {
      reason: 'Diese Verbindung darf die Website-Prüfungen nicht lesen.',
      step: 'Lies die Website-Prüfung selbst oder gib der Verbindung das Leserecht für Site Audit.',
    },
    en: {
      reason: 'This connection may not read the website checks.',
      step: 'Look at the site audit yourself or give the connection the right to read it.',
    },
  },
  pageFailed: {
    de: {
      reason: 'Die Seite war bei der Prüfung nach dem Tag nicht erreichbar. Das könnte der Grund sein.',
      step: 'Öffne die Seite und stelle sie wieder her oder leite sie auf eine passende Seite weiter.',
    },
    en: {
      reason: 'The page did not open in the check after that day. This could be the reason.',
      step: 'Open the page and restore it or redirect it to a suitable page.',
    },
  },
  notIndexable: {
    de: {
      reason: 'Die Seite bittet Suchmaschinen seit der letzten Prüfung, sie nicht aufzunehmen.',
      step: 'Entferne die Angabe noindex, wenn die Seite gefunden werden soll.',
    },
    en: {
      reason: 'Since the last check the page asks search engines not to list it.',
      step: 'Remove noindex if people should find the page.',
    },
  },
  pageMissing: {
    de: {
      reason: 'Die Seite kam in der vollständigen Prüfung nach dem Tag nicht mehr vor.',
      step: 'Prüfe, ob die Seite umgezogen ist oder keine Links mehr auf sie zeigen.',
    },
    en: {
      reason: 'The page no longer appeared in the full check after that day.',
      step: 'Check whether the page moved or nothing links to it any more.',
    },
  },
  pageChanged: {
    de: {
      reason: 'Seit dem Tag rankt eine andere Seite der Website.',
      step: 'Entscheide, welche Seite ranken soll, und verlinke diese von der anderen.',
    },
    en: {
      reason: 'Another page of the website ranks since that day.',
      step: 'Decide which page should rank and link to it from the other one.',
    },
  },
  wrongPage: {
    de: {
      reason: 'Es rankt nicht die gewünschte Zielseite.',
      step: 'Verlinke die Zielseite von der rankenden Seite oder ändere die Zielseite.',
    },
    en: {
      reason: 'The ranking page is not the chosen target page.',
      step: 'Link to the target page from the ranking page or change the target page.',
    },
  },
  severalPages: {
    de: {
      reason: 'Mehrere eigene Seiten stehen jetzt in derselben Ergebnisliste.',
      step: 'Lege eine Hauptseite fest und fasse ähnliche Inhalte zusammen.',
    },
    en: {
      reason: 'Several own pages are now in the same result list.',
      step: 'Choose a main page and merge similar content.',
    },
  },
  titleChanged: {
    de: {
      reason: 'Der Seitentitel wurde geändert. Das kann die Position beeinflussen.',
      step: 'Vergleiche den alten und den neuen Titel mit dem Keyword.',
    },
    en: {
      reason: 'The page title was changed. This can affect the position.',
      step: 'Compare the old and the new title with the keyword.',
    },
  },
  lessText: {
    de: {
      reason: 'Die Seite hat deutlich weniger Text als vorher.',
      step: 'Prüfe, ob wichtige Abschnitte entfernt wurden.',
    },
    en: {
      reason: 'The page has much less text than before.',
      step: 'Check whether important sections were removed.',
    },
  },
  fewerLinks: {
    de: {
      reason: 'Weniger eigene Seiten verlinken auf diese Seite als vorher.',
      step: 'Setze passende interne Links auf die Seite.',
    },
    en: {
      reason: 'Fewer own pages link to this page than before.',
      step: 'Add suitable internal links to the page.',
    },
  },
  newFindings: {
    de: {
      reason: 'Die Prüfung nach dem Tag meldet auf der Seite neue Fehler.',
      step: 'Behebe die neuen Fehler und prüfe die Seite erneut.',
    },
    en: {
      reason: 'The check after that day reports new errors on the page.',
      step: 'Fix the new errors and check the page again.',
    },
  },
  rivalsPassed: {
    de: {
      reason: 'Andere Websites sind seit dem Tag an der eigenen vorbeigezogen.',
      step: 'Vergleiche deren Seiten mit der eigenen und ergänze, was fehlt.',
    },
    en: {
      reason: 'Other websites moved up past this one since that day.',
      step: 'Compare their pages with your own and add what is missing.',
    },
  },
  newElements: {
    de: {
      reason: 'Die Ergebnisseite zeigt neue Elemente. Sie können Klicks und Plätze kosten.',
      step: 'Sieh dir die Ergebnisseite an und prüfe, ob du in dem Element erscheinen kannst.',
    },
    en: {
      reason: 'The result page shows new elements. They can cost clicks and places.',
      step: 'Look at the result page and check whether you can appear in the element.',
    },
  },
  lessDemand: {
    de: {
      reason: 'Die Suchanfrage wurde seltener angezeigt. Vielleicht suchen weniger Menschen danach.',
      step: 'Vergleiche mit dem Vorjahr, bevor du die Seite änderst.',
    },
    en: {
      reason: 'The query was shown less often. Perhaps fewer people search for it.',
      step: 'Compare with last year before you change the page.',
    },
  },
  wholeWebsite: {
    de: {
      reason: 'Viele Keywords der Website haben in denselben Tagen verloren.',
      step: 'Suche zuerst nach einer Änderung an der ganzen Website.',
    },
    en: {
      reason: 'Many keywords of the website lost in the same days.',
      step: 'Look for a change to the whole website first.',
    },
  },
  linksLost: {
    de: {
      reason: 'Andere Websites verlinken nicht mehr auf die Seite. Das kann die Position beeinflussen.',
      step: 'Sieh dir die verlorenen Links an und bitte die Websites, sie wieder zu setzen.',
    },
    en: {
      reason: 'Other websites no longer link to the page. This can affect the position.',
      step: 'Look at the lost links and ask the websites to restore them.',
    },
  },
  noLoss: {
    de: {
      reason: 'In den Messungen gibt es keinen Rückgang.',
      step: 'Nenne ein Datum, wenn du einen bestimmten Tag untersuchen möchtest.',
    },
    en: {
      reason: 'The measurements show no loss.',
      step: 'Name a date to look at a certain day.',
    },
  },
  noMeasurementBefore: {
    de: {
      reason: 'Vor dem Tag gibt es keine Messung zum Vergleichen.',
      step: 'Wähle ein späteres Datum oder einen längeren Zeitraum.',
    },
    en: {
      reason: 'There is no measurement before that day to compare with.',
      step: 'Choose a later date or a longer period.',
    },
  },
  noMeasurementAfter: {
    de: {
      reason: 'Nach dem Tag wurde noch nicht gemessen.',
      step: 'Miss die Keywords neu.',
    },
    en: {
      reason: 'Nothing was measured after that day.',
      step: 'Measure the keywords again.',
    },
  },
  unconfirmed: {
    de: {
      reason: 'Der Verlust ist noch nicht durch eine zweite Messung bestätigt.',
      step: 'Warte die nächste Messung ab.',
    },
    en: {
      reason: 'A second measurement has not confirmed the loss yet.',
      step: 'Wait for the next measurement.',
    },
  },
  noResultList: {
    de: {
      reason: 'Für den Vergleich fehlt eine gespeicherte Ergebnisliste.',
      step: 'Miss die Keywords neu, um andere Websites zu vergleichen.',
    },
    en: {
      reason: 'A stored result list is missing for the comparison.',
      step: 'Measure the keywords again to compare other websites.',
    },
  },
  noElements: {
    de: {
      reason: 'Die Elemente der Ergebnisseite sind nicht an beiden Tagen gespeichert.',
      step: 'Miss die Keywords neu, um sie zu vergleichen.',
    },
    en: {
      reason: 'The elements of the result page are not stored on both days.',
      step: 'Measure the keywords again to compare them.',
    },
  },
  noCheckBefore: {
    de: {
      reason: 'Vor dem Tag gibt es keine Prüfung mit dieser Seite.',
      step: 'Vergleiche die Seite selbst mit einer älteren Fassung.',
    },
    en: {
      reason: 'No check before that day contains this page.',
      step: 'Compare the page with an older version yourself.',
    },
  },
  noCheckAfter: {
    de: {
      reason: 'Seit dem Tag wurde die Website nicht geprüft.',
      step: 'Starte eine neue Website-Prüfung.',
    },
    en: {
      reason: 'The website was not checked since that day.',
      step: 'Start a new website check.',
    },
  },
  searchClosed: {
    de: {
      reason: 'Die Daten der Search Console sind für diese Website nicht freigegeben.',
      step: 'Schalte den Bereich Google Search ein, wenn du ihn nutzen möchtest.',
    },
    en: {
      reason: 'Search Console data is not open for this website.',
      step: 'Turn on Google Search if you want to use it.',
    },
  },
  searchNotConnected: {
    de: {
      reason: 'Für diese Website ist keine Search Console verbunden.',
      step: 'Verbinde die Search Console, um Klicks und Einblendungen zu vergleichen.',
    },
    en: {
      reason: 'No Search Console is connected for this website.',
      step: 'Connect Search Console to compare clicks and impressions.',
    },
  },
  noSearchData: {
    de: {
      reason:
        'Die Search Console ist verbunden, für die Tage um den Rückgang ist aber nichts gespeichert.',
      step: 'Rufe die Daten der Search Console neu ab oder wähle einen späteren Tag.',
    },
    en: {
      reason: 'Search Console is connected, but nothing is stored for the days around the loss.',
      step: 'Fetch the Search Console data again or choose a later day.',
    },
  },
  noSearchRow: {
    de: {
      reason:
        'Die Search Console hat Zahlen für diese Tage, nennt aber keine eigene Zeile für diese Suchanfrage oder Seite. Seltene Suchanfragen lässt Google weg.',
      step: 'Vergleiche Klicks und Einblendungen der ganzen Website in denselben Tagen.',
    },
    en: {
      reason:
        'Search Console has figures for these days, but names no row of its own for this query or page. Google leaves out rare queries.',
      step: 'Compare the clicks and impressions of the whole website in the same days.',
    },
  },
  noLinkLists: {
    de: {
      reason:
        'Für die Zeit vor und nach dem Tag fehlen vollständige Linklisten. Ob die Seite Links verloren hat, ist unbekannt.',
      step: 'Sieh dir die Backlinks der Seite an oder rufe die Linkliste neu ab.',
    },
    en: {
      reason:
        'Complete link lists from before and after that day are missing. Whether the page lost links is unknown.',
      step: 'Look at the backlinks of the page or fetch the list of links again.',
    },
  },
  linksClosed: {
    de: {
      reason: 'Die Backlinks dieser Website sind hier nicht freigegeben.',
      step: 'Schalte den Bereich Backlinks ein oder gib der Verbindung das Leserecht dafür.',
    },
    en: {
      reason: 'The backlinks of this website are not open here.',
      step: 'Turn on Backlinks or give the connection the right to read them.',
    },
  },
}
export const counterTexts: Record<DiagnosisFact, Record<'de' | 'en', string>> = {
  pageSame: {
    de: 'Die Prüfungen vor und nach dem Tag sehen dieselbe Seite ohne auffällige Änderung.',
    en: 'The checks before and after that day saw the same page without a notable change.',
  },
  rankingPageSame: {
    de: 'Es rankt weiter dieselbe Seite der Website.',
    en: 'The same page of the website still ranks.',
  },
  websiteStable: {
    de: 'Die übrigen Keywords der Website sind in denselben Tagen weitgehend stabil.',
    en: 'The other keywords of the website stayed mostly stable in the same days.',
  },
  noNewRivals: {
    de: 'Keine andere Website ist seit dem Tag neu an der eigenen vorbeigezogen.',
    en: 'No other website newly passed this one since that day.',
  },
  elementsSame: {
    de: 'Die Ergebnisseite zeigt keine neuen Elemente.',
    en: 'The result page shows no new elements.',
  },
  demandSame: {
    de: 'Die Suchanfrage wurde ähnlich oft angezeigt wie vorher. Eine geringere Nachfrage ist unwahrscheinlich.',
    en: 'The query was shown about as often as before. Less demand is unlikely.',
  },
  clicksSame: {
    de: 'Die Search Console zeigt für diese Tage keinen Verlust bei Klicks und Position. Die Messung kann abweichen.',
    en: 'Search Console shows no loss of clicks or position for these days. The measurement may differ.',
  },
  linksSame: {
    de: 'Die Seite hat in diesen Tagen keinen bekannten Link von einer anderen Website verloren.',
    en: 'The page lost no known link from another website in these days.',
  },
}
