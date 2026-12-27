import { useEffect, useState } from 'react'
import { Icon, Button, Dialog, Field, Notice, PageHeader, Segments, Select } from '@crawlfoundry/ui'
import {
  DataSupplier,
  supplierNames,
  type KeywordDataQuoteRequest,
} from '@crawlfoundry/contracts/data-suppliers'
import {
  KeywordId,
  type Detail,
  type KeywordChange,
  type KeywordRow,
} from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { Measure } from './keyword-dialogs.tsx'
import { OrderWindow, useKeywordOrders } from './keyword-orders.tsx'
import { PricedOrder } from './keyword-library-price.tsx'
import { DataOrder } from './keyword-data-order.tsx'
import { comparableDays, daysApart, isSecond, supplierOf } from './supplier-reading.ts'
import { OrderStatus } from './keyword-library-orders.tsx'
import { ClickCard, DemandCard, MetricCards, type SuppliedValues } from './keyword-detail-metrics.tsx'
import { SearchResults } from './keyword-detail-results.tsx'
import { HistoryCard, RelatedCard } from './keyword-detail-history.tsx'
import { useStages } from './keyword-library-stages.ts'
import { useKeywordLists } from './keyword-lists-dialogs.tsx'
import { useKeywordTags } from './keyword-library-tags.tsx'
import { PlanningDialog } from './keyword-planning.tsx'
import { useBinned } from './trash-api.ts'

export function KeywordDetail() {
  const { t, search } = usePage()
  const id = KeywordId.safeParse(search.term)
  if (id.success) return <LoadDetail id={id.data} key={id.data} />
  return <Notice title={t('notAvailable')} />
}
function LoadDetail({ id }: { id: KeywordId }) {
  const { client, site } = usePage()
  // The revision refresh remounts Details. Keep the receipt on the keyed keyword page.
  const [saved, notice] = useState(false)
  const query = useSiteQuery(['keyword', id], async (signal) => {
    const data = await client.keyword(id, signal)
    if (data.workspaceId !== site.workspaceId || data.entry.id !== id)
      throw new RequestError('forbidden')
    return data
  })
  return (
    <ResultPanel query={query}>
      {(data) => <Details data={data} saved={saved} notice={notice} />}
    </ResultPanel>
  )
}

type Dialogs = 'choose' | 'metrics' | 'serp' | 'list' | 'tags' | 'plan' | 'delete'

const requestFor = (
  { id }: KeywordRow,
  source: KeywordDataQuoteRequest['source'],
  fresh: boolean,
): KeywordDataQuoteRequest => ({
  ...{ source, fresh, fillGaps: false },
  selection: { kind: 'ids', ids: [id] },
})

// Whose values the page shows. both: two suppliers are connected.
function suppliedView(data: Detail, picked: DataSupplier | 'both' | undefined, both: boolean) {
  const { entry } = data
  const reading = entry.metrics
  const measured = data.suppliers
  const automatic = (reading && supplierOf(reading)) ?? measured?.leading ?? 'dataforseo'
  const view = measured && (picked ?? automatic)
  const main = view === 'both' ? measured!.leading : (view ?? automatic)
  const beside: DataSupplier = main === 'dataforseo' ? 'seranking' : 'dataforseo'
  const own = measured?.[main][0]
  const row = own ? { ...entry, metrics: own } : entry
  const other = measured?.[beside][0]
  const shown = measured ? { ...data, metricsHistory: measured[main] } : data
  // A supplier is named only where two are at hand.
  const values: SuppliedValues | undefined =
    measured || (both && isSecond(reading))
      ? { other, both: view === 'both', filled: !measured }
      : undefined
  // Both on display: the leading one is refreshed first, or the other one once it is too old.
  const old = !!own && !!other && daysApart(own, other) > comparableDays
  const target = view === 'both' && old && own.observedAt > other.observedAt ? beside : main
  const replaced = measured ? measured[target][0] : reading
  const comparable = !!reading && supplierOf(reading) !== undefined
  const source: KeywordDataQuoteRequest['source'] = comparable || measured ? target : 'leading'
  return {
    ...{ measured, view, main, beside, own, other, row, shown, values, replaced, comparable },
    source,
  }
}
type Supplied = ReturnType<typeof suppliedView>

// The same place offers further values first and then the choice between both.
function Compare({
  entry,
  supplied: { measured, view, main, beside, comparable },
  orders,
  disabled,
  pick,
}: {
  entry: KeywordRow
  supplied: Supplied
  orders: ReturnType<typeof useKeywordOrders>
  disabled: boolean
  pick: (value: DataSupplier | 'both') => void
}) {
  const { t, site } = usePage()
  if (measured)
    return (
      <Segments
        label={t('dvsWhose')}
        value={view ?? main}
        change={pick}
        options={[
          ...DataSupplier.options.map((value) => ({ value, label: supplierNames[value] })),
          { value: 'both' as const, label: t('dvsBoth') },
        ]}
      />
    )
  const offered = site.canStart && orders.figures && comparable
  if (!offered || (beside === 'dataforseo' && !orders.data?.enabled)) return null
  return (
    <DataOrder
      status={orders}
      request={requestFor(entry, beside, false)}
      rows={[entry]}
      label={t('kdoCompare')}
      title={t('kdoCompareTitle')}
      variant="ghost"
      icon="compare"
      stays={entry.metrics?.observedAt}
      disabled={disabled}
    />
  )
}

function AsOf({ supplied: { own, other, view } }: { supplied: Supplied }) {
  const { t, locale } = usePage()
  if (!own || !other) return null
  const day = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  return (
    <p className="sub">
      {view === 'both'
        ? t('dvsAsOfTwo', { date: day(own.observedAt), other: day(other.observedAt) })
        : t('dvsAsOf', { date: day(own.observedAt) })}
    </p>
  )
}

// The keyword as one page: head with every action, four figure cards, demand
// and click potential, the stored search results as a list or as Google shows
// them, then history and related keywords. Missing figures show a dash.
function Details({
  data,
  saved,
  notice,
}: {
  data: Detail
  saved: boolean
  notice: (value: boolean) => void
}) {
  const { t, client, site, openSite, search } = usePage()
  const [resultsOpen, results] = useState(false)
  const { run, problem, pending } = useCommand()
  const [dialog, open] = useState<Dialogs | null>(null)
  const entry = data.entry
  const orders = useKeywordOrders(true)
  const editable = site.canStart
  const back =
    search.origin === 'tracking'
      ? '/rankings'
      : search.origin === 'research'
        ? '/keywords'
        : '/datenbank'
  const backTitle = t(
    back === '/rankings' ? 'rankings' : back === '/keywords' ? 'keywordResearch' : 'keywordLibrary',
  )
  const binned = useBinned()
  const change = (next: KeywordChange, after?: () => void) =>
    run(async () => {
      const { trash } = await client.modifyKeywords({
        targets: [{ id: entry.id, version: entry.version }],
        change: next,
      })
      if (trash) binned({ kind: 'keywords.keyword', entries: [trash], name: entry.phrase })
      after?.()
    })
  const stage = entry.status ?? 'backlog'
  const stages = useStages()
  const missing = entry.metrics?.value.volume == null
  const [picked, pick] = useState<DataSupplier | 'both'>()
  const both = orders.figures && orders.data?.enabled === true
  const supplied = suppliedView(data, picked, both)
  const { row, shown, values } = supplied
  const order = editable && (
    <PricedOrder
      status={orders}
      rows={[entry]}
      tracking={search.origin === 'tracking'}
      disabled={pending || !!dialog}
      label={orders.figures ? t('koRequest') : undefined}
    />
  )
  const refresh =
    editable && orders.figures && search.origin !== 'tracking' ? (
      <DataOrder
        status={orders}
        request={requestFor(entry, supplied.source, true)}
        rows={[entry]}
        label={t('kdoRefresh')}
        variant="plain"
        replaces={supplied.replaced?.observedAt}
        other={orders.allowed ? () => results(true) : undefined}
        disabled={pending || !!dialog}
      />
    ) : (
      order
    )
  // With the choice of the supplier in the head the other tools shrink to their icon.
  const tool = (label: string) =>
    orders.figures ? { className: 'icon-only', 'aria-label': label, title: label } : { children: label }
  return (
    <div className="stack kl kp">
      <PageHeader
        lead={
          <Button
            variant="ghost"
            icon="left"
            className="icon-only"
            aria-label={t('kpBack', { name: backTitle })}
            title={t('kpBack', { name: backTitle })}
            onClick={() =>
              openSite(site, back, {
                page: search.page,
                kwFilter: search.kwFilter,
                kwPreset: search.kwPreset,
                rnDepth: search.origin === 'tracking' ? search.rnDepth : undefined,
              })
            }
          />
        }
        title={<bdi>{entry.phrase}</bdi>}
        context={
          <span className="kp-context">
            {editable ? (
              <Select
                className={'kt-stage look-' + stages.tone(stage)}
                face={
                  <>
                    <i />
                    {stages.label(stage)}
                    <Icon name="expand" />
                  </>
                }
                label={t('klStageOf', { phrase: entry.phrase })}
                value={stage}
                disabled={pending}
                options={stages.options}
                change={(status) => change({ type: 'status', status })}
              />
            ) : (
              <span className={'kt-stage look-' + stages.tone(stage)}>
                <i />
                {stages.label(stage)}
              </span>
            )}
            <Tags row={entry} />
          </span>
        }
        actions={
          <>
            {!missing && (
              <Compare
                entry={entry}
                supplied={supplied}
                orders={orders}
                disabled={pending || !!dialog}
                pick={pick}
              />
            )}
            <OrderStatus status={orders} />
            {editable && (
              <>
                <Button
                  icon="trend"
                  disabled={pending}
                  aria-pressed={entry.tracked}
                  onClick={() => change({ type: 'track', enabled: !entry.tracked })}
                  {...tool(t(entry.tracked ? 'kpTracked' : 'kpTrack'))}
                />
                <Button
                  icon="list"
                  disabled={pending}
                  onClick={() => open('list')}
                  {...tool(t('kpList'))}
                />
                <Button
                  icon="tag"
                  disabled={pending}
                  onClick={() => open('tags')}
                  {...tool(t('klTags'))}
                />
                <Button
                  icon="target"
                  disabled={pending}
                  onClick={() => open('plan')}
                  {...tool(t('klGroupPlanning'))}
                />
                {!missing && refresh}
                <Button
                  variant="ghost"
                  icon="edit"
                  className="icon-only"
                  aria-label={t('klMeasurements')}
                  title={t('klMeasurements')}
                  disabled={pending}
                  onClick={() => open('choose')}
                />
                <Button
                  variant="ghost"
                  icon="trash"
                  className="icon-only"
                  aria-label={t('kpDelete')}
                  title={t('kpDelete')}
                  disabled={pending}
                  onClick={() => open('delete')}
                />
              </>
            )}
          </>
        }
      />
      {dialog !== 'plan' && problem}
      <MetricCards row={row} data={shown} values={values} enrich={missing ? order : undefined} />
      <div className="kp-two">
        <DemandCard row={row} values={values} />
        <ClickCard row={row} />
      </div>
      <SearchResults data={data} id={entry.id} phrase={entry.phrase} />
      <div className="kp-two">
        <HistoryCard data={data} />
        <RelatedCard row={entry} />
      </div>
      <AsOf supplied={supplied} />
      {resultsOpen && <OrderWindow status={orders} rows={[entry]} close={() => results(false)} />}
      {saved && <Receipt close={() => notice(false)} />}
      {dialog === 'choose' && (
        <Dialog title={t('klMeasurements')} closeLabel={t('close')} close={() => open(null)}>
          <div className="stack">
            <p>{t('klRecorded')}</p>
            <div className="actions">
              <Button icon="edit" onClick={() => open('metrics')}>
                {t('kwAddMetrics')}
              </Button>
              <Button icon="list" onClick={() => open('serp')}>
                {t('kwAddSerp')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {(dialog === 'metrics' || dialog === 'serp') && (
        <Measure
          entry={entry}
          kind={dialog}
          close={() => open(null)}
          done={() => {
            open(null)
            notice(true)
          }}
        />
      )}
      {dialog === 'list' && (
        <ListDialog row={entry} busy={pending} change={change} close={() => open(null)} />
      )}
      {dialog === 'tags' && (
        <TagDialog row={entry} busy={pending} change={change} close={() => open(null)} />
      )}
      {dialog === 'plan' && (
        <PlanningDialog
          row={entry}
          busy={pending}
          problem={problem}
          change={change}
          close={() => open(null)}
        />
      )}
      {dialog === 'delete' && (
        <Dialog title={t('kpDelete')} closeLabel={t('close')} close={() => open(null)}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              change({ type: 'delete', confirmed: true }, () => openSite(site, back))
            }}
          >
            <p>{t('kpDeleteConfirm', { phrase: entry.phrase })}</p>
            {problem}
            <div className="actions end">
              <Button onClick={() => open(null)}>{t('cancel')}</Button>
              <Button variant="primary" type="submit" icon="trash" disabled={pending}>
                {t('klDelete')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  )
}

// A short confirmation at the foot of the window that fades after a while.
function Receipt({ close }: { close: () => void }) {
  const { t } = usePage()
  useEffect(() => {
    const timer = window.setTimeout(close, 6000)
    return () => window.clearTimeout(timer)
  }, [close])
  return (
    <span className="kl-toast" role="status">
      {t('kwMeasured')}
    </span>
  )
}

function Tags({ row }: { row: KeywordRow }) {
  const tags = useKeywordTags(!!row.tags?.length)
  const color = new Map(tags.data?.tags.map((g) => [g.name, g.color]) ?? [])
  if (!row.tags?.length) return null
  return (
    <span className="kt-tags">
      {row.tags.map((tag) => (
        <span key={tag} className={'kt-tag look-' + (color.get(tag) ?? 'slate')}>
          {tag}
        </span>
      ))}
    </span>
  )
}

type Change = (next: KeywordChange, after?: () => void) => void
function ListDialog({
  row,
  busy,
  change,
  close,
}: {
  row: KeywordRow
  busy: boolean
  change: Change
  close: () => void
}) {
  const { t } = usePage()
  const lists = useKeywordLists()
  const manual = (lists.data?.lists ?? []).filter((l) => l.mode === 'manual')
  const open = manual.filter((l) => !row.lists.includes(l.name))
  const [name, setName] = useState('')
  const chosen = name || open[0]?.name || ''
  return (
    <Dialog title={t('kpListTitle')} closeLabel={t('close')} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          const list = chosen.trim()
          if (list) change({ type: 'add', list }, close)
        }}
      >
        {row.lists.length > 0 && (
          <ul className="kp-chips" aria-label={t('kpInLists')}>
            {row.lists.map((list) => (
              <li key={list}>
                {list}
                <Button
                  variant="ghost"
                  icon="close"
                  className="icon-only"
                  aria-label={t('kpListRemove', { list })}
                  disabled={busy || !manual.some((l) => l.name === list)}
                  onClick={() => change({ type: 'remove', list })}
                />
              </li>
            ))}
          </ul>
        )}
        {open.length > 0 ? (
          <Select
            label={t('kpListChoose')}
            value={chosen}
            options={open.map((l) => ({ value: l.name, label: l.name }))}
            change={setName}
          />
        ) : (
          <Field entry label={t('kpListNew')} value={name} change={setName} maxLength={80} />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" icon="plus" disabled={busy || !chosen.trim()}>
            {t('kpListAdd')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function TagDialog({
  row,
  busy,
  change,
  close,
}: {
  row: KeywordRow
  busy: boolean
  change: Change
  close: () => void
}) {
  const { t } = usePage()
  const tags = useKeywordTags()
  const own = row.tags ?? []
  const offered = (tags.data?.tags ?? []).filter((g) => !own.includes(g.name))
  const [name, setName] = useState('')
  return (
    <Dialog title={t('klTags')} closeLabel={t('close')} close={close} settled={!name.trim()}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          const tag = name.trim()
          if (tag) change({ type: 'tag', tag }, () => setName(''))
        }}
      >
        {own.length > 0 && (
          <ul className="kp-chips" aria-label={t('klTags')}>
            {own.map((tag) => (
              <li key={tag}>
                {tag}
                <Button
                  variant="ghost"
                  icon="close"
                  className="icon-only"
                  aria-label={t('kpTagRemove', { tag })}
                  disabled={busy}
                  onClick={() => change({ type: 'untag', tag })}
                />
              </li>
            ))}
          </ul>
        )}
        <Field entry label={t('kpTagNew')} value={name} change={setName} maxLength={40} />
        {offered.length > 0 && (
          <div className="kl-choices">
            {offered.slice(0, 12).map((g) => (
              <Button
                key={g.id}
                variant="ghost"
                disabled={busy}
                onClick={() => change({ type: 'tag', tag: g.name })}
              >
                <i className={'kr-dot look-' + g.color} />
                {g.name}
              </Button>
            ))}
          </div>
        )}
        <div className="actions end">
          <Button onClick={close}>{t('close')}</Button>
          <Button variant="primary" type="submit" icon="plus" disabled={busy || !name.trim()}>
            {t('kpTagAdd')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
