import { useEffect, useState, type ReactNode } from 'react'
import {
  ActionMenu,
  Button,
  CardEmpty,
  Check,
  DataTable,
  EmptyState,
  Field,
  GhostTable,
  Loading,
  Pager,
  Panel,
  Segments,
  SourcedValue,
  TableFilters,
  urlPath,
  UrlLink,
  type Column,
} from '@crawlfoundry/ui'
import {
  CandidateSort,
  Opportunity,
  type CandidateQuery,
  type QuoteDiscovery,
  type RunSummary,
  type Topic,
} from '@crawlfoundry/contracts/keyword-discovery'
import { TopicSort } from '@crawlfoundry/contracts/research'
import { errorLabel } from './api.ts'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { ActionBar } from './keyword-discovery-actions.tsx'
import type { Purchases } from './keyword-discovery-buy.tsx'
import {
  isCollecting,
  useCandidates,
  usePrice,
  useRefresh,
  useResearchOpen,
  type Discovery,
  type useTopics,
} from './keyword-discovery-data.ts'
import type { ResearchTown } from './keyword-discovery-local.tsx'
import { useIdeaSource } from './keyword-discovery-source.tsx'
import {
  choiceOf,
  Difficulty,
  filterText,
  noSelection,
  pagerText,
  rangeOf,
  rangeValue,
} from './keyword-discovery-table.tsx'
import {
  clearFilters,
  listOf,
  lookOf,
  noTopic,
  topicFilterKeys,
  topicScope,
  topicSortOf,
  topicsShown,
  type Look,
  type Row,
} from './keyword-discovery-view.ts'
import { wholeTopic, type TopicTask } from './keyword-topics-dialog.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { Detail } from './visibility-split.tsx'
import { filterPages } from './paged.tsx'
import './visibility-work.css'
import './keyword-topics.css'

// What a page of topics holds and how many of them one filter takes (CandidateQuery.topics).
const most = 20
const wordsShown = 10

const steps = {
  create_content: { name: 'kwtCreate', why: 'kwtCreateWhy' },
  optimize_page: { name: 'kwtImprove', why: 'kwtImproveWhy' },
  defend: { name: 'kwtDefend', why: 'kwtDefendWhy' },
  plan_content: { name: 'kwtPlan', why: 'kwtPlanWhy' },
  monitor: { name: 'kwtWatch', why: 'kwtWatchWhy' },
  load_metrics: { name: 'kwtLoad', why: 'kwtLoadWhy' },
} as const satisfies Record<Opportunity['next'], { name: Label; why: Label }>
const tones = { high: 'good', medium: 'warn', low: 'low', unmeasured: 'none' } as const

export function LookSwitch({
  look,
  run,
  topics,
}: {
  look: Look
  run: RunSummary
  topics: Topic[] | undefined
}) {
  const { t, locale, search, go, path } = usePage()
  const found = topics?.filter((topic) => topic.count > 0).length
  return (
    <Segments<Look>
      label={t('kwtLook')}
      value={look}
      change={(next) => {
        // The shortest address that still means the same. What was filtered on either side stays.
        const plain: Search = { ...search, tcLook: undefined, page: undefined }
        if (next === 'topics') plain.kwOrder = undefined
        go(path, lookOf(plain) === next ? plain : { ...plain, tcLook: next })
      }}
      options={[
        {
          value: 'topics',
          label: t('kwtTopics'),
          // Nothing is counted yet while the first topics still form.
          count: found || (found === 0 && !isCollecting(run)) ? found.toLocaleString(locale) : '–',
        },
        { value: 'keywords', label: t('kwtKeywords'), count: run.candidates.toLocaleString(locale) },
      ]}
    />
  )
}

// The topics of a run, each worth a page. One of them opens beside the list, which keeps its
// columns: the pane covers those behind the opportunity.
export function TopicsView({
  discovery,
  run,
  query,
  collecting,
  purchases,
  town,
  look,
  picked,
  pick,
  exporting,
  exportCsv,
  notify,
  changed,
  save,
  edit,
  openKeyword,
}: {
  discovery: Discovery
  run: RunSummary
  query: ReturnType<typeof useTopics>
  // Free sources still bring keywords, so topics still form.
  collecting: boolean
  purchases: Purchases
  town: ResearchTown
  // The switch between topics and keywords.
  look: ReactNode
  picked: ReadonlySet<string>
  pick: (ids: ReadonlySet<string>) => void
  exporting: boolean
  exportCsv: (query: CandidateQuery) => void
  notify: (text: string) => void
  // After keywords were hidden or a topic was dissolved.
  changed: () => void
  save: (tracked: boolean, count: number) => void
  edit: (task: TopicTask) => void
  openKeyword: (row: Row) => void
}) {
  const { t, locale, search, go, path, site } = usePage()
  const active = useResearchOpen()
  const refresh = useRefresh(discovery)
  // An own topic whose keywords are all hidden or gone has nothing to show.
  const topics = (query.data?.topics ?? []).filter((topic) => topic.count > 0)
  const shown = topicsShown(topics, search)
  const pages = Math.max(1, Math.ceil(shown.length / most))
  const page = Math.min(search.page ?? 1, pages)
  const rows = shown.slice((page - 1) * most, page * most)
  const opened = topics.find((topic) => topic.id === search.tcOpen)
  const chosen = topics.filter((topic) => picked.has(topic.id))
  const bare = topics.length > 0 && topics.every((topic) => topic.measured === 0)
  const n = (value: number) => value.toLocaleString(locale)
  const keywords = (patch: Partial<Search>) => go(path, { ...clearFilters(search), ...patch })
  const change = (patch: Partial<Search>) => go(path, { ...search, page: undefined, ...patch }, true)
  async function dissolve(topic: Topic) {
    try {
      for (const target of wholeTopic(topic.id))
        await discovery.api.edit(run.number, { ...target, topic: null })
      if (!active.current) return refresh()
      go(path, { ...search, tcOpen: undefined }, true)
      changed()
      notify(t('kwtDissolved'))
    } catch (error) {
      notify(t(errorLabel(error)))
    }
  }
  return (
    <>
      <Panel className={'kd-results kd-topics' + (opened ? ' open' : '')}>
        <TopicFilters
          topics={topics}
          total={shown.length}
          look={look}
          change={change}
          buy={
            bare && (
              <BuyMetrics {...{ discovery, run, purchases }} request={{ kind: 'metrics' }} primary />
            )
          }
          end={
            <>
              {site.canStart && (
                <Button
                  icon="plus"
                  className="icon-only"
                  aria-label={t('kwtOwn')}
                  title={t('kwtOwn')}
                  onClick={() => edit({ kind: 'find' })}
                />
              )}
              <Button
                icon={exporting ? 'loading' : 'download'}
                className="icon-only"
                aria-label={t(shown.length < topics.length ? 'kwtCsv' : 'kwtCsvAll')}
                title={t(shown.length < topics.length ? 'kwtCsv' : 'kwtCsvAll')}
                disabled={exporting || !shown.length || (shown.length < topics.length && pages > 1)}
                onClick={() =>
                  exportCsv(
                    shown.length < topics.length ? topicScope(shown.map((topic) => topic.id)) : {},
                  )
                }
              />
            </>
          }
        />
        {query.isError ? (
          <LoadProblem query={query} />
        ) : !query.data || (!topics.length && (collecting || query.isPlaceholderData)) ? (
          <Loading label={t(query.data ? 'kdCollecting' : 'loading')} />
        ) : !topics.length ? (
          <EmptyState
            state="empty"
            title={t('kwtEmpty')}
            note={t('kwtEmptyNote', { count: run.candidates })}
            action={
              <Button variant="primary" icon="rows" onClick={() => keywords({})}>
                {t('kwtEmptyShow')}
              </Button>
            }
            fine={site.canStart && t('kwtEmptyFine')}
            backdrop={
              <GhostTable
                label={t('kwtTopics')}
                columns={[
                  ...[t('kdTopic'), t('kdVolume'), t('kdChance')],
                  ...[t('kwtKeywords'), t('kdDifficulty')],
                ]}
                rows={7}
              />
            }
          />
        ) : (
          <div className="kd-topic-halves">
            <div className="kd-topic-list">
              {rows.length ? (
                <TopicTable
                  rows={rows}
                  opened={opened}
                  running={purchases.running}
                  picked={picked}
                  pick={pick}
                  open={(id) => go(path, { ...search, tcOpen: id })}
                  change={change}
                />
              ) : (
                <CardEmpty
                  text={t('kwtNoMatches')}
                  note={t('kdNoMatchesHint')}
                  action={
                    <Button
                      onClick={() =>
                        change(Object.fromEntries(topicFilterKeys.map((key) => [key, undefined])))
                      }
                    >
                      {t('kdReset')}
                    </Button>
                  }
                />
              )}
              {pages > 1 && (
                <Pager
                  page={page}
                  pageSize={most}
                  total={shown.length}
                  sizes={[most]}
                  change={(next) => change({ page: next.page > 1 ? next.page : undefined })}
                  text={pagerText(t, locale)}
                />
              )}
              {query.data.unassigned > 0 && (
                <p className="kd-topic-foot sub">
                  {t('kwtWithout', { count: query.data.unassigned })}
                  <Button variant="link" onClick={() => keywords({ kwTopic: noTopic })}>
                    {t('kwtShow')}
                  </Button>
                </p>
              )}
            </div>
            {opened && (
              <TopicPane
                key={opened.id}
                topic={opened}
                {...{ discovery, run, purchases, edit, openKeyword }}
                dissolve={() => {
                  dissolve(opened).catch(() => undefined)
                }}
                close={() => go(path, { ...search, tcOpen: undefined })}
                all={() => keywords({ kwTopic: opened.id })}
              />
            )}
          </div>
        )}
      </Panel>
      {chosen.length > 0 && (
        <ActionBar
          discovery={discovery}
          run={run}
          known={new Map()}
          total={chosen.reduce((sum, topic) => sum + topic.count, 0)}
          query={topicScope(chosen.map((topic) => topic.id))}
          selection={{ ...noSelection, all: true }}
          select={() => pick(new Set())}
          purchases={purchases}
          town={town}
          chosen={t('kwtSelected', {
            topics: chosen.length,
            keywords: n(chosen.reduce((sum, topic) => sum + topic.count, 0)),
          })}
          topic={() =>
            edit({
              kind: 'chosen',
              target: { filter: topicScope(chosen.map((topic) => topic.id)) },
              count: chosen.reduce((sum, topic) => sum + topic.count, 0),
            })
          }
          notify={notify}
          changed={changed}
          save={(tracked) =>
            save(
              tracked,
              chosen.reduce((sum, topic) => sum + topic.count, 0),
            )
          }
        />
      )}
    </>
  )
}

function TopicFilters({
  topics,
  total,
  look,
  buy,
  end,
  change,
}: {
  topics: Topic[]
  total: number
  look: ReactNode
  buy: ReactNode
  end: ReactNode
  change: (patch: Partial<Search>) => void
}) {
  const { t, locale, search } = usePage()
  const [text, write] = useState(search.tcText ?? '')
  useEffect(() => write(search.tcText ?? ''), [search.tcText])
  useEffect(() => {
    const wanted = text.trim() || undefined
    if (wanted === search.tcText) return
    const timer = setTimeout(() => change({ tcText: wanted }), 300)
    return () => clearTimeout(timer)
  })
  const chosen = listOf(search.tcStep, Opportunity.shape.next.options)
  const volume = rangeValue(search.tcVolume)
  const difficulty = rangeValue(search.tcDifficulty)
  return (
    <TableFilters
      pages={filterPages}
      compact
      inlineTags={1}
      lead={
        <>
          {look}
          <Field label={t('kwtFind')} maxLength={100} value={text} change={write} />
          {buy}
        </>
      }
      end={end}
      quick={[]}
      quickValue=""
      quickChange={() => undefined}
      fields={[
        {
          id: 'step',
          label: t('kwtStep'),
          kind: 'choice',
          chips: true,
          options: Opportunity.shape.next.options
            .map((next) => ({
              value: next,
              label: t(steps[next].name),
              count: topics.filter((topic) => topic.opportunity.next === next).length,
            }))
            .filter(({ value, count }) => count > 0 || chosen.includes(value)),
        },
        { id: 'volume', label: t('kdVolume'), kind: 'range', min: 0, max: 10_000_000_000 },
        { id: 'difficulty', label: t('kdDifficulty'), kind: 'range', min: 0, max: 100 },
      ]}
      values={{
        ...(chosen.length && { step: { kind: 'choice', values: chosen } }),
        ...(volume && { volume }),
        ...(difficulty && { difficulty }),
      }}
      change={(next) =>
        change({
          tcStep: choiceOf(next.step),
          tcVolume: rangeOf(next.volume),
          tcDifficulty: rangeOf(next.difficulty),
        })
      }
      total={total}
      text={filterText(t, (value) => value.toLocaleString(locale))}
    />
  )
}

function TopicTable({
  rows,
  opened,
  running,
  picked,
  pick,
  open,
  change,
}: {
  rows: Topic[]
  opened: Topic | undefined
  running: boolean
  picked: ReadonlySet<string>
  pick: (ids: ReadonlySet<string>) => void
  open: (id: string | undefined) => void
  change: (patch: Partial<Search>) => void
}) {
  const { t, locale, search } = usePage()
  const sort = topicSortOf(search)
  const column = sort.replace('-', '')
  const full = picked.size >= most
  const toggle = (some: Topic[], on: boolean) => {
    const next = new Set(picked)
    for (const { id } of some)
      if (!on) next.delete(id)
      else if (next.size < most) next.add(id)
    pick(next)
  }
  const n = (value: number) => value.toLocaleString(locale)
  const missing = (title: Label) => (
    <SourcedValue
      quiet
      tip={{ title: t(title), rows: [], note: t(running ? 'kwtRunning' : 'kwtMissing') }}
    >
      –
    </SourcedValue>
  )
  const sorted = (title: string) => ({
    title,
    sort: () => 0,
    sortLabel: t('kdSortBy', { column: title }),
  })
  const columns: Column<Topic>[] = [
    {
      id: 'select',
      title: t('kwtSelectPage'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('kwtSelectPage')}
          checked={rows.every((topic) => picked.has(topic.id))}
          change={(on) => toggle(rows, on)}
        />
      ),
      display: (topic) => (
        <span title={full && !picked.has(topic.id) ? t('kwtMost', { count: most }) : undefined}>
          <Check
            hiddenLabel
            label={t('kwtSelectRow', { topic: topic.name })}
            checked={picked.has(topic.id)}
            disabled={full && !picked.has(topic.id)}
            change={(on) => toggle([topic], on)}
          />
        </span>
      ),
    },
    {
      id: 'name',
      ...sorted(t('kdTopic')),
      mobile: true,
      display: (topic) => (
        <Button
          variant="link"
          className="kd-topic-name"
          aria-expanded={topic.id === opened?.id}
          onClick={() => open(topic.id)}
        >
          <bdi>{topic.name}</bdi>
          <span className="sub kd-topic-more">
            {topic.own
              ? t('kwtByYou')
              : topic.examples.filter((phrase) => phrase !== topic.name).join(', ')}
          </span>
          <span className="sub kd-topic-size">{t('kwtCount', { count: topic.count })}</span>
        </Button>
      ),
    },
    {
      id: 'volume',
      ...sorted(t('kdVolume')),
      mobile: true,
      numeric: true,
      display: (topic) =>
        topic.volume === null ? (
          missing('kwtSumTitle')
        ) : (
          <SourcedValue
            tip={{
              title: t('kwtSumTitle'),
              rows: [{ name: t('kwtSumAll'), value: n(topic.volume) }],
              note:
                topic.measured < topic.count
                  ? t('kwtSumNote', { measured: n(topic.measured), count: n(topic.count) })
                  : undefined,
            }}
          >
            {n(topic.volume)}
          </SourcedValue>
        ),
    },
    {
      id: 'opportunity',
      ...sorted(t('kdChance')),
      mobile: true,
      display: ({ opportunity }) =>
        opportunity.score === null ? (
          missing('kwtNoScore')
        ) : (
          <span className="kd-chance">
            <Score opportunity={opportunity} />
            <span className="sub">{t(steps[opportunity.next].name)}</span>
          </span>
        ),
    },
    {
      id: 'count',
      ...sorted(t('kwtKeywords')),
      numeric: true,
      display: (topic) => (
        <span
          title={
            topic.measured < topic.count ? t('kwtMeasured', { count: n(topic.measured) }) : undefined
          }
        >
          {n(topic.count)}
        </span>
      ),
    },
    {
      id: 'difficulty',
      ...sorted(t('kdDifficulty')),
      display: (topic) =>
        topic.difficulty === null ? missing('kwtEaseTitle') : <Difficulty value={topic.difficulty} />,
    },
  ]
  return (
    <DataTable
      caption={t('kwtTopics')}
      rows={rows}
      // The pane covers the last two. Those before keep their width and their place.
      columns={opened ? columns.slice(0, -2) : columns}
      identify={(topic) => topic.id}
      marked={(topic) => topic.id === opened?.id}
      pick={(topic) => open(topic.id === opened?.id ? undefined : topic.id)}
      empty={null}
      serverSort={{
        column,
        descending: sort.startsWith('-'),
        change: (id, descending) => {
          // A new column starts with its natural direction: A–Z, easy ones and big volume first.
          const desc = id === column ? descending : id !== 'name' && id !== 'difficulty'
          change({ tcSort: TopicSort.safeParse((desc ? '-' : '') + id).data })
        },
      }}
    />
  )
}

function Score({ opportunity: { score, status, next, parts } }: { opportunity: Opportunity }) {
  const { t } = usePage()
  return (
    <SourcedValue
      tip={{
        title: score === null ? t('kwtNoScore') : t('kwtScore', { score }),
        rows:
          score === null
            ? []
            : [
                { name: t('kwtPartVolume'), value: String(parts.volume ?? '–') },
                { name: t('kwtPartEase'), value: String(parts.ease ?? '–') },
                { name: t('kwtPartRoom'), value: String(parts.position) },
              ],
        note: t(steps[next].name) + ': ' + t(steps[next].why),
      }}
    >
      <b className={'kd-score ' + tones[status]}>{score ?? '–'}</b>
    </SourcedValue>
  )
}

// The missing metrics with their highest price. A click buys as the card above does: small amounts
// at once where the person chose that, otherwise after the itemized confirmation.
function BuyMetrics({
  discovery,
  run,
  purchases,
  request,
  primary = false,
}: {
  discovery: Discovery
  run: RunSummary
  purchases: Purchases
  request: QuoteDiscovery
  primary?: boolean
}) {
  const { t, locale, site } = usePage()
  const price = usePrice(discovery, run, site.canStart ? request : undefined).data
  if (!price?.purchased || price.blocked === 'pending') return null
  return (
    <Button
      review={price.maximumCents}
      variant={primary ? 'primary' : 'plain'}
      className="kv-buy"
      disabled={purchases.busy || purchases.running || purchases.failedPrice(price)}
      onClick={() => purchases.start(request, price)}
    >
      {t('kwtLoad')}
      <span className="kv-price">{t('kdUpTo', { price: euro(price.maximumCents, locale) })}</span>
    </Button>
  )
}

function TopicPane({
  discovery,
  run,
  topic,
  purchases,
  close,
  all,
  edit,
  dissolve,
  openKeyword,
}: {
  discovery: Discovery
  run: RunSummary
  topic: Topic
  purchases: Purchases
  close: () => void
  all: () => void
  edit: (task: TopicTask) => void
  dissolve: () => void
  openKeyword: (row: Row) => void
}) {
  const { t, site, openSite } = usePage()
  const { score, next } = topic.opportunity
  const [order, sort] = useState<{ sort: CandidateSort; desc: boolean }>({ sort: 'volume', desc: true })
  const list = useCandidates(discovery, run, {
    ...{ topics: [topic.id], pageSize: wordsShown },
    ...order,
  })
  const plans = site.canStart && site.modules?.includes('content')
  return (
    <Detail
      title={<bdi>{topic.name}</bdi>}
      sub={[
        t('kwtCount', { count: topic.count }),
        topic.own && t('kwtByYou'),
        topic.measured > 0 &&
          topic.measured < topic.count &&
          t('kwtMeasured', { count: topic.measured }),
      ]
        .filter(Boolean)
        .join(', ')}
      tools={
        site.canStart && (
          <ActionMenu
            label={t('kwtMenu')}
            hint={t('kwtMenu')}
            items={[
              {
                ...{ id: 'rename', label: t('kwtRename'), icon: 'edit' as const },
                act: () => edit({ kind: 'rename', topic }),
              },
              ...(topic.own
                ? [
                    {
                      ...{ id: 'dissolve', label: t('kwtDissolve'), icon: 'trash' as const },
                      act: dissolve,
                    },
                  ]
                : []),
            ]}
          />
        )
      }
      close={close}
    >
      <div className="kd-topic-next">
        <Score opportunity={topic.opportunity} />
        <div>
          <strong>{t(steps[next].name)}</strong>
          <BestPage discovery={discovery} run={run} topic={topic} why={t(steps[next].why)} />
        </div>
        {score === null ? (
          <BuyMetrics
            {...{ discovery, run, purchases }}
            request={{ kind: 'metrics', filter: { topics: [topic.id] } }}
          />
        ) : (
          plans && (
            <Button
              icon="pages"
              onClick={() =>
                openSite(site, '/content', {
                  coView: 'planning',
                  term: topic.examples[0] ?? topic.name,
                })
              }
            >
              {t('kwtPlan')}
            </Button>
          )
        )}
      </div>
      <div className="kd-topic-words">
        {list.isError ? (
          <LoadProblem query={list} />
        ) : !list.data ? (
          <Loading label={t('loading')} />
        ) : (
          <TopicWords
            name={topic.name}
            rows={list.data.rows}
            order={order}
            sort={sort}
            open={openKeyword}
          />
        )}
      </div>
      <div className="kd-topic-foot">
        <Button icon="rows" onClick={all}>
          {t('kwtAll', { count: topic.count })}
        </Button>
      </div>
    </Detail>
  )
}

// The server names no page per topic. The keyword with the best place knows it.
function BestPage({
  discovery,
  run,
  topic,
  why,
}: {
  discovery: Discovery
  run: RunSummary
  topic: Topic
  why: string
}) {
  const { t } = usePage()
  const best = useCandidates(discovery, run, {
    ...{ topics: [topic.id], sort: 'position', desc: false, pageSize: 1 },
  }).data?.rows[0]
  if (!best?.position) return <p className="sub">{why}</p>
  const { position, url } = best.position
  const place = t('kwtBestAt', { position: Math.round(position) })
  const parts = {
    page: url && <UrlLink url={url} />,
    place: (
      <SourcedValue
        mark
        tip={{
          title: t('kwtBestTitle'),
          rows: [{ name: t('kwtBestFrom', { keyword: best.phrase }), value: place }],
          note: (url ? urlPath(url) + '. ' : '') + t('kwtBestNote'),
        }}
      >
        {place}
      </SourcedValue>
    ),
  }
  const text = t(url ? 'kwtBest' : 'kwtBestPlace', { page: '[page]', place: '[place]' })
  return (
    <p className="sub">
      {topic.opportunity.score === null && <span>{why} </span>}
      {text.split(/\[(page|place)\]/).map((part, i) => (
        <span key={i}>{i % 2 ? parts[part === 'page' ? 'page' : 'place'] : part}</span>
      ))}
    </p>
  )
}

function TopicWords({
  name,
  rows,
  order,
  sort,
  open,
}: {
  name: string
  rows: Row[]
  order: { sort: CandidateSort; desc: boolean }
  sort: (next: { sort: CandidateSort; desc: boolean }) => void
  open: (row: Row) => void
}) {
  const { t, locale } = usePage()
  const source = useIdeaSource()
  const sorted = (title: string) => ({
    title,
    sort: () => 0,
    sortLabel: t('kdSortBy', { column: title }),
  })
  const none = (note: Label) => (
    <span className="sub" title={t(note)}>
      –
    </span>
  )
  const columns: Column<Row>[] = [
    {
      id: 'phrase',
      ...sorted(t('kdKeyword')),
      mobile: true,
      display: (row) => (
        <Button variant="link" className="kd-phrase" title={row.phrase} onClick={() => open(row)}>
          <bdi>{row.phrase}</bdi>
        </Button>
      ),
    },
    {
      id: 'volume',
      ...sorted(t('kdVolume')),
      mobile: true,
      numeric: true,
      display: ({ metrics }) =>
        metrics?.volume == null
          ? none(metrics ? 'kdNoVolume' : 'kdNotLoaded')
          : source.figure(metrics, 'volume', metrics.volume.toLocaleString(locale)),
    },
    {
      id: 'difficulty',
      ...sorted(t('kdDifficulty')),
      display: ({ metrics }) =>
        metrics?.difficulty == null
          ? none('kdNotLoaded')
          : source.figure(metrics, 'difficulty', <Difficulty value={metrics.difficulty} />),
    },
    {
      id: 'position',
      ...sorted(t('kwtPosition')),
      mobile: true,
      numeric: true,
      display: ({ position }) => {
        if (!position) return none('kwtNoPosition')
        const at = Math.round(position.position)
        return (
          <span
            className={'kd-place ' + (at <= 3 ? 'top' : at <= 10 ? 'ten' : at <= 20 ? 'near' : 'far')}
            title={
              t(position.source === 'ranking' ? 'kdPositionRanking' : 'kdPositionConsole') +
              (position.url ? ', ' + urlPath(position.url) : '')
            }
          >
            {at}
          </span>
        )
      },
    },
  ]
  return (
    <DataTable
      caption={name}
      rows={rows}
      columns={columns}
      identify={(row) => row.key}
      empty={null}
      serverSort={{
        column: order.sort,
        descending: order.desc,
        change: (id, descending) => {
          const next = CandidateSort.safeParse(id).data
          if (next) sort({ sort: next, desc: next === order.sort ? descending : next === 'volume' })
        },
      }}
    />
  )
}
