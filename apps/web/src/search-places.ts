import { Rule } from '@crawlfoundry/contracts/evidence'
import { canAdminister, type Organization } from '@crawlfoundry/contracts/organization'
import type { Settings } from '@crawlfoundry/contracts/settings'
import type { SymbolName } from '@crawlfoundry/ui'
import { inspects } from './audit-tabs.ts'
import { pageTitles, type Page, type Route, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { organizationLabel } from './organization-places.ts'
import type { SearchRow } from './search-rows.ts'
import { settingsGroups, settingsSearch } from './settings-places.ts'
import { areaOpen, siteAreas, toolsOpen, type AreaGroup } from './site-areas.ts'

// Everywhere the search can lead without asking the server, with the words people use for it.
// Only what this person may open is in the list, by the same rules as in the navigation.

export type Known = Pick<Page, 't' | 'site' | 'data' | 'sellsConnect'>
// words: the names around a place in the language of the page, and what people call it in both.
export type Place = SearchRow & { words: string }

const areaWords: Partial<Record<Route, string>> = {
  '/uebersicht': 'start startseite home kennzahlen übersicht overview',
  '/action': 'aufgabe aufgaben todo erledigen kanban plan tasks probleme beheben',
  '/domain':
    'domainanalyse domainübersicht overview traffic sichtbarkeit autorität authority visibility',
  '/keywords':
    'recherche research suchbegriffe suchwörter ideen suchvolumen vorschläge autocomplete volume ideas',
  '/datenbank': 'datenbank database gespeicherte suchbegriffe listen tags import saved lists',
  '/domains': 'konkurrenz konkurrenten mitbewerber wettbewerber rivals competition competitors',
  '/backlinks': 'verlinkungen verweise linkaufbau linkprofil ankertexte anchor linkbuilding',
  '/rankings': 'position platz platzierung google messen beobachten tracking track',
  '/gebiet': 'gebiete lokal local stadt umkreis region standort standorte areas near',
  '/ki/tracking':
    'ki sichtbarkeit visibility chatgpt gemini perplexity claude ai overviews geo llm sprachmodelle assistenten',
  '/audit': 'crawl crawlen technik technisch fehler onpage prüfen scan errors check issues',
  '/content': 'inhalte texte artikel seiten blog articles copy',
  '/berichte': 'bericht report reports reporting pdf kunde auswertung client export',
  '/wissen': 'wissen knowledge marke firma unternehmen notizen fakten brand facts',
  '/dashboard': 'start alle websites kunden clients home',
  '/tools': 'werkzeuge tools',
}

type View = readonly [name: Label, route: Route, search: Search, words: string]
// The tabs of the areas. Tabs that only repeat the name of another area are left out.
const views: View[] = [
  ['sgTab', '/action', { action: 'vorschlaege' }, 'empfehlungen ideen tipps suggestions ideas'],
  ['acImpact', '/action', { action: 'wirkung' }, 'erfolg ergebnis results'],
  ['cwTab', '/action', { action: 'meldungen' }, 'änderungen alarme alerts changes'],
  ['acAgents', '/action', { action: 'agenten' }, 'automatisch agent agenten bots'],
  [
    'dvTabOpportunities',
    '/domain',
    { doTab: 'opportunities' },
    'chancen potenzial potential opportunities',
  ],
  ['dvTabHistory', '/domain', { doTab: 'history' }, 'verlauf entwicklung trend history'],
  ['srpTitle', '/ergebnisse', {}, 'serp suchergebnisse google results top 10'],
  ['trTitle', '/keywords', { kwView: 'trends' }, 'google trends saison season'],
  ['caTopics', '/domains', { cpView: 'topics' }, 'lücken gap'],
  ['caKeywords', '/domains', { cpView: 'keywords' }, 'gap lücken vergleich fehlende missing'],
  ['lnTabLinks', '/backlinks', { blView: 'links' }, 'verweisende domains referring liste list'],
  ['lnTabChances', '/backlinks', { blView: 'chances' }, 'verlorene lost opportunities neue'],
  [
    'rlTab',
    '/rankings',
    { ansicht: 'rueckgaenge' },
    'rückgang verloren gefallen abgestürzt dropped lost drops',
  ],
  ['rkTabPages', '/rankings', { ansicht: 'seiten' }, 'urls landingpages pages'],
  ['rkCompetitors', '/rankings', { ansicht: 'wettbewerber' }, 'konkurrenz mitbewerber rivals'],
  ['rkTabSerp', '/rankings', { ansicht: 'suchergebnisse' }, 'serp features snippet'],
  ['amMaps', '/gebiet', { arSurface: 'maps' }, 'karte landkarte map lokal local pack'],
  ['lpProfiles', '/gebiet', { arSurface: 'profiles' }, 'google unternehmensprofil bewertungen reviews'],
  ['kvTabQuestions', '/ki/prompts', {}, 'fragen prompts prompt questions'],
  ['kvTabTopics', '/ki/tracking', { kiView: 'topics' }, ''],
  ['kvTabSources', '/ki/zitate', {}, 'quellen zitate erwähnungen citations mentions sources'],
  [
    'findings',
    '/audit',
    { ansicht: 'findings' },
    'befunde fehler probleme warnungen findings issues errors warnings',
  ],
  ['auditPages', '/audit', { ansicht: 'urls' }, 'urls gecrawlte crawled'],
  ['asTabStatistics', '/audit', { ansicht: 'statistik' }, 'auswertung statistics'],
  ['auPerformance', '/audit', { ansicht: 'leistung' }, 'ladezeit pagespeed lighthouse core web vitals'],
  ['auStructured', '/audit', { ansicht: 'daten' }, 'schema json ld rich markup'],
  ['auLinks', '/audit', { ansicht: 'links' }, 'interne verlinkung linkgraph internal'],
  ['asTabCompare', '/audit', { ansicht: 'vergleich' }, 'vergleich vorher nachher compare before after'],
  ['auCrawls', '/audit', { ansicht: 'history' }, 'verlauf frühere history previous'],
  [
    'coPlanning',
    '/content',
    { coView: 'planning' },
    'planung briefing redaktionsplan briefings plan planning',
  ],
  ['kxNotes', '/wissen', { status: 'note' }, 'note notizen notes'],
]

function areas({ t, site, data }: Known): Place[] {
  const here = { site: site.workspaceId }
  const row = (route: Route, icon: SymbolName, group?: AreaGroup): Place => ({
    ...{ key: 'area' + route, icon, name: t(pageTitles[route]), route },
    ...(group && { detail: t(group) }),
    search: route === '/dashboard' || route === '/tools' ? {} : here,
    words: areaWords[route] ?? '',
  })
  return [
    row('/uebersicht', 'home', 'siteGroup'),
    row('/action', 'jobs', 'siteGroup'),
    ...(Object.keys(siteAreas) as AreaGroup[]).flatMap((group) =>
      siteAreas[group].flatMap(([route, icon]) =>
        areaOpen(site, route) ? [row(route, icon, group)] : [],
      ),
    ),
    {
      ...row('/einstellungen', 'settings', 'siteGroup'),
      words: 'optionen preferences options settings',
    },
    row('/dashboard', 'dashboard'),
    {
      ...{ ...row('/dashboard', 'jobs'), key: 'jobs', name: t('allJobs'), search: { ansicht: 'jobs' } },
      words: 'läufe aufträge jobs warteschlange laufend queue running',
    },
    ...(toolsOpen({ site, data }) ? [row('/tools', 'tools')] : []),
  ]
}

function siteViews(page: Known, known: Place[]): Place[] {
  const { t, site, data } = page
  const here = { site: site.workspaceId }
  const icons = new Map(known.map((place) => [place.route, place.icon]))
  const child = ([name, route, search, words]: View): Place[] => {
    if (!areaOpen(site, route)) return []
    // Who hides AI for themself has no tab for the agents (action.tsx).
    if (data.aiHidden && name === 'acAgents') return []
    // Every page of one area carries its name and its symbol.
    const area: Route = route.startsWith('/ki/')
      ? '/ki/tracking'
      : route === '/ergebnisse'
        ? '/keywords'
        : route
    return [
      {
        ...{ key: 'view' + route + JSON.stringify(search), icon: icons.get(area) ?? 'right' },
        ...{ name: t(name), detail: t(pageTitles[area]), route, search: { ...here, ...search } },
        words: t(pageTitles[area]) + ' ' + words,
      },
    ]
  }
  const has = (feature: 'monitoring' | 'googleSearch' | 'visibility') =>
    !!site.modules?.includes(feature)
  const tab = (name: Label, id: NonNullable<Search['tab']>, words: string) =>
    child([name, '/uebersicht', { tab: id }, words])
  return [
    ...views.flatMap(child),
    ...(inspects(site)
      ? child([
          'giTitle',
          '/audit',
          { ansicht: 'index' },
          'indexierung indexiert search console indexing',
        ])
      : []),
    ...(has('monitoring')
      ? [
          ...tab('monitoring', 'besucher', 'analytics besuche traffic visits'),
          ...tab('goals', 'ziele', 'ziele goals conversions umsatz anfragen revenue'),
        ]
      : []),
    ...(has('googleSearch')
      ? tab('sbTab', 'google', 'search console klicks impressionen bing clicks impressions gsc')
      : []),
    ...(site.canStart
      ? child([
          'tbTitle',
          '/papierkorb',
          {},
          'papierkorb trash gelöscht wiederherstellen deleted restore bin',
        ])
      : []),
  ]
}

const toolWords = {
  checker: ['aiCheck', 'website ki tauglich ai ready'],
  check: ['bcTitle', 'marke erwähnung brand mention'],
  prompts: ['aiExplorer', 'chatgpt antworten answers'],
  links: ['blTool', 'fremde domain prüfen any'],
} as const satisfies Record<string, readonly [Label, string]>
function toolPlaces({ t, site, data }: Known): Place[] {
  const open = (feature: 'visibility' | 'backlinks') =>
    data.sites.some((own) => own.modules?.includes(feature)) || data.directory?.tools?.includes(feature)
  return (['checker', 'check', 'prompts', 'links'] as const).flatMap((tool) => {
    if (!open(tool === 'links' ? 'backlinks' : 'visibility')) return []
    const [name, words] = toolWords[tool]
    return [
      {
        ...{ key: 'tool' + tool, icon: 'tools', name: t(name), detail: t('tools'), route: '/tools' },
        ...{ search: { tool, site: site.workspaceId }, words },
      },
    ]
  })
}

// The pages of the organization, as its tabs offer them (organization.tsx).
function organizationPlaces({ t }: Known, o: Organization): Place[] {
  const row = (route: Route, icon: SymbolName, words: string): Place => ({
    ...{ key: 'org' + route, icon, name: t(pageTitles[route]), detail: organizationLabel(o, t), route },
    ...{ search: { org: o.organizationId }, words },
  })
  if (o.role === 'member' && o.level === 'customer') return [row('/org/berichte', 'chart', 'pdf')]
  return [
    row('/org/team', 'team', 'team mitarbeiter kollegen einladen einladung rollen rechte invite people'),
    ...(o.billing
      ? [
          row(
            '/org/guthaben',
            'wallet',
            'guthaben balance credit aufladen kosten ausgaben budget bezahlen zahlung top up costs',
          ),
          row(
            '/org/rechnungen',
            'pages',
            'rechnung rechnungen invoice invoices beleg quittung abrechnung bezahlen receipt billing bill',
          ),
        ]
      : []),
    ...(canAdminister(o)
      ? [row('/org/aktivitaet', 'activity', 'aktivität activity protokoll verlauf log')]
      : []),
  ]
}

const settingWords: Record<string, string> = {
  '/konto account':
    'name email e mail adresse benachrichtigungen profil profile konto account notifications',
  '/konto security':
    'sicherheit security passwort kennwort ändern login anmeldung zwei faktor 2fa sitzungen geräte password sessions devices',
  '/einstellungen general': 'domain name kunde archivieren website löschen client delete archive',
  '/einstellungen tracking': 'markt land sprache gerät standort country language device market',
  '/einstellungen crawler': 'user agent seitenlimit robots alarme crawl limit alerts',
  '/einstellungen connections':
    'google search console analytics bing matomo plausible umami cloudflare verbinden connect',
  '/einstellungen access': 'mcp api agenten rechte freigabe permissions',
  '/org/einstellungen general': 'name umbenennen sprache löschen organisation rename',
  '/org/einstellungen modules': 'funktionen einschalten ausschalten chat fragen features enable disable',
  '/org/einstellungen connections': 'google search console analytics bing verbinden connect',
  '/org/einstellungen agents': 'mcp schlüssel token claude chatgpt key keys zugang',
  '/org/einstellungen github': 'repository repo code pull request',
  '/org/einstellungen exports': 'pdf logo vorlage design template',
  '/org/einstellungen archive': 'archiviert zurückholen archived bring back',
  '/betreiber figures': 'einnahmen kosten revenue costs',
  '/betreiber runs': 'fehlgeschlagen logs errors',
  '/betreiber users': 'nutzer benutzer konten accounts',
  '/betreiber registration': 'anmeldung einladung registrieren signup',
  '/betreiber providers':
    'dataforseo se ranking openrouter openai anthropic gemini api key schlüssel mail smtp ki modell model',
  '/betreiber connect': 'guthaben verknüpfen balance',
  '/betreiber sales': 'verkaufen preise limits prices',
  '/betreiber payments': 'polar stripe rechnung impressum steuer invoice tax',
  '/betreiber system': 'update version backup sicherung speicher storage',
}
export function settingPlaces(page: Known, prefs?: Settings): Place[] {
  const { t, site } = page
  return settingsGroups(page, site, prefs).flatMap((group) =>
    group.items.map((entry) => ({
      ...{ key: 'set' + group.id + entry.section, icon: entry.icon, name: t(entry.label) },
      ...{ detail: t(group.title), route: entry.path, search: settingsSearch(group, entry) },
      words: [t('settings'), t(group.title), settingWords[entry.path + ' ' + entry.section]].join(' '),
    })),
  )
}

const ruleWords: Partial<Record<Rule, string>> = {
  title_missing: 'titel title kein ohne tag missing',
  title_long: 'titel title seitentitel kürzen lang lange länge long length shorten',
  title_short: 'titel title seitentitel kurz kurze länge short length',
  title_duplicate: 'titel title gleicher doppelt doppelte duplicate duplicates',
  description_missing: 'meta keine ohne beschreibung description missing',
  description_long: 'meta beschreibung description kürzen lang lange länge long',
  description_short: 'meta beschreibung description kurz kurze länge short',
  heading_missing: 'h1 überschrift heading keine ohne missing',
  heading_multiple: 'h1 überschriften headings',
  alt_missing: 'bilder alternativtext alt text images',
  http_error: '404 500 fehlerseite kaputte seiten broken not found',
  link_broken: 'kaputte defekte tote links 404 dead broken',
  noindex: 'nicht indexiert indexierung',
  content_thin: 'wenig text dünn kurze texte thin',
  redirect_chain: 'redirect redirects weiterleitung weiterleitungen 301',
}
// What the audit checks. Until the first crawl has run there are no findings, only its first page.
export function checkPlaces({ t, site }: Known): Place[] {
  return Rule.options.map((rule) => ({
    ...{ key: 'rule' + rule, icon: 'audit', name: t(rule), detail: t('audit'), route: '/audit' },
    search: { site: site.workspaceId, ...(site.latest && { ansicht: 'findings', rule }) },
    words: ruleWords[rule] ?? '',
  }))
}

export function areaPlaces(page: Known): Place[] {
  const { data, site } = page
  const known = areas(page)
  const own = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  return [
    ...known,
    ...siteViews(page, known),
    ...(own ? organizationPlaces(page, own) : []),
    ...toolPlaces(page),
  ]
}

const wanted: Route[] = ['/action', '/rankings', '/audit', '/keywords', '/berichte', '/content']
// Where most ways lead, before anything is typed. The open page is none of them.
export function starts(page: Known & Pick<Page, 'path'>): SearchRow[] {
  const known = areas(page)
  return wanted
    .flatMap((route) => (route === page.path ? [] : (known.find((row) => row.route === route) ?? [])))
    .slice(0, 4)
}

const plain = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ß', 'ss').toLowerCase()
const parts = (text: string) =>
  plain(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
// Words that say nothing about the place. They only count when nothing else was typed.
const filler = new Set(
  parts(
    'ich mein meine meinen meiner der die das den dem ein eine einen ist sind zu zum zur im in am an auf für mit und oder von wo wie was finde finden sehe öffne öffnen zeige i my the a an is are too to of for with and or where how what find see open show',
  ),
)
export function meant(text: string) {
  const all = parts(text)
  const kept = all.filter((word) => !filler.has(word))
  return kept.length ? kept : all
}
// How far a typed word is from one of a place. An ending more or less is the same word.
function distance(typed: string, word: string) {
  const [short, long] = typed.length < word.length ? [typed, word] : [word, typed]
  if (!long.startsWith(short)) return Infinity
  if (short === long || (short.length >= 4 && long.length - short.length <= 2)) return 0
  return short === typed ? 1 : Infinity
}
// How well a place fits what was typed, 0 is best. Undefined when one of the words fits nowhere.
export function fit(typed: string[], { name, words }: Pick<Place, 'name' | 'words'>) {
  const title = plain(name)
  const own = parts(name)
  const others = parts(words)
  let sum = 0
  for (const word of typed) {
    const near = Math.min(...own.map((part) => distance(word, part)))
    // One letter would find half of the further words, and stand somewhere in every name.
    const far = word.length < 2 ? Infinity : Math.min(...others.map((part) => distance(word, part)))
    const best = Math.min(near, far + 2, word.length > 1 && title.includes(word) ? 4 : Infinity)
    if (best === Infinity) return undefined
    sum += best
  }
  // Of two that fit alike the shorter name says it better.
  return typed.length ? sum / typed.length + own.length / 100 : undefined
}
