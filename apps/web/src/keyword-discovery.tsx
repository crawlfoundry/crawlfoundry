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
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteOptions } from './site-options.ts'
import {
  isCollecting,
  unavailable,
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
  regionOptions,
  type Row,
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
  const current = run.data
  const base = candidateQuery(search)
  const candidates = useCandidates(discovery, current, base)
  const topics = useTopics(discovery, current)
  const topicList = [...(topics.data?.topics ?? [])].sort((a, b) => b.count - a.count).slice(0, 60)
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
  const rows = candidates.data?.rows ?? []
  // Rows seen on any page of this run, so a selection across pages can be copied.
  const known = useRef(new Map<string, Row>())
  for (const row of rows) known.current.set(row.key, row)
  const missing = run.error instanceof RequestError && run.error.code === 'not_found'
  const forbidden = runs.error instanceof RequestError && runs.error.code === 'forbidden'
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
            basis={basis}
            taken={() => setBasis(undefined)}
          />
          {!current && <StartPage discovery={discovery} research={setBasis} />}
          {notice && <ToastLine toast={{ text: notice }} close={() => setNotice(undefined)} />}
          {current && (
            <Panel className="kd-results">
              <FilterBar
                total={candidates.data?.total}
                counts={candidates.data?.counts}
                topics={topicList}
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
                ) : quickOf(search) === 'ai' && onlyQuick(search) ? (
                  <State
                    icon="bot"
                    title={t('kdAiEmpty')}
                    description={t('kdAiEmptyHint')}
                    action={
                      site.canStart && (
                        <Button icon="bot" onClick={() => purchases.start(fanoutBase)}>
                          {t('kdAskModels')}
                        </Button>
                      )
                    }
                  />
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
                    topics={topicNames}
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
          )}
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
          tone="amber"
          icon="plug"
          title={t('kdSetupLine')}
          action={<Button onClick={purchases.setup}>{t('kdSetupShort')}</Button>}
        />
      )}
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
