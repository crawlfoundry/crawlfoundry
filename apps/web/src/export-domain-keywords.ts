import type { Market } from '@crawlfoundry/contracts/keywords'
import { targetText, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import { intentKey } from './keyword-library-data.ts'
import type { Ranked } from '@crawlfoundry/contracts/domain-view'
import type {
  Chart,
  ExportArea,
  ExportColumn,
  Figure,
  PageColumn,
  PageRow,
  Statement,
} from './export-data.ts'
import {
  bandItems,
  cut,
  dayRange,
  groupBy,
  listing,
  marketScope,
  numberColumn,
  pagePath,
  positionChart,
  share,
  source,
  sumOf,
  targetFile,
  within,
} from './export-values.ts'
import type { Locale, Translate } from './messages.ts'

// Keywords of the domain overview: the ones a website ranks for, the ones only
// competitors rank for, or the ones it advertises on.
export type DomainKeywordRow = Ranked & { gain?: number; gap?: number | null; rival?: string }
export type DomainKeywordKind = 'ranked' | 'gap' | 'paid'
// The saved documents the rows come from, with the day of each.
export type KeywordDocument = { id: string; date: string }

const difficultyBands: Parameters<typeof bandItems>[0] = [
  ['0–14', 0, 14, 1],
  ['15–29', 15, 29, 2],
  ['30–49', 30, 49, 3],
  ['50–69', 50, 69, 4],
  ['70–100', 70, 100, 5],
]
const volume = (rows: DomainKeywordRow[]) => sumOf(rows, (row) => row.volume)
const visits = (rows: DomainKeywordRow[]) => Math.round(sumOf(rows, (row) => row.traffic))
const stateOf = (row: DomainKeywordRow) =>
  row.change ? (row.change.state === 'new' ? 'up' : row.change.state) : 'first'

export function domainKeywordArea({
  t,
  locale,
  kind,
  domain,
  own,
  market,
  part,
  saved,
  known,
  supplied,
  documents,
  target,
}: {
  t: Translate
  locale: Locale
  kind: DomainKeywordKind
  domain: string
  // The website of the workspace. A competitor's losses are nobody's task.
  own: boolean
  market: Market
  // Name of the shown part, such as "Position 4–10".
  part?: string | undefined
  // The saved rows of this part, and how many there are.
  saved: DomainKeywordRow[]
  known?: number | undefined
  // The documents behind these rows, each checked by the server.
  supplied?: { market: Market['market']; observedAt: number } | undefined
  documents: (rows: DomainKeywordRow[]) => KeywordDocument[]
  // One folder or page of the domain, and how much of the saved list it holds.
  target?: { value: MarketTarget; saved: string; fetched: boolean } | undefined
}): ExportArea<DomainKeywordRow> {
  const n = (value: number) => value.toLocaleString(locale)
  const status = { new: t('rkNewPlural'), up: t('exrUp'), down: t('exrDown'), same: t('exrSame') }
  const column = (
    key: string,
    label: string,
    type: ExportColumn<DomainKeywordRow>['kind'],
    width: number,
    value: ExportColumn<DomainKeywordRow>['value'],
    shown?: ExportColumn<DomainKeywordRow>['value'],
  ): ExportColumn<DomainKeywordRow> => ({
    key,
    label,
    kind: type,
    width,
    value,
    ...(shown && { shown }),
  })
  // A path we do not store leaves the host, never the start page.
  const address = (row: DomainKeywordRow) => row.url ?? row.host + ' (' + t('rkUrlCut') + ')'
  const ranked = kind === 'ranked'
  const inPart = new Set(saved)
  const columns = [
    column('keyword', t('exkKeyword'), 'text', 34, (row) => row.phrase),
    ...(kind === 'gap'
      ? [column('competitor', t('kwRival'), 'text', 26, (row) => row.rival ?? null)]
      : []),
    column(
      'position',
      t(kind === 'gap' ? 'kwTheirPosition' : 'kwPosition'),
      'number',
      15,
      (row) => row.position,
    ),
    ...(ranked
      ? [
          column('change', t('exkcChange'), 'number', 14, (row) => row.change?.by ?? null),
          column(
            'status',
            t('exrDevelopment'),
            'text',
            16,
            (row) => row.change?.state ?? null,
            (row) => row.change && status[row.change.state],
          ),
        ]
      : []),
    column('url', t('exkcUrl'), 'text', 38, address),
    column('volume', t('exkcVolume'), 'number', 24, (row) => row.volume),
    ...(kind === 'paid'
      ? []
      : [column('estimated_clicks', t('exrTraffic'), 'number', 26, (row) => row.traffic)]),
    ...(ranked
      ? [
          column('possible_clicks', t('exoPossible'), 'number', 30, (row) => row.gain ?? null),
          column('link_gap', t('dvLinkGap'), 'number', 14, (row) => row.gap ?? null),
        ]
      : []),
    column('difficulty', t('kwDifficulty'), 'number', 15, (row) => row.difficulty),
    column(
      'intent',
      t('kwIntent'),
      'text',
      15,
      (row) => row.intent,
      (row) => row.intent && t(intentKey[row.intent]),
    ),
    column('cpc', t('kwCpc'), 'number', 17, (row) =>
      row.cpcMinor === null ? null : row.cpcMinor / 100,
    ),
    column('currency', t('exkcCurrency'), 'text', 11, (row) => row.currency),
    column('market', t('klMarket'), 'text', 10, () => market.market),
    column('language', t('exkcLanguage'), 'text', 10, () => market.language),
    column(
      'device',
      t('kwDevice'),
      'text',
      12,
      () => market.device,
      () => t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
    ),
    column('location', t('exkcLocation'), 'text', 18, () => market.location),
  ]

  function figures(rows: DomainKeywordRow[]): Figure[] {
    const top = rows.filter((row) => within(row.position, 1, 10)).length
    const rated = rows.map((row) => row.difficulty).filter((value) => value !== null)
    const moved = rows.filter((row) => row.change)
    const count = (state: string) => moved.filter((row) => stateOf(row) === state).length
    const rivals = groupBy(rows, (row) => row.rival).size
    return [
      {
        label: t('exkCount', { count: rows.length }),
        value: n(rows.length),
        note:
          kind === 'gap'
            ? t('exbFrom', { count: rivals })
            : rows.length === saved.length && known && known > saved.length
              ? t('exbExcerpt', { count: n(known) })
              : domain,
      },
      ...(ranked && rows.length
        ? [
            {
              label: t('exkTopTen'),
              value: n(top),
              note: t('exkTopTenNote', { share: share(top, rows.length, locale) }),
            },
          ]
        : []),
      ...(ranked && visits(rows)
        ? [{ label: t('exrTraffic'), value: n(visits(rows)), note: t('exkSearchesNote') }]
        : volume(rows)
          ? [{ label: t('exkSearches'), value: n(volume(rows)), note: t('exkSearchesNote') }]
          : []),
      ...(ranked && moved.length
        ? [
            {
              label: t('exrMoved'),
              value: n(count('up')) + ' / ' + n(count('down')),
              note: t('exoSince'),
            },
          ]
        : rated.length
          ? [
              {
                label: t('exkAverage'),
                value: n(Math.round(rated.reduce((sum, value) => sum + value, 0) / rated.length)),
                note: t('exkAverageNote'),
              },
            ]
          : []),
    ]
  }

  // At most three sentences, each only when the saved values support it.
  function statements(rows: DomainKeywordRow[]): Statement[] {
    const result: Statement[] = []
    const searches = [...rows].sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1))
    if (ranked) {
      const near = rows.filter((row) => within(row.position, 4, 10))
      const second = rows.filter((row) => within(row.position, 11, 20))
      const top = rows.filter((row) => within(row.position, 1, 3))
      if (near.length)
        result.push({
          title: t('exkNear', { count: near.length }),
          text: volume(near) ? t('exkNearVolume', { volume: n(volume(near)) }) : t('exkNearText'),
        })
      if (second.length)
        result.push({
          title: t('exrNear', { count: second.length }),
          text: volume(second) ? t('exrNearVolume', { volume: n(volume(second)) }) : t('exrNearText'),
        })
      if (top[0])
        result.push({
          title: t('exrTopTitle', { count: top.length }),
          text: t('exrTopText', { phrase: cut(top[0].phrase), position: top[0].position }),
        })
    } else if (kind === 'gap')
      result.push({
        title: t('exoGapTitle', { count: rows.length }),
        text: volume(rows) ? t('exoGapVolume', { volume: n(volume(rows)) }) : t('exoGapText'),
      })
    const easy = rows.filter((row) => within(row.difficulty, 0, 29))
    if (easy.length) result.push({ title: t('exkEasy', { count: easy.length }), text: t('exkEasyText') })
    const most = searches[0]
    if (most?.volume)
      result.push({
        title: t('exkTopPhrase', { phrase: cut(most.phrase) }),
        text: t('exkTopPhraseText', { volume: n(most.volume) }),
      })
    return result.slice(0, 3)
  }

  function charts(rows: DomainKeywordRow[]): Chart[] {
    const positions = ranked && positionChart(rows, (row) => row.position, t)
    const bars = (
      title: string,
      unit: string,
      groups: Map<string, DomainKeywordRow[]>,
      by: typeof visits,
    ) => {
      const items = [...groups]
        .map(([label, list]) => ({ label, value: by(list) }))
        .filter((item) => item.value)
        .sort((a, b) => b.value - a.value)
        .slice(0, 6)
      return items.length > 1 ? [{ title, unit, kind: 'bars' as const, items }] : []
    }
    return [
      ...(positions ? [positions] : []),
      ...(ranked
        ? bars(
            t('exoByPage'),
            t('exrTraffic'),
            groupBy(rows, (row) => row.url && place(row)),
            visits,
          )
        : []),
      ...(kind === 'gap'
        ? bars(
            t('exoByRival'),
            t('exkCountUnit'),
            groupBy(rows, (row) => row.rival),
            (list) => list.length,
          )
        : []),
      ...(!ranked && rows.some((row) => row.difficulty !== null)
        ? [
            {
              title: t('kwDifficulty'),
              unit: t('exkCountUnit'),
              kind: 'steps' as const,
              items: bandItems(difficultyBands, rows, (row) => row.difficulty),
            },
          ]
        : []),
    ]
  }

  const place = (row: DomainKeywordRow) => {
    if (row.url === null) return address(row)
    const path = pagePath(row.url, domain)
    return path === '/' ? t('exbHome') : path
  }
  const page = (row: DomainKeywordRow): PageRow => ({
    id: (row.rival ?? '') + ' ' + row.phrase,
    cells: {
      phrase: row.phrase,
      rival: row.rival ?? null,
      position: row.position,
      change: row.change?.state === 'new' ? t('exrNewWord') : (row.change?.by ?? null),
      volume: row.volume,
      difficulty: row.difficulty,
      page: place(row),
    },
  })
  const pageColumns = ([
    phrase,
    position,
    middle,
    searches,
    difficulty,
    last,
  ]: number[]): PageColumn[] => [
    { key: 'phrase', label: t('exkKeyword'), kind: 'text', width: phrase ?? 0 },
    {
      key: 'position',
      label: t(kind === 'gap' ? 'kwTheirPosition' : 'kwPosition'),
      kind: 'position',
      width: position ?? 0,
    },
    ...(ranked
      ? [{ key: 'change', label: t('rkChange'), kind: 'change' as const, width: middle ?? 0 }]
      : []),
    numberColumn('volume', t('exkVolume'), searches ?? 0, t('exkPerMonth')),
    numberColumn('difficulty', t('kwDifficulty'), difficulty ?? 0, t('exkScale')),
    kind === 'gap'
      ? { key: 'rival', label: t('kwRival'), kind: 'text', width: last ?? 0 }
      : { key: 'page', label: t('exkPage'), kind: 'path', width: last ?? 0 },
  ]
  const values = t(
    kind === 'gap' ? 'exoGapValues' : kind === 'paid' ? 'exoPaidValues' : 'exoRankedValues',
  )
  const title = t(kind === 'gap' ? 'dvKeywordGap' : kind === 'paid' ? 'exoPaid' : 'rankings')
  const sources = (rows: DomainKeywordRow[]) =>
    source(
      values,
      t('exdMarketData'),
      dayRange(
        supplied
          ? [new Date(supplied.observedAt).toISOString().slice(0, 10)]
          : documents(rows).map((item) => item.date),
        locale,
      ),
    )

  return {
    title,
    file:
      (kind === 'gap' ? 'keyword-gap' : kind === 'paid' ? 'paid-keywords' : 'rankings') +
      targetFile(target?.value),
    domain,
    columns,
    // A list fetched for the target is a document of its own kind.
    checks: (rows) => {
      if (supplied) return [{ kind: 'suppliedKeywords', domain, ...supplied }]
      const ids = documents(rows).map((item) => item.id)
      return [
        target?.fetched
          ? { kind: 'targetList', group: 'keywords', documents: ids }
          : { kind: 'domainKeywords', documents: ids },
      ]
    },
    sources,
    content(rows, limit) {
      const sorted = [...rows].sort((a, b) =>
        ranked
          ? a.position - b.position || (b.volume ?? -1) - (a.volume ?? -1)
          : (b.volume ?? -1) - (a.volume ?? -1),
      )
      const down = sorted
        .filter((row) => row.change?.state === 'down')
        .sort((a, b) => (a.change?.by ?? 0) - (b.change?.by ?? 0))
      const second = sorted.filter((row) => within(row.position, 11, 20))
      const [lead, leadTitle] = !ranked
        ? [sorted.filter((row) => row.volume), t('exkMost')]
        : own && down.length
          ? [down, t('exrLeadLosses')]
          : own && second.length
            ? [second, t('exrLeadNear')]
            : [sorted, t('exrLeadBest')]
      const rivals = [...groupBy(sorted, (row) => row.rival)].sort((a, b) => b[1].length - a[1].length)
      return {
        title,
        // Ticked rows may come from other parts as well.
        scope: [
          target && targetText(domain, target.value),
          target?.saved,
          rows.every((row) => inPart.has(row)) && part,
          marketScope([market], locale, t),
        ]
          .filter(Boolean)
          .join(', '),
        figures: figures(sorted),
        statements: statements(sorted),
        charts: charts(sorted),
        lead: lead.length ? { title: leadTitle, rows: lead.slice(0, 12).map(page) } : null,
        ...listing({
          rows: sorted,
          limit,
          page,
          state: ranked ? stateOf : (row) => row.rival ?? '',
          states: ranked
            ? [
                ['up', t('exrUp')],
                ['down', t('exrDown')],
                ['same', t('exrSame')],
                ['first', t('exrNoCompare')],
              ]
            : kind === 'gap'
              ? rivals.map(([name]) => [name, name])
              : [['', title]],
          note: (list) => n(list.length) + ' ' + t('exkCount', { count: list.length }),
          title: t(ranked ? 'exrList' : 'exkList'),
          columns: pageColumns(ranked ? [180, 62, 68, 88, 78, 122] : [200, 78, 0, 92, 82, 146]),
          groupColumns: pageColumns(ranked ? [208, 66, 78, 96, 84, 150] : [230, 82, 0, 100, 90, 180]),
          more: (shown) => t(ranked ? 'exrMore' : 'exkMore', shown),
          locale,
          t,
        }),
        explain: [
          { title: t('kwPosition'), text: t(kind === 'gap' ? 'exoTheirText' : 'exkPositionText') },
          { title: t('exkVolume'), text: t('exkVolumeText') },
          { title: t('kwDifficulty'), text: t('exkDifficultyText') },
        ],
        sources: sources(sorted),
      }
    },
  }
}
