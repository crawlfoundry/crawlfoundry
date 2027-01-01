import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Loading, Pager, pageScroller, Segments } from '@crawlfoundry/ui'
import { useAi } from './ai-display.ts'
import { AgentStateNotice, useAgentState } from './agent-state.tsx'
import { Duo } from './backlinks-duo.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { pagerText } from './overview-pager.ts'
import { columns, LaneEmpty, type PlanParts } from './plan-sections.tsx'
import { TaskPane } from './task-pane.tsx'

// Rows of each group while all of them are shown. The rest is one step away.
const groupRows = 20

// The plan as one list, grouped by what happens next. A task opens beside it.
export function Plan({ sections, shown, pick, box, query }: PlanParts) {
  const { t, locale, site, search, go } = usePage()
  const ai = useAi()
  const { state } = useAgentState()
  const opened = search.task
  const open = (task?: string) =>
    go(
      '/action',
      { site: site.workspaceId, ansicht: 'list', task, action: task ? 'plan' : undefined },
      !!opened,
    )
  const [{ page, pageSize }, turn] = useState({ page: 1, pageSize: 50 })
  const frame = useRef<HTMLDivElement>(null)
  const duo = useRef<HTMLDivElement>(null)
  const place = useRef(0)
  const total = sections.reduce((sum, section) => sum + section.rows.length, 0)
  const listed = sections.filter(({ lane, rows }) =>
    shown === 'all' ? rows.length > 0 : lane === shown,
  )
  const task = sections.flatMap(({ rows }) => rows).find(({ key }) => key === opened)?.task
  // On a phone the opened task takes the place of the list, and closing it leads back to the row.
  const side = !!task
  useLayoutEffect(() => {
    const alone = frame.current?.querySelector('.ln-duo-list')?.getClientRects().length === 0
    if (side && alone) frame.current?.scrollIntoView({ block: 'start' })
    return () => {
      if (side && alone) pageScroller().scrollTo(0, place.current)
    }
  }, [side])
  const list = (
    <div className="ac-list" ref={box}>
      {listed.map(({ lane, rows }) => {
        const pages = Math.max(1, Math.ceil(rows.length / pageSize))
        const at = Math.min(page, pages)
        const part =
          shown === 'all' ? rows.slice(0, groupRows) : rows.slice((at - 1) * pageSize, at * pageSize)
        return (
          <section key={lane} aria-labelledby={'ac-' + lane} data-lane={lane} tabIndex={-1}>
            <header>
              <h2 id={'ac-' + lane}>{t(columns[lane][0])}</h2>
              <span className="sub">{rows.length.toLocaleString(locale)}</span>
              {part.length < rows.length && shown === 'all' && (
                <Button variant="link" onClick={() => pick(lane)}>
                  {t('acShowAll', { count: rows.length })}
                </Button>
              )}
            </header>
            {rows.length ? (
              <ul className="feature-plain">
                {part.map(({ key, card }) => (
                  <li key={key}>
                    {card({
                      open: () => {
                        if (!side) place.current = pageScroller().scrollTop
                        open(key === opened ? undefined : key)
                      },
                      current: key === opened,
                    })}
                  </li>
                ))}
              </ul>
            ) : (
              <LaneEmpty lane={lane} />
            )}
            {shown !== 'all' && rows.length > 50 && (
              <Pager
                page={at}
                pageSize={pageSize}
                total={rows.length}
                sizes={[50, 100]}
                change={({ page, pageSize }) => turn({ page, pageSize })}
                text={pagerText(t, locale)}
              />
            )}
          </section>
        )
      })}
      {!listed.length && <p className="ac-lane-empty sub">{t('acEmptyFilter')}</p>}
    </div>
  )
  return (
    <div className="panel ac-plan" ref={frame}>
      <Segments
        label={t('acLane')}
        value={shown}
        change={(lane) => {
          turn({ page: 1, pageSize })
          pick(lane)
        }}
        options={[
          { value: 'all', label: t('acAllLanes') + ' ' + String(total) },
          ...sections.map(({ lane, rows }) => ({
            value: lane,
            label: t(columns[lane][0]) + ' ' + String(rows.length),
          })),
        ]}
      />
      {ai && state && site.canStart && <AgentStateNotice state={state} />}
      {query.isError ? (
        <LoadProblem query={query} />
      ) : query.isPending ? (
        <Loading label={t('loading')} />
      ) : (
        <Duo
          open={task && opened}
          long
          box={duo}
          close={() => open(undefined)}
          list={list}
          side={task && <TaskPane key={opened} task={task} close={() => open(undefined)} />}
        />
      )}
    </div>
  )
}
