import './competitor-pool.css'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BareInput, Button, Icon, Pager, Segments, Share, SiteMark, Tap } from '@crawlfoundry/ui'
import {
  poolHost,
  poolLimit,
  poolPageSize,
  type PoolEntry,
  type PoolResult,
  type PoolSource,
  type PoolState,
} from '@crawlfoundry/contracts/competitors'
import type { Label } from './messages.ts'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { domainHelp, readDomainInput } from './domain-input.ts'
import { LoadProblem } from './evidence.tsx'
import { competitorPoolApi } from './competitor-pool-api.ts'
import { pagerText } from './overview-pager.ts'
import { Say, useNarrow, WindowFrame } from './window-frame.tsx'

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
    pending: first.isPending,
    failed: first.isError,
    suggested: pool?.counts.suggested,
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

// What a click changed, with the way back.
type Step = { text: Label; host: string; undo: () => Promise<PoolResult> }
type Source = Extract<PoolSource, 'tracking' | 'analysis'>

async function previousEntry(api: ReturnType<typeof competitorPoolApi>, host: string) {
  for (const state of ['hidden', 'suggested'] as const) {
    for (let page = 1; ; page++) {
      const list = await api.list({ state, page })
      const row = list.items.find((item) => item.host === host)
      if (row) return row
      if (!list.items.length || page * list.pageSize >= list.total) break
    }
  }
  return undefined
}

// Every change is stored at once and answers for itself. The last one can be taken back.
function usePool(source: Source, changed: (() => void) | undefined) {
  const { t, site } = usePage()
  const { api, base } = usePoolApi()
  const queries = useQueryClient()
  const mine = useQuery({
    queryKey: [...base, 'confirmed', 1],
    queryFn: ({ signal }) => api.list({ state: 'confirmed', page: 1 }, signal),
    retry: false,
  })
  const [last, setLast] = useState<Step>()
  const [busy, setBusy] = useState<string>()
  const [failed, setFailed] = useState<{ key: string; reason: string }>()
  const pool = mine.data
  const limit = pool?.limit ?? poolLimit
  const reasonOf = (error: unknown, host: string) => {
    const code = error instanceof RequestError ? error.code : undefined
    if (code === 'limit_reached') return t('cpFull', { limit })
    if (code === 'conflict' || code === 'not_found') return t('cpConflict', { host })
    return t('cpNotSaved', { reason: t(errorLabel(error)) })
  }
  async function run(key: string, host: string, work: () => Promise<Step | undefined>) {
    if (busy) return false
    setBusy(key)
    setFailed(undefined)
    let done: Step | undefined
    let failure: { key: string; reason: string } | undefined
    try {
      done = await work()
      changed?.()
    } catch (error) {
      failure = { key, reason: reasonOf(error, host) }
    }
    // The lists change together with the answer, also when somebody else was faster.
    await queries.invalidateQueries({ queryKey: base })
    setLast(done)
    setFailed(failure)
    setBusy(undefined)
    return !failure
  }
  const back = (host: string, before: PoolEntry | undefined, after: PoolResult['entry']) => () =>
    before
      ? api.change({
          domain: host,
          state: before.state,
          source: before.sources[0] ?? 'manual',
          label: before.label,
          expectedUpdatedAt: after?.updatedAt ?? null,
        })
      : api.remove({ domain: host, ...(after && { expectedUpdatedAt: after.updatedAt }) })
  const expected = (row: PoolEntry) => ({ domain: row.host, expectedUpdatedAt: row.updatedAt })
  return {
    pool,
    mine,
    limit,
    last,
    busy,
    failed,
    own: poolHost(site.domain),
    canManage: pool?.canManage === true,
    full: pool ? pool.counts.confirmed >= limit : true,
    put: (row: PoolEntry, state: 'confirmed' | 'hidden') =>
      run(row.host + state, row.host, async () => {
        const { entry } = await api.change({ ...expected(row), state, source })
        const text = state === 'confirmed' ? 'cpDidTake' : 'cpDidHide'
        return { text, host: row.host, undo: back(row.host, row, entry) }
      }),
    remove: (row: PoolEntry) =>
      run(row.host + 'remove', row.host, async () => {
        const { entry } = await api.remove(expected(row))
        const text = row.state === 'hidden' ? 'cpDidRestore' : 'cpDidRemove'
        return { text, host: row.host, undo: back(row.host, row, entry) }
      }),
    rename: (row: PoolEntry, label: string | null) =>
      run(row.host + 'rename', row.host, async () => {
        const { entry } = await api.change({ ...expected(row), state: row.state, source, label })
        return { text: 'cpDidRename', host: row.host, undo: back(row.host, row, entry) }
      }),
    add: (host: string) =>
      run('add', host, async () => {
        const before = await previousEntry(api, host)
        const { entry } = await api.change({
          ...{ domain: host, state: 'confirmed', source: 'manual' },
          // Nobody else took it in meanwhile.
          expectedUpdatedAt: before?.updatedAt ?? null,
        })
        return { text: 'cpDidTake', host, undo: back(host, before, entry) }
      }),
    undo: () =>
      last &&
      run('undo', last.host, async () => {
        await last.undo()
        return undefined
      }),
  }
}
type Model = ReturnType<typeof usePool>

// The open suggestions or the hidden hosts, ten a page.
function useOthers(state: PoolState) {
  const { api, base } = usePoolApi()
  const [position, setPosition] = useState({ state, page: 1 })
  const page = position.state === state ? position.page : 1
  const list = useQuery({
    queryKey: [...base, state, page],
    queryFn: ({ signal }) => api.list({ state, page }, signal),
    retry: false,
    placeholderData: (previous) => (previous?.state === state ? previous : undefined),
  })
  const total = list.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / poolPageSize))
  // The last row of the last page left with a click.
  useEffect(() => {
    if (list.data && !list.isPlaceholderData && page > pages) setPosition({ state, page: pages })
  }, [list.data, list.isPlaceholderData, page, pages, state])
  return { list, page, total, turn: (next: number) => setPosition({ state, page: next }) }
}
type Others = ReturnType<typeof useOthers>

function Add({
  m,
  box,
  text,
  setText,
}: {
  m: Model
  box: RefObject<HTMLInputElement | null>
  text: string
  setText: (text: string) => void
}) {
  const { t } = usePage()
  const read = readDomainInput(text)
  const host = read.kind === 'help' ? undefined : poolHost(read.domain)
  const hidden = useHiddenHosts().data
  const suggested = usePoolSuggestions()
  if (m.pool && !m.canManage)
    return (
      <div className="win-query cp-add">
        <Icon name="shield" />
        <span className="sub">{t('cpReader')}</span>
      </div>
    )
  const known = m.pool?.items.some((row) => row.host === host)
  // One line behind the field in place of a second window.
  const answer = (): [string, boolean] => {
    if (!text.trim()) return ['', false]
    if (read.kind === 'help') return [t(domainHelp[read.reason]), false]
    if (host === m.own || host?.endsWith('.' + m.own)) return [t('cpOwn'), false]
    if (known) return [t('cpKnown'), false]
    if (m.full) return [t('cpFullShort', { limit: m.limit }), false]
    if (read.kind === 'ask') return [t('diAsk', { domain: read.domain }), true]
    if (hidden?.has(host!)) return [t('cpWasHidden'), true]
    return [suggested.has(host!) ? t('cpWasSuggested') : '', true]
  }
  const [say, ok] = answer()
  const busy = m.busy === 'add'
  return (
    <form
      className="win-query cp-add"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ok || !host || m.busy) return
        m.add(host)
          .then((done) => {
            if (done) setText('')
            box.current?.focus()
          })
          .catch(() => undefined)
      }}
    >
      {host ? <SiteMark domain={host} /> : <Icon name="plus" />}
      <BareInput
        ref={box}
        aria-label={t('cpAddLabel')}
        placeholder={t('cpAddHere')}
        value={text}
        maxLength={2048}
        spellCheck={false}
        aria-invalid={(!!text.trim() && !ok) || undefined}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <span className={'cp-answer ' + (ok ? 'sub' : 'warn')} role="status">
        {say}
      </span>
      <Button
        type="submit"
        variant={text.trim() ? 'primary' : 'plain'}
        icon={busy ? 'loading' : m.failed?.key === 'add' ? 'error' : undefined}
        disabled={!ok || !!m.busy}
      >
        {t('cpTakeShort')}
      </Button>
    </form>
  )
}

const actions = {
  compare: { icon: 'compare', label: 'cpCompare' },
  edit: { icon: 'edit', label: 'cpRename' },
  remove: { icon: 'close', label: 'cpRemove' },
  confirmed: { icon: 'plus', label: 'cpTake' },
  hidden: { icon: 'unwatch', label: 'cpHide' },
  restore: { icon: 'refresh', label: 'cpRestore' },
} as const

function Item({
  m,
  row,
  compare,
  after,
}: {
  m: Model
  row: PoolEntry
  compare: ((host: string) => void) | undefined
  // Keeps the keyboard in the list when the row of the pressed button has left.
  after: (act: keyof typeof actions, work: Promise<boolean>) => void
}) {
  const { t, locale } = usePage()
  const [naming, setNaming] = useState(false)
  const { host, evidence } = row
  const percent = (value: number) =>
    (value / 10000).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  const button = (act: keyof typeof actions, run: () => void, blocked = false) => {
    const key = host + (act === 'restore' ? 'remove' : act === 'edit' ? 'rename' : act)
    const { icon, label } = actions[act]
    const name = blocked ? t('cpFull', { limit: m.limit }) : t(label, { host })
    return (
      <Button
        variant="ghost"
        className="icon-only"
        icon={m.busy === key ? 'loading' : m.failed?.key === key ? 'error' : icon}
        data-act={act}
        aria-label={name}
        title={name}
        disabled={blocked || (!!m.busy && act !== 'compare')}
        onClick={run}
      />
    )
  }
  const name = (value: string) => {
    setNaming(false)
    const label = value.trim() || null
    if (label !== row.label) after('edit', m.rename(row, label))
  }
  const facts = evidence
    ? [
        t('cpSharedTip', { count: evidence.shared, share: percent(evidence.overlap) }),
        t('cpVisibilityTip', { share: percent(evidence.visibility) }),
      ].join(' ')
    : t('cpNoEvidence')
  return (
    <li>
      <SiteMark domain={host} />
      {naming ? (
        <BareInput
          className="cp-name"
          autoFocus
          maxLength={80}
          aria-label={t('cpNameOf', { host })}
          placeholder={t('cpNameHere')}
          defaultValue={row.label ?? ''}
          onBlur={(event) => name(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            setNaming(false)
          }}
        />
      ) : (
        <bdi
          className="cp-host truncate"
          title={[row.label && host, row.sources.map((s) => t(sourceLabels[s])).join(' · ')]
            .filter(Boolean)
            .join(' · ')}
        >
          {row.label ?? host}
        </bdi>
      )}
      <span className="cp-share" title={facts}>
        <Share className="cp-part" value={(evidence?.overlap ?? 0) / 100} />
        <b>{evidence ? percent(evidence.overlap) : '–'}</b>
        <span className="sr">{facts}</span>
      </span>
      <span className="cp-acts">
        {compare && row.state === 'confirmed' && button('compare', () => compare(host))}
        {m.canManage && row.state === 'confirmed' && (
          <>
            {button('edit', () => setNaming(true))}
            {button('remove', () => after('remove', m.remove(row)))}
          </>
        )}
        {m.canManage && row.state === 'suggested' && (
          <>
            {button('confirmed', () => after('confirmed', m.put(row, 'confirmed')), m.full)}
            {button('hidden', () => after('hidden', m.put(row, 'hidden')))}
          </>
        )}
        {m.canManage &&
          row.state === 'hidden' &&
          button('restore', () => after('restore', m.remove(row)))}
      </span>
    </li>
  )
}

const Bones = () =>
  Array.from({ length: 6 }, (_, i) => (
    <li key={i} aria-hidden="true">
      <i className="win-bone cp-dot" />
      <i className="win-bone" />
    </li>
  ))

type ListProps = { m: Model; compare: ((host: string) => void) | undefined }
function useStay() {
  const list = useRef<HTMLUListElement>(null)
  const after = (act: keyof typeof actions, work: Promise<boolean>) => {
    const from = document.activeElement?.closest('li')
    const at = from ? [...(list.current?.children ?? [])].indexOf(from) : 0
    work
      .then(() =>
        requestAnimationFrame(() => {
          if (document.activeElement?.closest('li')) return
          const rows = [...(list.current?.querySelectorAll('li:has(button)') ?? [])]
          const row = rows[Math.min(Math.max(at, 0), rows.length - 1)]
          const next = row?.querySelector<HTMLElement>(`[data-act="${act}"]:not(:disabled)`)
          ;(next ?? row?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus()
        }),
      )
      .catch(() => undefined)
  }
  return { list, after }
}

// Ten places, taken or free. The height stays, however many there are.
function Places({ m, compare }: ListProps) {
  const { t } = usePage()
  const { list, after } = useStay()
  if (m.mine.isError) return <LoadProblem query={m.mine} />
  const rows = m.pool?.items ?? []
  return (
    <ul className="cp-slots" ref={list} aria-label={t('cpMine')} aria-busy={!m.pool}>
      {!m.pool ? (
        <Bones />
      ) : (
        <>
          {rows.map((row) => (
            <Item key={row.host} m={m} row={row} compare={compare} after={after} />
          ))}
          {Array.from({ length: Math.max(0, m.limit - rows.length) }, (_, i) => (
            <li key={i} className="cp-free" aria-hidden={i > 0 || undefined}>
              <i />
              {i === 0 && (
                <span className="sub">
                  {t(rows.length ? 'cpFree' : m.canManage ? 'cpFirst' : 'cpNone')}
                </span>
              )}
            </li>
          ))}
        </>
      )}
    </ul>
  )
}

function OtherList({ m, compare, others }: ListProps & { others: Others }) {
  const { t } = usePage()
  const { list, after } = useStay()
  const { data } = others.list
  if (others.list.isError) return <LoadProblem query={others.list} />
  if (data && !data.items.length)
    return (
      <div className="win-hint">
        <Icon name={data.state === 'hidden' ? 'unwatch' : 'target'} />
        <strong>{t(data.state === 'hidden' ? 'cpNoneHidden' : 'cpNoneSuggested')}</strong>
        <p>{t(data.state === 'hidden' ? 'cpNoneHiddenText' : 'cpNoneSuggestedText')}</p>
      </div>
    )
  return (
    <ul
      className="cp-slots"
      ref={list}
      aria-label={t(data?.state === 'hidden' ? 'cpHidden' : 'cpSuggested')}
      aria-busy={!data}
    >
      {data ? (
        data.items.map((row) => <Item key={row.host} m={m} row={row} compare={compare} after={after} />)
      ) : (
        <Bones />
      )}
    </ul>
  )
}

type PoolProps = {
  // Where a host taken in here counts as named.
  source: Source
  // Opens a confirmed host in the comparison of the competitor analysis.
  compare?: ((host: string) => void) | undefined
  // Called after every change, to refresh the views that read the pool.
  changed?: () => void
}

// The competitors of the website and beside them who else ranks for its keywords. Where there
// is less room the three lists share one place.
function Pool({ source, compare, changed, close }: PoolProps & { close?: () => void }) {
  const { t, locale } = usePage()
  const frame = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLInputElement>(null)
  const narrow = useNarrow(frame, 760)
  const m = usePool(source, changed)
  const [text, setText] = useState('')
  const [chosen, choose] = useState<PoolState>()
  // Where one list shows at a time, an empty one lets the suggestions go first.
  const [start, begin] = useState<PoolState>()
  if (!start && m.pool)
    begin(!m.pool.counts.confirmed && m.pool.counts.suggested ? 'suggested' : 'confirmed')
  const tab = narrow ? (chosen ?? start ?? 'confirmed') : chosen === 'hidden' ? 'hidden' : 'suggested'
  const others = useOthers(tab === 'hidden' ? 'hidden' : 'suggested')
  const count = (state: PoolState) => m.pool?.counts[state].toLocaleString(locale) ?? '–'
  useEffect(() => {
    if (close && !narrow) box.current?.focus({ preventScroll: true })
    // Only the opening window looks for the field.
  }, [])
  const options = (
    [
      ['confirmed', 'cpMine'],
      ['suggested', 'cpSuggested'],
      ['hidden', 'cpHidden'],
    ] as const
  ).map(([value, label]) => ({ value, label: t(label), count: count(value) }))
  const pager = tab !== 'confirmed' && others.total > poolPageSize && !others.list.isError && (
    <Pager
      compact
      page={others.page}
      pageSize={poolPageSize}
      total={others.total}
      change={(next) => others.turn(next.page)}
      text={pagerText(t, locale)}
    />
  )
  const say = () => {
    if (m.failed)
      return (
        <Say tone="bad" icon="error">
          <span>{m.failed.reason}</span>
        </Say>
      )
    if (m.last)
      return (
        <Say icon="done">
          <span className="truncate">{t(m.last.text, { host: m.last.host })}</span>
          <Tap
            className="win-link"
            disabled={!!m.busy}
            onClick={() => {
              m.undo()?.catch(() => undefined)
            }}
          >
            {t('cpUndo')}
          </Tap>
        </Say>
      )
    return <Say>{m.canManage && t('cpAtOnce')}</Say>
  }
  return (
    <div ref={frame} className="cp-frame" data-narrow={narrow || undefined}>
      <Add m={m} box={box} text={text} setText={setText} />
      <div className="cp-places">
        {!narrow && (
          <section>
            <header>
              <span>
                <strong>{t('cpMine')}</strong>{' '}
                <span className="sub">{t('cpOf', { count: count('confirmed'), limit: m.limit })}</span>
              </span>
              <small className="sub" title={t('cpOverlapHint')}>
                {t('cpShared')}
              </small>
            </header>
            <Places m={m} compare={compare} />
          </section>
        )}
        <section>
          <header>
            <Segments
              label={t('cpLists')}
              value={tab}
              options={narrow ? options : options.slice(1)}
              change={choose}
            />
            {!narrow && pager}
          </header>
          {tab === 'confirmed' ? (
            <Places m={m} compare={compare} />
          ) : (
            <OtherList m={m} compare={compare} others={others} />
          )}
          {narrow && pager}
        </section>
      </div>
      <div className="win-foot">
        {say()}
        {close && (
          <Button variant={text.trim() ? 'plain' : 'primary'} onClick={close}>
            {t('cpDone')}
          </Button>
        )}
      </div>
    </div>
  )
}

// The same pool as a panel of a page and as a window.
export function CompetitorPool({ className = '', ...pool }: PoolProps & { className?: string }) {
  const { t } = usePage()
  return (
    <section className={'panel cp-pool ' + className}>
      <header className="panel-title">
        <h2>{t('cpTitle')}</h2>
      </header>
      <Pool {...pool} />
    </section>
  )
}
export function CompetitorWindow({ close, ...pool }: PoolProps & { close: () => void }) {
  const { t, site } = usePage()
  return (
    <WindowFrame title={t('cpTitle')} sub={site.domain} className="cp-window" close={close} settled>
      {() => <Pool {...pool} close={close} />}
    </WindowFrame>
  )
}
