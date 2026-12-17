import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Dialog,
  Icon,
  Loading,
  Notice,
  PageHeader,
  Pager,
  Panel,
  Select,
  SelectionBar,
  type SelectionAction,
  State,
  SuggestField,
} from '@crawlfoundry/ui'
import {
  liveMinimum,
  runLimits,
  type CandidateQuery,
  type DiscoveryLanguage,
  type QuoteDiscovery,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { Meter } from './audit-statistics-charts.tsx'
import { errorLabel, RequestError } from './api.ts'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteOptions } from './site-options.ts'
import {
  isCollecting,
  unavailable,
  useCandidates,
  useDiscovery,
  useFanout,
  useModels,
  usePrice,
  useCompetitorPrice,
  useRefresh,
  useRun,
  useRunPage,
  useRuns,
  useStarts,
  useTopics,
  type Discovery,
} from './keyword-discovery-data.ts'
import {
  defaultModels,
  relatedRequest,
  ToastLine,
  usePurchases,
  type Purchases,
} from './keyword-discovery-buy.tsx'
import { KeywordDetail } from './keyword-discovery-detail.tsx'
import { FanoutView } from './keyword-discovery-fanout.tsx'
import { SaveDialog, type SaveRequest } from './keyword-discovery-save.tsx'
import {
  CandidateTable,
  FilterBar,
  noSelection,
  pagerText,
  sourceLabels,
  TablePager,
  type Selection,
} from './keyword-discovery-table.tsx'
import { TopicMap } from './keyword-discovery-topics.tsx'
import {
  candidateQuery,
  clearFilters,
  filtered,
  regionOptions,
  sourceIcon,
  viewOf,
  type Row,
  type View,
} from './keyword-discovery-view.ts'
import { euro } from './order-money.tsx'

// Keyword research: free sources right after a search, paid expansions one by one,
// every run addressed by its number (…/keywords/r/<n>).
export function KeywordDiscovery() {
  return <Research />
}

type Region = { market: Preferences['market']; language: DiscoveryLanguage }
const regionValue = (r: Region) => r.market + ':' + r.language
function readSeeds(text: string) {
  const seen = new Set<string>()
  return text
    .split(/[,\n;]/)
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter((part) => {
      const key = part.toLowerCase()
      if (!part || part.length > 180 || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, runLimits.seeds)
}

function Research() {
  const page = usePage()
  const { t, search, go, path, href, site } = page
  const discovery = useDiscovery()
  const number = search.kwRun
  const runs = useRuns(discovery)
  const run = useRun(discovery, number)
  const view = viewOf(search)
  const current = run.data
  const base = candidateQuery(search, view)
  const query: CandidateQuery = view === 'ai' ? { tab: 'fanout', pageSize: 200 } : base
  const candidates = useCandidates(discovery, current, query)
  // The question strip keeps its counts while one question word narrows the table.
  const strip = useCandidates(discovery, view === 'questions' && search.kwWord ? current : undefined, {
    ...candidateQuery({ ...search, kwWord: undefined }, view),
    pageSize: 1,
  })
  const topics = useTopics(discovery, current)
  const fanout = useFanout(discovery, current, view === 'ai')
  const purchases = usePurchases(discovery, current)
  const refresh = useRefresh(discovery)
  const [selection, select] = useState<Selection>(noSelection)
  const [detail, setDetail] = useState<{
    key: string
    row?: Row | undefined
    index?: number | undefined
  }>()
  const [saving, setSaving] = useState<SaveRequest>()
  const [notice, setNotice] = useState<string>()
  const [exporting, setExporting] = useState(false)
  const scopeKey = JSON.stringify([number, view, { ...base, page: undefined }])
  useEffect(() => {
    select(noSelection)
  }, [scopeKey])
  useEffect(() => {
    setDetail(undefined)
    known.current.clear()
  }, [number])
  const collecting = isCollecting(current)
  const rows = candidates.data?.rows ?? []
  // Rows seen on any page of this run, so a selection across pages can be copied.
  const known = useRef(new Map<string, Row>())
  for (const row of rows) known.current.set(row.key, row)
  const counts = candidates.data?.counts.tabs
  const missing = run.error instanceof RequestError && run.error.code === 'not_found'
  const forbidden = runs.error instanceof RequestError && runs.error.code === 'forbidden'
  const tabs = current
    ? {
        label: t('kdViews'),
        selected: view,
        items: [
          { id: 'all' as const, label: t('kdTabAll'), count: counts?.all },
          { id: 'questions' as const, label: t('kdTabQuestions'), count: counts?.questions },
          { id: 'topics' as const, label: t('kdTabTopics'), count: topics.data?.topics.length },
          { id: 'ai' as const, label: t('kdTabAi'), count: counts?.fanout },
        ].map((tab) => ({
          id: tab.id,
          label: tab.label,
          ...(tab.count !== undefined ? { count: tab.count.toLocaleString(page.locale) } : {}),
        })),
        change: (id: View) => go(path, tabSearch(search, id)),
        href: (id: View) => href(path, tabSearch(search, id)),
      }
    : undefined
  const progress = collecting || purchases.running
  async function exportCsv() {
    if (!current) return
    setExporting(true)
    try {
      const text = await discovery.api.exportCsv(current.number, { ...base, page: 1 })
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
  const open = (index: number) => {
    const row = rows[index]
    if (row) setDetail({ key: row.key, row, index })
  }
  return (
    <div className="stack kd-area">
      <PageHeader
        title={t('keywordResearch')}
        tabs={tabs}
        lead={
          number !== undefined && (
            // Back to the list of earlier runs on the start page.
            <Button
              variant="ghost"
              icon="left"
              className="icon-only"
              aria-label={t('kdAllRuns')}
              title={t('kdAllRuns')}
              href={href('/keywords', { site: site.workspaceId })}
              onClick={() => go('/keywords', { site: site.workspaceId })}
            />
          )
        }
        actions={
          <HeadActions
            discovery={discovery}
            runs={runs.data?.runs ?? []}
            open={current}
            purchases={purchases}
          />
        }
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
        <LoadProblem
          error={run.error}
          retry={() => {
            run.refetch().catch(() => undefined)
          }}
        />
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
          {!current && <EarlierRuns discovery={discovery} />}
          {notice && <ToastLine toast={{ text: notice }} close={() => setNotice(undefined)} />}
          {current && view === 'topics' && topics.data && topics.data.topics.length > 0 && (
            <TopicMap
              topics={topics.data}
              load={<MetricsButton discovery={discovery} run={current} purchases={purchases} />}
            />
          )}
          {current && view === 'ai' ? (
            fanout.isError ? (
              <LoadProblem
                error={fanout.error}
                retry={() => {
                  fanout.refetch().catch(() => undefined)
                }}
              />
            ) : !fanout.data ? (
              <Loading label={t('loading')} />
            ) : (
              <FanoutView
                matrix={fanout.data}
                rows={new Map(rows.map((row) => [row.key, row]))}
                ask={
                  site.canStart && (
                    <Button icon="bot" onClick={() => purchases.start(fanoutBase)}>
                      {t('kdAskModels')}
                    </Button>
                  )
                }
                open={(key) => {
                  setDetail({ key, row: rows.find((item) => item.key === key) })
                }}
              />
            )
          ) : current ? (
            <Panel className="kd-results">
              {view === 'questions' && (
                <QuestionStrip words={(search.kwWord ? strip.data : candidates.data)?.questions ?? []} />
              )}
              <FilterBar
                view={view}
                total={candidates.data?.total}
                questions={counts?.questions}
                counts={candidates.data?.counts.sources}
                orders={candidates.data?.counts.orders}
                exportCsv={() => {
                  exportCsv().catch(() => undefined)
                }}
                exporting={exporting}
              />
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
                  notify={setNotice}
                  save={(tracked) =>
                    setSaving({
                      keys: selection.all ? 'all' : selection.keys,
                      count: selection.all ? (candidates.data?.total ?? 0) : selection.keys.length,
                      tracked,
                    })
                  }
                />
              )}
              {candidates.isError ? (
                <LoadProblem
                  error={candidates.error}
                  retry={() => {
                    candidates.refetch().catch(() => undefined)
                  }}
                />
              ) : !candidates.data ? (
                <Loading label={t('loading')} />
              ) : !rows.length ? (
                collecting ? (
                  <Loading label={t('kdCollecting')} />
                ) : filtered(search) ? (
                  <State
                    title={t('kdNoMatches')}
                    description={t('kdNoMatchesHint')}
                    action={
                      <Button onClick={() => go(path, clearFilters(search))}>{t('kdReset')}</Button>
                    }
                  />
                ) : (
                  <State
                    title={t('kdNothingFound')}
                    description={t('kdNothingFoundHint')}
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
                    selection={selection}
                    select={select}
                    open={open}
                    save={quickSave}
                  />
                  <TablePager
                    total={candidates.data.total}
                    page={candidates.data.page}
                    size={candidates.data.pageSize}
                  />
                </>
              )}
            </Panel>
          ) : null}
        </>
      )}
      {purchases.elements}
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
          buy={(key) => {
            setDetail(undefined)
            purchases.start({ kind: 'metrics', keys: [key] })
          }}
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
          query={base}
          request={saving}
          close={() => setSaving(undefined)}
          saved={(result) => {
            setSaving(undefined)
            select(noSelection)
            refresh()
            setNotice(t('kdSavedResult', { added: result.added, existing: result.existing }))
          }}
        />
      )}
    </div>
  )
}
const fanoutBase = { kind: 'fanout' } as const

function tabSearch(search: Search, id: View): Search {
  return {
    ...search,
    kwList: id === 'all' ? undefined : id,
    kwTopic: undefined,
    kwWord: undefined,
    kwShow: id === 'questions' && search.kwShow === 'questions' ? undefined : search.kwShow,
    page: undefined,
  }
}

// A workspace keeps the newest runs only (server rule). The next new run then
// removes the oldest one without open purchases.
const keptRuns = runLimits.kept

// No research yet: Search Console queries as starting points, else a short hint.
function FirstStart({ discovery }: { discovery: Discovery }) {
  const { t, locale, go, site } = usePage()
  const options = useSiteOptions()
  const starts = useStarts(discovery, site.canStart)
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<unknown>()
  const queries = [...(starts.data?.top ?? []), ...(starts.data?.near ?? [])]
    .filter((q, i, all) => all.findIndex((o) => o.phrase === q.phrase) === i)
    .slice(0, 12)
  async function begin(phrase: string) {
    setBusy(phrase)
    setError(undefined)
    try {
      const created = await discovery.api.create({
        seeds: [phrase],
        market: options.data?.market ?? 'DE',
        language: options.data?.language ?? 'de',
      })
      go('/keywords', { site: site.workspaceId, kwRun: created.number })
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(undefined)
    }
  }
  if (!queries.length || !site.canStart)
    return <State icon="search" title={t('kdNoRuns')} description={t('kdNoRunsHint')} />
  return (
    <div className="kd-starts">
      <p className="sub">
        <strong>{t('kdStartsTitle')}</strong> {t('kdStartsHint')}
      </p>
      <div className="kd-start-list">
        {queries.map((q) => (
          <Button
            key={q.phrase}
            variant="ghost"
            icon={busy === q.phrase ? 'loading' : 'search'}
            disabled={busy !== undefined}
            onClick={() => {
              begin(q.phrase).catch(() => undefined)
            }}
          >
            <span>{q.phrase}</span>
            <b>{q.impressions.toLocaleString(locale)}</b>
          </Button>
        ))}
      </div>
      {error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />}
    </div>
  )
}

// The head stays short: the keyword database, the purchases with their receipts
// and, inside a run, deleting it on the far right.
function HeadActions({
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
  const { t, go, href, site } = usePage()
  const [deleting, setDeleting] = useState<number>()
  return (
    <>
      <Button
        variant="ghost"
        icon="book"
        className="icon-only"
        aria-label={t('kdDatabase')}
        title={t('kdDatabase')}
        href={href('/datenbank', { site: site.workspaceId })}
        onClick={() => go('/datenbank', { site: site.workspaceId })}
      />
      {purchases.hasOrders && (
        <Button
          variant="ghost"
          icon="document"
          className="icon-only"
          aria-label={t('kdReceipts')}
          title={t('kdReceipts')}
          onClick={purchases.receipts}
        />
      )}
      {open && site.canStart && (
        <Button
          variant="ghost"
          icon="trash"
          className="icon-only"
          aria-label={t('kdDeleteRun', { number: open.number })}
          title={t('kdDeleteRun', { number: open.number })}
          onClick={() => setDeleting(open.number)}
        />
      )}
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

// Start page: earlier runs as a list below the search, each row opens its run.
const runsPerPage = 10
// Purchase kinds of a run as icons.
const purchaseIcon = {
  metrics: 'chart',
  related: 'link',
  competitor: 'target',
  fanout: 'bot',
} as const
const purchaseLabel = {
  metrics: 'kdPurchaseMetrics',
  related: 'kdSrcRelated',
  competitor: 'kdSrcCompetitor',
  fanout: 'kdSrcFanout',
} as const
function EarlierRuns({ discovery }: { discovery: Discovery }) {
  const { t, locale, go, href, site } = usePage()
  const [page, setPage] = useState(1)
  const [deleting, setDeleting] = useState<number>()
  const runs = useRunPage(discovery, page, runsPerPage)
  const list = runs.data?.runs ?? []
  const total = runs.data?.total ?? 0
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const pages = Math.max(1, Math.ceil(total / runsPerPage))
  // After deleting the last row of the last page, step back one page.
  useEffect(() => {
    if (runs.data && !list.length && page > 1) setPage(Math.min(page - 1, pages))
  }, [runs.data, list.length, page, pages])
  return (
    <Panel title={t('kdEarlier')} className="kd-earlier">
      {runs.isError ? (
        <LoadProblem
          error={runs.error}
          retry={() => {
            runs.refetch().catch(() => undefined)
          }}
        />
      ) : !runs.data ? (
        <Loading label={t('loading')} />
      ) : !list.length && page === 1 ? (
        <FirstStart discovery={discovery} />
      ) : (
        <>
          <ul className="kd-run-list">
            {list.map((run) => (
              <li key={run.number}>
                <Button
                  variant="row"
                  href={href('/keywords', { site: site.workspaceId, kwRun: run.number })}
                  onClick={() => go('/keywords', { site: site.workspaceId, kwRun: run.number })}
                >
                  <span className="kd-run-main">
                    <strong>{run.seeds.join(', ')}</strong>
                    <span className="sub">
                      {'#' + run.number} · {names.of(run.market) ?? run.market} ·{' '}
                      {languages.of(run.language) ?? run.language} · {when.format(run.createdAt)}
                      {run.state === 'collecting' && (
                        <span className="kd-run-busy">
                          {' '}
                          · <Icon name="loading" />
                          {t('kdRunCollecting')}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="kd-run-icons">
                    {run.sources.map((s) => (
                      <span
                        key={s.source}
                        title={t(sourceLabels[s.source]) + ': ' + s.found.toLocaleString(locale)}
                        aria-label={t(sourceLabels[s.source]) + ': ' + s.found.toLocaleString(locale)}
                        role="img"
                      >
                        <Icon name={sourceIcon[s.source]} />
                      </span>
                    ))}
                    {run.purchases.length > 0 && <span className="kd-run-divider" aria-hidden="true" />}
                    {run.purchases.map((kind) => (
                      <span
                        key={kind}
                        className="kd-run-bought"
                        title={t('kdBoughtKind', { kind: t(purchaseLabel[kind]) })}
                        aria-label={t('kdBoughtKind', { kind: t(purchaseLabel[kind]) })}
                        role="img"
                      >
                        <Icon name={purchaseIcon[kind]} />
                      </span>
                    ))}
                  </span>
                  <span className="kd-run-count">
                    <b>{run.candidates.toLocaleString(locale)}</b>
                    <span className="sub">{t('kdRunKeywords')}</span>
                  </span>
                  <span className="kd-run-count">
                    <b>{run.withVolume.toLocaleString(locale)}</b>
                    <span className="sub">{t('kdRunMeasured')}</span>
                  </span>
                  <span className="kd-run-count">
                    <b>{run.spentCents ? euro(run.spentCents, locale) : '–'}</b>
                    <span className="sub">{t('kdRunSpent')}</span>
                  </span>
                </Button>
                {site.canStart && (
                  <Button
                    variant="ghost"
                    icon="trash"
                    className="icon-only"
                    aria-label={t('kdDeleteRun', { number: run.number })}
                    title={t('kdDeleteRun', { number: run.number })}
                    onClick={() => setDeleting(run.number)}
                  />
                )}
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <Pager
              page={page}
              pageSize={runsPerPage}
              total={total}
              sizes={[runsPerPage]}
              change={(next) => setPage(next.page)}
              text={pagerText(t, locale)}
            />
          )}
        </>
      )}
      {deleting !== undefined && (
        <DeleteRun
          discovery={discovery}
          number={deleting}
          full={total >= keptRuns}
          close={() => setDeleting(undefined)}
          stay
        />
      )}
    </Panel>
  )
}

function DeleteRun({
  discovery,
  number,
  full,
  close,
  stay = false,
}: {
  discovery: Discovery
  number: number
  full: boolean
  close: () => void
  // Deleting from the start page list stays on it.
  stay?: boolean
}) {
  const { t, go, site } = usePage()
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  async function remove() {
    setBusy(true)
    setError(undefined)
    try {
      await discovery.api.remove(number)
      await queries.invalidateQueries({ queryKey: discovery.scope })
      close()
      if (!stay) go('/keywords', { site: site.workspaceId })
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const open = error instanceof RequestError && error.code === 'conflict'
  return (
    <Dialog title={t('kdDeleteTitle', { number })} close={close} closeLabel={t('close')}>
      <div className="stack">
        <p>{t('kdDeleteText')}</p>
        {full && <p className="sub">{t('kdRunLimit', { limit: keptRuns })}</p>}
        {error !== undefined && (
          <Notice tone="red" alert title={t(open ? 'kdDeleteOpen' : errorLabel(error))} />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            className="danger"
            icon={busy ? 'loading' : 'trash'}
            disabled={busy}
            onClick={() => {
              remove().catch(() => undefined)
            }}
          >
            {t('kdDeleteConfirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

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
  const { t, locale, go, site, filterText } = usePage()
  const options = useSiteOptions()
  const [text, setText] = useState(run ? run.seeds.join(', ') : filterText)
  const [typed, setTyped] = useState(false)
  const [region, setRegion] = useState<Region>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const chosen: Region = region ??
    (run ? { market: run.market, language: run.language } : undefined) ?? {
      market: options.data?.market ?? 'DE',
      language: options.data?.language ?? 'de',
    }
  const regions = regionOptions(Preferences.shape.market.options)
  if (!regions.some((r) => regionValue(r) === regionValue(chosen))) regions.unshift(chosen)
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const last =
    text
      .split(/[,\n;]/)
      .at(-1)
      ?.trim() ?? ''
  const [phrase, setPhrase] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setPhrase(typed ? last : ''), 280)
    return () => clearTimeout(timer)
  }, [last, typed])
  const live = useQuery({
    queryKey: [...discovery.scope, 'suggest', phrase, chosen.market, chosen.language],
    queryFn: ({ signal }) =>
      discovery.api.suggest({ phrase, market: chosen.market, language: chosen.language }, signal),
    enabled: site.canStart && [...phrase].length >= liveMinimum,
    retry: false,
    staleTime: 60000,
  })
  // Search Console queries of the website come first, then Google suggestions.
  const starts = useStarts(discovery, site.canStart)
  const typedLast = last.toLowerCase()
  const known = typedLast
    ? [...(starts.data?.top ?? []), ...(starts.data?.near ?? [])]
        .map((q) => q.phrase)
        .filter((p, i, all) => all.indexOf(p) === i && p.toLowerCase().includes(typedLast))
        .filter((p) => p.toLowerCase() !== typedLast)
        .slice(0, 3)
    : []
  const suggestions = [
    ...known,
    ...(live.data?.suggestions.filter((s) => s.toLowerCase() !== typedLast && !known.includes(s)) ?? []),
  ]
  async function submit(value = text) {
    const seeds = readSeeds(value)
    if (!seeds.length || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const created = await discovery.api.create({
        seeds,
        market: chosen.market,
        language: chosen.language,
      })
      go('/keywords', { site: site.workspaceId, kwRun: created.number })
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const runs = useRuns(discovery)
  const full = !run && (runs.data?.runs.length ?? 0) >= keptRuns
  return (
    <section className={'kd-search panel' + (run ? ' open' : '')} aria-label={t('kdSearch')}>
      <form
        className="kd-query"
        onSubmit={(event) => {
          event.preventDefault()
          submit().catch(() => undefined)
        }}
      >
        <SuggestField
          label={t('kdSearchLabel')}
          placeholder={t('kdSearchPlaceholder')}
          value={text}
          disabled={!site.canStart}
          change={(value) => {
            setText(value)
            setTyped(true)
          }}
          suggestions={suggestions}
          note={suggestions.length ? t('kdSuggestNote') : undefined}
          pick={(value) => {
            const parts = text.split(/[,\n;]/)
            parts[parts.length - 1] = (parts.length > 1 ? ' ' : '') + value
            const next = parts.join(',')
            setText(next)
            setTyped(false)
            submit(next).catch(() => undefined)
          }}
        />
        <Select
          label={t('kdRegion')}
          value={regionValue(chosen)}
          change={(value) => {
            const found = regions.find((r) => regionValue(r) === value)
            if (found) setRegion(found)
          }}
          options={regions.map((r) => ({
            value: regionValue(r),
            label: (names.of(r.market) ?? r.market) + ' · ' + (languages.of(r.language) ?? r.language),
          }))}
        />
        <Button
          type="submit"
          variant={primary ? 'primary' : 'plain'}
          icon={busy ? 'loading' : 'search'}
          disabled={busy || !site.canStart || !readSeeds(text).length}
        >
          {t('kdSearchButton')}
        </Button>
      </form>
      {error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />}
      {!site.canStart && <p className="sub kd-readonly">{t('readOnly')}</p>}
      {full && site.canStart && (
        <p className="sub kd-readonly">{t('kdRunLimit', { limit: keptRuns })}</p>
      )}
      <Cards discovery={discovery} run={run} purchases={purchases} />
    </section>
  )
}

function useBarPrices(discovery: Discovery, run: RunSummary | undefined) {
  const { site } = usePage()
  const write = site.canStart
  const models = useModels(discovery, write && !!run)
  const pending = run ? run.candidates - run.measured : 0
  const metrics = usePrice(discovery, run, write && pending > 0 ? { kind: 'metrics' } : undefined)
  const related = usePrice(discovery, run, write ? relatedRequest : undefined)
  const chosen = defaultModels(models.data?.models ?? [])
  const fanout = usePrice(
    discovery,
    run,
    write && chosen.length ? { kind: 'fanout', scope: 'compact', models: chosen } : undefined,
  )
  const competitor = useCompetitorPrice(discovery, run, write)
  const setup = unavailable(metrics.error) || unavailable(related.error)
  return { metrics, related, fanout, competitor, setup, pending, models }
}

function MetricsButton({
  discovery,
  run,
  purchases,
}: {
  discovery: Discovery
  run: RunSummary
  purchases: Purchases
}) {
  const { t, locale, site } = usePage()
  const pending = run.candidates - run.measured
  const price = usePrice(discovery, run, site.canStart && pending > 0 ? { kind: 'metrics' } : undefined)
  if (!site.canStart || pending <= 0) return null
  return (
    <Button
      className="kd-pay"
      icon={purchases.busy ? 'loading' : 'chart'}
      disabled={purchases.busy}
      onClick={() => purchases.start({ kind: 'metrics' })}
    >
      {t('kdLoadCount', { count: pending })}
      {price.data && <b>{euro(price.data.maximumCents, locale)}</b>}
    </Button>
  )
}

// Five equal cards: free sources and the four purchases with their price.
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
  const models = useModels(discovery, site.canStart && !run)
  const cheapest = (run ? prices.models.data : models.data)?.models.reduce<number | null>(
    (low, m) => (low === null || m.maximumCents < low ? m.maximumCents : low),
    null,
  )
  const actionable = !!run && site.canStart && run.state === 'ready' && !prices.setup
  const cards: {
    id: string
    icon: Parameters<typeof Icon>[0]['name']
    title: string
    text: string
    price: ReactNode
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
      id: 'metrics',
      icon: 'chart',
      title: t('kdMetrics'),
      text: run ? t('kdMetricsText', { count: prices.pending }) : t('kdMetricsTextStart'),
      price: prices.metrics.data ? euro(prices.metrics.data.maximumCents, locale) : t('kdPriceLater'),
      ...(prices.pending > 0 ? { start: () => purchases.start({ kind: 'metrics' }) } : {}),
    },
    {
      id: 'related',
      icon: 'link',
      title: t('kdRelated'),
      text: t('kdRelatedText'),
      price: prices.related.data ? euro(prices.related.data.maximumCents, locale) : t('kdPriceLater'),
      start: () => purchases.start(relatedRequest),
    },
    {
      id: 'competitor',
      icon: 'target',
      title: t('kdCompetitors'),
      text: t('kdCompetitorText'),
      price: prices.competitor.data
        ? t('kdUpTo', { price: euro(prices.competitor.data.maximumCents, locale) })
        : t('kdPerDomain'),
      start: () => purchases.start({ kind: 'competitor' }),
    },
    {
      id: 'ai',
      icon: 'bot',
      title: t('kdAi'),
      text: t('kdAiText'),
      price: prices.fanout.data
        ? euro(prices.fanout.data.maximumCents, locale)
        : cheapest !== null && cheapest !== undefined
          ? t('kdFrom', { price: euro(cheapest, locale) })
          : t('kdPriceLater'),
      start: () => purchases.start(fanoutBase),
    },
  ]
  const missing = run && prices.setup
  return (
    <div className="kd-cards">
      {cards.map((card) => {
        const body = (
          <>
            <span className="kd-card-head">
              <span className={'tile ' + (card.id === 'free' ? 'teal' : 'neutral')}>
                <Icon name={card.icon} />
              </span>
              <strong>{card.title}</strong>
            </span>
            <span className="sub">{card.text}</span>
            <b className="kd-card-price">{card.price}</b>
          </>
        )
        return actionable && card.start ? (
          <Button key={card.id} variant="plain" className="kd-card" onClick={card.start}>
            {body}
          </Button>
        ) : (
          <div key={card.id} className={'kd-card' + (missing && card.id !== 'free' ? ' off' : '')}>
            {body}
          </div>
        )
      })}
      {missing && (
        <Notice
          tone="amber"
          icon="plug"
          title={t('kdSetupLine')}
          action={<Button onClick={purchases.setup}>{t('kdSetupShort')}</Button>}
        />
      )}
    </div>
  )
}

// Question words as filters above the table.
function QuestionStrip({ words }: { words: { word: string; count: number }[] }) {
  const { t, locale, search, go, path } = usePage()
  if (!words.length) return null
  const max = Math.max(...words.map((w) => w.count))
  return (
    <div className="kd-words" role="group" aria-label={t('kdQuestionWord')}>
      {words.slice(0, 10).map((item) => (
        <Button
          key={item.word}
          variant="ghost"
          aria-pressed={search.kwWord === item.word}
          active={search.kwWord === item.word}
          onClick={() =>
            go(path, {
              ...search,
              kwWord: search.kwWord === item.word ? undefined : item.word,
              page: undefined,
            })
          }
        >
          <span>{item.word} …</span>
          <b>{item.count.toLocaleString(locale)}</b>
          <Meter value={item.count} total={max} tone="purple" />
        </Button>
      ))}
    </div>
  )
}

// Floating actions for the selected rows. The tool row above the table stays.
// Purchases appear only where they apply: metrics for selected rows without
// them, related keywords for the selected phrases.
function ActionBar({
  discovery,
  run,
  known,
  total,
  query,
  selection,
  select,
  purchases,
  notify,
  save,
}: {
  discovery: Discovery
  run: RunSummary
  known: Map<string, Row>
  total: number
  query: CandidateQuery
  selection: Selection
  select: (next: Selection) => void
  purchases: Purchases
  notify: (text: string) => void
  save: (tracked: boolean) => void
}) {
  const { t, locale, site } = usePage()
  const count = selection.all ? total : selection.keys.length
  const chosen = selection.keys.map((key) => known.get(key)).filter((row) => row !== undefined)
  const open = selection.all ? [] : chosen.filter((row) => !row.metrics).map((row) => row.key)
  const picked = selection.keys
  // Prices follow the selection after a short pause, not on every click.
  const [settled, setSettled] = useState({ open, picked })
  const joined = JSON.stringify([open, picked])
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const timer = setTimeout(() => setSettled({ open, picked }), 400)
    return () => clearTimeout(timer)
  }, [joined])
  const write = site.canStart
  const metrics: QuoteDiscovery | undefined = !write
    ? undefined
    : selection.all
      ? run.measured < run.candidates
        ? { kind: 'metrics' }
        : undefined
      : settled.open.length
        ? { kind: 'metrics', keys: settled.open.slice(0, runLimits.metricsPerOrder) }
        : undefined
  const related: QuoteDiscovery | undefined =
    // Related keywords of the selected rows (at most the seed limit per order).
    write && !selection.all && settled.picked.length
      ? {
          kind: 'related',
          modes: ['related', 'suggestions', 'ideas'],
          keys: settled.picked.slice(0, runLimits.seeds),
        }
      : undefined
  const metricsPrice = usePrice(discovery, run, metrics)
  const relatedPrice = usePrice(discovery, run, related)
  const [busy, setBusy] = useState<'copy' | 'export'>()
  // Picked rows were all seen on some page. "All" comes from the filtered export.
  async function selected(): Promise<Row[] | string> {
    if (!selection.all) return chosen
    return discovery.api.exportCsv(run.number, { ...query, page: 1 })
  }
  async function copy() {
    setBusy('copy')
    try {
      const rows = await selected()
      const text =
        typeof rows === 'string'
          ? csvRows(rows)
              .map((cells) => cells[0])
              .join('\n')
          : rows.map((row) => row.phrase).join('\n')
      await navigator.clipboard.writeText(text)
      notify(t('kdCopied', { count: count.toLocaleString(locale) }))
    } catch (error) {
      notify(t(errorLabel(error)))
    } finally {
      setBusy(undefined)
    }
  }
  async function download() {
    setBusy('export')
    try {
      const rows = await selected()
      const text = typeof rows === 'string' ? rows : toCsv(rows)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
      link.download = 'keywords-' + run.number + '-auswahl.csv'
      link.click()
      URL.revokeObjectURL(link.href)
    } catch (error) {
      notify(t(errorLabel(error)))
    } finally {
      setBusy(undefined)
    }
  }
  const actions: SelectionAction[] = []
  if (metrics)
    actions.push({
      id: 'metrics',
      label: t('kdLoadSelected', {
        count:
          metricsPrice.data?.purchased ??
          (selection.all ? run.candidates - run.measured : settled.open.length),
      }),
      short: t('kdBarMetrics'),
      icon: 'chart',
      price: metricsPrice.data && euro(metricsPrice.data.maximumCents, locale),
      priority: 1,
      busy: purchases.busy,
      run: () => purchases.start(metrics),
    })
  if (related)
    actions.push({
      id: 'related',
      label: t('kdRelatedSelected'),
      short: t('kdBarRelated'),
      icon: 'link',
      price: relatedPrice.data && euro(relatedPrice.data.maximumCents, locale),
      priority: 2,
      busy: purchases.busy,
      run: () => purchases.start(related),
    })
  if (write && !selection.all && settled.picked.length > 0)
    actions.push({
      id: 'fanout',
      label: t('kdAiSelected'),
      short: t('kdBarAi'),
      icon: 'bot',
      priority: 5,
      disabled: purchases.busy,
      run: () => purchases.start({ kind: 'fanout', keys: settled.picked.slice(0, runLimits.seeds) }),
    })
  if (write) {
    actions.push({
      id: 'track',
      label: t('kdTrack'),
      short: t('kdBarTrack'),
      icon: 'trend',
      priority: 3,
      run: () => save(true),
    })
    actions.push({
      id: 'save',
      label: t('kdSaveToList'),
      short: t('kdBarList'),
      icon: 'bookmark',
      priority: 4,
      run: () => save(false),
    })
  }
  actions.push(
    {
      id: 'copy',
      label: t('kdCopy'),
      short: t('kdCopy'),
      icon: 'copy',
      iconOnly: true,
      priority: 6,
      busy: busy === 'copy',
      disabled: busy !== undefined,
      run: () => {
        copy().catch(() => undefined)
      },
    },
    {
      id: 'export',
      label: t('kdExport'),
      short: t('kdExport'),
      icon: 'download',
      iconOnly: true,
      priority: 7,
      busy: busy === 'export',
      disabled: busy !== undefined,
      run: () => {
        download().catch(() => undefined)
      },
    },
  )
  return (
    <SelectionBar
      label={t('kdSelection')}
      count={t('kdSelectedShort', { count: count.toLocaleString(locale) })}
      extra={
        !selection.all &&
        total > selection.keys.length && (
          <Button
            variant="link"
            title={t('kdSelectAll', { count: total.toLocaleString(locale) })}
            onClick={() => select({ all: true, keys: [] })}
          >
            {t('kdSelectAllShort', { count: total.toLocaleString(locale) })}
          </Button>
        )
      }
      actions={actions}
      close={() => select({ all: false, keys: [] })}
      closeLabel={t('kdUnselect')}
      moreLabel={t('kdMoreActions')}
    />
  )
}

// The same columns as the server export, for a selection of known rows.
function cell(value: string | number | null | undefined) {
  if (value === null || value === undefined) return ''
  const text = String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text
  return /[",\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
}
function toCsv(rows: Row[]) {
  const head = 'keyword,volume,difficulty,cpc_minor,cpc_currency,intent,position,opportunity,sources'
  return [
    head,
    ...rows.map((r) =>
      [
        r.phrase,
        r.metrics?.volume,
        r.metrics?.difficulty,
        r.metrics?.cpc?.minor,
        r.metrics?.cpc?.currency,
        r.metrics?.intent,
        r.position?.position,
        r.opportunity,
        r.sources.join(' '),
      ]
        .map(cell)
        .join(','),
    ),
  ].join('\n')
}
// Rows of a CSV text without its head, quoted cells kept together.
function csvRows(text: string) {
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        value += '"'
        i++
      } else if (c === '"') quoted = false
      else value += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(value)
      value = ''
    } else if (c === '\n') {
      row.push(value)
      rows.push(row)
      row = []
      value = ''
    } else value += c
  }
  if (value || row.length) rows.push([...row, value])
  return rows.slice(1).map((cells) => cells.map((v) => v.replace(/^'(?=[=+\-@\t\r])/, '')))
}
