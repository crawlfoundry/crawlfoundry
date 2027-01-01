import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ReviewCard, ReviewChoice, ReviewList } from '@crawlfoundry/contracts/task-work'
import { Button, EmptyState, GhostList, Icon, Notice } from '@crawlfoundry/ui'
import { useReadFailure } from './action-failure.tsx'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { RequestError } from './api.ts'
import { useCommand } from './evidence.tsx'
import { Archive, Nothing, useArchive } from './suggestions-archive.tsx'
import { useSuggestionCommands, useSuggestions } from './suggestions-api.ts'
import { Pane, Scene, verdictWords, type Verdict } from './suggestions-scene.tsx'
import { subjectText, titleText } from './suggestions-words.ts'
import './suggestions.css'

type Props = { nameOf: (packageId: string) => string | undefined; openPlan: () => void }

// The suggestions, one after the other: what is wrong, how we know and what to do.
export function Suggestions(props: Props) {
  const { t, site, openSite } = usePage()
  const query = useSuggestions()
  const answer = query.data
  // A reload after a decision never takes the review away.
  const [seen, see] = useState<ReviewList>()
  if (answer?.list && answer.list !== seen) see(answer.list)
  const list = answer?.list ?? seen
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  const locked = useLocked(!site.canStart)
  const frame = { backdrop: <Ghost /> }
  if (!list) {
    if (query.isError) return <EmptyState {...frame} state="failed" {...failure} />
    if (!answer) return <EmptyState {...frame} state="running" title={t('loading')} />
    return <EmptyState {...frame} state="empty" title={t('sgOff')} />
  }
  const audit = (variant?: 'primary') => (
    <Button {...(variant && { variant })} icon="audit" onClick={() => openSite(site, '/audit')}>
      {t('goAudit')}
    </Button>
  )
  if (!list.items.length && !list.held.length && list.sources.every(({ connected }) => !connected))
    return site.canStart ? (
      <EmptyState
        {...frame}
        state="start"
        title={t('sgStart')}
        note={t('sgStartHint')}
        action={audit('primary')}
      />
    ) : (
      <EmptyState {...frame} state="locked" title={t('sgStart')} ask={locked.ask} />
    )
  const review = (
    <Review
      key={site.workspaceId}
      list={list}
      reload={() => void query.refetch().catch(() => undefined)}
      {...props}
    />
  )
  if (!list.needsAudit || !site.canStart) return review
  return (
    <>
      <Notice title={t('sgRefreshAudit')} action={audit()} />
      {review}
    </>
  )
}

function Ghost() {
  const { t } = usePage()
  return (
    <div className="panel sg-review">
      <div className="sg-list">
        <GhostList label={t('sgTab')} rows={6} />
      </div>
      <div className="sg-panes">
        <div className="sg-pane">
          <div className="sg-body">
            <section>
              <h3>{t('sgMeasured')}</h3>
              <GhostList label={t('sgMeasured')} rows={5} />
            </section>
            <section>
              <h3>{t('sgDo')}</h3>
              <GhostList label={t('sgDo')} rows={3} />
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}

type Place = string // The reference of a suggestion, or one of these:
const none = 'none'
const archived = 'archive'
const end = 'end'

// Decided suggestions stay in their place until the page is left. The open one stays as well,
// even when somebody else settled it meanwhile. New ones come last.
function merge(before: ReviewCard[], next: ReviewCard[], keep: (ref: string) => boolean) {
  const fresh = new Map(next.map((card) => [card.ref, card]))
  const kept = before.flatMap((card) => fresh.get(card.ref) ?? (keep(card.ref) ? card : []))
  const known = new Set(kept.map(({ ref }) => ref))
  return [...kept, ...next.filter(({ ref }) => !known.has(ref))]
}

function Review({ list, reload, nameOf, openPlan }: Props & { list: ReviewList; reload: () => void }) {
  const { t, locale, site } = usePage()
  const [from, setFrom] = useState(list)
  const [cards, setCards] = useState(list.items)
  const [verdicts, setVerdicts] = useState<Readonly<Record<string, Verdict>>>({})
  const [place, go] = useState<Place>()
  const [said, say] = useState('')
  const archive = useArchive()
  const commands = useSuggestionCommands()
  const command = useCommand('suggestions')
  const [asked, ask] = useState<string>()
  // The data changed on the way, so nothing was decided.
  const [stale, setStale] = useState(false)
  const tabs = useRef<HTMLDivElement>(null)
  const panes = useRef<HTMLDivElement>(null)
  // Set when the pane changes by a decision, so the focus follows.
  const follow = useRef(false)

  const open = cards.filter(({ ref }) => !verdicts[ref])
  const valid = place && (place === archived || place === end || cards.some(({ ref }) => ref === place))
  const at = valid ? place : (open[0]?.ref ?? cards[0]?.ref ?? none)
  if (from !== list) {
    setFrom(list)
    const merged = merge(cards, list.items, (ref) => !!verdicts[ref] || ref === at)
    setCards(merged)
    const current = new Set(list.items.map(({ ref }) => ref))
    const outdated = merged.find(({ ref }) => !current.has(ref) && !verdicts[ref])
    if (outdated) setVerdicts({ ...verdicts, [outdated.ref]: { mine: false } })
  }
  useLayoutEffect(() => {
    const box = tabs.current
    const tab = box?.querySelector<HTMLElement>('[aria-selected=true]')
    if (box && tab) {
      // Only the list moves, never the page.
      const room = { top: tab.offsetTop, left: tab.offsetLeft }
      if (room.top < box.scrollTop) box.scrollTop = room.top
      // The last entry covers the lower end of the list.
      const low = room.top + tab.offsetHeight * 2 - box.clientHeight
      if (low > box.scrollTop) box.scrollTop = low
      if (
        room.left < box.scrollLeft ||
        room.left + tab.offsetWidth * 2 > box.scrollLeft + box.clientWidth
      )
        box.scrollLeft = room.left - box.clientWidth / 2
    }
    if (!follow.current) return
    follow.current = false
    const pane = panes.current?.querySelector<HTMLElement>('.sg-pane:not([inert])')
    pane?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
    const top = panes.current?.parentElement
    const edge = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
    if (top && top.getBoundingClientRect().top < edge) top.scrollIntoView({ block: 'start' })
  }, [at])

  // Shows the next open suggestion after this one.
  function advance(ref: string) {
    const i = cards.findIndex((card) => card.ref === ref)
    const rest = [...cards.slice(i + 1), ...cards.slice(0, i)]
    const next = rest.find((card) => !verdicts[card.ref])
    follow.current = true
    go(next?.ref ?? end)
    return next
  }
  function settle(ref: string, verdict: Verdict) {
    setVerdicts((all) => ({ ...all, [ref]: verdict }))
    const { title } = verdictWords(t, locale, verdict)
    // Somebody else decided: that has to be read before anything moves.
    if (!verdict.mine) return say(title)
    const next = advance(ref)
    say(t('sgDecided', { state: title, next: next ? titleText(t, next) : t('sgDone') }))
  }
  function decide({ ref }: ReviewCard, choice: ReviewChoice) {
    ask(ref)
    setStale(false)
    // It stays in view while the lists around it reload.
    go(ref)
    command.run(
      () => commands.decide(choice),
      ({ status, items }) => {
        const entry = items.find((item) => item.ref === ref)
        if (entry) return settle(ref, { mine: status === 'saved', entry })
        setStale(true)
        reload()
      },
    )
  }
  function reopen(ref: string | undefined) {
    if (ref) setVerdicts((all) => Object.fromEntries(Object.entries(all).filter(([key]) => key !== ref)))
    say(t(ref ? 'sgBackInList' : 'sgBackInPlan'))
  }
  function undo(ref: string, decisionId: string) {
    ask(ref)
    setStale(false)
    command.run(
      () => commands.decide({ kind: 'undo', decisionId }),
      ({ status }) => {
        const verdict = verdicts[ref]
        if (status === 'worked' && verdict) {
          const worked = { ...verdict, worked: true }
          setVerdicts((all) => ({ ...all, [ref]: worked }))
          say(t('sgWorked'))
        } else reopen(ref)
      },
    )
  }
  function move(event: KeyboardEvent) {
    const all = [...(tabs.current?.querySelectorAll<HTMLElement>('[role=tab]') ?? [])]
    const now = all.findIndex((tab) => tab === document.activeElement)
    const last = all.length - 1
    const to = {
      ArrowDown: Math.min(last, now + 1),
      ArrowRight: Math.min(last, now + 1),
      ArrowUp: Math.max(0, now - 1),
      ArrowLeft: Math.max(0, now - 1),
      Home: 0,
      End: last,
    }[event.key]
    if (to === undefined || now < 0) return
    event.preventDefault()
    all[to]?.focus()
    all[to]?.click()
  }
  const planned = cards.reduce((sum, { ref }) => {
    const verdict = verdicts[ref]
    if (!verdict?.mine || verdict.entry?.reason !== 'planned') return sum
    return sum + 1
  }, 0)
  const total = archive.query.data?.total
  const tab = (id: Place, sign: ReactNode, title: string, text: string, state?: string) => (
    <Button
      key={id}
      variant="ghost"
      role="tab"
      aria-selected={at === id}
      aria-controls={'sg-pane-' + id}
      aria-label={[title, text].filter(Boolean).join(', ')}
      // At the end nothing in the list is chosen, but the list stays reachable.
      tabIndex={at === id || (at === end && id === cards[0]?.ref) ? 0 : -1}
      data-state={state}
      data-id={id === archived ? id : undefined}
      onClick={() => go(id)}
    >
      <i aria-hidden="true">{sign}</i>
      <span>
        <strong>{title}</strong>
        <small>{text}</small>
      </span>
    </Button>
  )
  return (
    <section className="panel sg-review" aria-label={t('sgTab')}>
      <p className="sr" role="status">
        {said}
      </p>
      <div
        className="sg-list"
        role="tablist"
        aria-orientation="vertical"
        aria-label={t('sgTab')}
        ref={tabs}
        onKeyDown={move}
      >
        {cards.map((card, i) => {
          const verdict = verdicts[card.ref]
          const good = verdict?.entry?.reason === 'planned'
          return tab(
            card.ref,
            verdict ? <Icon name={good ? 'check' : verdict.entry ? 'close' : 'clock'} /> : i + 1,
            titleText(t, card),
            verdict
              ? t(good ? 'sgPlanned' : verdict.entry ? 'sgRejected' : 'sgOutdated')
              : (subjectText(t, site.domain, card) ?? ''),
            verdict && (good ? 'planned' : 'settled'),
          )
        })}
        {!cards.length && tab(none, <Icon name="check" />, t('sgNone'), t('sgNoneShort'))}
        {tab(
          archived,
          <Icon name="history" />,
          t('sgArchive'),
          total
            ? t('sgArchiveCount', { count: total.toLocaleString(locale) })
            : total === 0
              ? t('sgArchiveNone')
              : '',
        )}
      </div>
      <div className="sg-panes" ref={panes}>
        {cards.map((card) => {
          const verdict = verdicts[card.ref]
          const decisionId = verdict?.mine && !verdict.worked ? verdict.entry?.decisionId : undefined
          return (
            <Scene
              key={card.ref}
              card={card}
              on={at === card.ref}
              verdict={verdict}
              busy={command.busy}
              error={
                asked === card.ref ? (stale ? new RequestError('conflict') : command.error) : undefined
              }
              take={() => decide(card, { kind: 'plan', refs: [card.ref] })}
              reject={(reason) => decide(card, { kind: 'reject', ref: card.ref, reason })}
              undo={decisionId ? () => undo(card.ref, decisionId) : undefined}
              next={verdict && !verdict.mine ? () => advance(card.ref) : undefined}
              openPlan={openPlan}
            />
          )
        })}
        {!cards.length && <Nothing on={at === none} list={list} />}
        <Archive
          on={at === archived}
          archive={archive}
          nameOf={nameOf}
          openPlan={openPlan}
          back={reopen}
        />
        {cards.length > 0 && (
          <Pane
            id={end}
            on={at === end}
            className="sg-end"
            over={<Icon name="done" />}
            title={planned ? t('sgDonePlanned', { count: planned }) : t('sgDone')}
          >
            <p className="sg-lead">{t('sgDoneHint')}</p>
            <Button variant="primary" onClick={openPlan}>
              {t('sgOpenPlan')}
            </Button>
          </Pane>
        )}
      </div>
    </section>
  )
}
