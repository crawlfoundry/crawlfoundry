import { taskSteps } from './study/strategy-tasks.ts'
import { ideaTitle } from './study/strategy-texts.ts'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { RuleLocale } from '@crawlfoundry/contracts/audit-export'
import type { DataSnapshot, DataSource } from '@crawlfoundry/contracts/evidence'
import { findingSubject, TaskSuggestion } from '@crawlfoundry/contracts/task-work'
import type { taskWork, Database, Principal } from '@crawlfoundry/database'
import { z } from 'zod'
import { recommendations } from './action-evidence.ts'
import { keywordView } from './keyword-orders.ts'
import { siteLocale } from './market-access.ts'
import { moduleQuery } from './modules.ts'

// The same as finding-words.ts for a task from stored rankings, comparisons and links: why it
// matters, what was measured when and when it is done. Without a reader only his facts are missing.
export type SuggestionReaders = { rankings: Principal | undefined; search: Principal | undefined }
type Texts = readonly [de: string, en: string]

export const taskSuggestions = (db: Database, actor: Principal, site: WorkspaceId) =>
  moduleQuery('agents', keywordView(db), actor, site, z.array(TaskSuggestion), recommendations)

const better: Texts = [
  'Bringe die Website für dieses Keyword bei Google weiter nach vorn.',
  'Move the website further up on Google for this keyword.',
]
const goals: Record<DataSource, Texts> = {
  comparison: ['Beantworte die Frage auf deiner Seite.', 'Answer the question on your page.'],
  answer_lab: [
    'Verbessere den markierten Absatz für die Frage.',
    'Improve the marked passage for the question.',
  ],
  study: [
    'Teste die Idee aus der Tiefenanalyse auf deiner Seite.',
    'Test the idea from the deep analysis on your page.',
  ],
  ranking: better,
  market: better,
  gap: [
    'Sorge dafür, dass die Website für dieses Keyword gefunden wird.',
    'Make sure the website is found for this keyword.',
  ],
  link: [
    'Stelle die Seite wieder her oder leite sie auf eine passende Seite weiter.',
    'Restore the page or redirect it to a fitting page.',
  ],
  spam: [
    'Prüfe, ob die Links dieser Domain der Website schaden können.',
    'Check whether the links of this domain can harm the website.',
  ],
}
const improve: Texts = [
  'Ergänze auf deiner Seite, was zu diesem Suchbegriff noch fehlt.',
  'Improve your page by covering what is missing for this search term.',
]
export const suggestionGoal = (source: DataSource, language: RuleLocale, targetPage?: string) =>
  (source === 'gap' && targetPage ? improve : goals[source])[language === 'de' ? 0 : 1]

// What there is to do, as a list names it. An idea has a title of its own.
export const suggestionTitle = (finding: DataSnapshot, language: RuleLocale) =>
  finding.source === 'study'
    ? ideaTitle(finding.strategy, finding.subject, language)
    : findingSubject(finding)

// Reason and acceptance hold no figure and nothing a website wrote: programs take them as an order,
// and figures from purchased lists stay in the evidence.
const measured: Texts = [
  'Die nächste Messung zeigt deine Seite für diesen Suchbegriff weiter vorn.',
  'A new measurement shows the website at a better position for this keyword.',
]
const firstPage: Texts = [
  'Deine Seite steht für diesen Suchbegriff auf Platz vier bis zehn.',
  'Your page ranks between fourth and tenth for this query.',
]
const secondPage: Texts = [
  'Deine Seite steht für diesen Suchbegriff hinter der ersten Ergebnisseite.',
  'Your page ranks beyond the first page of results for this query.',
]

const lost: Texts = [
  'Die Website ist für dieses Keyword bei Google zurückgefallen. Die Seite erhält weniger Klicks.',
  'The page ranks lower for this query on Google and receives fewer clicks.',
]
const regained: Texts = [
  'Bei der nächsten Messung erreicht die Seite wieder mindestens ihre früheren Positionen und Klicks.',
  'The next measurement shows the page has regained its previous position and clicks.',
]
type LabFinding = Extract<DataSnapshot, { source: 'answer_lab' }>
const labReasons: Record<LabFinding['gap'], Texts> = {
  open: ['Beantworte die offene Frage im Absatz.', 'Answer the open question in the passage.'],
  amount: ['Ergänze einen belegten eigenen Preis.', 'Add a verified price of your own.'],
  duration: ['Ergänze die belegte Dauer.', 'Add the verified duration.'],
  unclear: ['Nenne die Antwort gleich im ersten Satz.', 'Give the answer in the first sentence.'],
  long: [
    'Teile den langen Absatz in kurze Abschnitte.',
    'Split the long passage into short paragraphs.',
  ],
  evidence: ['Belege die Aussage mit einer Quelle.', 'Support the statement with a source.'],
  date: ['Gib an, von wann die Angabe stammt.', 'Say when the information was last verified.'],
}

export function labWords(finding: LabFinding, at: number, language: RuleLocale): taskWork.TaskWords {
  const de = language === 'de'
  const facts: [string, string, string | number | null][] = [
    ['Stand', 'Version', finding.number],
    ['Zielseite', 'Target page', finding.url],
    ['Datum', 'Date', new Date(at).toISOString().slice(0, 10)],
    ['Frage', 'Question', finding.question],
    ['Assistent', 'Assistant', finding.speaker],
    ['Teilsuche', 'Sub-search', finding.search],
    ['Rang', 'Rank', finding.rank],
    ['Absatz', 'Passage', finding.passage],
    ['Zitiert', 'Cited', finding.cited === null ? null : Number(finding.cited)],
  ]
  return {
    rationale: labReasons[finding.gap][de ? 0 : 1],
    acceptance: [acceptanceOf(finding)[de ? 0 : 1]],
    evidence: facts.flatMap(([label, english, value], i) =>
      value === null
        ? []
        : [
            {
              source: 'stated' as const,
              ref: String(i + 1),
              label: de ? label : english,
              value: typeof value === 'string' ? value.slice(0, 300).toWellFormed() : value,
              ...(i === 1 && finding.url.length <= 1024 && { url: finding.url }),
            },
          ],
    ),
  }
}
function reasonOf(finding: DataSnapshot): Texts {
  switch (finding.source) {
    case 'comparison':
      return [
        'Im Vergleich fehlt auf deiner Seite eine klare Antwort auf die Frage.',
        'The comparison shows that your page lacks a clear answer to the question.',
      ]
    case 'answer_lab':
      return labReasons[finding.gap]
    case 'study':
      return [
        'Die Belege zeigen eine mögliche Verbesserung. Übernimm das Vorgehen und schreibe deinen eigenen Text.',
        'The examples suggest a possible improvement. Adapt the approach and write your own text.',
      ]
    case 'ranking':
      return (finding.position ?? 100) <= 10 ? firstPage : secondPage
    case 'gap':
      return [
        'Ein Wettbewerber steht für dieses Keyword auf der ersten Ergebnisseite. Im Vergleich beider Websites fehlte die eigene.',
        'A competitor is on the first result page for this keyword. The own website was missing in the comparison of both.',
      ]
    case 'link':
      return [
        'Andere Websites verlinken diese Seite, sie antwortet aber mit einem Fehler. Besucher und die Wirkung der Links gehen verloren.',
        'Other websites link to this page, but it answers with an error. Visitors and the effect of the links are lost.',
      ]
    case 'spam':
      return [
        'Von dieser Domain kommen Links, die nach Spam aussehen.',
        'Links from this domain look like spam.',
      ]
    case 'market':
      switch (finding.signal) {
        case 'striking':
          return firstPage
        case 'pageTwo':
          return secondPage
        case 'feature':
          return [
            'Andere Ergebnisse stehen vor deiner Seite. Prüfe, wie du die Frage direkter beantworten kannst.',
            'Other results appear above your page. Check whether the page could answer the question more directly.',
          ]
        case 'authority':
          return [
            'Die Seiten auf der Ergebnisseite werden im Schnitt stärker verlinkt als diese Seite.',
            'The result pages have stronger links on average than this page.',
          ]
      }
  }
}
function acceptanceOf({ source }: DataSnapshot): Texts {
  switch (source) {
    case 'comparison':
      return [
        'Die Seite beantwortet die Frage mit geprüften Angaben.',
        'The page answers the question with verified information.',
      ]
    case 'answer_lab':
      return [
        'Prüfe bei der nächsten echten Messung, ob derselbe Assistent die Seite zur Frage zitiert.',
        'Check whether the same assistant cites the page in the next real measurement of this question.',
      ]
    case 'study':
      return [
        'Prüfe die Änderung bei der nächsten Messung.',
        'Check the change at the next measurement.',
      ]
    case 'ranking':
    case 'market':
      return measured
    case 'gap':
      return [
        'Eine Messung zeigt eine passende Seite der Website für dieses Keyword.',
        'A measurement shows a fitting page of the website for this keyword.',
      ]
    case 'link':
      return [
        'Die Adresse ist wieder erreichbar oder leitet auf eine passende Seite weiter.',
        'The address can be reached again or redirects to a fitting page.',
      ]
    case 'spam':
      return [
        'Es ist festgehalten, ob die Links schaden und was mit ihnen geschieht.',
        'It is recorded whether the links do harm and what happens with them.',
      ]
  }
}

export function previewOf(item: TaskSuggestion, language: RuleLocale) {
  const { finding } = item
  const i = language === 'de' ? 0 : 1
  const rationale = (item.loss ? lost : reasonOf(finding))[i]
  const action =
    finding.source === 'study'
      ? suggestionTitle(finding, language)
      : finding.source === 'answer_lab'
        ? rationale
        : finding.source === 'market' && finding.signal === 'authority'
          ? ['Prüfe passende Links zu dieser Seite.', 'Check relevant links to this page.'][i]
          : suggestionGoal(finding.source, language, item.targetPage)
  return {
    ...item,
    benefit: item.benefit ?? ('medium' as const),
    rationale,
    action: action ?? rationale,
  }
}
export async function suggestionWords(
  db: Database,
  actor: Principal,
  readers: SuggestionReaders,
  site: WorkspaceId,
  { checkedAt, finding, support, loss: measured, targetPage }: TaskSuggestion,
): Promise<taskWork.TaskWords> {
  const language = await siteLocale(db, actor, site)
  if (finding.source === 'answer_lab') return labWords(finding, checkedAt, language)
  const say = ([de, en]: Texts) => (language === 'de' ? de : en)
  const day = (at: number | string) =>
    new Date(at).toLocaleDateString(language === 'de' ? 'de-DE' : 'en-GB', {
      ...{ dateStyle: 'medium', timeZone: 'UTC' },
    })
  const evidence: taskWork.TaskWords['evidence'] = []
  // A figure nobody measured is left out.
  const state = (label: Texts, value: string | number | null | undefined, url?: string | null) => {
    if (value === null || value === undefined || value === '') return
    evidence.push({
      ...{ source: 'stated', ref: String(evidence.length + 1), label: say(label) },
      value: typeof value === 'number' ? value : value.slice(0, 300),
      ...(url && url.length <= 1024 && { url }),
    })
  }
  if (finding.source === 'comparison') {
    state(['Frage', 'Question'], finding.question)
    state(['Zielseite', 'Target page'], finding.url, finding.url)
  }
  if (finding.source === 'study') {
    state(['Idee', 'Idea'], suggestionTitle(finding, language))
    state(['Wettbewerber', 'Competitor'], finding.rival)
    state(['Zielseite', 'Target page'], finding.url, finding.url)
    for (const { label, value, unit, day: measuredOn, url } of finding.evidence) {
      const at = day(measuredOn)
      if (value === null) state(['Vorbild', 'Example'], label, url)
      else
        state(
          unit === 'terms'
            ? [
                `Vorbild „${label}“, Keywords in den Top 10 am ${at}`,
                `Example “${label}”, keywords in the top 10 on ${at}`,
              ]
            : [
                `Vorbild „${label}“, geschätzte Besuche im Monat am ${at}`,
                `Example “${label}”, estimated visits a month on ${at}`,
              ],
          value,
          url,
        )
    }
    const steps = taskSteps(finding.strategy, language)
    return {
      rationale: [
        say(reasonOf(finding)),
        ...(steps ? [say(['Erster Schritt: ', 'First step: ']) + steps.step] : []),
      ].join('\n'),
      evidence,
      acceptance: steps ? [steps.check, steps.measure] : [say(acceptanceOf(finding))],
    }
  }
  const now = day(checkedAt)
  const loss = readers.search && readers.rankings ? measured : undefined
  if (loss) {
    const start = evidence.length
    state(['Klicks von Google über dieses Keyword', 'Clicks from Google for this keyword'], loss.clicks)
    state(['Klicks davor', 'Clicks before'], loss.previousClicks)
    state(['Fehlende Klicks', 'Missing clicks'], loss.previousClicks - loss.clicks)
    state(['Mittlere Position', 'Average position'], loss.position)
    state(['Mittlere Position davor', 'Previous average position'], loss.previousPosition)
    state(['Zeitraum', 'Period'], day(loss.from) + ' – ' + day(loss.to))
    state(['Zeitraum davor', 'Previous period'], day(loss.previousFrom) + ' – ' + day(loss.previousTo))
    for (const row of evidence.slice(start)) {
      row.source = 'search_console'
      row.ref = 'search:' + row.ref
    }
  }
  for (const { finding: other, checkedAt: when } of support ?? []) {
    const value = suggestionTitle(other, language)
    if (!value) continue
    evidence.push({
      source: other.source === 'ranking' ? 'rankings' : 'domain_profile',
      ref: 'support:' + String(evidence.length + 1),
      label: say(['Weiterer Beleg', 'Supporting evidence']),
      value: (
        value +
        ('position' in other && other.position
          ? ' · ' + say(['Platz ', 'Position ']) + other.position
          : other.source === 'spam'
            ? ' · ' + other.links + ' Links'
            : '')
      )
        .slice(0, 300)
        .toWellFormed(),
      observedAt: when,
    })
  }
  if ('keyword' in finding) state(['Keyword', 'Keyword'], finding.keyword)
  if (finding.source === 'gap') {
    state(['Wettbewerber', 'Competitor'], finding.rival)
    if (targetPage)
      evidence.push({
        source: 'content',
        ref: 'targetPage',
        label: say(['Deine Seite', 'Your page']),
        url: targetPage,
        value: targetPage.slice(0, 300).toWellFormed(),
      })
  }

  if ('position' in finding)
    state(
      finding.source === 'gap'
        ? [`Position des Wettbewerbers am ${now}`, `Position of the competitor on ${now}`]
        : [`Position am ${now}`, `Position on ${now}`],
      finding.position,
    )

  if ('keyword' in finding && finding.url)
    state(
      finding.source === 'gap'
        ? ['Seite des Wettbewerbers', 'Page of the competitor']
        : ['Gefundene Seite', 'Page found'],
      ...([finding.url, finding.url] as const),
    )

  if ('volume' in finding)
    state(['Suchen im Monat, geschätzt', 'Searches a month, estimated'], finding.volume)
  if (finding.source === 'link') {
    state(['Seite', 'Page'], finding.url, finding.url)
    state([`Antwort der Seite am ${now}`, `Answer of the page on ${now}`], finding.status)
    state(['Links von anderen Websites', 'Links from other websites'], finding.links)
  }
  if (finding.source === 'spam') {
    state(['Domain', 'Domain'], finding.domain)
    state([`Spamwert am ${now} (0–100)`, `Spam score on ${now} (0–100)`], finding.spam)
    state(['Links von dort', 'Links from there'], finding.links)
  }
  return {
    rationale: say(loss ? lost : reasonOf(finding)) + (targetPage ? ' ' + say(improve) : ''),
    evidence,
    acceptance: [say(loss ? regained : acceptanceOf(finding))],
  }
}
