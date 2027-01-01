import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ActionMenu,
  Button,
  Icon,
  Loading,
  Notice,
  PageHeader,
  Panel,
  Select,
  State,
  Check,
  CardEmpty,
  SuggestField,
  type MenuAction,
} from '@crawlfoundry/ui'
import type { CandidateQuery, FanoutModels, RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
import { orderTopics } from '@crawlfoundry/contracts/research'
import { errorLabel, missingSource, RequestError } from './api.ts'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { useCrumb } from './page-path.ts'
import { LoadProblem } from './evidence.tsx'
import {
  isCollecting,
  useCandidates,
  useDiscovery,
  useModels,
  usePrice,
  useCompetitorPrice,
  useRefresh,
  useRun,
  useRuns,
  useTopics,
  withoutModels,
  type Discovery,
} from './keyword-discovery-data.ts'
import {
  defaultModels,
  relatedRequest,
  questionsRequest,
  ToastLine,
  usePurchases,
  type Purchases,
} from './keyword-discovery-buy.tsx'
import { KeywordDetail } from './keyword-discovery-detail.tsx'
import { SaveDialog, type SaveRequest } from './keyword-discovery-save.tsx'
import { DeleteRun, keptRuns, StartPage } from './keyword-discovery-start.tsx'
import {
  CandidateTable,
  chosenCount,
  FilterBar,
  noSelection,
  TablePager,
  type Selection,
} from './keyword-discovery-table.tsx'
import {
  candidateQuery,
  clearFilters,
  filtered,
  filterOf,
  lookOf,
  onlyQuick,
  quickOf,
  topicFilterKeys,
  topicScope,
  type Row,
} from './keyword-discovery-view.ts'
import { euro } from './order-money.tsx'
import { ActionBar, withExceptions } from './keyword-discovery-actions.tsx'
import { useSeedSearch } from './keyword-discovery-search.ts'
import { useResearchTown } from './keyword-discovery-local.tsx'
import { KeywordDatabaseLink } from './keyword-database-link.tsx'
import { LookSwitch, TopicsView } from './keyword-topics.tsx'
import { TopicDialog, type TopicTask } from './keyword-topics-dialog.tsx'
import { useResearchTabs } from './research-tabs.ts'
import { RunTitle } from './run-title.tsx'
import { SearchTrends } from './search-trends.tsx'

// Keyword research: free sources right after a search, paid expansions one by one,
// every run addressed by its number (…/keywords/r/<n>).
export function KeywordDiscovery() {
  const { search, site } = usePage()
  return search.kwView === 'trends' ? (
    <SearchTrends />
  ) : (
    <Research key={JSON.stringify([site.accessRevision, search.kwRun])} />
  )
}

// A run is a page below the start page, which holds the list of the earlier ones.
function usePlace(number: number | undefined, run: RunSummary | undefined) {
  const { t, site } = usePage()
  const crumb = useCrumb()
  const area = t('keywordResearch')
  if (number === undefined) return { title: area }
  return {
    title: run ? <RunTitle run={run} /> : t('kdRunOf', { number }),
    trail: [crumb(area, '/keywords', { site: site.workspaceId })],
  }
}

function Research() {
  const page = usePage()
  const { t, search, go, path, href, site } = page
  const discovery = useDiscovery()
  const tabs = useResearchTabs('ideas')
  const number = search.kwRun
  const runs = useRuns(discovery)
  const run = useRun(discovery, number)
  const current = run.data
  const place = usePlace(number, current)
  const look = lookOf(search)
  // The keywords wait behind the topics, so changing the view shows them at once.
  const base = candidateQuery(look === 'topics' ? { ...search, page: undefined } : search)
  const candidates = useCandidates(discovery, current, base)
  const topics = useTopics(discovery, current)
  const allTopics = topics.data?.topics ?? []
  const topicList = orderTopics(allTopics).slice(0, 60)
  const topicNames = new Map(allTopics.map((topic) => [topic.id, topic.name]))
  const purchases = usePurchases(discovery, current)
  const refresh = useRefresh(discovery)
  const [selection, select] = useState<Selection>(noSelection)
  const [detail, setDetail] = useState<{
    key: string
    row?: Row | undefined
    index?: number | undefined
  }>()
  // Chosen topics stand for all their keywords.
  const [picked, pick] = useState<ReadonlySet<string>>(new Set())
  const [task, setTask] = useState<TopicTask>()
  const [saving, setSaving] = useState<SaveRequest>()
  const [notice, setNotice] = useState<string>()
  const [exporting, setExporting] = useState(false)
  const scopeKey = JSON.stringify([
    ...[number, look, topicFilterKeys.map((key) => search[key])],
    { ...base, page: undefined },
  ])
  useEffect(() => {
    select(noSelection)
    pick(new Set())
    setSaving(undefined)
    setTask(undefined)
  }, [scopeKey])
  const collecting = isCollecting(current)
  const models = useModels(discovery, site.canStart && !!current)
  const rows = candidates.data?.rows ?? []
  const last =
    candidates.data && !candidates.isPlaceholderData && !rows.length
      ? Math.ceil(candidates.data.total / candidates.data.pageSize)
      : undefined
  useEffect(() => {
    if (look === 'keywords' && last && last < (search.page ?? 1))
      go(path, { ...search, page: last === 1 ? undefined : last }, true)
  }, [go, last, look, path, search])
  // Rows seen on any page of this run, so a selection across pages can be copied.
  const known = useRef(new Map<string, Row>())
  for (const row of rows) known.current.set(row.key, row)
  const missing = run.error instanceof RequestError && run.error.code === 'not_found'
  const forbidden = runs.error instanceof RequestError && runs.error.code === 'forbidden'
  const town = useResearchTown(discovery, current, candidates.data, base, (text) => {
    select(noSelection)
    setNotice(text)
  })
  const progress = collecting || purchases.running
  async function exportCsv(base: CandidateQuery) {
    if (!current) return
    setExporting(true)
    try {
      const { text, omitted } = await discovery.api.exportCsv(current.number, { ...base, page: 1 })
      setNotice(omitted ? t('kdExportOmitted', { count: omitted }) : undefined)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
      link.download = 'keywords-' + current.number + '.csv'
      link.click()
      URL.revokeObjectURL(link.href)
    } catch (error) {
      setNotice(t(errorLabel(error)))
    } finally {
      setExporting(false)
    }
  }
  function quickSave(key: string) {
    if (!current) return
    discovery.api
      .save(current.number, { keys: [key], list: null, tracked: false })
      .then((result) => {
        refresh()
        setNotice(
          result.reason === 'language_unsupported'
            ? t('kdSaveLanguage')
            : t('kdSavedResult', { added: result.added, existing: result.existing }),
        )
      })
      .catch((error: unknown) => setNotice(t(errorLabel(error))))
  }
  const lookSwitch = current && <LookSwitch look={look} run={current} topics={topics.data?.topics} />
  const open = (index: number) => {
    const row = rows[index]
    if (row) setDetail({ key: row.key, row, index })
  }
  function renderResults() {
    if (current && look === 'topics')
      return (
        <TopicsView
          discovery={discovery}
          run={current}
          query={topics}
          collecting={collecting}
          purchases={purchases}
          town={town}
          look={lookSwitch}
          picked={picked}
          pick={pick}
          exporting={exporting}
          exportCsv={(query) => {
            exportCsv(query).catch(() => undefined)
          }}
          notify={setNotice}
          changed={() => {
            pick(new Set())
            refresh()
          }}
          save={(tracked, count) => setSaving({ keys: 'all', count, tracked })}
          edit={setTask}
          openKeyword={(row) => setDetail({ key: row.key, row })}
        />
      )
    return (
      current && (
        <Panel className="kd-results">
          <FilterBar
            total={candidates.data?.total}
            counts={candidates.data?.counts}
            hidden={current.hidden}
            topics={topicList}
            unassigned={topics.data?.unassigned ?? 0}
            look={lookSwitch}
            place={town.choice}
            exportCsv={() => {
              exportCsv(base).catch(() => undefined)
            }}
            exporting={exporting}
          />
          {base.tab === 'fanout' && (
            <Check
              label={t('kdSharedSearches')}
              checked={!!base.multipleModels}
              change={(on) =>
                go(path, { ...search, kwShow: on ? 'shared' : 'ai', kwList: undefined, page: undefined })
              }
            />
          )}
          {(selection.all || selection.keys.length > 0) && (
            <ActionBar
              discovery={discovery}
              run={current}
              known={known.current}
              total={candidates.data?.total ?? 0}
              query={base}
              selection={selection}
              select={select}
              purchases={purchases}
              town={town}
              topic={() =>
                setTask({
                  kind: 'chosen',
                  target: selection.all
                    ? { filter: filterOf(withExceptions(base, selection)) }
                    : { keys: selection.keys },
                  count: chosenCount(selection, candidates.data?.total ?? 0),
                })
              }
              notify={setNotice}
              changed={() => {
                select(noSelection)
                refresh()
              }}
              save={(tracked) =>
                setSaving({
                  keys: selection.all ? 'all' : selection.keys,
                  count: chosenCount(selection, candidates.data?.total ?? 0),
                  tracked,
                })
              }
            />
          )}
          {candidates.isError ? (
            <LoadProblem query={candidates} />
          ) : !candidates.data || (!rows.length && candidates.data.total > 0) ? (
            <Loading label={t('loading')} />
          ) : !rows.length ? (
            collecting ? (
              <Loading label={t('kdCollecting')} />
            ) : quickOf(search) === 'ai' && onlyQuick(search) ? (
              <CardEmpty
                height={320}
                text={t('kdAiEmpty')}
                note={t(withoutModels(models.data) ? aiUnavailable(models.data) : 'kdAiEmptyHint')}
                action={
                  site.canStart &&
                  !withoutModels(models.data) && (
                    <Button icon="bot" onClick={() => purchases.start(fanoutBase)}>
                      {t('kdAskModels')}
                    </Button>
                  )
                }
              />
            ) : filtered(search) ? (
              <CardEmpty
                height={320}
                text={t('kdNoMatches')}
                note={t('kdNoMatchesHint')}
                action={<Button onClick={() => go(path, clearFilters(search))}>{t('kdReset')}</Button>}
              />
            ) : (
              <CardEmpty
                height={320}
                text={t('kdNothingFound')}
                note={t('kdNothingFoundHint')}
                action={
                  site.canStart && (
                    <Button icon="link" onClick={() => purchases.start(relatedRequest)}>
                      {t('kdTryRelated')}
                    </Button>
                  )
                }
              />
            )
          ) : (
            <>
              <CandidateTable
                page={candidates.data}
                console={current.sources.some(
                  ({ source, found }) => source === 'search_console' && found > 0,
                )}
                town={town.shown}
                topics={topicNames}
                selection={selection}
                select={select}
                open={open}
                save={quickSave}
              />
              {town.note}
              <TablePager
                total={candidates.data.total}
                page={candidates.data.page}
                size={candidates.data.pageSize}
              />
            </>
          )}
        </Panel>
      )
    )
  }

  return (
    <div className="stack kd-area">
      <PageHeader
        {...place}
        tabs={tabs}
        context={
          <>
            {!selection.all && !selection.keys.length && town.button}
            <RunActions
              discovery={discovery}
              runs={runs.data?.runs ?? []}
              open={current}
              purchases={purchases}
            />
          </>
        }
        actions={<KeywordDatabaseLink />}
        status={
          progress ? (
            <span
              className="audit-live-line cr-bar pending"
              role="img"
              aria-label={t(collecting ? 'kdCollecting' : 'kdBuying')}
            />
          ) : undefined
        }
      />
      {forbidden ? (
        <State icon="shield" title={t('kdModuleOff')} description={t('kdModuleOffHint')} />
      ) : missing ? (
        <State
          title={t('kdRunMissing')}
          action={
            <Button href={href('/keywords', { site: site.workspaceId })} onClick={() => go('/keywords')}>
              {t('kdNewSearch')}
            </Button>
          }
        />
      ) : run.isError ? (
        <LoadProblem query={run} />
      ) : number !== undefined && !current ? (
        <Loading label={t('loading')} />
      ) : (
        <>
          <SearchPanel
            key={current?.number ?? 'new'}
            discovery={discovery}
            run={current}
            purchases={purchases}
            primary={!current}
          />
          {notice && <ToastLine toast={{ text: notice }} close={() => setNotice(undefined)} />}
          {town.notice}
          {renderResults()}
        </>
      )}
      {purchases.elements}
      {town.dialog}
      {detail && current && (
        <KeywordDetail
          key={detail.key}
          discovery={discovery}
          run={current}
          candidate={detail.key}
          row={detail.row}
          topics={topics.data}
          move={
            detail.index === undefined
              ? undefined
              : (step) => {
                  const next = (detail.index ?? 0) + step
                  const row = rows[next]
                  if (row) setDetail({ key: row.key, row, index: next })
                }
          }
          close={() => setDetail(undefined)}
          purchases={purchases}
          save={(key) => {
            setDetail(undefined)
            setSaving({ keys: [key], count: 1, tracked: false })
          }}
          track={(key) => {
            setDetail(undefined)
            setSaving({ keys: [key], count: 1, tracked: true })
          }}
          show={(key) => {
            const index = rows.findIndex((item) => item.key === key)
            setDetail({ key, row: rows[index], index: index < 0 ? undefined : index })
          }}
        />
      )}
      {saving && current && (
        <SaveDialog
          discovery={discovery}
          run={current.number}
          query={look === 'topics' ? topicScope([...picked]) : withExceptions(base, selection)}
          request={saving}
          close={() => setSaving(undefined)}
          saved={(result) => {
            setSaving(undefined)
            select(noSelection)
            pick(new Set())
            refresh()
            setNotice(t('kdSavedResult', { added: result.added, existing: result.existing }))
          }}
        />
      )}
      {task && current && (
        <TopicDialog
          discovery={discovery}
          run={current}
          task={task}
          close={() => setTask(undefined)}
          done={(text) => {
            setTask(undefined)
            select(noSelection)
            pick(new Set())
            refresh()
            setNotice(text)
          }}
        />
      )}
    </div>
  )
}
function aiUnavailable(models?: FanoutModels) {
  if (models?.unavailable === 'connect') return 'kdAiConnectOff'
  if (models?.unavailable === 'cloud') return 'kdAiCloudOff'
  return 'kdAiOffText'
}
const fanoutBase = { kind: 'fanout' } as const

// The purchases with their receipts and, inside a run, deleting it, in one menu. The only bin in
// the head is the way into the trash. The menu stands left of what every tab of the research has,
// so changing the tab moves nothing.
function RunActions({
  discovery,
  runs,
  open,
  purchases,
}: {
  discovery: Discovery
  runs: RunEntries
  open: RunSummary | undefined
  purchases: Purchases
}) {
  const { t, site, data } = usePage()
  const [deleting, setDeleting] = useState<number>()
  const items: MenuAction[] = [
    ...(purchases.hasOrders
      ? [
          {
            id: 'receipts',
            label: t('kdReceipts'),
            icon: 'document' as const,
            act: purchases.receipts,
          },
        ]
      : []),
    ...(open && managesSite(data, site)
      ? [
          {
            id: 'delete',
            label: t('kdDeleteRun', { number: open.number }),
            icon: 'trash' as const,
            danger: true,
            act: () => setDeleting(open.number),
          },
        ]
      : []),
  ]
  return (
    <>
      <ActionMenu label={t('kdMoreActions')} hint={t('kdMoreActions')} items={items} />
      {deleting !== undefined && (
        <DeleteRun
          discovery={discovery}
          number={deleting}
          full={runs.length >= keptRuns}
          close={() => setDeleting(undefined)}
        />
      )}
    </>
  )
}
type RunEntries = NonNullable<ReturnType<typeof useRuns>['data']>['runs']

function SearchPanel({
  discovery,
  run,
  purchases,
  primary,
}: {
  discovery: Discovery
  run: RunSummary | undefined
  purchases: Purchases
  primary: boolean
}) {
  const { t, go, site } = usePage()
  const line = useSeedSearch(discovery, run, (number) =>
    go('/keywords', { site: site.workspaceId, kwRun: number }),
  )
  const runs = useRuns(discovery)
  const full = !run && (runs.data?.runs.length ?? 0) >= keptRuns
  const panel = (
    <section className={'kd-search panel' + (run ? ' open' : '')} aria-label={t('kdSearch')}>
      <form
        className="kd-query"
        onSubmit={(event) => {
          event.preventDefault()
          line.search()
        }}
      >
        <SuggestField
          label={t('kdSearchLabel')}
          maxLength={null}
          placeholder={t('kdSearchPlaceholder')}
          value={line.text}
          disabled={!site.canStart}
          change={line.type}
          suggestions={line.suggestions}
          note={line.suggestions.length ? t('kdSuggestNote') : undefined}
          pick={line.pick}
        />
        <Select label={t('kdRegion')} {...line.region} />
        <Button
          type="submit"
          variant={primary ? 'primary' : 'plain'}
          icon={line.busy ? 'loading' : 'search'}
          disabled={!line.ready}
        >
          {t('kdSearchButton')}
        </Button>
      </form>
      {line.error !== undefined && <Notice alert tone="red" title={t(errorLabel(line.error))} />}
      {!site.canStart && <p className="sub kd-readonly">{t('readOnly')}</p>}
      {full && site.canStart && (
        <p className="sub kd-readonly">{t('kdRunLimit', { limit: keptRuns })}</p>
      )}
      {line.warning && <Notice tone="amber" title={line.warning} />}
      {run?.rejected && <Rejected counts={run.rejected} />}
      {site.canStart && purchases.broaderSeed && (
        <Notice
          tone="blue"
          title={t('kdBroader')}
          action={
            <Button disabled={line.busy} onClick={() => line.search(purchases.broaderSeed)}>
              {purchases.broaderSeed}
            </Button>
          }
        />
      )}
      <Cards discovery={discovery} run={run} purchases={purchases} />
    </section>
  )
  return (
    <>
      {panel}
      {!run && (
        <StartPage
          discovery={discovery}
          region={line.chosen}
          research={(seeds) => line.search(seeds.join(', '))}
        />
      )}
    </>
  )
}

function Rejected({ counts }: { counts: NonNullable<RunSummary['rejected']> }) {
  const { t } = usePage()
  const labels = {
    empty: 'kdRejectEmpty',
    numeric: 'kdRejectNumeric',
    url: 'kdRejectUrl',
    length: 'kdRejectLength',
    words: 'kdRejectWords',
    secret: 'kdRejectSecret',
    run: 'kdRejectRun',
    unrelated: 'kdRejectUnrelated',
    not_question: 'kdRejectStatement',
  } as const
  return (
    <details>
      <summary>
        {t('kdReject')} ({Object.values(counts).reduce<number>((n, value) => n + (value ?? 0), 0)})
      </summary>
      {(Object.keys(labels) as (keyof typeof labels)[]).map((reason) =>
        counts[reason] ? (
          <p key={reason}>
            {t(labels[reason])} · {counts[reason]}
          </p>
        ) : null,
      )}
    </details>
  )
}

function useBarPrices(discovery: Discovery, run: RunSummary | undefined) {
  const { site } = usePage()
  const write = site.canStart
  const models = useModels(discovery, write && !!run)
  const metrics = usePrice(discovery, run, write && run?.candidates ? { kind: 'metrics' } : undefined)
  const pending = metrics.data?.purchased
  const questions = usePrice(discovery, run, write ? questionsRequest : undefined)
  const related = usePrice(discovery, run, write ? relatedRequest : undefined)
  const chosen = defaultModels(models.data?.models ?? [])
  const fanout = usePrice(
    discovery,
    run,
    write && chosen.length ? { kind: 'fanout', scope: 'compact', models: chosen } : undefined,
  )
  const competitor = useCompetitorPrice(discovery, run, write)
  const setup = [metrics, questions, related, competitor].some(({ error }) => missingSource(error))
  return { metrics, questions, related, fanout, competitor, setup, pending, models }
}

// Free sources and purchases with their prices.
function Cards({
  discovery,
  run,
  purchases,
}: {
  discovery: Discovery
  run: RunSummary | undefined
  purchases: Purchases
}) {
  const { t, locale, site } = usePage()
  const prices = useBarPrices(discovery, run)
  const early = useModels(discovery, site.canStart && !run)
  const models = run ? prices.models.data : early.data
  const cheapest = models?.models.reduce<number | null>(
    (low, m) => (low === null || m.maximumCents < low ? m.maximumCents : low),
    null,
  )
  const noModels = withoutModels(models) || missingSource(prices.fanout.error)
  const actionable = !!run && site.canStart && run.state === 'ready'
  const cards: {
    id: string
    icon: Parameters<typeof Icon>[0]['name']
    title: string
    text: string
    price: ReactNode
    query?: ReturnType<typeof usePrice> | ReturnType<typeof useCompetitorPrice>
    start?: () => void
  }[] = [
    {
      id: 'free',
      icon: 'done',
      title: t('kdFree'),
      text: t('kdFreeText'),
      price: euro(0, locale),
    },
    {
      id: 'questions',
      query: prices.questions,
      icon: 'search',
      title: t('kdGoogleQuestions'),
      text: t('kdGoogleText'),
      price: prices.questions.data
        ? euro(prices.questions.data.maximumCents, locale)
        : t('kdPriceLater'),
      start: () => purchases.start(questionsRequest, prices.questions.data),
    },
    {
      id: 'metrics',
      query: prices.metrics,
      icon: 'chart',
      title: t('kdMetrics'),
      text:
        prices.metrics.data?.blocked === 'pending'
          ? t('kdMetricsPending')
          : prices.metrics.data?.metrics?.outdated
            ? t('kdMetricSplit', prices.metrics.data.metrics)
            : prices.pending !== undefined
              ? t('kdMetricsText', { count: prices.pending })
              : t('kdMetricsTextStart'),
      price: prices.metrics.data ? euro(prices.metrics.data.maximumCents, locale) : t('kdPriceLater'),
      ...(run?.candidates && (prices.pending !== 0 || prices.metrics.data?.omitted)
        ? { start: () => purchases.start({ kind: 'metrics' }, prices.metrics.data) }
        : {}),
    },
    {
      id: 'related',
      query: prices.related,
      icon: 'link',
      title: t('kdRelated'),
      text: t('kdRelatedText'),
      price: prices.related.data ? euro(prices.related.data.maximumCents, locale) : t('kdPriceLater'),
      start: () => purchases.start(relatedRequest, prices.related.data),
    },
    {
      id: 'competitor',
      query: prices.competitor,
      icon: 'target',
      title: t('kdCompetitors'),
      text: t('kdCompetitorText'),
      price: !prices.competitor.data
        ? t('kdPerDomain')
        : prices.competitor.data.blocked === 'unavailable'
          ? t('kdStoredOnly')
          : t('kdUpTo', { price: euro(prices.competitor.data.maximumCents, locale) }),
      start: () => purchases.start({ kind: 'competitor' }),
    },
    {
      id: 'ai',
      query: prices.fanout,
      icon: 'bot',
      title: t('kdAi'),
      text: t(noModels ? aiUnavailable(models) : 'kdAiText'),
      price: noModels
        ? t('kdAiOff')
        : prices.fanout.data
          ? euro(prices.fanout.data.maximumCents, locale)
          : cheapest !== null && cheapest !== undefined
            ? t('kdFrom', { price: euro(cheapest, locale) })
            : t('kdPriceLater'),
      ...(noModels || !models ? {} : { start: () => purchases.start(fanoutBase) }),
    },
  ]
  const missing = run && prices.setup
  return (
    <div className="kd-cards">
      {cards.map((card) => {
        const body = (
          <>
            <span className={'tile ' + (card.id === 'free' ? 'teal' : 'neutral')}>
              <Icon name={card.icon} />
            </span>
            <span className="kd-card-title">
              <strong>{card.title}</strong>
              <b className="kd-card-price">{card.price}</b>
            </span>
            <span className="sub">{card.text}</span>
          </>
        )
        const off = card.id === 'ai' ? noModels : missingSource(card.query?.error)
        if (actionable && !off && card.query?.isError && !missingSource(card.query.error))
          return (
            <div key={card.id}>
              <Button variant="plain" className="kd-card" disabled>
                {body}
              </Button>
              <LoadProblem priceCheck query={card.query} />
            </div>
          )
        const preview = card.query?.data
        return actionable && !off && card.start ? (
          <Button
            key={card.id}
            variant="plain"
            className="kd-card"
            review={preview && 'previewId' in preview ? preview.previewId : undefined}
            onClick={card.start}
            disabled={!!preview && 'previewId' in preview && purchases.failedPrice(preview)}
          >
            {body}
          </Button>
        ) : (
          <div key={card.id} className={'kd-card' + (off ? ' off' : '')}>
            {body}
          </div>
        )
      })}
      {missing && (
        <Notice
          tone="blue"
          icon="plug"
          title={t('kdSetupLine')}
          action={<Button onClick={purchases.setup}>{t('kdSetupShort')}</Button>}
        />
      )}
    </div>
  )
}
