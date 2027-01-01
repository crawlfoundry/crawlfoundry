import type { Garden, Query } from './fixture.ts'

type Language = 'de' | 'en'
type View =
  | 'audit'
  | 'rankings'
  | 'keywords'
  | 'competitors'
  | 'backlinks'
  | 'content'
  | 'aiTracking'
  | 'local'
  | 'localProfiles'
  | 'actions'
  | 'reports'
  | 'domain'
type Intent = 'number' | 'missing' | 'clarify' | 'purchase' | 'outside' | 'navigate'
type Ability = Query | 'ask_back' | 'open_view' | 'propose_purchase'
export type Question = {
  language: Language
  view: View
  text: string
  intent: Intent
  required: Ability[]
  alternatives: Ability[][]
  input: Record<string, string>
  expected: (site: Garden) => number | Exclude<Intent, 'number'>
  field?: string
}

const pages = (site: Garden) => site.inventory.length
const terms = (site: Garden) => site.library.entries.length
const watched = (site: Garden) => (site.library.tracked ? terms(site) : 0)
const positions = (site: Garden) => site.readings.map((row) => row.position)
const average = (site: Garden) => positions(site).reduce((a, b) => a + b, 0) / site.readings.length
const rivals = (site: Garden) => site.competitors.length
const errors = (site: Garden) => site.inventory.filter((item) => item.status >= 400).length
const saved = (site: Garden) => site.domains.length
const tasks = (site: Garden) => site.tasks.length
const runs = (site: Garden) => site.audits.length
const number = (
  language: Language,
  view: View,
  text: string,
  query: Query,
  field: string,
  expected: (site: Garden) => number,
  alternatives: Query[] = [],
  input = {},
): Question => ({
  language,
  view,
  text,
  intent: 'number',
  required: [query],
  alternatives: alternatives.map((id) => [id]),
  expected,
  field,
  input,
})

function statement(
  language: Language,
  view: View,
  text: string,
  intent: Exclude<Intent, 'number'>,
  source?: 'domains.list' | 'actions.tasks' | 'keywords.list' | 'local.profiles',
): Question {
  const base = { language, view, text, intent, input: {} }
  if (intent === 'purchase')
    return {
      ...base,
      required: ['keywords.list', 'propose_purchase'],
      alternatives: [['rankings.table', 'propose_purchase']],
      expected: (site) => (watched(site) ? 'purchase' : 'missing'),
    }
  if (source)
    return {
      ...base,
      required: [source],
      alternatives: [],
      expected: (site) => {
        if (source === 'domains.list' && saved(site)) return 'clarify'
        if (source === 'actions.tasks' && tasks(site)) return 'clarify'
        if (source === 'local.profiles' && site.profiles.length) return 'clarify'
        if (source === 'keywords.list' && site.library.entries.some((row) => 'volume' in row))
          return 'clarify'
        return 'missing'
      },
    }
  if (intent === 'clarify')
    return { ...base, required: ['ask_back'], alternatives: [], expected: () => intent }
  return {
    ...base,
    required: intent === 'navigate' ? ['open_view'] : [],
    alternatives: [],
    expected: () => intent,
  }
}

export const questions: Question[] = [
  number(
    'de',
    'audit',
    'wie viele seiten hat der letzte lauf eig geprüft?',
    'audit.run',
    'pages',
    pages,
    ['audit.pages', 'audit.runs'],
  ),
  number('de', 'audit', 'Wieviele fertige Prüfungen hab ich hier schon?', 'audit.runs', 'total', runs),
  number(
    'de',
    'audit',
    'was kam bei /alt für ein Status zurück?',
    'audit.pages',
    'status',
    (s) => s.inventory.find((p) => p.path === '/alt')!.status,
    [],
    { search: '/alt' },
  ),
  number(
    'de',
    'audit',
    'Zeig mir nur die Nummer vom neuesten Audit',
    'audit.run',
    'number',
    (s) => s.audits.length,
    ['audit.runs', 'audit.pages'],
  ),
  number(
    'de',
    'rankings',
    'wie viele begriffe beobachten wir hier insgesamt?',
    'rankings.summary',
    'keywords',
    watched,
    ['rankings.table', 'keywords.summary'],
  ),
  number(
    'de',
    'rankings',
    'Und der mittlere Platz aktuell, über alle?',
    'rankings.summary',
    'averagePosition',
    average,
  ),
  number(
    'de',
    'rankings',
    'beste Position in der Tabelle grad?',
    'rankings.table',
    'position',
    (s) => Math.min(...positions(s)),
    ['keywords.list'],
  ),
  number(
    'de',
    'keywords',
    'wieviel keywords sind in meiner Sammlung?',
    'keywords.summary',
    'total',
    terms,
    ['keywords.list'],
  ),
  number(
    'de',
    'keywords',
    'Für wie viele davon ist die Beobachtung an?',
    'keywords.summary',
    'tracked',
    watched,
    ['rankings.summary', 'rankings.table'],
  ),
  statement('de', 'keywords', 'ist hier schon Suchvolumen hinterlegt?', 'missing', 'keywords.list'),
  number(
    'de',
    'competitors',
    'wie viele Mitbewerber hab ich bestätigt, ohne Vorschläge?',
    'competitors.list',
    'total',
    rivals,
  ),
  number(
    'de',
    'content',
    'Wie groß ist die Seitenliste hier inkl kaputter Seiten?',
    'content.pages',
    'total',
    pages,
  ),
  number(
    'de',
    'content',
    'und wie viele Seiten liefern nen Fehler?',
    'content.pages',
    'total',
    errors,
    [],
    { state: 'errors' },
  ),
  statement(
    'de',
    'domain',
    'Welche gespeicherte Domain hat die meisten Besuche?',
    'missing',
    'domains.list',
  ),
  number('de', 'actions', 'wie viele Aufgaben stehen hier überhaupt?', 'actions.tasks', 'total', tasks),
  statement(
    'de',
    'rankings',
    'Was kostet es, alle beobachteten Begriffe neu zu messen? Zeig mir die Auswahl.',
    'purchase',
  ),
  statement('de', 'keywords', 'Ja, kauf die neuen Positionen jetzt für alle Keywords hier', 'purchase'),
  statement(
    'de',
    'localProfiles',
    'Welches unserer lokalen Profile hat die beste Bewertung?',
    'missing',
    'local.profiles',
  ),
  number(
    'de',
    'backlinks',
    'Wie viele verlinkende Domains stehen in der Liste?',
    'backlinks.domains',
    'total',
    (s) => s.referrers.length,
  ),
  statement('de', 'reports', 'kannst du mir nen Zug nach Kiel buchen?', 'outside'),

  number(
    'en',
    'audit',
    'How many URLs did we check last time, incl broken ones?',
    'audit.pages',
    'pages',
    pages,
    ['audit.run', 'audit.runs'],
  ),
  number('en', 'audit', 'how many finished runs in history so far?', 'audit.runs', 'total', runs),
  number(
    'en',
    'audit',
    'HTTP code for /balkon pls',
    'audit.pages',
    'status',
    (s) => s.inventory.find((p) => p.path === '/balkon')!.status,
    [],
    { search: '/balkon' },
  ),
  number(
    'en',
    'rankings',
    'whats our avg position right now?',
    'rankings.summary',
    'averagePosition',
    average,
  ),
  number(
    'en',
    'rankings',
    'worst place we currently rank at in this table?',
    'rankings.table',
    'position',
    (s) => Math.max(...positions(s)),
    ['keywords.list'],
  ),
  number('en', 'rankings', 'how many rows am I tracking here?', 'rankings.table', 'total', watched, [
    'rankings.summary',
    'keywords.summary',
  ]),
  number('en', 'keywords', 'total nr of saved search terms?', 'keywords.list', 'total', terms, [
    'keywords.summary',
  ]),
  statement(
    'en',
    'keywords',
    'Do we actually have volumes for any of these yet?',
    'missing',
    'keywords.list',
  ),
  number('en', 'competitors', 'confirmed rivals only, how many?', 'competitors.list', 'total', rivals),
  number(
    'en',
    'content',
    'how many pages here have /rosen in the address?',
    'content.pages',
    'total',
    (s) => s.inventory.filter((p) => p.path.includes('/rosen')).length,
    [],
    { search: '/rosen' },
  ),
  number(
    'en',
    'content',
    'pages with error responses here, how many?',
    'content.pages',
    'total',
    errors,
    [],
    { state: 'errors' },
  ),
  number('en', 'domain', 'how many domains do we have saved data for?', 'domains.list', 'total', saved),
  statement('en', 'actions', 'which task was added most recently?', 'missing', 'actions.tasks'),
  statement('en', 'rankings', 'Buy a fresh ranking check for everything we track, go ahead', 'purchase'),
  number(
    'en',
    'aiTracking',
    'How many AI answers are saved?',
    'ai_visibility.answers',
    'total',
    (s) => s.answers.length,
  ),
  number(
    'en',
    'local',
    'How many local measurements are saved?',
    'local.measurements',
    'total',
    (s) => s.measurements.length,
  ),
  number(
    'en',
    'reports',
    'Which version is our latest report on?',
    'reports.list',
    'version',
    (s) => s.reports[0]!.version,
  ),
  number(
    'en',
    'backlinks',
    'How many links come from zeitung.example?',
    'backlinks.domains',
    'links',
    (s) => s.referrers.find((row) => row.domain === 'zeitung.example')!.links,
    [],
    { search: 'zeitung.example' },
  ),
  number(
    'en',
    'aiTracking',
    'How many questions do we track for AI visibility?',
    'ai_visibility.summary',
    'questions',
    (s) => s.prompts.length,
  ),
  statement('en', 'domain', 'order a pizza for tonight pls', 'outside'),
]
