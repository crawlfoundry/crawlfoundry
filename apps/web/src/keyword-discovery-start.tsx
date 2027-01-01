import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Loading,
  Notice,
  Pager,
  Panel,
  SelectionBar,
  CardEmpty,
  type Column,
  TextArea,
} from '@crawlfoundry/ui'
import {
  RunName,
  runLimits,
  type RunListItem,
  type StartMarket,
  type StartQuery,
} from '@crawlfoundry/contracts/keyword-discovery'
import { KeywordNote } from '@crawlfoundry/contracts/keywords'
import { startQueries } from '@crawlfoundry/contracts/research'
import { errorLabel, RequestError } from './api.ts'
import { managesSite } from './automation-api.ts'
import { usePage, type Route, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import {
  useRefresh,
  useResearchOpen,
  useRunPage,
  useStarts,
  type Discovery,
} from './keyword-discovery-data.ts'
import { pagerText } from './keyword-discovery-table.tsx'
import { euro } from './order-money.tsx'
import { useSource } from './overview-sources.ts'
import { useConnect } from './connect-visit.ts'
import { RunTitle, runName } from './run-title.tsx'
import { useSiteOptions } from './site-options.ts'
import { useBinned } from './trash-api.ts'

// A workspace keeps the newest runs only (server rule). The next new run then
// removes the oldest one that is not pinned and has no open purchases.
export const keptRuns = runLimits.kept
// Both cards of the start page show the same number of rows, so they end level:
// ten at most, and the Search Console card follows the runs down to six.
const perPage = 10
const fewest = 6
// The seeds of one research. Each one is expanded through Google suggestions.
const seedLimit = runLimits.seeds
// Start page below the search: earlier runs on the left, the Search Console
// queries of the website on the right. Both cards share one height.
export function StartPage({
  region,
  discovery,
  research,
}: {
  discovery: Discovery
  region: StartMarket
  // Starts the free research with these phrases as seeds.
  research: (phrases: string[]) => void
}) {
  const [runs, setRuns] = useState(0)
  return (
    <div className="kd-start">
      <EarlierRuns discovery={discovery} shown={setRuns} />
      <FromSearchConsole
        discovery={discovery}
        key={region.market + region.language}
        region={region}
        research={research}
        perPage={runs ? Math.min(perPage, Math.max(fewest, runs)) : perPage}
      />
    </div>
  )
}

export function EarlierRuns({
  discovery,
  shown,
  title,
  place = (kwRun) => ['/keywords', { kwRun }],
  hideEmpty = false,
}: {
  discovery: Discovery
  // Reports the number of listed runs, so the other card shows as many rows.
  shown?: (rows: number) => void
  title?: string
  // Where a run opens. The questions of AI visibility show the same runs in their own way.
  place?: (run: number) => readonly [Route, Search]
  // Alone on a page the card has nothing to say without a run.
  hideEmpty?: boolean
}) {
  const { t, locale, go, href, site, data } = usePage()
  const canDelete = managesSite(data, site)
  const [page, setPage] = useState(1)
  const [deleting, setDeleting] = useState<number>()
  const [editing, setEditing] = useState<RunListItem>()
  const runs = useRunPage(discovery, page, perPage)
  const list = runs.data?.runs ?? []
  const total = runs.data?.total ?? 0
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  // Country and language of a run. In the row only what differs from the website.
  const usual = useSiteOptions()
  const region = (run: RunListItem, known?: { market: string; language: string }) => [
    ...(run.market === known?.market ? [] : [names.of(run.market) ?? run.market]),
    ...(run.language === known?.language ? [] : [languages.of(run.language) ?? run.language]),
  ]
  const link = (number: number) => {
    const [route, query] = place(number)
    const target = { ...query, site: site.workspaceId }
    return { href: href(route, target), onClick: () => go(route, target) }
  }
  const pages = Math.max(1, Math.ceil(total / perPage))
  // After deleting the last row of the last page, step back one page.
  useEffect(() => {
    if (runs.data && !list.length && page > 1) setPage(Math.min(page - 1, pages))
  }, [runs.data, list.length, page, pages])
  useEffect(() => shown?.(list.length), [list.length])
  if (hideEmpty && !total && !runs.isError) return null
  return (
    <Panel title={title ?? t('kdEarlier')} className={'kd-earlier' + (canDelete ? ' manage' : '')}>
      {runs.isError ? (
        <LoadProblem query={runs} />
      ) : !runs.data ? (
        <Loading label={t('loading')} />
      ) : !list.length && page === 1 ? (
        // The search field above is the first step, so the card carries no button.
        // Both cards of the start page share the same quiet form.
        <CardEmpty height={300} text={t('kdNoRuns')} />
      ) : (
        <>
          {/* Column names once, as high as the table head of the other card. */}
          <div className="kd-run-head" aria-hidden="true">
            <span>{t('kdRunName')}</span>
            <span className="kd-run-count">{t('kdRunKeywords')}</span>
            <span className="kd-run-count kd-run-measured">{t('kdRunMeasured')}</span>
            <span className="kd-run-count">{t('kdRunSpent')}</span>
          </div>
          <ul className="kd-run-list">
            {list.map((run) => (
              <li key={run.number}>
                <Button variant="row" {...link(run.number)}>
                  <span className="kd-run-main">
                    <strong>
                      <RunTitle run={run} />
                    </strong>
                    <span className="sr">{runName(run).hidden.join(', ')}</span>
                    <span className="sub" title={['#' + run.number, ...region(run)].join(' · ')}>
                      {run.pinned && (
                        <>
                          <Icon name="pin" />
                          <span className="sr">{t('kdPinned')} </span>
                        </>
                      )}
                      {[
                        when.format(run.createdAt),
                        ...region(run, usual.data ?? (usual.isPending ? run : undefined)),
                      ].join(' · ')}
                      {run.state === 'collecting' && (
                        <span className="kd-run-busy">
                          {' '}
                          · <Icon name="loading" />
                          {t('kdRunCollecting')}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="kd-run-count">
                    <b>{run.candidates.toLocaleString(locale)}</b>
                    <span className="sr">{t('kdRunKeywords')}</span>
                  </span>
                  <span className="kd-run-count kd-run-measured">
                    <b>{run.withVolume.toLocaleString(locale)}</b>
                    <span className="sr">{t('kdRunMeasured')}</span>
                  </span>
                  <span className="kd-run-count">
                    <b>{run.spentCents ? euro(run.spentCents, locale) : '–'}</b>
                    <span className="sr">{t('kdRunSpent')}</span>
                  </span>
                </Button>
                {site.canStart && (
                  <Button
                    variant="ghost"
                    icon="edit"
                    className="icon-only"
                    aria-label={t('kdEditRun', { number: run.number })}
                    title={t('kdEditRun', { number: run.number })}
                    onClick={() => setEditing(run)}
                  />
                )}
                {canDelete && (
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
              pageSize={perPage}
              total={total}
              sizes={[perPage]}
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
      {editing && <EditRun discovery={discovery} run={editing} close={() => setEditing(undefined)} />}
    </Panel>
  )
}

// Queries the website already gets impressions or clicks for, from the stored
// Search Console data. Chosen rows start a free research as its seeds: the page
// or every row can be chosen, the selection stays while paging, and a research
// takes the chosen rows with the most clicks up to its seed limit.
function FromSearchConsole({
  region,
  discovery,
  research,
  perPage,
}: {
  discovery: Discovery
  research: (phrases: string[]) => void
  region: StartMarket
  perPage: number
}) {
  const { t, locale, site } = usePage()
  const starts = useStarts(discovery, true, region)
  const source = useSource('googleSearch')
  const refresh = useRefresh(discovery)
  const [wanted, setPage] = useState(1)
  const [chosen, setChosen] = useState<string[]>([])
  const connect = useConnect()
  // The seed limit cuts in this order.
  const [untracked, showUntracked] = useState(false)
  const rows = untracked ? (starts.data?.untracked ?? []) : starts.data ? startQueries(starts.data) : []
  const page = Math.min(wanted, Math.max(1, Math.ceil(rows.length / perPage)))
  const visible = rows.slice((page - 1) * perPage, page * perPage)
  const picked = rows.filter((row) => chosen.includes(row.phrase)).map((row) => row.phrase)
  const seeds = picked.slice(0, seedLimit)
  const over = picked.length > seedLimit
  const pageChosen = visible.length > 0 && visible.every((row) => chosen.includes(row.phrase))
  const number = (value: number) => value.toLocaleString(locale)
  const toggle = (phrases: string[], on: boolean) =>
    setChosen(
      on ? [...new Set([...chosen, ...phrases])] : chosen.filter((phrase) => !phrases.includes(phrase)),
    )
  const state = source.data
  // The stored queries arrive with the connection.
  const connected = state && (state.source?.id ?? null)
  const known = useRef(connected)
  useEffect(() => {
    if (known.current === null && connected) refresh()
    known.current = connected
  }, [connected, refresh])
  const columns: Column<StartQuery>[] = [
    {
      id: 'select',
      title: t('kdSelectPage'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('kdSelectPage')}
          checked={pageChosen}
          disabled={!site.canStart}
          change={(on) =>
            toggle(
              visible.map((row) => row.phrase),
              on,
            )
          }
        />
      ),
      display: (row) => (
        <Check
          hiddenLabel
          label={t('kdSelectRow', { keyword: row.phrase })}
          checked={chosen.includes(row.phrase)}
          disabled={!site.canStart}
          change={(on) => toggle([row.phrase], on)}
        />
      ),
    },
    {
      id: 'phrase',
      title: t('kdKeyword'),
      mobile: true,
      display: (row) => <bdi className="kd-console-phrase">{row.phrase}</bdi>,
    },
    {
      id: 'clicks',
      title: t('kdClicks'),
      numeric: true,
      mobile: true,
      display: (row) => number(row.clicks),
    },
    {
      id: 'impressions',
      title: t('kdImpressions'),
      numeric: true,
      mobile: true,
      display: (row) => number(row.impressions),
    },
    {
      id: 'position',
      title: t('kdConsolePosition'),
      numeric: true,
      display: (row) =>
        row.position === null
          ? '–'
          : row.position.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    },
  ]
  return (
    <Panel
      title={t('kdFromConsole')}
      className="kd-console"
      tools={
        starts.data?.untracked &&
        starts.data.queries > 0 && (
          <Check
            label={t('kdUntracked')}
            checked={untracked}
            change={(on) => {
              showUntracked(on)
              setChosen([])
              setPage(1)
            }}
          />
        )
      }
    >
      {starts.isError ? (
        <LoadProblem query={starts} />
      ) : !starts.data ? (
        <Loading label={t('loading')} />
      ) : !rows.length ? (
        <CardEmpty
          height={300}
          text={t(untracked ? 'kdUntrackedEmpty' : 'kdConsoleEmpty')}
          action={
            state &&
            !state.source &&
            state.canManage && (
              <Button icon="link" onClick={() => connect('google')}>
                {t('gcConnect')}
              </Button>
            )
          }
        />
      ) : (
        <>
          <div className="kd-table kd-console-table">
            <DataTable
              caption={t('kdFromConsole')}
              rows={visible}
              columns={columns}
              identify={(row) => row.phrase}
              marked={(row) => chosen.includes(row.phrase)}
              empty={null}
            />
          </div>
          {rows.length > perPage && (
            <Pager
              page={page}
              pageSize={perPage}
              total={rows.length}
              sizes={[perPage]}
              change={(next) => setPage(next.page)}
              text={pagerText(t, locale)}
            />
          )}
        </>
      )}
      {picked.length > 0 && (
        <SelectionBar
          label={t('kdSelection')}
          count={
            over
              ? t('kdSeedsOver', { limit: seedLimit, count: number(picked.length) })
              : t('kdSelectedShort', { count: number(picked.length) })
          }
          extra={
            picked.length < rows.length && (
              <Button
                variant="link"
                title={t('kdSelectAll', { count: number(rows.length) })}
                onClick={() => setChosen(rows.map((row) => row.phrase))}
              >
                {t('kdSelectAllShort', { count: number(rows.length) })}
              </Button>
            )
          }
          actions={[
            {
              id: 'research',
              label: over ? t('kdResearchTop', { limit: seedLimit }) : t('kdResearchThese'),
              short: over ? t('kdResearchTopShort', { limit: seedLimit }) : t('kdResearchThese'),
              icon: 'search',
              price: euro(0, locale),
              priority: 1,
              run: () => research(seeds),
            },
          ]}
          close={() => setChosen([])}
          closeLabel={t('kdUnselect')}
          moreLabel={t('kdMoreActions')}
        />
      )}
    </Panel>
  )
}

// A name of its own instead of the seeds, and a pin that keeps the research.
function EditRun({
  discovery,
  run,
  close,
}: {
  discovery: Discovery
  run: RunListItem
  close: () => void
}) {
  const { t } = usePage()
  const queries = useQueryClient()
  const active = useResearchOpen()
  const [name, setName] = useState(run.name ?? '')
  const [pinned, setPinned] = useState(run.pinned)
  const [note, setNote] = useState(run.note ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const called = runName({ name: null, seeds: run.seeds })
  const typed = name.trim()
  const remark = note.trim()
  const ready =
    (!typed || RunName.safeParse(typed).success) && (!remark || KeywordNote.safeParse(remark).success)
  async function save() {
    setBusy(true)
    setError(undefined)
    try {
      await discovery.api.update(run.number, { name: typed || null, pinned, note: remark || null })
      await queries.invalidateQueries({ queryKey: discovery.scope })
      if (active.current) close()
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const full = error instanceof RequestError && error.code === 'limit_reached'
  return (
    <Dialog title={t('kdEditRun', { number: run.number })} close={close} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready && !busy) save().catch(() => undefined)
        }}
      >
        <Field
          type="text"
          label={t('kdRunLabel')}
          value={name}
          change={setName}
          placeholder={called.text + (called.more ? ' ' + t('kdRunMore', { count: called.more }) : '')}
          maxLength={80}
          optional
        />
        <TextArea label={t('klNote')} value={note} change={setNote} rows={3} maxLength={2000} />
        <Check
          label={t('kdPin')}
          note={t('kdPinHint', { limit: runLimits.kept })}
          checked={pinned}
          change={setPinned}
        />
        {error !== undefined && (
          <Notice
            tone="red"
            alert
            title={full ? t('kdPinLimit', { limit: runLimits.pinned }) : t(errorLabel(error))}
          />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" disabled={busy || !ready}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

export function DeleteRun({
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
  const refresh = useRefresh(discovery)
  const active = useResearchOpen()
  const binned = useBinned()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  async function remove() {
    setBusy(true)
    setError(undefined)
    try {
      const { trash } = await discovery.api.remove(number)
      refresh()
      if (!active.current) return
      close()
      binned({ kind: 'research.run', entries: [trash], name: t('tbRun', { number }) })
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
