import type { Compact } from '../display/compact.ts'
import type { AgentRight } from '@crawlfoundry/contracts/agent/common'
import type {
  AreaOverview,
  ProjectContext,
  PurchasedData,
  Purchases,
} from '@crawlfoundry/contracts/agent/sites'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { h, type Child } from '../display/dom.ts'
import { displayName } from '../display/format.ts'
import { areaNames, figureNames, nameWords, plainName, rightNames } from '../display/names.ts'
import {
  button,
  card,
  change,
  figures,
  figureText,
  known,
  meter,
  notice,
  plainCard,
  reasonText,
  section,
  table,
  toned,
} from '../display/parts.ts'
import { display, typed, type Answer, type Paint, type View } from '../display/spec.ts'
import { listing, periodChoice, walk, type Go } from '../display/walk.ts'
import { whyWords, type Words } from '../display/words.ts'
import { providerName } from '../provider-names.ts'

const words = {
  ...whyWords,
  ...nameWords,
  brand: ['Marke', 'Brand'],
  offer: ['Angebot', 'Offer'],
  audience: ['Zielgruppe', 'Audience'],
  tone: ['Ton', 'Tone'],
  goals: ['Ziele', 'Goals'],
  rules: ['Regeln', 'Rules'],
  decisions: ['Entscheidungen', 'Decisions'],
  facts: ['Fakten', 'Facts'],
  unconfirmed: ['noch nicht bestätigt', 'not confirmed yet'],
  further: ['{count, number} weitere zeigen', 'Show {count, number} more'],
  market: ['{market}, {language}', '{market}, {language}'],
  stock: ['Vorhandene Daten', 'Stored data'],
  keywordMetrics: ['Keywords mit Kennzahlen', 'Keywords with figures'],
  keywordPositions: ['Keywords mit Position', 'Keywords with a position'],
  ofTotal: ['{known, number} von {total, number}', '{known, number} of {total, number}'],
  newest: ['Neuester Wert vom {date}', 'Newest value of {date}'],
  rights: ['Was diese Verbindung darf', 'What this connection may do'],
  everywhere: ['überall', 'everywhere'],
  noBrand: [
    'Zur Marke ist noch nichts gespeichert. In der App unter Wissen lässt sie sich beschreiben.',
    'Nothing is stored about the brand yet. Describe it in the app under Knowledge.',
  ],
  showFigures: ['Zahlen ansehen', 'Show the figures'],
  overview: ['Überblick', 'Overview'],
  noFigures: ['Hier gibt es noch keine Zahlen.', 'There are no figures yet.'],
  add: ['Etwas anlegen', 'Add something'],
  connect: ['Quelle verbinden', 'Connect the source'],
  measure: ['Messung starten', 'Start a measurement'],
  review: ['Ergebnis prüfen', 'Review the result'],
  answer: ['Frage beantworten', 'Answer the question'],
  work: ['Aufgabe beginnen', 'Start the task'],
  confirm: ['Einträge bestätigen', 'Confirm entries'],
  bought: ['Gekaufte Daten', 'Purchased data'],
  boughtSum: [
    '{count, plural, one {# Bestand} other {# Bestände}}, davon {current, number} aktuell.',
    '{count, plural, one {# set} other {# sets}}, {current, number} of them up to date.',
  ],
  boughtNext: ['Der nächste veraltet am {date}.', 'The next one is outdated on {date}.'],
  boughtShow: ['Gekauftes ansehen', 'Show what was bought'],
  boughtNone: ['Hier wurde noch nichts gekauft.', 'Nothing was bought here yet.'],
  what: ['Daten', 'Data'],
  phone: ['Smartphone', 'Smartphone'],
  values: ['Werte', 'Values'],
  valuesOf: [
    '{current, number} von {count, number} aktuell',
    '{current, number} of {count, number} current',
  ],
  measured: ['Gemessen', 'Measured'],
  lasts: ['Neu kaufen', 'Buy again'],
  notBefore: ['nicht vor dem {date} nötig', 'not needed before {date}'],
  someOld: ['einige Werte sind veraltet', 'some values are outdated'],
  oldSince: ['veraltet seit {date}', 'outdated since {date}'],
  eachTime: ['misst jedes Mal neu', 'measures anew each time'],
  unseen: ['{area}: {reason}', '{area}: {reason}'],
  keyword_metrics: ['Suchvolumen und Kennzahlen', 'Search volume and metrics'],
  keyword_positions: ['Positionen', 'Positions'],
  local_volume: ['Suchvolumen einer Stadt', 'Search volume of a town'],
  idea_metrics: ['Kennzahlen der Recherche', 'Figures of the research'],
  result_pages: ['Ergebnisseiten', 'Result pages'],
  result_history: ['Verlauf der Ergebnisseiten', 'Course of the result pages'],
  result_comparisons: ['Vergleiche mit den Treffern', 'Comparisons with the results'],
  search_trends: ['Suchtrends', 'Search trends'],
  bulk_figures: ['Massenprüfungen', 'Bulk checks'],
  business_profiles: ['Unternehmensprofile', 'Business profiles'],
  business_reviews: ['Rezensionen', 'Reviews'],
  domain_data: ['Domaindaten', 'Domain data'],
  link_data: ['Linkdaten', 'Link data'],
  crawl: ['Audit', 'Audit'],
  local_grid: ['Lokale Raster', 'Local grids'],
  ai_answers: ['Antworten von KI-Assistenten', 'Answers of AI assistants'],
  ai_check: ['KI-Prüfung', 'AI check'],
  paKeywords: ['Keywords', 'Keywords'],
  paLostKeywords: ['Verlorene Keywords', 'Lost keywords'],
  paPaid: ['Keywords mit Anzeigen', 'Keywords with ads'],
  paFigures: ['Kennzahlen', 'Figures'],
  paHistory: ['Verlauf', 'History'],
  paPages: ['Seiten', 'Pages'],
  paRivals: ['Wettbewerber', 'Competitors'],
  paGap: ['Keyword-Lücke', 'Keyword gap'],
  paLinkFigures: ['Kennzahlen der Links', 'Link figures'],
  paAnchors: ['Linktexte', 'Anchor texts'],
  paDomains: ['Verweisende Domains', 'Linking domains'],
  paLinkedPages: ['Verlinkte Seiten', 'Linked pages'],
  paLinkHistory: ['Verlauf der Links', 'Link history'],
  paLinkDays: ['Links je Tag', 'Links per day'],
  paLinkChanges: ['Neue und verlorene Links', 'New and lost links'],
  paLinkGap: ['Link-Lücke', 'Link gap'],
  paLinks: ['Links', 'Links'],
  paLostLinks: ['Verlorene Links', 'Lost links'],
  paBestLinks: ['Stärkster Link je Domain', 'Strongest link per domain'],
  paReferrerLinks: ['Links einer Domain', 'Links of one domain'],
} as const satisfies Words
type V = View<keyof typeof words>
type Entry = ProjectContext['goals'][number]
type Overview = { areas: AreaOverview[] }

const lines = (list: [string, Child][]) =>
  h(
    'dl',
    { class: 'facts' },
    list.map(([name, value]) => h('div', null, h('dt', null, name), h('dd', null, value))),
  )

function entries({ t, draw }: V, title: string, list: Entry[], open: Set<string>) {
  if (!list.length) return null
  const all = open.has(title)
  const shown = all ? list : list.slice(0, 3)
  return section(
    title,
    h(
      'ul',
      { class: 'entries' },
      shown.map(({ title, text, confirmed, shortened }) =>
        h(
          'li',
          null,
          h('strong', null, title),
          !confirmed && h('span', { class: 'faint' }, ' · ', t('unconfirmed')),
          text !== title && h('p', null, text, shortened ? ' …' : ''),
        ),
      ),
    ),
    shown.length < list.length &&
      button(
        t('further', { count: list.length - shown.length }),
        () => {
          open.add(title)
          draw()
        },
        { kind: 'link' },
      ),
  )
}
const partNames: Record<NonNullable<PurchasedData['part']>, keyof typeof words> = {
  keywords: 'paKeywords',
  paid_keywords: 'paPaid',
  lost_keywords: 'paLostKeywords',
  figures: 'paFigures',
  history: 'paHistory',
  pages: 'paPages',
  rivals: 'paRivals',
  keyword_gap: 'paGap',
  link_figures: 'paLinkFigures',
  anchors: 'paAnchors',
  linking_domains: 'paDomains',
  linked_pages: 'paLinkedPages',
  link_history: 'paLinkHistory',
  link_days: 'paLinkDays',
  link_changes: 'paLinkChanges',
  link_gap: 'paLinkGap',
  links: 'paLinks',
  lost_links: 'paLostLinks',
  best_links: 'paBestLinks',
  referrer_links: 'paReferrerLinks',
  target_keywords: 'paKeywords',
  target_pages: 'paPages',
  target_linking_domains: 'paDomains',
  target_links: 'paLinks',
}
// What was bought, how old it is and when buying it again makes sense.
function purchases(view: V, first: Answer<Purchases>): Paint {
  const { t, f } = view
  const list = listing(view, first)
  const until = ({ state, freshUntil }: PurchasedData): Child => {
    if (state === 'measured_again') return t('eachTime')
    const date = freshUntil ? f.day(freshUntil) : ''
    if (state === 'outdated') return toned('warn', date ? t('oldSince', { date }) : t('someOld'))
    return state === 'partly' ? toned('warn', t('someOld')) : date && t('notBefore', { date })
  }
  const about = ({ kind, domain, detail, market, language, device }: PurchasedData) =>
    [
      domain,
      kind === 'ai_answers' ? providerName(detail as VisibilityProvider) : detail,
      market && displayName(view.locale, 'region', market),
      language && displayName(view.locale, 'language', language),
      device === 'mobile' && t('phone'),
    ].filter(Boolean)
  return () =>
    card(
      view,
      {
        ...{ title: t('bought'), about: first.site?.domain, answer: list.answer },
        actions: [list.more()],
      },
      list.failure,
      list.rows.length
        ? table<PurchasedData>(
            [
              {
                key: 'what',
                title: t('what'),
                cell: (row) => [
                  h('b', null, t(row.kind), row.part && ` · ${t(partNames[row.part])}`),
                  h('span', { class: 'sub' }, about(row).join(' · ')),
                ],
              },
              {
                key: 'values',
                title: t('values'),
                number: true,
                from: 'medium',
                cell: ({ count, current, state }) =>
                  state === 'partly' ? t('valuesOf', { current, count }) : f.number(count),
              },
              {
                key: 'measured',
                title: t('measured'),
                from: 'wide',
                cell: ({ measuredAt }) => f.day(measuredAt),
              },
              { key: 'until', title: t('lasts'), cell: until },
            ],
            list.rows,
            { label: t('bought') },
          )
        : notice(t('boughtNone')),
      first.data.hidden.map(({ area, reason }) =>
        h(
          'p',
          { class: 'sub' },
          t('unseen', { area: t(areaNames[area]), reason: reasonText(view, reason) }),
        ),
      ),
    )
}
// The highest right an area has says enough: every other one is part of it or named before.
const order: AgentRight[] = ['read', 'write', 'delete', 'run', 'buy']
function rights({ t }: V, given: ProjectContext['rights']) {
  const areas = Object.entries(given) as [keyof typeof areaNames, AgentRight[]][]
  return lines(
    order.flatMap((right): [string, Child][] => {
      const names = areas.filter(([, list]) => list.includes(right)).map(([area]) => t(areaNames[area]))
      if (!names.length) return []
      const everywhere = names.length === areas.length && areas.length > 3
      return [[t(rightNames[right]), everywhere ? t('everywhere') : names.join(', ')]]
    }),
  )
}
function context(view: V, answer: Answer<ProjectContext>, go: Go): Paint {
  const { t, f } = view
  const { website, brand, data, goals, rules, decisions, facts, purchased } = answer.data
  const { rights: given } = answer.data
  const overview = () => go('sites_overview', { period: '1m', compare: 'previous' })
  const bought = purchased ? purchased.current + purchased.partly + purchased.outdated : 0
  const open = new Set<string>()
  const market = t('market', {
    market: displayName(view.locale, 'region', website.market),
    language: displayName(view.locale, 'language', website.language),
  })
  return () =>
    card(
      view,
      {
        title: website.name ?? website.domain,
        about: [website.name && website.domain, website.customer, market],
        answer,
        actions: [view.can('sites_overview') && button(t('showFigures'), overview, { kind: 'primary' })],
      },
      brand
        ? section(
            `${t('brand')} ${brand.name}`,
            lines([
              [t('offer'), brand.offer],
              [t('audience'), brand.audience],
              ...(brand.tone ? [[t('tone'), brand.tone] satisfies [string, Child]] : []),
            ]),
          )
        : !answer.missing?.some(({ fields }) => fields.includes('brand')) && notice(t('noBrand')),
      entries(view, t('goals'), goals, open),
      entries(view, t('rules'), rules, open),
      entries(view, t('decisions'), decisions, open),
      entries(view, t('facts'), facts, open),
      data.length > 0 &&
        section(
          t('stock'),
          data.map(({ kind, known, total, newest }) =>
            meter(
              t(kind === 'keyword_metrics' ? 'keywordMetrics' : 'keywordPositions'),
              t('ofTotal', { known, total }),
              total ? known / total : 0,
              newest ? t('newest', { date: f.day(newest) }) : null,
            ),
          ),
        ),
      purchased &&
        bought > 0 &&
        section(
          t('bought'),
          h(
            'p',
            null,
            t('boughtSum', { count: bought, current: purchased.current }),
            purchased.nextOutdatedAt && [
              ' ',
              t('boughtNext', { date: f.day(purchased.nextOutdatedAt) }),
            ],
          ),
          view.can('project_context') &&
            button(t('boughtShow'), () => go('project_context', { view: 'purchases' }), {
              kind: 'link',
              key: 'bought',
            }),
        ),
      section(t('rights'), rights(view, given)),
    )
}

function figure(view: V, { name, value, previous = null, unit }: AreaOverview['figures'][number]) {
  const { t } = view
  const entry = figureNames[name]
  return {
    label: entry ? t(entry.word) : plainName(name),
    value: known(view, value, () => figureText(view, { value, unit })),
    more: value !== null && previous !== null && change(view, value, previous, entry?.better),
  }
}
function overview(view: V, answer: Answer<Overview>, go: Go): Paint {
  const { t, f, open } = view
  const { data, site, period } = answer
  const away = (text: string, url: string | null, key: string) =>
    open && url
      ? button(
          text,
          () => {
            open(url)
          },
          { kind: 'link', key },
        )
      : text
  return () =>
    card(
      view,
      {
        title: t('overview'),
        about: [site?.domain, period && f.span(period)],
        answer,
      },
      periodChoice(view, go),
      h(
        'div',
        { class: 'areas' },
        data.areas.map(({ area, figures: list, missing, link, next }) =>
          h(
            'section',
            null,
            h(
              'div',
              null,
              h('h2', null, away(t(areaNames[area]), link, 'area-' + area)),
              next && h('p', { class: 'sub' }, away(t(next.step), next.link, 'next-' + area)),
            ),
            list.length
              ? figures(list.map((entry) => figure(view, entry)))
              : h('p', { class: 'sub' }, missing ? reasonText(view, missing) : t('noFigures')),
          ),
        ),
      ),
    )
}

// Who the project is for, what is agreed and how every area stands.
export default /* @__PURE__ */ display({
  shows: ['project_context', 'sites_overview'],
  calls: ['sites_overview', 'project_context'],
  words,
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      if ('areas' in answer.data) return overview(view, typed(answer), go)
      if ('website' in answer.data) return context(view, typed(answer), go)
      if ('hidden' in answer.data) return purchases(view, typed(answer))
      return () => plainCard(view, answer)
    }),
})

export const compact: Compact = (answer, { t, locale }) => {
  const data = typed<ProjectContext | Overview>(answer).data
  const title = t('project')
  if ('areas' in data)
    return {
      title,
      label: t('area'),
      metric: t('metrics'),
      rows: data.areas.map(({ area, figures }) => [
        nameWords[areaNames[area]][locale === 'de' ? 0 : 1],
        figures.length,
      ]),
    }
  return {
    title,
    label: t('area'),
    metric: t('count'),
    rows: (['goals', 'rules', 'decisions', 'facts'] as const)
      .filter((key) => data[key]?.length)
      .map((key) => [t(key), data[key].length]),
  }
}
