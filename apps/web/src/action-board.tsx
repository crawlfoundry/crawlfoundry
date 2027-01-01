import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Lane } from '@crawlfoundry/contracts/agents'
import { Button, pageEnd, Segments } from '@crawlfoundry/ui'
import { useAi } from './ai-display.ts'
import { AgentStateNotice, useAgentState } from './agent-state.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { columns, LaneEmpty, lanes, type PlanParts, type Section } from './plan-sections.tsx'
import type { Moves } from './task-card.tsx'
import './action-board.css'

// Cards a column shows at first and adds with every step.
const step = 20
type Cards = Partial<Record<Lane, number>>

// How the board stood when a card opened its page. The way back leads to the same card.
type Place = { card: string; cards: Cards; tops: Cards }
const places = new Map<string, Place>()

// The plan as columns beside each other. A card opens the page of its task.
export function Board({ sections, shown, pick, box, query }: PlanParts) {
  const { t, site, href, openSite } = usePage()
  const ai = useAi()
  const { state } = useAgentState()
  const [place] = useState(() => places.get(site.workspaceId))
  const [cards, show] = useState<Cards>(place?.cards ?? {})
  const [moves, drag] = useState<Moves>()
  const ready = !query.isPending && !query.isError
  const selected =
    shown === 'all' ? (sections.find(({ rows }) => rows.length > 0)?.lane ?? 'review') : shown
  useRoom(box, ready)
  useReturn(box, ready ? place : undefined)
  const list = (lane: Lane) => box.current?.querySelector('[data-lane="' + lane + '"] > ul')
  const open = (card: string) => {
    const tops = Object.fromEntries(lanes.map((lane) => [lane, list(lane)?.scrollTop ?? 0]))
    places.set(site.workspaceId, { card, cards, tops })
    openSite(site, '/action', { task: card })
  }
  if (query.isError)
    return (
      <div className="panel">
        <LoadProblem query={query} />
      </div>
    )
  return (
    <div className="stack ac-columns">
      <Segments
        label={t('acLane')}
        value={selected}
        change={pick}
        options={sections.map(({ lane, rows }) => ({
          value: lane,
          label: t(columns[lane][0]) + ' ' + String(rows.length),
        }))}
      />
      {ai && state && site.canStart && (
        <div className="panel">
          <AgentStateNotice state={state} />
        </div>
      )}
      <div className="ac-board" ref={box} aria-busy={!ready}>
        {sections.map((section) => (
          <Column
            key={section.lane}
            {...section}
            ready={ready}
            active={section.lane === selected}
            count={cards[section.lane] ?? step}
            more={(count) => show({ ...cards, [section.lane]: count })}
            drop={moves?.[section.lane]}
            opens={(key) => ({
              open: () => open(key),
              href: href('/action', { site: site.workspaceId, task: key }),
              drag,
            })}
          />
        ))}
      </div>
    </div>
  )
}

function Column({
  lane,
  rows,
  ready,
  active,
  count,
  more,
  drop,
  opens,
}: Section & {
  ready: boolean
  // The column a phone shows.
  active: boolean
  count: number
  more: (count: number) => void
  // Set while a card is pulled that may come here.
  drop: (() => void) | undefined
  opens: (key: string) => Parameters<Section['rows'][number]['card']>[0]
}) {
  const { t, locale } = usePage()
  const list = useRef<HTMLUListElement>(null)
  // The button gives way to the cards it brought, so the first of them takes the focus.
  const first = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (first.current === undefined) return
    const card = list.current?.children[first.current]
    card?.querySelector<HTMLElement>('.ac-open')?.focus({ preventScroll: true })
    first.current = undefined
  }, [count])
  const rest = rows.length - count
  return (
    <section
      aria-labelledby={'ac-' + lane}
      data-active={active}
      data-lane={lane}
      data-drop={!!drop || undefined}
      tabIndex={-1}
      onDragOver={drop && ((event) => event.preventDefault())}
      onDrop={
        drop &&
        ((event) => {
          event.preventDefault()
          drop()
        })
      }
    >
      <header>
        <h2 id={'ac-' + lane}>{t(columns[lane][0])}</h2>
        {ready && <span className="sub">{rows.length.toLocaleString(locale)}</span>}
      </header>
      {ready &&
        (rows.length ? (
          <ul
            className="feature-plain"
            ref={list}
            onScroll={({ currentTarget }) => {
              const { scrollTop, clientHeight, scrollHeight, lastElementChild } = currentTarget
              // Whoever stands on the button decides alone. It never vanishes under the focus.
              if (rest <= 0 || lastElementChild?.contains(document.activeElement)) return
              if (scrollTop + 2 * clientHeight > scrollHeight) more(count + step)
            }}
          >
            {rows.slice(0, count).map(({ key, card }) => (
              <li key={key}>{card(opens(key))}</li>
            ))}
            {rest > 0 && (
              <li key="more">
                <Button
                  variant="link"
                  onClick={() => {
                    first.current = count
                    more(count + step)
                  }}
                >
                  {t('acMoreCards', { count: Math.min(step, rest) })}
                </Button>
              </li>
            )}
          </ul>
        ) : (
          <LaneEmpty lane={lane} />
        ))}
    </section>
  )
}

// The board ends where the window ends, whatever stands above and below it. Its columns scroll.
function useRoom(box: RefObject<HTMLDivElement | null>, ready: boolean) {
  useLayoutEffect(() => {
    const board = box.current
    const page = board?.closest('main')
    if (!board || !page) return
    const measure = () => {
      // A page shorter than the window would count the free space below as taken.
      board.style.minHeight = '100dvh'
      const around = pageEnd() - board.offsetHeight
      board.style.minHeight = ''
      board.style.setProperty('--around', String(around) + 'px')
    }
    measure()
    const size = new ResizeObserver(measure)
    size.observe(page)
    return () => size.disconnect()
  }, [box, ready])
}

// Back from a task its card stands where it stood and has the focus again.
function useReturn(box: RefObject<HTMLDivElement | null>, place: Place | undefined) {
  const { site } = usePage()
  useLayoutEffect(() => {
    if (!place) return
    for (const lane of lanes) {
      const list = box.current?.querySelector('[data-lane="' + lane + '"] > ul')
      if (list) list.scrollTop = place.tops[lane] ?? 0
    }
  }, [box, place])
  useEffect(() => {
    if (!place) return
    places.delete(site.workspaceId)
    // The page gives its title the focus first.
    const frame = requestAnimationFrame(() =>
      box.current
        ?.querySelector<HTMLElement>('[data-row="' + place.card + '"]')
        ?.focus({ preventScroll: true }),
    )
    return () => cancelAnimationFrame(frame)
  }, [box, place, site.workspaceId])
}
