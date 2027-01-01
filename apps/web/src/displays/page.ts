import type { Compact } from '../display/compact.ts'
import { bars } from '../display/charts.ts'
import { h, type Child } from '../display/dom.ts'
import {
  button,
  card,
  change,
  figures,
  fold,
  known,
  notice,
  reasonText,
  refused,
  section,
  table,
  toned,
  type Tone,
} from '../display/parts.ts'
import { rankWords } from '../display/ranks.ts'
import { rechecker, recheckTools, recheckWords } from '../display/recheck.ts'
import { levelTone, ruleCatalog, ruleName, speaks, type Level } from '../display/rules.ts'
import { display, typed, type Answer, type Paint, type View } from '../display/spec.ts'
import { taskMaker, taskTool, taskWords } from '../display/task.ts'
import { walk, type Go } from '../display/walk.ts'
import { whyWords, type Words } from '../display/words.ts'

const words = {
  ...whyWords,
  ...taskWords,
  ...recheckWords,
  position: rankWords.position,
  again: ['Seite nachprüfen', 'Check the page again'],
  status: ['HTTP-Status', 'HTTP status'],
  indexability: ['Indexierbarkeit', 'Indexability'],
  errors: ['Fehler', 'Errors'],
  warnings: ['Warnungen', 'Warnings'],
  depth: ['Klicks ab Startseite', 'Clicks from the homepage'],
  noPath: ['Kein Weg', 'No path'],
  findings: ['Befunde', 'Findings'],
  noFindings: ['Keine Befunde auf dieser Seite.', 'No findings on this page.'],
  times: ['{count, number} Mal', '{count, number} times'],
  since: ['seit {date}', 'since {date}'],
  changeSince: ['Änderung seit dem {date}', 'Change since {date}'],
  accepted: ['angenommen', 'accepted'],
  asked: ['Ruft {url} auf', 'Asks for {url}'],
  howTo: ['So beheben', 'How to fix it'],
  search: ['Google-Suche, 30 Tage', 'Google Search, 30 days'],
  clicks: ['Klicks', 'Clicks'],
  impressions: ['Impressionen', 'Impressions'],
  ctr: ['Klickrate', 'Click rate'],
  query: ['Suchanfrage', 'Search query'],
  incoming: ['Interne Links', 'Internal links'],
  linksIn: ['Links auf diese Seite', 'Links to this page'],
  linksOut: ['Links von dieser Seite', 'Links from this page'],
  noLinks: ['Keine internen Links.', 'No internal links.'],
  noText: ['ohne Text', 'no text'],
  index: ['Google-Index', 'Google index'],
  crawledAt: ['Zuletzt von Google gelesen', 'Last read by Google'],
  checkedAt: ['Zuletzt geprüft', 'Last checked'],
  chosen: ['Von Google gewählte Adresse', 'Address chosen by Google'],
  visitors: ['Besucher', 'Visitors'],
  visits: ['Besuche', 'Visits'],
  views: ['Seitenaufrufe', 'Page views'],
  entries: ['Einstiege', 'Entries'],
  bounce: ['Absprungrate', 'Bounce rate'],
  stay: ['Verweildauer', 'Time on page'],
  goals: ['Ziele', 'Goals'],
  behavior: ['Verhalten', 'Behaviour'],
  reached: ['So weit wurde gelesen', 'How far people read'],
  reachedPart: ['{part} % der Seite', '{part}% of the page'],
  dead: ['Klicks ohne Wirkung', 'Clicks without effect'],
  rage: ['Wütende Klicks', 'Angry clicks'],
  keywords: ['Keywords', 'Keywords'],
  keyword: ['Keyword', 'Keyword'],
  noKeywords: ['Kein gespeichertes Keyword zeigt diese Seite.', 'No saved keyword shows this page.'],
  volume: ['Suchvolumen', 'Search volume'],
  rankings: ['Beobachtete Rankings', 'Tracked rankings'],
  noRankings: ['Kein beobachtetes Keyword rankt mit dieser Seite.', 'No tracked keyword ranks here.'],
  performance: ['Ladezeit im Labor', 'Loading time in the lab'],
  mobile: ['Smartphone', 'Smartphone'],
  desktop: ['Desktop', 'Desktop'],
  score: ['Punkte', 'Score'],
  largest: ['Größtes Element', 'Largest element'],
  blocked: ['Blockierte Zeit', 'Blocked time'],
  shift: ['Verschiebung', 'Layout shift'],
  answer: ['Erste Antwort', 'First answer'],
  weight: ['Übertragen', 'Transferred'],
  chrome: ['Ladezeit echter Besuche', 'Loading time of real visits'],
  chromeNote: ['Größtes Element nach {time}', 'Largest element after {time}'],
  chromeAt: [
    'Drei von vier Besuchen mit Chrome waren mindestens so schnell, {span}.',
    'Three of four visits with Chrome were at least this fast, {span}.',
  ],
  reaction: ['Reaktion auf Klicks', 'Reaction to clicks'],
  meta: ['Titel und Beschreibung', 'Title and description'],
  pageTitle: ['Titel', 'Title'],
  description: ['Beschreibung', 'Description'],
  headings: ['Hauptüberschriften', 'Main headings'],
  chars: ['{count, number} Zeichen', '{count, number} characters'],
  absent: ['Fehlt', 'Missing'],
  route: ['Klickweg von der Startseite', 'Click path from the homepage'],
  history: ['Frühere Audits', 'Earlier audits'],
  audit: ['Audit', 'Audit'],
  notReached: ['Nicht erreicht', 'Not reached'],
  all: ['Alle {total, number} zeigen', 'Show all {total, number}'],
  most: ['Erste 50 von {total, number} zeigen', 'Show the first 50 of {total, number}'],
  load: ['Weitere Angaben laden', 'Load more details'],
} as const satisfies Words
const catalog = [
  ...ruleCatalog,
  ...(['axIndex_indexable', 'axIndex_noindex', 'axIndex_canonicalized'] as const),
  ...(['axIndex_error', 'axIndex_unknown'] as const),
  ...(['ixStatus_indexed', 'ixStatus_crawled', 'ixStatus_discovered', 'ixStatus_unknown'] as const),
  ...(['ixStatus_canonical', 'ixStatus_noindex', 'ixStatus_robots', 'ixStatus_missing'] as const),
  ...(['ixStatus_soft404', 'ixStatus_redirect', 'ixStatus_fetch', 'ixStatus_other'] as const),
  ...(['place_navigation', 'place_footer', 'place_content'] as const),
  ...(['vsOrganic', 'vsReferral', 'vsAds', 'vsSocial', 'vsPaidSocial', 'vsDirect'] as const),
] as const
type Word = keyof typeof words | (typeof catalog)[number]
type V = View<Word>

// The parts of the answer this display reads (contracts agent/page-api).
type Rows<T> = { total: number | null; items: T[] }
type Placed<T> = Rows<T> & { period: { from: string } }
type Found = {
  rule: string
  title: string
  severity: Level
  count: number
  from: string | null
  requested: string | null
  excerpt: string | null
  fix: string
  since: string | null
  excepted: boolean
}
type Link = { path: string; anchor: string | null; placement: 'navigation' | 'footer' | 'content' }
type Lab = {
  score: number
  ttfb: number | null
  lcp: number | null
  cls: number
  tbt: number
  bytes: number
}
type Sections = {
  summary: {
    status: number | null
    title: string | null
    indexability: 'indexable' | 'noindex' | 'canonicalized' | 'error' | 'unknown'
    errors: number
    warnings: number
    linksIn: number
    depth: number | null
  }
  findings: Rows<Found>
  links_in: Rows<Link>
  links_out: Rows<Link>
  search: {
    clicks: number
    clicksBefore: number | null
    impressions: number
    impressionsBefore: number | null
    ctr: number | null
    position: number | null
    queriesTotal: number
    queries: { query: string; clicks: number; impressions: number; position: number | null }[]
  }
  index: {
    status: string | null
    verdict: string | null
    checkedAt: string | null
    crawledAt: string | null
    googleCanonical: string | null
  }
  visitors: {
    unit: 'visitors' | 'visits' | 'views'
    value: number | null
    before: number | null
    entries: number | null
    bounceRate: number | null
    seconds: number | null
    channels: { channel: string; visits: number }[]
    conversions: number | null
  }
  behavior: {
    views: number
    reached: Record<'25' | '50' | '75' | '100', number | null>
    dead: number | null
    rage: number | null
    advice: string | null
  }
  keywords: Placed<{
    id: string
    phrase: string
    position: number | null
    before: number | null
    volume: number | null
  }>
  rankings: Placed<{
    id: string
    phrase: string
    position: number | null
    change: number | null
    volume: number | null
  }>
  performance: { mobile: Lab | null; desktop: Lab | null }
  chrome_speed: {
    from: string
    to: string
    lcp: number | null
    inp: number | null
    cls: number | null
  }
  meta: {
    title: string | null
    titleChars: number | null
    description: string | null
    descriptionChars: number | null
    h1: number
  }
  route: { path: string }[]
  history: { auditId: string; at: string; status: number | null; findings: number | null }[]
}
type Name = keyof Sections
type Data = {
  run: { id: string; at: string }
  page: { id: string; path: string }
  sections: { [K in Name]?: Sections[K] | null }
}

const statusTone = (status: number): Tone => (status < 300 ? 'good' : status < 400 ? 'warn' : 'bad')
const count = (tone: Tone, { f }: V, value: number) => toned(value ? tone : 'good', f.number(value))
const facts = (list: [label: string, value: Child][]) =>
  h(
    'dl',
    { class: 'named' },
    list.map(([label, value]) => value && [h('dt', null, label), h('dd', null, value)]),
  )
const channels: Record<string, Word> = {
  organicsearch: 'vsOrganic',
  referral: 'vsReferral',
  paidads: 'vsAds',
  organicsocial: 'vsSocial',
  paidsocial: 'vsPaidSocial',
  direct: 'vsDirect',
}

type Body<K extends Name> = {
  title: Word
  // What the closed part already tells.
  note: (view: V, part: Sections[K]) => Child
  body: (view: V, part: Sections[K]) => Child
  // How many rows there are and how many are shown.
  rows?: (part: Sections[K]) => [shown: number, total: number | null]
}
const listed = {
  note: ({ f }: V, { total, items }: Rows<unknown>) => f.number(total ?? items.length),
  rows: ({ total, items }: Rows<unknown>): [number, number | null] => [items.length, total],
}
const links = (title: Word): Body<'links_in'> & Body<'links_out'> => ({
  title,
  ...listed,
  body: ({ t }, { items }) =>
    items.length
      ? h(
          'ul',
          { class: 'entries' },
          items.map(({ path, anchor, placement }) =>
            h(
              'li',
              null,
              h('b', null, path),
              h(
                'p',
                { class: 'sub' },
                [anchor === null ? t('noText') : `„${anchor}“`, t(`place_${placement}`)].join(' · '),
              ),
            ),
          ),
        )
      : h('p', { class: 'sub' }, t('noLinks')),
})
const ranked = <
  T extends { id: string; phrase: string; position: number | null; volume: number | null },
>(
  view: V,
  label: string,
  { items, period }: Placed<T>,
  moved: (row: T) => Child,
) => {
  const { t, f } = view
  return [
    table<T>(
      [
        { key: 'phrase', title: t('keyword'), cell: ({ phrase }) => h('b', null, phrase) },
        {
          key: 'position',
          title: t('position'),
          number: true,
          cell: (row) => [known(view, row.position, f.number), ' ', moved(row)],
        },
        {
          key: 'volume',
          title: t('volume'),
          number: true,
          from: 'medium',
          cell: ({ volume }) => known(view, volume, f.number),
        },
      ],
      items,
      { label },
    ),
    items.some(moved) && h('p', { class: 'sub' }, t('changeSince', { date: f.day(period.from) })),
  ]
}
const seconds = ({ f }: V, ms: number) => `${f.number(Math.round(ms / 100) / 10)} s`
const scoreTone = (score: number): Tone => (score >= 90 ? 'good' : score >= 50 ? 'warn' : 'bad')
const lab = (view: V, title: string, measured: Lab | null) => {
  const { t, f } = view
  return h(
    'section',
    null,
    h('h3', null, title),
    measured
      ? facts([
          [t('score'), h('b', null, toned(scoreTone(measured.score), f.number(measured.score)))],
          [t('answer'), known(view, measured.ttfb, (ms) => seconds(view, ms))],
          [t('largest'), known(view, measured.lcp, (ms) => seconds(view, ms))],
          [t('blocked'), seconds(view, measured.tbt)],
          [t('shift'), shiftText(view, measured.cls)],
          [t('weight'), `${f.number(Math.round(measured.bytes / 1024))} kB`],
        ])
      : h('p', { class: 'sub' }, t('why_not_measured')),
  )
}
// Up to where Google calls a value good, and from where poor.
const vitals = { lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25] } as const
const vital = (
  view: V,
  name: keyof typeof vitals,
  value: number | null,
  format: (n: number) => string,
) =>
  known(view, value, (value) => {
    const [good, poor] = vitals[name]
    return toned(value <= good ? 'good' : value <= poor ? 'warn' : 'bad', format(value))
  })
const shiftText = ({ locale }: V, shift: number) =>
  (Math.round(shift * 100) / 100).toLocaleString(locale)
const written = (view: V, text: string | null, chars: number | null) =>
  text
    ? [text, chars !== null && h('p', { class: 'sub' }, view.t('chars', { count: chars }))]
    : toned('bad', view.t('absent'))

const parts: { [K in Exclude<Name, 'summary' | 'findings'>]: Body<K> } = {
  search: {
    title: 'search',
    note: ({ t, f }, { clicks }) => `${f.number(clicks)} ${t('clicks')}`,
    rows: ({ queries, queriesTotal }) => [queries.length, queriesTotal],
    body(view, part) {
      const { t, f } = view
      const against = (value: number, before: number | null) =>
        before !== null && change(view, value, before, 'more')
      return [
        figures([
          {
            label: t('clicks'),
            value: f.number(part.clicks),
            more: against(part.clicks, part.clicksBefore),
          },
          {
            label: t('impressions'),
            value: f.number(part.impressions),
            more: against(part.impressions, part.impressionsBefore),
          },
          { label: t('ctr'), value: known(view, part.ctr, f.percent) },
          { label: t('position'), value: known(view, part.position, f.number) },
        ]),
        part.queries.length > 0 &&
          table<Sections['search']['queries'][number]>(
            [
              { key: 'query', title: t('query'), cell: ({ query }) => h('b', null, query) },
              { key: 'clicks', title: t('clicks'), number: true, cell: (row) => f.number(row.clicks) },
              {
                key: 'impressions',
                title: t('impressions'),
                number: true,
                from: 'medium',
                cell: (row) => f.number(row.impressions),
              },
              {
                key: 'position',
                title: t('position'),
                number: true,
                cell: (row) => known(view, row.position, f.number),
              },
            ],
            part.queries,
            { label: t('query') },
          ),
      ]
    },
  },
  links_in: links('linksIn'),
  links_out: links('linksOut'),
  route: {
    title: 'route',
    note: ({ f }, route) => f.number(Math.max(0, route.length - 1)),
    body: ({ t }, route) =>
      route.length
        ? h(
            'ol',
            { class: 'way' },
            route.map(({ path }) => h('li', null, path)),
          )
        : h('p', { class: 'sub' }, t('noPath')),
  },
  index: {
    title: 'index',
    note: (view, { status, verdict }) =>
      status ? toned(status === 'indexed' ? 'good' : 'bad', indexName(view, status)) : verdict,
    body: ({ t, f }, part) =>
      facts([
        [t('checkedAt'), part.checkedAt && f.day(part.checkedAt)],
        [t('crawledAt'), part.crawledAt && f.day(part.crawledAt)],
        [t('chosen'), part.googleCanonical],
      ]),
  },
  visitors: {
    title: 'visitors',
    note: ({ t, f }, { value, unit }) => value !== null && `${f.number(value)} ${t(unit)}`,
    body(view, part) {
      const { t, f } = view
      return [
        figures([
          {
            label: t(part.unit),
            value: known(view, part.value, f.number),
            more:
              part.value !== null &&
              part.before !== null &&
              change(view, part.value, part.before, 'more'),
          },
          part.conversions === null
            ? { label: t('entries'), value: known(view, part.entries, f.number) }
            : { label: t('goals'), value: f.number(part.conversions) },
          { label: t('bounce'), value: known(view, part.bounceRate, f.percent) },
          { label: t('stay'), value: known(view, part.seconds, (value) => `${f.number(value)} s`) },
        ]),
        part.channels.length > 0 &&
          bars(
            t('visits'),
            part.channels.map(({ channel, visits }) => ({
              name: channels[channel.toLowerCase()]
                ? t(channels[channel.toLowerCase()] ?? 'visits')
                : channel,
              value: visits,
              text: f.number(visits),
            })),
          ),
      ]
    },
  },
  behavior: {
    title: 'behavior',
    note: ({ t, f }, { views }) => `${f.number(views)} ${t('views')}`,
    body(view, part) {
      const { t, f } = view
      return [
        h('h3', null, t('reached')),
        bars(
          t('reached'),
          (['25', '50', '75', '100'] as const).map((step) => ({
            name: t('reachedPart', { part: step }),
            value: part.reached[step] ?? 0,
            text: known(view, part.reached[step], f.percent),
          })),
          100,
        ),
        facts([
          [t('dead'), known(view, part.dead, f.number)],
          [t('rage'), known(view, part.rage, f.number)],
        ]),
        part.advice && speaks(view) && h('p', null, part.advice),
      ]
    },
  },
  keywords: {
    title: 'keywords',
    ...listed,
    body: (view, part) =>
      part.items.length
        ? ranked(view, view.t('keywords'), part, ({ position, before }) =>
            position !== null && before !== null ? change(view, position, before, 'rank') : null,
          )
        : h('p', { class: 'sub' }, view.t('noKeywords')),
  },
  rankings: {
    title: 'rankings',
    ...listed,
    body: (view, part) =>
      part.items.length
        ? ranked(view, view.t('rankings'), part, ({ change: won }) =>
            won ? change(view, won, 0, 'more') : null,
          )
        : h('p', { class: 'sub' }, view.t('noRankings')),
  },
  performance: {
    title: 'performance',
    note: ({ t, f }, { mobile, desktop }) => {
      const measured = mobile ?? desktop
      return measured && toned(scoreTone(measured.score), `${f.number(measured.score)} ${t('score')}`)
    },
    body: (view, { mobile, desktop }) =>
      h(
        'div',
        { class: 'split halves' },
        lab(view, view.t('mobile'), mobile),
        lab(view, view.t('desktop'), desktop),
      ),
  },
  chrome_speed: {
    title: 'chrome',
    note: (view, { lcp }) => lcp !== null && view.t('chromeNote', { time: seconds(view, lcp) }),
    body: (view, { from, to, lcp, inp, cls }) => {
      const { t, f } = view
      return [
        facts([
          [t('largest'), vital(view, 'lcp', lcp, (ms) => seconds(view, ms))],
          [t('reaction'), vital(view, 'inp', inp, (ms) => `${f.number(Math.round(ms))} ms`)],
          [t('shift'), vital(view, 'cls', cls, (shift) => shiftText(view, shift))],
        ]),
        h('p', { class: 'sub' }, t('chromeAt', { span: f.span({ from, to }) })),
      ]
    },
  },
  meta: {
    title: 'meta',
    note: () => null,
    body: (view, part) =>
      facts([
        [view.t('pageTitle'), written(view, part.title, part.titleChars)],
        [view.t('description'), written(view, part.description, part.descriptionChars)],
        [view.t('headings'), toned(part.h1 === 1 ? 'plain' : 'warn', view.f.number(part.h1))],
      ]),
  },
  history: {
    title: 'history',
    note: ({ f }, runs) => f.number(runs.length),
    body: (view, runs) => {
      const { t, f } = view
      return table<Sections['history'][number]>(
        [
          { key: 'audit', title: t('audit'), cell: ({ at }) => f.day(at) },
          {
            key: 'status',
            title: t('status'),
            number: true,
            cell: ({ status }) =>
              status === null ? t('notReached') : toned(statusTone(status), String(status)),
          },
          {
            key: 'findings',
            title: t('findings'),
            number: true,
            cell: ({ findings }) => known(view, findings, f.number),
          },
        ],
        runs,
        { label: t('history') },
      )
    },
  },
}
function indexName({ t }: V, status: string) {
  const word = `ixStatus_${status}`
  const found = catalog.find((entry) => entry === word)
  return found ? t(found) : status
}
const order = [
  ...(['search', 'keywords', 'rankings', 'visitors', 'behavior', 'index'] as const),
  ...(['links_in', 'links_out', 'route', 'chrome_speed', 'performance', 'meta', 'history'] as const),
] satisfies Name[]

function profile(view: V, first: Answer<Data>, go: Go): Paint {
  const { t, f, can, call, draw, tool, locale } = view
  let answer = first
  const { run, page } = first.data
  const { sections } = first.data
  // A question for single parts opens them.
  const open = new Set(sections.summary ? ['findings'] : Object.keys(sections))
  const helped = new Set<string>()
  const failed = new Map<string, Child>()
  const busy = new Set<string>()
  const fixes = new Map<string, string>()
  const tasks = taskMaker(view)
  const again = rechecker(view, (auditId) =>
    go(tool, { url: page.path, auditId, language: locale }, 'swap'),
  )
  if (speaks(view)) for (const { rule, fix } of sections.findings?.items ?? []) fixes.set(rule, fix)

  // Asks for something this answer does not hold yet and draws it in its place.
  async function ask(key: string, work: () => Promise<Child>) {
    if (busy.has(key)) return
    busy.add(key)
    draw()
    const failure = await work()
    busy.delete(key)
    if (failure) failed.set(key, failure)
    else failed.delete(key)
    draw()
  }
  const load = (name: Name) =>
    ask(name, async () => {
      const wanted = { url: page.id, auditId: run.id, sections: [name], language: locale }
      const reply = await call<Data>(tool, wanted)
      if (reply.refusal) return refused(view, reply.refusal)
      const { data, missing } = reply.answer
      Object.assign(sections, { [name]: data.sections[name] ?? null })
      answer = { ...answer, missing: [...(answer.missing ?? []), ...(missing ?? [])] }
      open.add(name)
      return null
    })
  const flip = (set: Set<string>, key: string) => {
    if (!set.delete(key)) set.add(key)
    draw()
  }
  const help = (rule: string) => {
    if (fixes.has(rule)) return flip(helped, rule)
    return ask('fix-' + rule, async () => {
      const reply = await call<{ rule: { fix: string } }>('audit_findings', {
        ...{ view: 'rule', rule, auditId: run.id, language: locale, limit: 1 },
      })
      if (reply.refusal) return refused(view, reply.refusal)
      fixes.set(rule, reply.answer.data.rule.fix)
      helped.add(rule)
      return null
    })
  }
  const why = (name: Name) => {
    const gap = answer.missing?.find(({ fields }) => fields.includes('sections.' + name))
    return gap ? reasonText(view, gap.reason) : t('why_not_measured')
  }
  const rest = (name: Name, shown: number, total: number | null): Child =>
    total !== null &&
    total > shown &&
    shown < 50 &&
    can(tool) &&
    button(t(total > 50 ? 'most' : 'all', { total }), () => load(name), {
      key: 'all-' + name,
      disabled: busy.has(name),
    })
  const finding = (found: Found): Child => {
    const { rule, severity } = found
    const about = [
      found.count > 1 && t('times', { count: found.count }),
      found.requested && t('asked', { url: found.requested }),
      found.since && t('since', { date: f.day(found.since) }),
      found.excepted && t('accepted'),
    ].filter(Boolean)
    return h(
      'li',
      null,
      h('p', { class: 'strong' }, toned(levelTone(severity), ruleName(view, rule, found.title))),
      about.length > 0 && h('p', { class: 'sub' }, about.join(' · ')),
      found.excerpt && h('p', { class: 'quote' }, `„${found.excerpt}“`),
      helped.has(rule) && h('p', { class: 'plain' }, fixes.get(rule)),
      failed.get('fix-' + rule),
      h(
        'div',
        { class: 'links' },
        (fixes.has(rule) || can('audit_findings')) &&
          button(t('howTo'), () => help(rule), {
            kind: 'link',
            key: 'fix-' + rule,
            pressed: helped.has(rule),
            disabled: busy.has('fix-' + rule),
          }),
        !found.excepted &&
          tasks.offer(rule, { finding: { auditId: run.id, urlId: page.id, rule } }, 'link'),
      ),
    )
  }
  const part = <K extends Exclude<Name, 'summary' | 'findings'>>(name: K): Child => {
    const { title, note, body, rows }: Body<K> = parts[name]
    const found = sections[name]
    const options = { key: name, title: t(title), open: open.has(name) }
    return (
      found &&
      fold({ ...options, note: note(view, found), press: () => flip(open, name) }, () => [
        body(view, found),
        rows && rest(name, ...rows(found)),
        failed.get(name),
      ])
    )
  }
  // Parts without a value, with their reason in one line each.
  const gaps = () => {
    const reasons = new Map<string, string[]>()
    for (const name of order)
      if (sections[name] === null) {
        const reason = why(name)
        reasons.set(reason, [...(reasons.get(reason) ?? []), t(parts[name].title)])
      }
    return [...reasons].map(([reason, names]) =>
      h('p', { class: 'sub' }, h('b', null, names.join(', ')), h('br', null), reason),
    )
  }
  const inside = () =>
    (answer.missing ?? []).flatMap((gap) => {
      const fields = gap.fields.filter((field) => field.split('.').length > 2)
      return fields.length ? [{ ...gap, fields }] : []
    })
  const more = () => {
    const names = order.filter((name) => sections[name] === undefined)
    return (
      names.length > 0 &&
      can(tool) &&
      section(
        t('load'),
        h(
          'div',
          { class: 'choice' },
          names.map((name) =>
            button(t(parts[name].title), () => load(name), {
              key: 'load-' + name,
              disabled: busy.has(name),
            }),
          ),
        ),
        names.map((name) => failed.get(name)),
      )
    )
  }
  return () => {
    const { summary, findings } = sections
    return card(
      view,
      {
        title: page.path,
        about: [summary?.title, answer.site?.domain],
        // Whole parts without a value name their reason in place.
        answer: { ...answer, missing: inside() },
        actions: [again.offer(t('again'), { urls: [page.path] })],
      },
      summary &&
        figures([
          {
            label: t('status'),
            value: known(view, summary.status, (code) => toned(statusTone(code), String(code))),
          },
          {
            label: t('indexability'),
            value: toned(
              summary.indexability === 'indexable'
                ? 'good'
                : summary.indexability === 'unknown'
                  ? 'plain'
                  : 'bad',
              t(`axIndex_${summary.indexability}`),
            ),
          },
          { label: t('errors'), value: count('bad', view, summary.errors) },
          { label: t('warnings'), value: count('warn', view, summary.warnings) },
          { label: t('incoming'), value: f.number(summary.linksIn) },
          {
            label: t('depth'),
            value: summary.depth === null ? toned('bad', t('noPath')) : f.number(summary.depth),
          },
        ]),
      h(
        'div',
        { class: 'folds' },
        findings &&
          fold(
            {
              key: 'findings',
              title: t('findings'),
              note: f.number(findings.total ?? findings.items.length),
              open: open.has('findings'),
              press: () => flip(open, 'findings'),
            },
            () =>
              findings.items.length
                ? [
                    h('ul', { class: 'entries ruled' }, findings.items.map(finding)),
                    rest('findings', findings.items.length, findings.total),
                    failed.get('findings'),
                  ]
                : notice(t('noFindings'), 'good'),
          ),
        order.map((name) => part(name)),
      ),
      gaps(),
      more(),
      again.state(),
    )
  }
}

// Everything about one page in parts that fold, each with the most important value closed.
export default /* @__PURE__ */ display({
  shows: ['page_details'],
  calls: ['page_details', 'audit_findings', taskTool, ...recheckTools],
  words,
  catalog,
  show: (first, view) => walk(first, view, (answer, view, go) => profile(view, typed(answer), go)),
})

export const compact: Compact = (answer, { t }) => {
  const { page, sections } = typed<Data>(answer).data
  const title = page?.path ?? t('page')
  const summary = sections?.summary
  const queries = sections?.search?.queries
  if (queries?.length)
    return {
      title,
      label: t('query'),
      metric: t('clicks'),
      rows: queries.map((row) => [row.query, row.clicks]),
    }
  return {
    title,
    label: t('page'),
    metric: t('count'),
    rows: summary
      ? [
          [t('errors'), summary.errors],
          [t('warnings'), summary.warnings],
          [t('linksIn'), summary.linksIn],
        ]
      : [],
  }
}
