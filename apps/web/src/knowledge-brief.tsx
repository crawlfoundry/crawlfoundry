import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type {
  AnalysisRun,
  AnalysisStatus,
  StatementArea,
} from '@crawlfoundry/contracts/website-knowledge'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { Button, Loading } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { useCompany, type Company } from './company-profile-api.ts'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { EmptyBrief, Reading, useEnding } from './knowledge-analysis.tsx'
import {
  areas,
  countOf,
  keyOf,
  reading,
  useAnalysis,
  useBoard,
  useBulk,
  useKnowledgeRoute,
  type Board,
  type State,
} from './knowledge-brief-api.ts'
import { AreaPanel, Toast, type Hands, type Told } from './knowledge-brief-parts.tsx'
import { ListSide, Side, StatementSide } from './knowledge-brief-side.tsx'
import { BulkStrip, Strip, StripClose, Top } from './knowledge-brief-top.tsx'
import {
  follow,
  isOpen,
  marked,
  openRows,
  replaced,
  confirmedCount,
  expired,
  suggestions,
  type Mark,
  type Row,
} from './knowledge-brief-view.ts'
import { plainKey } from './knowledge-confirm.ts'
import { useDecisions } from './knowledge-decisions.ts'
import { ProfileSide, ProposalSide } from './knowledge-profile.tsx'
import { euro } from './order-money.tsx'

type Listing = { kind: 'list'; area?: StatementArea | undefined; state: State; page: number }
type Opened =
  | { kind: 'statement'; row: Row; list?: Listing | undefined }
  | Listing
  // Everything that is open, one after the other. What waits for later comes last.
  | { kind: 'walk'; later: string[] }
  | { kind: 'profile' }
  | { kind: 'proposal' }
const proposalKey = 'proposal'

type Say = (told: Told | undefined) => void
type Rights = { canManage: boolean; canBuy: boolean }
type Doors = {
  // The head without its main button while the page itself offers the same action.
  head: (state: { empty: boolean; busy: boolean }) => ReactNode
  analyse: () => void
  enter: () => void
}

// The pane on the right. The row somebody came from keeps its place on the screen when the
// list beside it grows or shrinks.
function usePane(first: Opened | undefined, valid: (opened: Opened) => boolean) {
  const [asking, set] = useState(first)
  const opened = asking && valid(asking) ? asking : undefined
  const isOpened = opened !== undefined
  const root = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ key: string; top: number }>(undefined)
  const rowAt = (key: string) =>
    root.current?.querySelector<HTMLElement>('[data-row="' + CSS.escape(key) + '"]')
  function remember(key: string | undefined) {
    const row = key === undefined ? undefined : rowAt(key)
    if (key !== undefined && row?.offsetParent)
      anchor.current = { key, top: row.getBoundingClientRect().top }
  }
  const before = useRef(isOpened)
  useLayoutEffect(() => {
    if (before.current === isOpened) return
    before.current = isOpened
    const place = anchor.current
    const row = place && rowAt(place.key)
    if (place && row?.offsetParent)
      window.scrollBy({ top: row.getBoundingClientRect().top - place.top, behavior: 'instant' })
    else if (isOpened) root.current?.querySelector('.kx-side')?.scrollIntoView({ block: 'nearest' })
    if (!isOpened) row?.querySelector('button')?.focus({ preventScroll: true })
  }, [isOpened])
  function open(next: Opened | undefined, key?: string) {
    if (!opened) {
      anchor.current = undefined
      remember(key)
    } else if (!next) remember(key ?? anchor.current?.key)
    set(next)
  }
  return { opened, open, set, root }
}

// Says how an analysis ended that somebody watched here.
function useEnded(run: AnalysisRun | null, say: Say) {
  const { t } = usePage()
  const { refresh } = useKnowledgeRoute()
  const ending = useEnding()
  const watched = useRef<AnalysisRun>(undefined)
  useEffect(() => {
    if (!run) return
    const was = watched.current
    watched.current = run
    if (was?.id !== run.id || !reading(was) || reading(run) || run.state === 'failed') return
    refresh().catch(() => undefined)
    if (run.state === 'completed')
      say({ text: t('kxFinished', { count: run.proposed }) + ' ' + ending(run) })
  }, [run])
}

export function KnowledgeBrief({
  asked,
  ...rest
}: Rights &
  Doors & {
    // The address asks for the proposal of the agents.
    asked: boolean
  }) {
  const { t } = usePage()
  const board = useBoard()
  const analysis = useAnalysis()
  const company = useCompany()
  const [told, say] = useState<Told>()
  useEnded(analysis.data?.run ?? null, say)
  // A read that fails later never takes the page away from under the hands.
  const failed = [board, analysis, company].find((query) => query.isError && !query.data)
  if (failed || !board.data || !analysis.data || company.isPending)
    return (
      <div className="stack">
        {rest.head({ empty: false, busy: false })}
        {failed ? <LoadProblem query={failed} /> : <Loading label={t('loading')} />}
      </div>
    )
  const { counts } = board.data
  const firm = company.data?.company ?? undefined
  const { run, completed } = analysis.data
  const some = counts.some(({ count }) => count > 0) || !!firm?.proposal || !!firm?.profile
  const first = reading(run) && !completed && !countOf(counts, 'confirmed') && !firm?.proposal
  const View = !some || first ? Empty : Brief
  return (
    <>
      <View {...rest} board={board.data} analysis={analysis.data} firm={firm} asked={asked} say={say} />
      {told && <Toast told={told} close={() => say(undefined)} />}
    </>
  )
}

type View = Rights &
  Doors & {
    board: Board
    analysis: AnalysisStatus
    firm: Company | undefined
    asked: boolean
    say: Say
  }

function Stop({ run, fail, say }: { run: AnalysisRun; fail: (error: unknown) => void; say: Say }) {
  const { t } = usePage()
  const { cancel, refresh } = useKnowledgeRoute()
  return (
    <Button
      variant="link"
      disabled={run.state === 'cancelling'}
      onClick={() => {
        cancel(run.id)
          .then(refresh)
          .catch((error: unknown) => {
            if (error instanceof RequestError && error.code === 'not_found') refresh().catch(fail)
            else if (error instanceof RequestError && error.code === 'forbidden')
              say({ text: t('kxCancelRight'), bad: true })
            else fail(error)
          })
      }}
    >
      {t('cancel')}
    </Button>
  )
}

function Empty({ canBuy, head, analyse, enter, analysis: { run }, say }: View) {
  const { site } = usePage()
  const { fail } = useDecisions(say)
  const lock = useLocked(!site.canStart)
  const busy = reading(run)
  return (
    <div className="stack">
      {head({ empty: true, busy })}
      {run?.state === 'cancelled' && <Strips run={run} stop={null} canBuy={canBuy} analyse={analyse} />}
      <EmptyBrief
        run={run}
        cancel={busy && run?.canCancel && <Stop run={run} fail={fail} say={say} />}
        canBuy={canBuy}
        analyse={analyse}
        enter={site.canStart ? enter : undefined}
        ask={lock.ask}
      />
    </div>
  )
}

// Failures of an analysis that this person has put away.
const seen = new Set<string>()
function Strips({
  run,
  stop,
  canBuy,
  analyse,
}: {
  run: AnalysisRun | null
  stop: ReactNode
  canBuy: boolean
  analyse: () => void
}) {
  const { t } = usePage()
  const ending = useEnding()
  const [, putAway] = useState(0)
  if (run && reading(run))
    return (
      <Strip icon="loading">
        <Reading run={run} cancel={stop} />
      </Strip>
    )
  if (!run || seen.has(run.id)) return null
  const cancelled = run.state === 'cancelled'
  if (run.state !== 'failed' && !cancelled) return null
  return (
    <Strip icon="warning" bad={!cancelled}>
      <span>
        <strong>{t(cancelled ? 'kxCancelled' : 'kxFailed')}</strong>{' '}
        {cancelled && t('kxStoppedResult', { pages: run.processed - run.skipped, count: run.proposed })}{' '}
        <span className="sub">{ending(run)}</span>
      </span>
      {!cancelled && canBuy && (
        <Button icon="refresh" onClick={analyse}>
          {t('retry')}
        </Button>
      )}
      <StripClose
        close={() => {
          seen.add(run.id)
          putAway((n) => n + 1)
        }}
      />
    </Strip>
  )
}

function Foot({
  completed,
  rejected,
  look,
}: {
  completed: AnalysisRun | null
  rejected: number
  look: () => void
}) {
  const { t, locale, site } = usePage()
  const day = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(at)
  const parts = completed && [
    t('kxAsOf', { date: day(completed.finishedAt ?? completed.createdAt), pages: completed.pages }),
    completed.reused > 0 && t('kxAsOfSame', { count: completed.reused }),
    completed.skipped > 0 && t('kxAsOfSkipped', { count: completed.skipped }),
    completed.chargedCents !== null && euro(completed.chargedCents, locale),
  ]
  return (
    <p className="sub kx-foot">
      {parts?.filter(Boolean).join(', ')}
      {rejected > 0 && (
        <Button variant="link" onClick={look}>
          {t('kxShowRejected', { count: rejected })}
        </Button>
      )}
      {!site.canStart && <span>{t('readOnly')}</span>}
    </p>
  )
}

type PaneProps = {
  opened: Opened
  set: (opened: Opened) => void
  close: () => void
  board: Board
  marks: ReadonlyMap<string, Mark>
  hands: Hands
  firm: Company | undefined
  // Open ones in the order they are gone through, and how many decisions that makes.
  turn: string[]
  openCount: number
  say: Say
}
function Pane({ opened, set, close, firm, ...rest }: PaneProps) {
  const { t } = usePage()
  const { board, marks, hands, turn, openCount, say } = rest
  const find = (key: string | undefined) => board.items.find((row) => keyOf(row) === key)
  const later = opened.kind === 'walk' ? opened.later : []
  const now = opened.kind === 'walk' ? turn[0] : undefined
  const skip = (key: string) =>
    turn.length > 1
      ? () => set({ kind: 'walk', later: [...later.filter((other) => other !== key), key] })
      : undefined
  if (firm?.proposal && (opened.kind === 'proposal' || now === proposalKey))
    return (
      <ProposalSide
        key={firm.proposal.id}
        company={firm}
        decided={(accepted) => {
          say({ text: accepted ? t('kxProposalTaken') : t('fpRejected') + '.' })
          if (opened.kind === 'proposal') close()
        }}
        later={now === undefined ? undefined : skip(proposalKey)}
        close={close}
      />
    )
  if (opened.kind === 'profile')
    return (
      <ProfileSide
        id={firm?.profile?.id}
        close={close}
        saved={() => {
          say({ text: t('kxProfileSaved') })
          close()
        }}
      />
    )
  if (opened.kind === 'list')
    return (
      <ListSide
        {...opened}
        area={opened.area}
        board={board}
        marks={marks}
        hands={hands}
        show={(state, page) => set({ ...opened, state, page })}
        open={(row) => set({ kind: 'statement', row, list: opened })}
        close={close}
      />
    )
  if (opened.kind === 'statement') {
    const { list } = opened
    const row = follow(board.items, opened.row)
    return (
      <StatementSide
        key={keyOf(row)}
        row={row}
        hands={hands}
        back={list && (() => set(list))}
        close={close}
      />
    )
  }
  const next = find(now)
  if (next)
    return (
      <StatementSide
        key={keyOf(next)}
        row={next}
        hands={hands}
        walk={openCount}
        later={skip(keyOf(next))}
        close={close}
      />
    )
  return (
    <Side icon="checked" title={t(openCount ? 'kxOpenShort' : 'kxAllConfirmed')} close={close}>
      {openCount ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="kx-one">
          <p className="big">{t('kxOnlyConfirmed')}</p>
          <div className="actions kx-do">
            <Button variant="primary" onClick={close}>
              {t('close')}
            </Button>
          </div>
        </div>
      )}
    </Side>
  )
}

// What the company page says, with every decision of this person already in it.
function useView(board: Board, marks: ReadonlyMap<string, Mark>, firm: Company | undefined) {
  const view = marked(board, marks)
  const { counts, items } = view
  const field = (id: string) => items.find((row) => row.field === id)?.text ?? null
  const known = { brand: field('brand'), offer: field('offer'), audience: field('audience') }
  const proposed = firm
    ? suggestions(firm, {
        ...{ ...known, tone: field('tone') },
        goals: firm.goal?.content ?? null,
      }).filter(isOpen)
    : []
  const queue = openRows(items)
  return {
    ...{ view, known, proposed, queue },
    confirmed: confirmedCount(counts) - replaced(items).filter((row) => !expired(row)).length,
    rejected: countOf(counts, 'rejected'),
    // A proposal of the agents is one decision, however many fields it has.
    openCount: countOf(counts, 'proposed') + (firm?.proposal ? 1 : 0),
    changed: counts.reduce((sum, row) => sum + (row.changed ?? 0), 0),
  }
}

function Brief({ canManage, canBuy, head, analyse, board, analysis, firm, asked, say }: View) {
  const { t, site, go } = usePage()
  const { add, refresh, review } = useKnowledgeRoute()
  const { marks, act, fail, restore } = useDecisions(say)
  const { bulk, run: confirmAll, dismiss } = useBulk(canManage)
  // An address can ask for a proposal that is decided by now.
  const { opened, open, set, root } = usePane(
    asked ? { kind: 'proposal' } : undefined,
    ({ kind }) => kind !== 'proposal' || !!firm?.proposal,
  )
  useEffect(() => {
    if (asked) set({ kind: 'proposal' })
  }, [asked])
  const [adding, setAdding] = useState<StatementArea>()
  const [saving, setSaving] = useState(false)
  const { view, known, proposed, queue, confirmed, rejected, openCount, changed } = useView(
    board,
    marks,
    firm,
  )
  const { run, completed } = analysis
  const busy = reading(run)
  const canEdit = site.canStart
  const finished = bulk?.state === 'done' && bulk.changed + bulk.choice + bulk.managers === 0
  useEffect(() => {
    if (!finished) return
    say({ text: t('kxBulkDone', { count: bulk.done }) })
    dismiss()
  }, [finished])
  // A form has its buttons where the message stands.
  const form = opened?.kind === 'profile' || opened?.kind === 'proposal'
  useEffect(() => {
    if (form) say(undefined)
  }, [form])

  const later = opened?.kind === 'walk' ? opened.later : []
  const turn = [...(firm?.proposal ? [proposalKey] : []), ...queue.map(keyOf)].toSorted(
    (a, b) => later.indexOf(a) - later.indexOf(b),
  )
  const active = {
    statement: opened?.kind === 'statement' ? keyOf(follow(view.items, opened.row)) : undefined,
    walk: turn[0],
    proposal: proposalKey,
    list: undefined,
    profile: undefined,
    none: undefined,
  }[opened?.kind ?? 'none']
  function close() {
    open(undefined, active)
    if (asked) go('/wissen', { site: site.workspaceId }, true)
  }
  // After a decision the pane goes back to where the statement was opened from.
  function leave(row: Row) {
    if (opened?.kind !== 'statement' || keyOf(opened.row) !== keyOf(row)) return
    if (opened.list) set(opened.list)
    else close()
  }
  function confirm(row: Row, text?: string) {
    const next = text && text !== row.text ? { text } : {}
    const replace = row.previous && { replace: plainKey(row.previous) }
    act(row, { action: 'confirm', ...next, ...replace }, { state: 'confirmed', ...next })
    leave(row)
  }
  const hands: Hands = {
    canEdit,
    canManage,
    waits: ({ id, version }) =>
      board.items.some((row) => row.id === id && marks.get(keyOf(row))?.version === version),
    confirm,
    reject(row) {
      const text = t(row.previous ? 'kxWasKept' : 'kxWasRejected')
      act(row, { action: 'reject' }, { state: 'rejected' }, { text, undo: () => restore(row) })
      leave(row)
    },
    reopen(row) {
      act(row, { action: 'reopen' }, { state: 'proposed' })
      leave(row)
    },
    write(row, text, saved) {
      const replace = row.previous && { replace: plainKey(row.previous) }
      const action = row.state === 'proposed' ? 'confirm' : 'edit'
      review([{ ...plainKey(row), action, text, ...replace }])
        .then(refresh)
        .then(() => {
          saved()
          if (action === 'confirm') leave(row)
        })
        .catch(fail)
        .finally(() => setSaving(false))
      setSaving(true)
    },
    saving,
    move: (row, area) => act(row, { action: 'edit', area }, { state: row.state, area }),
    elsewhere(row) {
      if (row.field) open({ kind: 'profile' }, keyOf(row))
      else go('/wissen', { site: site.workspaceId, entry: row.id })
    },
  }
  function save(area: StatementArea, text: string) {
    setSaving(true)
    add({ id: DocumentId.parse(crypto.randomUUID()), area, text })
      .then(refresh)
      .then(() => setAdding(undefined))
      .catch(fail)
      .finally(() => setSaving(false))
  }
  const walk = () => open({ kind: 'walk', later: [] })
  const working = bulk?.state === 'running'
  return (
    <div className="stack kx" ref={root} data-side={opened ? '' : undefined}>
      {head({ empty: false, busy })}
      <Top
        firm={firm}
        known={known}
        goal={proposed.find((item) => item.id === 'goals')}
        wished={!!firm?.proposal && !proposed.length}
        counts={{ confirmed, open: openCount, changed }}
        canEdit={canEdit}
        canManage={canManage}
        working={working}
        beside={!!opened}
        walk={walk}
        confirmAll={() => confirmAll()}
        profile={() => open({ kind: 'profile' })}
        proposal={() => open({ kind: 'proposal' }, proposalKey + '-goals')}
      >
        <Strips
          run={run}
          stop={busy && run?.canCancel && <Stop run={run} fail={fail} say={say} />}
          canBuy={canBuy}
          analyse={analyse}
        />
        {bulk && !finished && (
          <BulkStrip
            bulk={bulk}
            close={dismiss}
            again={() => {
              dismiss()
              confirmAll()
            }}
            look={() => {
              dismiss()
              walk()
            }}
          />
        )}
      </Top>
      <div className="kx-body">
        <div className="kx-grid">
          {areas.map((area) => (
            <AreaPanel
              key={area}
              area={area}
              board={view}
              suggested={proposed.find((item) => item.id === area)}
              hands={hands}
              active={active}
              adding={adding === area}
              add={(on) => setAdding(on ? area : undefined)}
              busy={saving}
              save={save}
              open={(row) => open({ kind: 'statement', row }, keyOf(row))}
              propose={() => open({ kind: 'proposal' }, proposalKey + '-' + area)}
              list={(state) => open({ kind: 'list', area, state, page: 1 })}
              confirmAll={canEdit && !working ? confirmAll : undefined}
            />
          ))}
        </div>
        {opened && (
          <Pane
            opened={opened}
            set={set}
            close={close}
            board={view}
            marks={marks}
            hands={hands}
            firm={firm}
            turn={turn}
            openCount={openCount}
            say={say}
          />
        )}
      </div>
      <Foot
        completed={completed}
        rejected={rejected}
        look={() => open({ kind: 'list', state: 'rejected', page: 1 })}
      />
    </div>
  )
}
