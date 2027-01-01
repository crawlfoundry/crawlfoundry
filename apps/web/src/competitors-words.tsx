import { useEffect, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  DataTable,
  EmptyState,
  GhostTable,
  Icon,
  Loading,
  Pager,
  Segments,
  Select,
  TableFilters,
  type Column,
  type FilterField,
  type FilterValue,
  type FilterValues,
} from '@crawlfoundry/ui'
import { Intent } from '@crawlfoundry/contracts/keywords'
import './visibility-work.css'
import { formatDay } from './analytics-labels.ts'
import { usePage, type Search } from './context.ts'
import { Mark } from './competitors-chart.tsx'
import { useWordActions, WordsBar, WordsFile } from './competitors-words-actions.tsx'
import {
  bestOf,
  filtered,
  intentsIn,
  rivalsIn,
  useWordLists,
  useWords,
  wordFilters,
  wordKinds,
  wordSizes,
  type Word,
  type WordKind,
  type WordLists,
  type Words,
  type WordSource,
} from './competitors-words-data.ts'
import { FetchMissing, ListsWindow, useGapReason } from './competitors-words-lists.tsx'
import {
  Hard,
  kindTexts,
  PlaceChip,
  Searches,
  Visits,
  Wants,
  WordPane,
} from './competitors-words-pane.tsx'
import type { Shared } from './competitors-parts.tsx'
import { LoadProblem } from './evidence.tsx'
import { filterText, intentLabels } from './keyword-discovery-table.tsx'
import { rangeAddress, readRange } from './keyword-discovery-view.ts'
import { pagerText } from './overview-pager.ts'
import { joinMany, manyValue, readMany } from './rankings-data.ts'
import { KeywordSearch } from './rankings-table.tsx'
import { filterPages } from './paged.tsx'

// The keywords of the analysis: one table for every relation to the competitors, the details of
// a keyword beside it. Nothing around the rows moves when a kind, a filter or a row is chosen:
// the details cover the right half of the table, whose columns keep their width.

const none = Object.fromEntries(
  Object.values(wordFilters).flatMap((keys) => keys.map((key) => [key, undefined])),
) as Search

const range = (value: string | undefined): FilterValue | undefined => {
  const found = readRange(value)
  return found && { kind: 'range', from: found.min ?? null, to: found.max ?? null }
}
const chosen = (value: FilterValue | undefined) => (value?.kind === 'choice' ? value.values : [])
const written = (value: FilterValue | undefined) =>
  value?.kind === 'range' ? rangeAddress(value.from, value.to) : undefined

function useFilters(shared: Shared, words: Words) {
  const { t, locale, search, go, path } = usePage()
  const { source, kind, found } = words
  const { sides, data } = shared
  const n = (value: number) => value.toLocaleString(locale)
  const listed = source === 'lists'
  const compared = listed && kind !== 'onlyUs'
  const intents = intentsIn(search)
  // Counted under the chosen filters, so other intents would read 0 beside a chosen one.
  const counts = !words.old && !intents.length ? found?.intentCounts : undefined
  const groups = (list: { topic: string | null }[], rest: string) =>
    list.map(({ topic }) => ({ value: manyValue(topic), label: topic ?? rest }))
  const named = (list: { topic: string | null }[]) => list.some(({ topic }) => topic !== null)
  const fields: FilterField[] = [
    {
      ...{ id: 'volume', label: t('cgVolume'), kind: 'range', min: 0, max: 99_999_999_999 },
      presets: [100, 1000].map((from) => ({ label: n(from) + '+', from, to: null })),
    },
    ...(listed
      ? [
          {
            ...{ id: 'difficulty', label: t('caDifficulty'), kind: 'range' as const },
            ...{ min: 0, max: 100 },
            presets: [
              { label: t('cgEasyShort'), from: 0, to: 29 },
              { label: t('cgMiddleShort'), from: 30, to: 59 },
            ],
          },
        ]
      : []),
    {
      ...{ id: 'intent', label: t('cgIntent'), kind: 'choice', chips: true, multiple: listed },
      options: Intent.options.map((value) => ({
        value,
        label: t(intentLabels[value]),
        ...(counts && { count: counts[value] ?? 0 }),
      })),
    },
    ...(compared
      ? [
          {
            ...{ id: 'rivals', label: t('cgRival'), kind: 'choice' as const },
            options: sides.slice(1).map(({ host }) => ({ value: host, label: host })),
          },
        ]
      : []),
    ...(compared && sides.length > 2
      ? [
          {
            ...{ id: 'least', label: t('cgLeast'), kind: 'choice' as const },
            ...{ chips: true, multiple: false },
            options: sides
              .slice(2)
              .map((_, i) => ({ value: String(i + 2), label: t('cgLeastOf', { count: i + 2 }) })),
          },
        ]
      : []),
    ...(listed
      ? [
          {
            ...{ id: 'hidden', label: t('cgHiddenFilter'), kind: 'choice' as const, chips: true },
            options: [{ value: '1', label: t('cgHiddenOnly') }],
          },
        ]
      : []),
    ...(!listed && named(data.topics)
      ? [
          {
            ...{ id: 'topic', label: t('caTopic'), kind: 'choice' as const },
            options: groups(data.topics, t('caNoTopic')),
          },
        ]
      : []),
    ...(!listed && named(data.lists)
      ? [
          {
            ...{ id: 'list', label: t('caGroupList'), kind: 'choice' as const },
            options: groups(
              data.lists.filter(({ topic }) => topic !== null),
              '',
            ),
          },
        ]
      : []),
  ]
  const known: Record<string, FilterValue | undefined> = {
    volume: range(search.kwVolume),
    difficulty: range(search.kwDifficulty),
    intent: { kind: 'choice', values: listed ? intents : intents.slice(0, 1) },
    rivals: { kind: 'choice', values: rivalsIn(search, sides) },
    least: { kind: 'choice', values: search.cpMin ? [String(search.cpMin)] : [] },
    hidden: { kind: 'choice', values: search.cpHidden ? ['1'] : [] },
    topic: { kind: 'choice', values: readMany(search.rkTopic).map(manyValue) },
    list: {
      kind: 'choice',
      values: readMany(search.rkTag)
        .filter((list) => list !== null)
        .map(manyValue),
    },
  }
  const values: FilterValues = {}
  for (const { id } of fields) {
    const value = known[id]
    if (value && (value.kind !== 'choice' || value.values.length)) values[id] = value
  }
  const change = (next: FilterValues) =>
    go(path, {
      ...search,
      ...none,
      kwText: search.kwText,
      kwVolume: written(next.volume),
      kwDifficulty: written(next.difficulty),
      kwIntent: chosen(next.intent).join(',') || undefined,
      cpRivals: chosen(next.rivals).join(',') || undefined,
      cpMin: Number(chosen(next.least)[0]) || undefined,
      cpHidden: chosen(next.hidden).length ? '1' : undefined,
      rkTopic: joinMany(chosen(next.topic)),
      rkTag: joinMany(chosen(next.list)),
      cpOpen: undefined,
      page: undefined,
    })
  return { fields, values, change }
}

function Tools({
  shared,
  words,
  reason,
  file,
}: {
  shared: Shared
  words: Words
  reason: string | undefined
  file: () => void
}) {
  const { t, locale, search, go, path } = usePage()
  const { source, kind, total } = words
  const filters = useFilters(shared, words)
  const n = (value: number) => value.toLocaleString(locale)
  const count = (each: WordKind) => {
    const known = words.count(each)
    // Nothing found in incomplete lists is not a zero.
    if (!known) return words.counting(each) ? '…' : '–'
    return known.total || known.whole ? n(known.total) : '–'
  }
  const why = (each: WordKind) => {
    const { why } = kindTexts[each]
    const known = words.count(each)
    return [
      t(each === 'onlyUs' && source === 'tracked' ? 'cgOnlyUsTracked' : why),
      known && !known.whole && (each === kind && reason ? reason : t('cgListsMissing')),
      !known && !words.counting(each) && t('cgNoFigure'),
    ]
      .filter(Boolean)
      .join(' ')
  }
  const choose = (next: WordKind) =>
    go(
      path,
      {
        ...search,
        cpRel: next === 'gap' ? undefined : next,
        cpOpen: undefined,
        cpSort: undefined,
        direction: undefined,
        page: undefined,
      },
      true,
    )
  // Each comparison has filters of its own. One that does not apply would stay out of sight.
  const turn = (next: WordSource) =>
    go(
      path,
      {
        ...search,
        ...none,
        kwText: search.kwText,
        kwVolume: search.kwVolume,
        cpFrom: next,
        cpOpen: undefined,
        cpSort: undefined,
        direction: undefined,
        page: undefined,
      },
      true,
    )
  const locked = words.old || !total
  return (
    <div className="kv-tools cg-tools">
      <Select<WordSource>
        label={t('cgSource')}
        value={source}
        change={turn}
        options={[
          { value: 'lists', label: t('cgAll') },
          { value: 'tracked', label: t('cgTracked') },
        ]}
      />
      <span className="cg-wide">
        <Segments<WordKind>
          label={t('caRelation')}
          value={kind}
          change={choose}
          options={wordKinds.map((each) => ({
            value: each,
            label: t(kindTexts[each].name),
            count: count(each),
            title: why(each),
          }))}
        />
      </span>
      <span className="cg-phone">
        <Select<WordKind>
          label={t('caRelation')}
          value={kind}
          change={choose}
          options={wordKinds.map((each) => ({
            value: each,
            label: `${t(kindTexts[each].name)} (${count(each)})`,
          }))}
        />
      </span>
      <KeywordSearch />
      <TableFilters
        pages={filterPages}
        compact
        tags={false}
        quick={[]}
        quickValue=""
        quickChange={() => undefined}
        {...filters}
        text={filterText(t, n)}
        end={
          <Button
            icon="download"
            className="icon-only"
            aria-label={t('cgExport')}
            title={locked && reason ? t('cgNoExport', { reason }) : t('cgExport')}
            disabled={locked}
            onClick={file}
          />
        }
      />
    </div>
  )
}

type SortId = NonNullable<Search['cpSort']>
const isSort = (id: string): id is SortId =>
  ['phrase', 'volume', 'traffic', 'difficulty', 'rivals', 'position', 'distance'].includes(id)

function useColumns(
  words: Words,
  shared: Shared,
  picked: ReadonlySet<string>,
  pick: ((rows: Word[], on: boolean) => void) | undefined,
  open: (id: string) => void,
  opened: string | undefined,
): Column<Word>[] {
  const { t } = usePage()
  const { shown, source, rows = [] } = words
  const listed = source === 'lists'
  const alone = shown === 'onlyUs'
  // The server sorts. The kind of value only decides the first direction.
  const by = () => 0
  const rising = () => ''
  const all = rows.length > 0 && rows.every((row) => picked.has(row.phrase))
  return [
    ...(pick
      ? [
          {
            ...{ id: 'select', title: t('cgPick'), mobile: true },
            header: (
              <Check
                hiddenLabel
                label={t('cgPickAll')}
                checked={all}
                mixed={rows.some((row) => picked.has(row.phrase))}
                change={(on) => pick(rows, on)}
              />
            ),
            display: (row: Word) => (
              <Check
                hiddenLabel
                label={t('cgPickOne', { keyword: row.phrase })}
                checked={picked.has(row.phrase)}
                change={(on) => pick([row], on)}
              />
            ),
          },
        ]
      : []),
    {
      ...{ id: 'phrase', title: t('caKeyword'), mobile: true, sort: rising },
      display: (row) => (
        <Button
          variant="link"
          className="ln-open"
          data-row={row.id}
          title={row.phrase}
          aria-expanded={row.id === opened}
          onClick={() => open(row.id)}
        >
          <bdi>{row.phrase}</bdi>
        </Button>
      ),
    },
    {
      ...{ id: 'volume', title: t('cgVolume'), mobile: true, numeric: true, sort: by },
      display: (row) => <Searches word={row} />,
    },
    // In the gap you never have a place. The column would be empty everywhere.
    ...(shown === 'gap'
      ? []
      : [
          {
            ...{ id: alone ? 'position' : 'own', title: t('cgYou'), mobile: true, numeric: true },
            ...(alone && { sort: rising }),
            display: (row: Word) => <PlaceChip place={row.own} />,
          },
        ]),
    ...(alone
      ? []
      : [
          {
            ...{ id: listed ? 'position' : 'best', title: t('cgBest'), mobile: true, numeric: true },
            ...(listed && { sort: rising }),
            display: (row: Word) => <PlaceChip place={bestOf(row)} />,
          },
        ]),
    ...(listed
      ? [
          {
            ...{ id: 'difficulty', title: t('caDifficulty'), sort: by },
            display: (row: Word) => <Hard value={row.difficulty} />,
          },
          {
            ...{ id: 'intent', title: t('cgIntent') },
            display: (row: Word) => <Wants intent={row.intent} />,
          },
        ]
      : alone
        ? []
        : [
            {
              ...{ id: 'distance', title: t('cgDistance'), numeric: true, sort: by },
              display: (row: Word) => <Distance word={row} />,
            },
          ]),
    ...(alone
      ? []
      : [
          {
            ...{ id: 'rivals', title: t('cgRivals') },
            ...(listed && { sort: by }),
            display: (row: Word) => <Marks word={row} most={shared.sides.length > 7 ? 5 : 6} />,
          },
        ]),
    ...(listed && !alone
      ? [
          {
            ...{ id: 'traffic', title: t('cgVisits'), numeric: true, sort: by },
            display: (row: Word) => <Visits value={row.traffic} />,
          },
        ]
      : []),
  ]
}

// Every competitor with its mark, faint without a place. Many of them end in a number.
function Marks({ word, most }: { word: Word; most: number }) {
  const { t } = usePage()
  const ranked = word.rivals.filter((place) => place.position !== null)
  const list = word.rivals.length > most ? ranked.slice(0, most) : word.rivals
  const rest = ranked.length - list.filter((place) => place.position !== null).length
  return (
    <span
      className="cg-marks"
      title={
        ranked
          .map(({ side, position }) => t('cgPlaceOf', { domain: side.host, position: position! }))
          .join(', ') || t('cgNobody')
      }
    >
      {list.map(({ side, position }) => (
        <span key={side.host} className={position === null ? 'off' : undefined}>
          <Mark side={side} size={12} />
        </span>
      ))}
      {rest > 0 && <small>+{rest}</small>}
    </span>
  )
}
function Distance({ word }: { word: Word }) {
  const { t } = usePage()
  const best = bestOf(word)?.position
  const own = word.own.position
  if (best == null || own === null) return <span title={t('cgNoDistance')}>–</span>
  const places = own - best
  return (
    <span
      className={places > 0 ? 'ca-down' : places < 0 ? 'ca-up' : undefined}
      title={t(places > 0 ? 'cgBehind' : places < 0 ? 'cgAhead' : 'cgLevel', {
        count: Math.abs(places),
      })}
    >
      {places > 0 ? '−' + places : places < 0 ? '+' + -places : '0'}
    </span>
  )
}

export function WordsView({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const words = useWords(shared)
  const lists = useWordLists(shared, words)
  const reason = useGapReason(shared, words)
  const [window, show] = useState<'lists' | 'file'>()
  const { kind, source, shown, rows, total, page, size } = words
  // A selection belongs to what the filters show and stays while pages turn.
  const scope = JSON.stringify([
    shared.r.scope,
    shared.market,
    source,
    kind,
    ...wordFilters[source].map((key) => search[key]),
  ])
  const [selection, select] = useState<{ scope: string; phrases: string[] }>()
  const picked = selection?.scope === scope ? selection.phrases : []
  const clear = () => select(undefined)
  const actions = useWordActions(shared, words, clear)
  const pick = (list: Word[], on: boolean) => {
    if (words.old) return
    const phrases = list.map((row) => row.phrase)
    const others = picked.filter((phrase) => !phrases.includes(phrase))
    select({ scope, phrases: on ? [...others, ...phrases] : others })
  }
  // Hiding the last rows can remove the current page.
  useEffect(() => {
    if (words.old || !rows || rows.length || page === 1) return
    const last = Math.max(1, Math.ceil(total / size))
    if (page > last)
      go(path, { ...search, cpOpen: undefined, page: last === 1 ? undefined : last }, true)
  }, [words.old, rows, page, total, size, go, path, search])
  const open = words.old ? undefined : rows?.find((row) => row.id === search.cpOpen)
  // Opening is a step of its own, so "back" closes it. Another row takes its place.
  const turn = (id: string | undefined) =>
    go(path, { ...search, cpOpen: id }, open !== undefined || id === undefined)
  const change = (id: string) => {
    if (!words.old) turn(id === open?.id ? undefined : id)
  }
  const listed = source === 'lists'
  const columns = useColumns(
    words,
    shared,
    new Set(picked),
    listed && actions.allowed ? pick : undefined,
    change,
    open?.id,
  )
  // The order of the server without a choice.
  const alone = shown === 'onlyUs'
  const standard = listed ? (alone ? 'volume' : 'rivals') : alone ? 'position' : 'distance'
  const empty = !rows?.length
  const front = useFront({ shared, words, lists, reason, fetch: () => show('lists') })
  return (
    <section className={'panel kv-split cg' + (open ? ' open' : '')} aria-label={t('caKeywords')}>
      <Tools {...{ shared, words, reason }} file={() => show('file')} />
      <div className="cg-room" aria-busy={words.old || undefined}>
        {front ?? (
          <>
            <div className={'cg-list' + (words.old ? ' old' : '')}>
              <DataTable
                caption={t('caKeywords')}
                rows={rows ?? []}
                columns={columns}
                identify={(row) => row.id}
                marked={(row) => row.id === open?.id}
                pick={(row) => change(row.id)}
                serverSort={{
                  column: search.cpSort ?? standard,
                  descending: search.cpSort
                    ? search.direction === 'desc'
                    : standard !== 'position' && !(standard === 'distance' && shown === 'stronger'),
                  change: (column, descending) =>
                    isSort(column) &&
                    go(
                      path,
                      {
                        ...search,
                        cpSort: column,
                        direction: descending ? 'desc' : 'asc',
                        cpOpen: undefined,
                        page: undefined,
                      },
                      true,
                    ),
                }}
                empty={null}
              />
            </div>
            {open && (
              <div className="cg-side">
                <WordPane
                  key={open.id}
                  {...{ word: open, words, actions }}
                  close={() => turn(undefined)}
                />
              </div>
            )}
          </>
        )}
      </div>
      <footer className="cg-foot">
        <Standing {...{ shared, words, lists, reason }} open={() => show('lists')} quiet={!!front} />
        <div className="cg-pages">
          {!empty && !front && (
            <Pager
              page={page}
              pageSize={size}
              total={total}
              sizes={[...wordSizes]}
              change={(next) =>
                go(
                  path,
                  {
                    ...search,
                    cpOpen: undefined,
                    page: next.page > 1 ? next.page : undefined,
                    rkSize: next.pageSize === 10 ? undefined : (next.pageSize as 25 | 50),
                  },
                  true,
                )
              }
              text={pagerText(t, locale)}
            />
          )}
        </div>
      </footer>
      <WordsBar picked={words.old ? [] : picked} actions={actions} close={clear} />
      {actions.notes}
      {window === 'lists' && (
        <ListsWindow {...{ shared, lists }} close={() => show(undefined)} ordered={lists.refresh} />
      )}
      {window === 'file' && (
        <WordsFile asked={words.asked} count={total} reason={reason} close={() => show(undefined)} />
      )}
    </section>
  )
}

// What stands in place of the rows: loading, a failure, nothing bought yet, incomplete lists or
// no match. Undefined while there are rows.
function useFront({
  shared,
  words,
  lists,
  reason,
  fetch,
}: {
  shared: Shared
  words: Words
  lists: WordLists
  reason: string | undefined
  fetch: () => void
}): ReactNode {
  const { t, site, search, go, path, openSite } = usePage()
  const { source, shown, rows, query, found } = words
  const columns = [
    t('caKeyword'),
    t('cgVolume'),
    t('cgBest'),
    t('caDifficulty'),
    t('cgIntent'),
    t('cgRivals'),
  ]
  const back = <GhostTable label={t('caKeywords')} columns={columns} rows={9} />
  const inside = (content: ReactNode) => <div className="cg-front">{content}</div>
  if (source === 'tracked' && !shared.measured)
    return inside(
      <EmptyState
        state="empty"
        title={t('cgTrackedTitle')}
        note={t('cgTrackedNote')}
        action={
          <Button variant="primary" onClick={() => openSite(site, '/rankings')}>
            {t('caOpenRankings')}
          </Button>
        }
        backdrop={back}
      />,
    )
  if (query.isError) return inside(<LoadProblem query={query} />)
  if (!rows) return inside(<Loading label={t('loading')} />)
  if (rows.length) return undefined
  const action = <FetchMissing {...{ shared, words, lists }} open={fetch} first />
  if (
    found?.unavailable &&
    (shown === 'onlyUs' || !found.compared.length || !filtered(search, source))
  ) {
    const running = shared.busy || lists.running.length > 0
    // Nothing is saved for the gap yet, or a kind needs lists that are missing or cut short.
    const fresh = shown === 'gap' && !found.compared.length
    return inside(
      <EmptyState
        state={running ? 'running' : fresh ? 'empty' : 'parts'}
        title={t(
          running
            ? 'cgRunningTitle'
            : fresh
              ? 'cgEmptyTitle'
              : shown === 'onlyUs'
                ? 'cgWhole'
                : 'cgNeeds',
        )}
        note={
          running
            ? t('cgRunning')
            : fresh
              ? t('cgEmptyNote', { count: words.compared.length - 1 })
              : [reason, shown === 'onlyUs' && t('cgWholeWhy')].filter(Boolean).join(' ')
        }
        action={running ? undefined : action}
        backdrop={back}
      />,
    )
  }
  return inside(
    <div className="cg-none">
      <Icon name="search" />
      <div>
        <strong>{t(filtered(search, source) ? 'cgNoMatch' : 'cgNoRows')}</strong>
        <p>{t(filtered(search, source) ? 'cgNoMatchNote' : 'cgNoRowsNote')}</p>
      </div>
      {filtered(search, source) && (
        <Button onClick={() => go(path, { ...search, ...none, page: undefined }, true)}>
          {t('cgClearFilter')}
        </Button>
      )}
    </div>,
  )
}

// One line at the foot that is always there: from when the lists are, what is on its way or what
// is missing with the way to get it.
function Standing({
  shared,
  words,
  lists,
  reason,
  open,
  quiet,
}: {
  shared: Shared
  words: Words
  lists: WordLists
  reason: string | undefined
  open: () => void
  quiet: boolean
}) {
  const { t, locale } = usePage()
  const { found, source, query } = words
  const days = [...new Set(found?.compared.map(({ day }) => day))].sort()
  const running =
    source === 'lists' && (lists.running.length > 0 || (words.shown === 'gap' && shared.busy))
  const day = (value: string) => formatDay(value, locale, false)
  const stand =
    source === 'tracked'
      ? shared.measured
        ? t('cgTrackedStand')
        : ''
      : days.length > 1
        ? t('cgStandSpan', { from: day(days[0]!), to: day(days.at(-1)!) })
        : days[0]
          ? t('cgStand', { date: day(days[0]) })
          : ''
  return (
    <p className="cg-stand" role="status">
      {query.isError ? null : running && !quiet ? (
        <>
          <Icon name="loading" />
          <span>{t('cgRunning')}</span>
        </>
      ) : reason && !quiet ? (
        <>
          <Icon name="info" />
          <span title={reason}>{reason}</span>
          <FetchMissing {...{ shared, words, lists, open }} />
        </>
      ) : (
        <>
          <span>{stand}</span>
          {source === 'lists' && words.shown === 'gap' && !quiet && (
            <FetchMissing {...{ shared, words, lists, open }} />
          )}
        </>
      )}
    </p>
  )
}
