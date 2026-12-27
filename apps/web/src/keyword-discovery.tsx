import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Button,
  Icon,
  Loading,
  Notice,
  PageHeader,
  Panel,
  Select,
  State,
  CardEmpty,
  SuggestField,
} from '@crawlfoundry/ui'
import {
  liveMinimum,
  type DiscoveryLanguage,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { orderTopics, readSeeds, regionOptions } from '@crawlfoundry/contracts/research'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { errorLabel, missingSource, RequestError } from './api.ts'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteOptions } from './site-options.ts'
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
  useStarts,
  useTopics,
  withoutModels,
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
  onlyQuick,
  quickOf,
  type Row,
} from './keyword-discovery-view.ts'
import { euro } from './order-money.tsx'
import { ActionBar, withExceptions } from './keyword-discovery-actions.tsx'
import { useResearchTown } from './keyword-discovery-local.tsx'
import { KeywordDatabaseLink } from './keyword-database-link.tsx'
import { useResearchTabs } from './research-tabs.ts'
import { SearchTrends } from './search-trends.tsx'

// Keyword research: free sources right after a search, paid expansions one by one,
// every run addressed by its number (…/keywords/r/<n>).
export function KeywordDiscovery() {
  const { search } = usePage()
  return search.kwView === 'trends' ? <SearchTrends /> : <Research />
}

type Region = { market: Preferences['market']; language: DiscoveryLanguage }
const regionValue = (r: Region) => r.market + ':' + r.language
function Research() {
  const page = usePage()
  const { t, search, go, path, href, site } = page
  const discovery = useDiscovery()
  const tabs = useResearchTabs('ideas')
  const number = search.kwRun
  const runs = useRuns(discovery)
  const run = useRun(discovery, number)
  const current = run.data
  const base = candidateQuery(search)
  const candidates = useCandidates(discovery, current, base)
  const topics = useTopics(discovery, current)
  const topicList = orderTopics(topics.data?.topics ?? []).slice(0, 60)
  const topicNames = new Map((topics.data?.topics ?? []).map((topic) => [topic.id, topic.name]))
  // Phrases chosen on the start page start the free research as its seeds.
  const [basis, setBasis] = useState<string[]>()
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
  const scopeKey = JSON.stringify([number, { ...base, page: undefined }])
  useEffect(() => {
    select(noSelection)
  }, [scopeKey])
  useEffect(() => {
    setDetail(undefined)
    known.current.clear()
  }, [number])
  const collecting = isCollecting(current)
  const models = useModels(discovery, site.canStart && !!current)
  const rows = candidates.data?.rows ?? []
  const last =
    candidates.data && !candidates.isPlaceholderData && !rows.length
      ? Math.ceil(candidates.data.total / candidates.data.pageSize)
      : undefined
  useEffect(() => {
    if (last && last < (search.page ?? 1))
      go(path, { ...search, page: last === 1 ? undefined : last }, true)
  }, [go, last, path, search])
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
  function renderResults() {
    return (
      current && (
        <Panel className="kd-results">
          <FilterBar
            total={candidates.data?.total}
            counts={candidates.data?.counts}
            hidden={current.hidden}
            topics={topicList}
            place={town.choice}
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
              town={town}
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
                note={t(withoutModels(models.data) ? 'kdAiOffText' : 'kdAiEmptyHint')}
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
            basis={basis}
            taken={() => setBasis(undefined)}
          />
          {!current && <StartPage discovery={discovery} research={setBasis} />}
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
          buy={(key, preview) => {
            setDetail(undefined)
            purchases.start({ kind: 'metrics', keys: [key] }, preview)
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
          query={withExceptions(base, selection)}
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

// The purchases with their receipts and, inside a run, deleting it. They stand left of what
// every tab of the research has, so changing the tab moves nothing.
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
  return (
    <>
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
      {open && managesSite(data, site) && (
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

function SearchPanel({
  discovery,
  run,
  purchases,
  primary,
  basis,
  taken,
}: {
  discovery: Discovery
  run: RunSummary | undefined
  purchases: Purchases
  primary: boolean
  // Phrases chosen elsewhere on the page: they fill the field and start the search.
  basis: string[] | undefined
  // The phrases are taken once. This panel mounts again for the new run, and a
  // basis left standing would start the next run from there, without end.
  taken: () => void
}) {
  const { t, locale, go, site, filterText } = usePage()
  const options = useSiteOptions()
  const refresh = useRefresh(discovery)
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
  // A start answers late. Once this panel is gone (the user moved on, or the run
  // opened), the answer must not navigate any more.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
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
      if (mounted.current) go('/keywords', { site: site.workspaceId, kwRun: created.number })
      else refresh()
    } catch (failure) {
      if (mounted.current) setError(failure)
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (!basis?.length) return
    taken()
    const next = basis.join(', ')
    setText(next)
    setTyped(false)
    submit(next).catch(() => undefined)
  }, [basis])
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
  const metrics = usePrice(discovery, run, write && run?.candidates ? { kind: 'metrics' } : undefined)
  const pending = metrics.data?.purchased
  const related = usePrice(discovery, run, write ? relatedRequest : undefined)
  const chosen = defaultModels(models.data?.models ?? [])
  const fanout = usePrice(
    discovery,
    run,
    write && chosen.length ? { kind: 'fanout', scope: 'compact', models: chosen } : undefined,
  )
  const competitor = useCompetitorPrice(discovery, run, write)
  const setup = missingSource(metrics.error) || missingSource(related.error)
  return { metrics, related, fanout, competitor, setup, pending, models }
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
  const early = useModels(discovery, site.canStart && !run)
  const models = run ? prices.models.data : early.data
  const cheapest = models?.models.reduce<number | null>(
    (low, m) => (low === null || m.maximumCents < low ? m.maximumCents : low),
    null,
  )
  const noModels = withoutModels(models)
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
      text:
        prices.metrics.data?.blocked === 'pending'
          ? t('kdMetricsPending')
          : prices.metrics.data?.metrics?.outdated
            ? t('kdMetricSplit', prices.metrics.data.metrics)
            : prices.pending !== undefined
              ? t('kdMetricsText', { count: prices.pending })
              : t('kdMetricsTextStart'),
      price: prices.metrics.data ? euro(prices.metrics.data.maximumCents, locale) : t('kdPriceLater'),
      ...(run?.candidates && prices.pending !== 0
        ? { start: () => purchases.start({ kind: 'metrics' }, prices.metrics.data) }
        : {}),
    },
    {
      id: 'related',
      icon: 'link',
      title: t('kdRelated'),
      text: t('kdRelatedText'),
      price: prices.related.data ? euro(prices.related.data.maximumCents, locale) : t('kdPriceLater'),
      start: () => purchases.start(relatedRequest, prices.related.data),
    },
    {
      id: 'competitor',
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
      icon: 'bot',
      title: t('kdAi'),
      text: t(noModels ? 'kdAiOffText' : 'kdAiText'),
      price: noModels
        ? t('kdAiOff')
        : prices.fanout.data
          ? euro(prices.fanout.data.maximumCents, locale)
          : cheapest !== null && cheapest !== undefined
            ? t('kdFrom', { price: euro(cheapest, locale) })
            : t('kdPriceLater'),
      ...(noModels ? {} : { start: () => purchases.start(fanoutBase) }),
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
          tone="blue"
          icon="plug"
          title={t('kdSetupLine')}
          action={<Button onClick={purchases.setup}>{t('kdSetupShort')}</Button>}
        />
      )}
    </div>
  )
}
