import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Field, Loading, Notice, Segments, Table } from '@crawlfoundry/ui'
import {
  poolHost,
  poolPageSize,
  type PoolEntry,
  type PoolSource,
  type PoolState,
} from '@crawlfoundry/contracts/competitors'
import type { Label } from './messages.ts'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { DomainField } from './domain-field.tsx'
import { foundDomain } from './domain-input.ts'
import { LoadProblem } from './evidence.tsx'
import { Pages } from './documents.tsx'
import { competitorPoolApi } from './competitor-pool-api.ts'

const sourceLabels: Record<PoolSource, Label> = {
  tracking: 'cpSourceTracking',
  analysis: 'cpSourceAnalysis',
  research: 'cpSourceResearch',
  manual: 'cpSourceManual',
}

function usePoolApi() {
  const { site, data } = usePage()
  const api = useMemo(
    () => competitorPoolApi(data.identity.session, site),
    [data.identity.session, site.workspaceId, site.accessRevision],
  )
  return { api, base: ['competitor-pool', site.workspaceId, site.accessRevision] as const }
}

// Confirmed hosts fit on the first page, so one read answers "in the pool?".
export function usePoolMembers() {
  const { api, base } = usePoolApi()
  const queries = useQueryClient()
  const first = useQuery({
    queryKey: [...base, 'confirmed', 1],
    queryFn: ({ signal }) => api.list({ state: 'confirmed', page: 1 }, signal),
    retry: false,
  })
  const pool = first.data
  return {
    hosts: new Set(pool?.items.map((x) => x.host) ?? []),
    canManage: pool?.canManage === true,
    full: pool ? pool.counts.confirmed >= pool.limit : true,
    async confirm(domain: string, source: PoolSource) {
      await api.change({ domain, state: 'confirmed', source })
      await queries.invalidateQueries({ queryKey: base })
    },
  }
}

// The open suggestions of the first page: other views offer only these, so a
// hidden host never comes back as a suggestion anywhere.
export function usePoolSuggestions() {
  return usePoolPage('suggested')
}
export function useHiddenHosts() {
  const { api, base } = usePoolApi()
  return useQuery({
    queryKey: [...base, 'hidden', 'all'],
    queryFn: async ({ signal }) => {
      const hosts = new Set<string>()
      for (let page = 1; ; page++) {
        const list = await api.list({ state: 'hidden', page }, signal)
        for (const row of list.items) hosts.add(row.host)
        if (!list.items.length || page * list.pageSize >= list.counts.hidden) return hosts
      }
    },
    retry: false,
  })
}
export function usePoolHidden() {
  return useHiddenHosts().data ?? new Set<string>()
}
function usePoolPage(state: PoolState) {
  const { api, base } = usePoolApi()
  const first = useQuery({
    queryKey: [...base, state, 1],
    queryFn: ({ signal }) => api.list({ state, page: 1 }, signal),
    retry: false,
  })
  return new Set(first.data?.items.map((x) => x.host) ?? [])
}

// The competitor pool of the website, the same panel in rankings and in the
// competitor analysis: confirmed hosts, suggestions with their evidence from
// tracked result lists, and hidden hosts. Ten rows a page.
export function CompetitorPool({
  source,
  className = '',
  window: inWindow = false,
  compare,
  changed,
}: {
  // Where a host taken in here counts as named.
  source: Extract<PoolSource, 'tracking' | 'analysis'>
  className?: string
  // The window around it has the title already.
  window?: boolean
  // Opens a confirmed host in the comparison of the competitor analysis.
  compare?: ((host: string) => void) | undefined
  // Called after every change, to refresh the views that read the pool.
  changed?: () => void
}) {
  const { t, locale } = usePage()
  const { api, base } = usePoolApi()
  const queries = useQueryClient()
  const [state, setState] = useState<PoolState>('confirmed')
  const [position, setPosition] = useState({ state, page: 1 })
  const page = position.state === state ? position.page : 1
  const list = useQuery({
    queryKey: [...base, state, page],
    queryFn: ({ signal }) => api.list({ state, page }, signal),
    retry: false,
    placeholderData: (previous) => (previous?.state === state ? previous : undefined),
  })
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const pool = list.data
  const canManage = pool?.canManage === true
  const full = pool ? pool.counts.confirmed >= pool.limit : false
  async function run(work: () => Promise<unknown>) {
    setBusy(true)
    setProblem(undefined)
    try {
      await work()
      await queries.invalidateQueries({ queryKey: base })
      changed?.()
      return true
    } catch (error) {
      setProblem(error)
      return false
    } finally {
      setBusy(false)
    }
  }
  const put = (host: string, next: PoolState) => {
    run(() => api.change({ domain: host, state: next, source })).catch(() => undefined)
  }
  const remove = (host: string) => {
    run(() => api.remove({ domain: host })).catch(() => undefined)
  }
  const n = (v: number) => v.toLocaleString(locale)
  const percent = (v: number) =>
    (v / 10000).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  const tabs: { value: PoolState; label: string }[] = [
    {
      value: 'confirmed',
      label: t('cpConfirmed', { count: pool?.counts.confirmed ?? 0, limit: pool?.limit ?? 10 }),
    },
    { value: 'suggested', label: t('cpSuggested', { count: pool?.counts.suggested ?? 0 }) },
    { value: 'hidden', label: t('cpHidden', { count: pool?.counts.hidden ?? 0 }) },
  ]
  const actions = (row: PoolEntry) => {
    const host = row.host
    const icon = (
      name: 'plus' | 'unwatch' | 'close' | 'refresh' | 'compare',
      label: Label,
      act: () => void,
    ) => (
      <Button
        variant="ghost"
        icon={name}
        className="icon-only"
        disabled={busy}
        aria-label={t(label, { host })}
        title={t(label, { host })}
        onClick={act}
      />
    )
    return (
      <span className="cp-actions">
        {compare && row.state === 'confirmed' && icon('compare', 'cpCompare', () => compare(host))}
        {canManage && row.state === 'confirmed' && icon('unwatch', 'cpRemove', () => remove(host))}
        {canManage && row.state === 'suggested' && (
          <>
            <Button
              icon="plus"
              disabled={busy || full}
              aria-label={t('cpTake', { host })}
              title={t(full ? 'cpFull' : 'cpTake', { host, limit: pool?.limit ?? 10 })}
              onClick={() => put(host, 'confirmed')}
            >
              <span className="cp-take">{t('cpTakeShort')}</span>
            </Button>
            {icon('close', 'cpHide', () => put(host, 'hidden'))}
          </>
        )}
        {canManage && row.state === 'hidden' && icon('refresh', 'cpRestore', () => remove(host))}
      </span>
    )
  }
  const add = canManage && !full && (
    <Button
      variant="ghost"
      icon="plus"
      className="icon-only"
      aria-label={t('cpAdd')}
      title={t('cpAdd')}
      onClick={() => setAdding(true)}
    />
  )
  // A column without a single value says nothing.
  const proven = !!pool?.items.some((row) => row.evidence)
  // A window with a long list keeps its height from tab to tab.
  const long = !!pool && Math.max(...Object.values(pool.counts)) > poolPageSize / 2
  return (
    <section
      className={(inWindow ? 'cp-pool cp-window ' : 'panel cp-pool ') + className}
      data-long={long}
    >
      {!inWindow && (
        <header className="panel-title">
          <h2>{t('cpTitle')}</h2>
          {add}
        </header>
      )}
      <div className="cp-tabs">
        <Segments
          label={t('cpTitle')}
          value={state}
          options={tabs}
          change={(next) => {
            setState(next)
            setPosition({ state: next, page: 1 })
          }}
        />
        {inWindow && add}
      </div>
      {problem !== undefined && (
        <Notice
          alert
          tone="red"
          title={t(errorLabel(problem))}
          action={<Button onClick={() => setProblem(undefined)}>{t('close')}</Button>}
        />
      )}
      {list.isError ? (
        <LoadProblem query={list} />
      ) : !pool ? (
        <Loading label={t('loading')} />
      ) : !pool.items.length ? (
        <p className="sub cp-empty">
          {t(
            state === 'confirmed'
              ? 'cpNoneConfirmed'
              : state === 'suggested'
                ? 'cpNoneSuggested'
                : 'cpNoneHidden',
          )}
        </p>
      ) : (
        <div className="cp-table">
          <Table caption={t('cpTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('cpHost')}</th>
                {proven && (
                  <>
                    <th scope="col" className="number" title={t('cpSharedHint')}>
                      {t('cpShared')}
                    </th>
                    <th scope="col" className="number" title={t('cpOverlapHint')}>
                      {t('cpOverlap')}
                    </th>
                    <th scope="col" className="number" title={t('cpVisibilityHint')}>
                      {t('cpVisibility')}
                    </th>
                  </>
                )}
                <th scope="col">
                  <span className="sr">{t('cpActions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {pool.items.map((row) => (
                <tr key={row.host}>
                  <th scope="row" title={row.sources.map((s) => t(sourceLabels[s])).join(' · ')}>
                    <bdi className="rk-truncate">
                      {row.label ? row.label + ' · ' + row.host : row.host}
                    </bdi>
                  </th>
                  {proven &&
                    [
                      row.evidence && n(row.evidence.shared),
                      row.evidence && percent(row.evidence.overlap),
                      row.evidence && percent(row.evidence.visibility),
                    ].map((value, column) => (
                      <td className="number" key={column}>
                        {value ?? <span className="rk-nil">–</span>}
                      </td>
                    ))}
                  <td className="number">{actions(row)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {pool && pool.total > poolPageSize && (
        <div className="cp-foot">
          <Pages
            page={page}
            total={pool.total}
            limit={poolPageSize}
            change={(next) => setPosition({ state, page: next })}
          />
        </div>
      )}
      {adding && (
        <AddHost
          busy={busy}
          close={() => setAdding(false)}
          add={(host, label) => {
            run(() => api.change({ domain: host, state: 'confirmed', source: 'manual', label }))
              .then((done) => done && setAdding(false))
              .catch(() => undefined)
          }}
        />
      )}
    </section>
  )
}

function AddHost({
  busy,
  close,
  add,
}: {
  busy: boolean
  close: () => void
  add: (host: string, label: string | null) => void
}) {
  const { t } = usePage()
  const [domain, setDomain] = useState('')
  const [label, setLabel] = useState('')
  const found = foundDomain(domain)
  return (
    <Dialog title={t('cpAdd')} close={close} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (found && !busy) add(poolHost(found), label.trim() || null)
        }}
      >
        <DomainField t={t} label={t('rkFixedDomain')} value={domain} change={setDomain} />
        <Field
          type="text"
          label={t('rkFixedLabel')}
          optional
          value={label}
          change={setLabel}
          maxLength={80}
        />
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" icon="plus" disabled={busy || !found}>
            {t('rkFixedAdd')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
