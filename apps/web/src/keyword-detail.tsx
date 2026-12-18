import { useEffect, useState } from 'react'
import { Button, Dialog, Field, Notice, PageHeader, Select } from '@crawlfoundry/ui'
import {
  KeywordId,
  KeywordStatus,
  type Detail,
  type KeywordChange,
  type KeywordRow,
} from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { Measure } from './keyword-dialogs.tsx'
import { KeywordOrderButton, useKeywordOrders } from './keyword-orders.tsx'
import { OrderStatus } from './keyword-library-orders.tsx'
import { ClickCard, DemandCard, MetricCards } from './keyword-detail-metrics.tsx'
import { SearchResults } from './keyword-detail-results.tsx'
import { HistoryCard, RelatedCard } from './keyword-detail-history.tsx'
import { stageTone } from './keyword-library-rail.tsx'
import { stageLabel } from './keyword-lists-rules.tsx'
import { useKeywordLists } from './keyword-lists-dialogs.tsx'
import { useKeywordTags } from './keyword-library-tags.tsx'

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

type Dialogs = 'choose' | 'metrics' | 'serp' | 'list' | 'tags' | 'delete'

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
  const change = (next: KeywordChange, after?: () => void) =>
    run(async () => {
      await client.modifyKeywords({ targets: [{ id: entry.id, version: entry.version }], change: next })
      after?.()
    })
  const stage = entry.status ?? 'backlog'
  const missing = entry.metrics?.value.volume == null
  const order = editable && (
    <KeywordOrderButton
      status={orders}
      rows={[entry]}
      tracking={search.origin === 'tracking'}
      disabled={pending || !!dialog}
    />
  )
  return (
    <div className="stack kl kd">
      <PageHeader
        lead={
          <Button
            variant="ghost"
            icon="left"
            className="icon-only"
            aria-label={t('kdBack', { name: backTitle })}
            title={t('kdBack', { name: backTitle })}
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
          <span className="kd-context">
            <span className={'kt-stage look-' + stageTone[stage]}>
              <i />
              {editable ? (
                <Select
                  label={t('klStageOf', { phrase: entry.phrase })}
                  value={stage}
                  disabled={pending}
                  options={KeywordStatus.options.map((s) => ({ value: s, label: t(stageLabel[s]) }))}
                  change={(status) => change({ type: 'status', status })}
                />
              ) : (
                t(stageLabel[stage])
              )}
            </span>
            <Tags row={entry} />
          </span>
        }
        actions={
          <>
            <OrderStatus status={orders} />
            {editable && (
              <>
                <Button
                  icon="trend"
                  disabled={pending}
                  aria-pressed={entry.tracked}
                  onClick={() => change({ type: 'track', enabled: !entry.tracked })}
                >
                  {t(entry.tracked ? 'kdTracked' : 'kdTrack')}
                </Button>
                <Button icon="list" disabled={pending} onClick={() => open('list')}>
                  {t('kdList')}
                </Button>
                <Button icon="tag" disabled={pending} onClick={() => open('tags')}>
                  {t('klTags')}
                </Button>
                {!missing && order}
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
                  aria-label={t('kdDelete')}
                  title={t('kdDelete')}
                  disabled={pending}
                  onClick={() => open('delete')}
                />
              </>
            )}
          </>
        }
      />
      {problem}
      <MetricCards row={entry} enrich={missing ? order : undefined} />
      <div className="kd-two">
        <DemandCard row={entry} />
        <ClickCard row={entry} />
      </div>
      <SearchResults data={data} id={entry.id} phrase={entry.phrase} />
      <div className="kd-two">
        <HistoryCard data={data} />
        <RelatedCard row={entry} />
      </div>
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
      {dialog === 'delete' && (
        <Dialog title={t('kdDelete')} closeLabel={t('close')} close={() => open(null)}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              change({ type: 'delete', confirmed: true }, () => openSite(site, back))
            }}
          >
            <p>{t('kdDeleteConfirm', { phrase: entry.phrase })}</p>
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
    <Dialog title={t('kdListTitle')} closeLabel={t('close')} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          const list = chosen.trim()
          if (list) change({ type: 'add', list }, close)
        }}
      >
        {row.lists.length > 0 && (
          <ul className="kd-chips" aria-label={t('kdInLists')}>
            {row.lists.map((list) => (
              <li key={list}>
                {list}
                <Button
                  variant="ghost"
                  icon="close"
                  className="icon-only"
                  aria-label={t('kdListRemove', { list })}
                  disabled={busy || !manual.some((l) => l.name === list)}
                  onClick={() => change({ type: 'remove', list })}
                />
              </li>
            ))}
          </ul>
        )}
        {open.length > 0 ? (
          <Select
            label={t('kdListChoose')}
            value={chosen}
            options={open.map((l) => ({ value: l.name, label: l.name }))}
            change={setName}
          />
        ) : (
          <Field label={t('kdListNew')} value={name} change={setName} maxLength={80} />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" icon="plus" disabled={busy || !chosen.trim()}>
            {t('kdListAdd')}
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
    <Dialog title={t('klTags')} closeLabel={t('close')} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          const tag = name.trim()
          if (tag) change({ type: 'tag', tag }, () => setName(''))
        }}
      >
        {own.length > 0 && (
          <ul className="kd-chips" aria-label={t('klTags')}>
            {own.map((tag) => (
              <li key={tag}>
                {tag}
                <Button
                  variant="ghost"
                  icon="close"
                  className="icon-only"
                  aria-label={t('kdTagRemove', { tag })}
                  disabled={busy}
                  onClick={() => change({ type: 'untag', tag })}
                />
              </li>
            ))}
          </ul>
        )}
        <Field label={t('kdTagNew')} value={name} change={setName} maxLength={40} />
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
            {t('kdTagAdd')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
