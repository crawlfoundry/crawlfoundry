import type { RankingRow } from '@crawlfoundry/contracts/rankings'
import { undecided } from './keyword-library-data.ts'
import { keywordChecks } from './market-export-data.ts'
import type {
  Chart,
  ExportArea,
  ExportColumn,
  Figure,
  PageRow,
  Source,
  Statement,
} from './export-data.ts'
import {
  cut,
  dayRange,
  groupBy,
  isoTime,
  listing,
  marketScope,
  numberColumn,
  pagePath,
  positionChart,
  share,
  source,
  sumOf,
  within,
} from './export-values.ts'
import type { Locale, Translate } from './messages.ts'

type State = 'up' | 'down' | 'doubt' | 'same' | 'first' | 'missing' | 'open'
// A first ranking is no gain: without an earlier measurement nothing changed.
function stateOf(row: RankingRow): State {
  if (row.measuredAt === null) return 'open'
  // The newest measurement is held back, so nobody knows the change yet.
  if (undecided(row.doubt)) return 'doubt'
  if (row.status === 'up' || (row.status === 'new' && row.baseline)) return 'up'
  if (row.status === 'down' || row.status === 'lost') return 'down'
  if (row.position === null) return 'missing'
  return row.status === 'unchanged' ? 'same' : 'first'
}
const before = (row: RankingRow) => row.baseline?.position ?? null
// The places a vanished website has at least fallen behind.
const checked = (row: RankingRow) => Math.max(row.depth ?? 100, before(row) ?? 0)
const vanished = (row: RankingRow) => row.position === null && before(row) !== null
// Lost places. A page that left the results lost at least those up to the checked depth.
const loss = (row: RankingRow) => {
  const earlier = before(row)
  return row.position === null && earlier !== null ? checked(row) + 1 - earlier : -(row.change ?? 0)
}
const volume = (rows: RankingRow[]) => sumOf(rows, (row) => row.volume)

export function rankingArea({
  t,
  locale,
  domain,
}: {
  t: Translate
  locale: Locale
  domain: string
}): ExportArea<RankingRow> {
  const n = (value: number) => value.toLocaleString(locale)
  const status = {
    up: t('exrUp'),
    down: t('exrDown'),
    unchanged: t('exrSame'),
    new: t('rkNewPlural'),
    lost: t('rkLostPlural'),
    first: t('exrFirst'),
    unknown: t('exrUnknown'),
  }
  const feature = {
    own: t('exrOwn'),
    other: t('exrOther'),
    present: t('exrPresent'),
    absent: t('exrAbsent'),
    unknown: null,
  }
  const column = (
    key: string,
    label: string,
    kind: ExportColumn<RankingRow>['kind'],
    width: number,
    value: ExportColumn<RankingRow>['value'],
    shown?: ExportColumn<RankingRow>['value'],
  ): ExportColumn<RankingRow> => ({ key, label, kind, width, value, ...(shown && { shown }) })
  const featureColumn = (key: string, label: string, name: keyof RankingRow['features']) =>
    column(
      key,
      label,
      'text',
      24,
      (row) => row.features[name],
      (row) => feature[row.features[name]],
    )
  // The first columns keep the names and the order of the former CSV file.
  const columns = [
    column('keyword', t('rkKeyword'), 'text', 34, (row) => row.phrase),
    column('market', t('klMarket'), 'text', 10, (row) => row.market),
    column('language', t('exkcLanguage'), 'text', 10, (row) => row.language),
    column(
      'device',
      t('rkDevice'),
      'text',
      12,
      (row) => row.device,
      (row) => t(row.device === 'mobile' ? 'rkMobile' : 'rkDesktop'),
    ),
    column('location', t('rkPlace'), 'text', 18, (row) => row.location),
    column('position', t('rkPositionShort'), 'number', 11, (row) => row.position),
    column('checked_to', t('exkcDepth'), 'number', 17, (row) => row.depth),
    column('previous_position', t('exrBefore'), 'number', 11, before),
    column('change', t('rkChange'), 'number', 12, (row) => row.change),
    column(
      'status',
      t('exrDevelopment'),
      'text',
      16,
      (row) => row.status,
      (row) => row.status && status[row.status],
    ),
    column(
      'url',
      t('exkcUrl'),
      'text',
      38,
      (row) => row.url,
      (row) => row.url ?? (row.position === null ? null : t('rkUrlCut')),
    ),
    column('target_page', t('klTargetPage'), 'text', 34, (row) => row.targetPage),
    column('volume', t('exkcVolume'), 'number', 24, (row) => row.volume),
    column('search_console_position', t('exrGscPosition'), 'number', 26, (row) =>
      row.searchConsole ? Math.round(row.searchConsole.position * 10) / 10 : null,
    ),
    featureColumn('ai_overview', t('rkFeatureAi'), 'ai'),
    featureColumn('featured_snippet', t('rkFeatureSnippet'), 'snippet'),
    featureColumn('local_pack', t('rkFeatureLocal'), 'local'),
    column('measured_at', t('exrMeasured'), 'date', 14, (row) => isoTime(row.measuredAt)),
    column('unconfirmed_loss_at', t('rkLossOpen'), 'date', 18, (row) =>
      row.doubt && row.doubt.state !== 'shallow' ? isoTime(row.doubt.observedAt) : null,
    ),
    column('previous_measured_at', t('exrBeforeAt'), 'date', 16, (row) =>
      isoTime(row.baseline?.measuredAt),
    ),
    column('topic', t('klTopic'), 'text', 20, (row) => row.topic),
    column('lists', t('rkTags'), 'text', 24, (row) => row.lists.join(' | ')),
    column('estimated_clicks', t('exrTraffic'), 'number', 26, (row) => row.traffic),
    column('cpc', t('rkCpc'), 'number', 10, (row) => (row.cpc ? row.cpc.minor / 100 : null)),
    column('currency', t('exkcCurrency'), 'text', 11, (row) => row.cpc?.currency ?? null),
    column(
      'search_console_clicks',
      t('exrGscClicks'),
      'number',
      24,
      (row) => row.searchConsole?.clicks ?? null,
    ),
    column(
      'search_console_impressions',
      t('exrGscImpressions'),
      'number',
      30,
      (row) => row.searchConsole?.impressions ?? null,
    ),
  ]

  const byState = (rows: RankingRow[], state: State) => rows.filter((row) => stateOf(row) === state)
  const since = (rows: RankingRow[]) =>
    dayRange(
      rows.map((row) => row.baseline?.measuredAt),
      locale,
    )

  function figures(rows: RankingRow[]): Figure[] {
    const measured = rows.filter((row) => row.measuredAt !== null)
    const total = { label: t('exkCount', { count: rows.length }), value: n(rows.length) }
    if (!measured.length) return [{ ...total, note: t('rkNeverMeasured') }]
    const ranked = measured.map((row) => row.position).filter((value) => value !== null)
    const date = since(measured)
    // Only a comparison of the same keywords says how a count developed.
    const comparable = measured.every((row) => row.baseline)
    const top = (last: number) => {
      const now = ranked.filter((value) => value <= last).length
      return {
        value: n(now),
        note: comparable
          ? t('exrEarlier', { count: n(measured.filter((row) => within(before(row), 1, last)).length) })
          : t('exkTopTenNote', { share: share(now, measured.length, locale) }),
      }
    }
    return [
      { label: t('exkTopTen'), ...top(10) },
      { label: t('exrTopThree'), ...top(3) },
      ...(ranked.length
        ? [
            {
              label: t('rkPosition'),
              value: (ranked.reduce((sum, value) => sum + value, 0) / ranked.length).toLocaleString(
                locale,
                { maximumFractionDigits: 1 },
              ),
              note: t('exrFoundNote', { count: n(ranked.length) }),
            },
          ]
        : []),
      ...(date
        ? [
            {
              label: t('exrMoved'),
              value: n(byState(rows, 'up').length) + ' / ' + n(byState(rows, 'down').length),
              note: t('exrAgainst', { date }),
            },
          ]
        : [{ ...total, note: t('exrFirst') }]),
    ]
  }

  // At most three sentences, each only when the measurements support it.
  function statements(rows: RankingRow[], up: RankingRow[], down: RankingRow[]): Statement[] {
    const result: Statement[] = []
    const move = (row: RankingRow) => ({
      phrase: cut(row.phrase),
      before: row.baseline?.position ?? 0,
      after: row.position ?? 0,
    })
    if (up[0])
      result.push({
        title: t('exrUpTitle', { count: up.length }),
        text: t(up[0].status === 'new' ? 'exrNewText' : 'exrUpText', move(up[0])),
      })
    if (down[0])
      result.push({
        title: t('exrDownTitle', { count: down.length }),
        text: vanished(down[0])
          ? t('exrLostText', {
              phrase: cut(down[0].phrase),
              before: before(down[0]) ?? 0,
              depth: checked(down[0]),
            })
          : t('exrDownText', move(down[0])),
      })
    const held = byState(rows, 'doubt')
    if (held.length)
      result.push({ title: t('exrDoubtTitle', { count: held.length }), text: t('exrDoubtText') })
    const near = rows.filter((row) => within(row.position, 11, 20))
    if (near.length)
      result.push({
        title: t('exrNear', { count: near.length }),
        text: volume(near) ? t('exrNearVolume', { volume: n(volume(near)) }) : t('exrNearText'),
      })
    const top = rows.filter((row) => within(row.position, 1, 3))
    if (top[0])
      result.push({
        title: t('exrTopTitle', { count: top.length }),
        text: t('exrTopText', { phrase: cut(top[0].phrase), position: top[0].position ?? 0 }),
      })
    const missing = byState(rows, 'missing')
    if (missing.length)
      result.push({
        title: t('exrMissingTitle', { count: missing.length }),
        text: t('exrMissingText'),
      })
    return result.slice(0, 3)
  }

  function charts(rows: RankingRow[], up: RankingRow[], down: RankingRow[]): Chart[] {
    const positions = positionChart(
      rows.filter((row) => row.measuredAt !== null),
      (row) => row.position,
      t,
    )
    const bars = (title: string, unit: string, list: { label: string; value: number }[]): Chart[] =>
      list.length ? [{ title, unit, kind: 'bars', items: list }] : []
    const topics = [...groupBy(rows, (row) => row.topic)]
      .map(([label, list]) => ({ label, value: volume(list) }))
      .filter((item) => item.value)
      .sort((a, b) => b.value - a.value)
    return [
      ...(positions ? [positions] : []),
      ...bars(
        t('exrWins'),
        t('exrPlaces'),
        up
          .filter((row) => row.status === 'up')
          .slice(0, 6)
          .map((row) => ({ label: row.phrase, value: row.change ?? 0 })),
      ),
      ...bars(
        t('exrLosses'),
        t('exrPlaces'),
        down
          .filter((row) => !vanished(row))
          .slice(0, 6)
          .map((row) => ({ label: row.phrase, value: loss(row) })),
      ),
      ...bars(t('exkByTopic'), t('exkSearches'), topics.length > 1 ? topics : []),
    ]
  }

  const page = (row: RankingRow): PageRow => ({
    id: row.id,
    cells: {
      phrase: row.phrase,
      position: row.position,
      before: before(row),
      change:
        stateOf(row) === 'doubt'
          ? null
          : row.status === 'new'
            ? t('exrNewWord')
            : stateOf(row) === 'down' && vanished(row)
              ? t('exrLostWord')
              : (row.change ?? null),
      volume: row.volume,
      page:
        row.url === null && row.position !== null
          ? t('rkUrlCut')
          : pagePath(row.url ?? row.baseline?.url ?? null, domain),
    },
  })
  const pageColumns = ([phrase, position, earlier, change, searches, url]: number[]) => [
    { key: 'phrase', label: t('rkKeyword'), kind: 'text' as const, width: phrase ?? 0 },
    { key: 'position', label: t('rkPositionShort'), kind: 'position' as const, width: position ?? 0 },
    numberColumn('before', t('exrBefore'), earlier ?? 0),
    { key: 'change', label: t('rkChange'), kind: 'change' as const, width: change ?? 0 },
    numberColumn('volume', t('exkVolume'), searches ?? 0, t('exkPerMonth')),
    { key: 'page', label: t('exkPage'), kind: 'path' as const, width: url ?? 0 },
  ]

  function measuredSources(rows: RankingRow[]): Source[] {
    const measured = dayRange(
      rows.map((row) => row.measuredAt),
      locale,
    )
    return [
      ...source(t('rkPositionShort'), t('exdRankCheck'), measured),
      ...source(t('exrEarlierPosition'), t('exdRankCheck'), since(rows)),
      // The ranking list carries no date for the volume, its source does.
      ...source(
        t('exkVolume'),
        t('keywordLibrary'),
        rows.some((row) => row.volume !== null) ? '–' : null,
      ),
    ]
  }

  return {
    title: t('rankings'),
    file: 'rankings',
    columns,
    checks: (rows) => keywordChecks(rows.map((row) => row.id)),
    sources: (rows) => [
      ...measuredSources(rows),
      ...source(
        t('exrGscValues'),
        'Google Search Console',
        dayRange(
          rows.flatMap((row) => [row.searchConsole?.from, row.searchConsole?.to]),
          locale,
        ),
      ),
    ],
    content(rows, limit) {
      const sorted = [...rows].sort(
        (a, b) => (a.position ?? 999) - (b.position ?? 999) || (b.volume ?? -1) - (a.volume ?? -1),
      )
      const up = byState(sorted, 'up').sort(
        (a, b) => Number(a.status === 'new') - Number(b.status === 'new') || loss(a) - loss(b),
      )
      const down = byState(sorted, 'down').sort((a, b) => loss(b) - loss(a))
      const near = sorted.filter((row) => within(row.position, 11, 20))
      const ranked = sorted.filter((row) => row.position !== null)
      const [lead, title] = down.length
        ? [down, t('exrLeadLosses')]
        : near.length
          ? [near, t('exrLeadNear')]
          : [ranked, t('exrLeadBest')]
      const date = since(sorted)
      return {
        title: t('rankings'),
        scope: marketScope(sorted, locale, t),
        figures: figures(sorted),
        statements: statements(sorted, up, down),
        charts: charts(sorted, up, down),
        lead: lead.length ? { title, rows: lead.slice(0, 12).map(page) } : null,
        ...listing({
          rows: sorted,
          limit,
          page,
          state: stateOf,
          states: [
            ['up', t('exrUp')],
            ['down', t('exrDown')],
            ['doubt', t('rkLossOpen')],
            ['same', t('exrSame')],
            ['first', t('exrNoCompare')],
            ['missing', t('exrMissing')],
            ['open', t('exrOpen')],
          ],
          note: (list) => n(list.length) + ' ' + t('exkCount', { count: list.length }),
          title: t('exrList'),
          columns: pageColumns([168, 62, 56, 68, 88, 156]),
          groupColumns: pageColumns([216, 66, 60, 78, 96, 166]),
          more: (part) => t('exrMore', part),
          locale,
          t,
        }),
        explain: [
          { title: t('rkPositionShort'), text: t('exkPositionText') },
          ...(date ? [{ title: t('rkChange'), text: t('exrChangeText', { date }) }] : []),
          { title: t('exkVolume'), text: t('exkVolumeText') },
        ],
        sources: measuredSources(sorted),
      }
    },
  }
}
