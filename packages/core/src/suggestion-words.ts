import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { RuleLocale } from '@crawlfoundry/contracts/audit-export'
import type { DataSnapshot, DataSource } from '@crawlfoundry/contracts/evidence'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { diagnosisTexts, type RankingDiagnosis } from '@crawlfoundry/contracts/rankings'
import { TaskSuggestion } from '@crawlfoundry/contracts/task-work'
import { rankingDiagnosis, taskWork, type Database, type Principal } from '@crawlfoundry/database'
import { z } from 'zod'
import { digest } from './access.ts'
import { siteLocale } from './market-access.ts'
import { moduleQuery } from './modules.ts'
import { partOf } from './person-or-grant.ts'
import { diagnosisQuery } from './ranking-diagnosis.ts'

// The same as finding-words.ts for a task from stored rankings, comparisons and links: why it
// matters, what was measured when and when it is done. Without a reader only his facts are missing.
export type SuggestionReaders = { rankings: Principal | undefined; search: Principal | undefined }
type Texts = readonly [de: string, en: string]

export const taskSuggestions = (db: Database, actor: Principal, site: WorkspaceId) =>
  moduleQuery('agents', db, actor, site, z.array(TaskSuggestion), taskWork.suggestions)

const better: Texts = [
  'Bringe die Website für dieses Keyword bei Google weiter nach vorn.',
  'Move the website further up on Google for this keyword.',
]
const goals: Record<DataSource, Texts> = {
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
export const suggestionGoal = (source: DataSource, language: RuleLocale) =>
  goals[source][language === 'de' ? 0 : 1]

// Reason and acceptance hold no figure and nothing a website wrote: programs take them as an order,
// and figures from purchased lists stay in the evidence.
const measured: Texts = [
  'Eine neue Messung zeigt die Website für dieses Keyword auf einer besseren Position.',
  'A new measurement shows the website at a better position for this keyword.',
]
const firstPage: Texts = [
  'Die Website steht für dieses Keyword schon auf der ersten Ergebnisseite, aber nicht unter den ersten drei. Dort klicken die meisten Menschen.',
  'The website is already on the first result page for this keyword, but not among the first three. Most people click there.',
]
const secondPage: Texts = [
  'Die Website steht für dieses Keyword hinter der ersten Ergebnisseite. So weit blättert kaum jemand.',
  'The website is behind the first result page for this keyword. Hardly anybody goes that far.',
]
const lost: Texts = [
  'Die Website ist für dieses Keyword bei Google zurückgefallen.',
  'The website has fallen back on Google for this keyword.',
]
const regained: Texts = [
  'Eine neue Messung zeigt die Website für dieses Keyword wieder mindestens auf der früheren Position.',
  'A new measurement shows the website at least at its earlier position for this keyword again.',
]
function reasonOf(finding: DataSnapshot): Texts {
  switch (finding.source) {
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
            'Auf der Ergebnisseite stehen andere Elemente über dem Treffer der Website und ziehen Klicks ab.',
            'Other elements stand above the result of the website and draw clicks away.',
          ]
        case 'authority':
          return [
            'Die Seiten auf der Ergebnisseite werden stärker verlinkt als diese Website.',
            'The pages on the result page have stronger links than this website.',
          ]
      }
  }
}
function acceptanceOf({ source }: DataSnapshot): Texts {
  switch (source) {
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

// The largest loss of exactly this keyword. The same words can be saved for several markets.
const fingerprint = (id: string) => digest(`["data", "ranking", "${id}"]`)
async function lossOf(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  ref: string,
  phrase: string,
): Promise<RankingDiagnosis | null> {
  const ids = await moduleQuery('keywords', db, actor, site, z.array(KeywordId), (tx, s) =>
    rankingDiagnosis.phraseKeywords(tx, s, phrase),
  )
  const keywordId = ids.find((id) => fingerprint(id) === ref)
  if (!keywordId) return null
  const diagnosis = diagnosisQuery(db, (as, id, schema, load) =>
    moduleQuery('keywords', db, as, id, schema, load),
  )
  const found = await diagnosis(actor, site, { keywordId })
  return found.lost ? found : null
}

export async function suggestionWords(
  db: Database,
  actor: Principal,
  readers: SuggestionReaders,
  site: WorkspaceId,
  { ref, checkedAt, finding }: TaskSuggestion,
): Promise<taskWork.TaskWords> {
  const language = await siteLocale(db, actor, site)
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
  const now = day(checkedAt)
  const read =
    finding.source === 'ranking'
      ? await partOf(readers.rankings, (as) => lossOf(db, as, site, ref, finding.keyword))
      : null
  const loss = read && 'keywords' in read ? read : null
  if ('keyword' in finding) state(['Keyword', 'Keyword'], finding.keyword)
  if (finding.source === 'gap') state(['Wettbewerber', 'Competitor'], finding.rival)
  const before = loss?.keywords[0]?.before
  if (before)
    state([`Position am ${day(before.day)}`, `Position on ${day(before.day)}`], before.position)
  if ('position' in finding)
    state(
      finding.source === 'gap'
        ? [`Position des Wettbewerbers am ${now}`, `Position of the competitor on ${now}`]
        : [`Position am ${now}`, `Position on ${now}`],
      finding.position,
    )
  if (loss?.changeDate) state(['Rückgang gemessen am', 'Loss measured on'], day(loss.changeDate))
  if ('keyword' in finding && finding.url)
    state(
      finding.source === 'gap'
        ? ['Seite des Wettbewerbers', 'Page of the competitor']
        : ['Gefundene Seite', 'Page found'],
      ...([finding.url, finding.url] as const),
    )
  if (readers.search && loss?.search) {
    const { clicks, from, to, previousFrom, previousTo } = loss.search
    state(['Klicks von Google über dieses Keyword', 'Clicks from Google for this keyword'], clicks.after)
    state(['Klicks davor', 'Clicks before'], clicks.before)
    if (clicks.before > clicks.after)
      state(['Fehlende Klicks', 'Missing clicks'], clicks.before - clicks.after)
    const [period, earlier] = [`${day(from)} – ${day(to)}`, `${day(previousFrom)} – ${day(previousTo)}`]
    state(
      ['Zeitraum der Klicks', 'Period of the clicks'],
      say([`${period}, davor ${earlier}`, `${period}, before ${earlier}`]),
    )
  }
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
  const [cause] = loss?.signals ?? []
  const possible = cause && diagnosisTexts[cause.cause][language === 'de' ? 'de' : 'en']
  return {
    rationale: loss
      ? say(lost) +
        (possible
          ? say([
              ` Möglicher Grund: ${possible.reason} ${possible.step}`,
              ` Possible reason: ${possible.reason} ${possible.step}`,
            ])
          : '')
      : say(reasonOf(finding)),
    evidence,
    acceptance: [say(loss ? regained : acceptanceOf(finding))],
  }
}
