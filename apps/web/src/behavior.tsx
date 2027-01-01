import { useRef, useState } from 'react'
import { Badge, Button, Notice, Panel, Segments, Select, Values } from '@crawlfoundry/ui'
import type { Behavior, Interaction } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useSiteQuery, ResultPanel } from './feature-state.tsx'
import { RequestError } from './api.ts'
import { range } from './analytics-labels.ts'
import {
  pageActivity,
  reachLabel,
  review,
  share,
  total,
  visibleLink,
  type MapLayer,
} from './behavior-data.ts'
import { BehaviorPages } from './behavior-pages.tsx'

export function BehaviorPanel({ id }: { id: string }) {
  const { client, site, generation } = usePage()
  const query = useSiteQuery(['behavior', id, ''], (signal) =>
    client.behavior({ id, page: null }, signal),
  )
  return (
    <ResultPanel query={query}>
      {(data) => (
        <SiteBehavior
          key={[generation, site.workspaceId, site.accessRevision, id].join('/')}
          id={id}
          data={data}
        />
      )}
    </ResultPanel>
  )
}

function focus(element: HTMLElement | null, block: ScrollLogicalPosition = 'center') {
  element?.focus({ preventScroll: true })
  element?.scrollIntoView({ block })
}

function SiteBehavior({ id, data }: { id: string; data: Behavior }) {
  const { client, locale, t } = usePage()
  const [selected, choose] = useState('')
  const [layer, change] = useState<MapLayer>('cell')
  const title = useRef<HTMLSpanElement>(null)
  const detail = useRef<HTMLSpanElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const page = data.pages.includes(selected) ? selected : ''
  const query = useSiteQuery(
    ['behavior', id, 'page', page],
    (signal) => client.behavior({ id, page: page || null }, signal),
    !!page,
  )
  if (
    query.error instanceof RequestError &&
    ['forbidden', 'not_found', 'unauthorized'].includes(query.error.code)
  )
    return <ResultPanel query={query}>{() => null}</ResultPanel>
  function pick(path: string) {
    const row = data.summaries?.find((row) => row.path === path)
    const hint = row && review(row)
    choose(path)
    change(hint === 'dead' || hint === 'rage' ? hint : 'cell')
  }
  const contents = ({ events }: Behavior) =>
    events.length ? (
      <PageEvents events={events} page={page} layer={layer} change={change} />
    ) : (
      <Notice title={t('scNoEvents')} />
    )
  return (
    <>
      {data.syncing && <Notice title={t('bhSyncing')} />}
      {data.dailyLimit && (
        <Notice tone="amber" title={t('bhDailyLimit')} description={t('gsConnectLimit')} />
      )}
      <BehaviorPages
        id={id}
        data={data}
        page={page}
        title={title}
        open={(row, button) => {
          opener.current = button
          pick(row.path)
          focus(detail.current, 'start')
        }}
      />
      <Panel
        className="bh-detail"
        title={
          <span ref={detail} className="bh-focus" tabIndex={-1}>
            {t('scInteraction')}
          </span>
        }
        tools={
          <Select
            label={t('msPageOne')}
            value={page}
            change={(path) => {
              opener.current = null
              pick(path)
            }}
            options={[
              { label: t('scAll'), value: '' },
              ...data.pages.map((value) => ({ value, label: value })),
            ]}
          />
        }
      >
        <div className="bh-context">
          {page && <strong>{page}</strong>}
          <span className="sub">
            {(!data.summaries?.length || page) && data.period && range(t, locale, data.period) + ' · '}
            {t('bhDevices')}
          </span>
          {page && !!data.summaries?.length && (
            <Button
              icon="up"
              variant="link"
              onClick={() => focus(opener.current?.isConnected ? opener.current : title.current)}
            >
              {t('bhBack')}
            </Button>
          )}
        </div>
        {!page && <p className="sub bh-basis">{t('bhBasis')}</p>}
        {page ? <ResultPanel query={query}>{contents}</ResultPanel> : contents(data)}
      </Panel>
    </>
  )
}

function PageEvents({
  events,
  page,
  layer,
  change,
}: {
  events: Interaction[]
  page: string
  layer: MapLayer
  change: (layer: MapLayer) => void
}) {
  const { t, locale } = usePage()
  const count = (n: number | null) => n?.toLocaleString(locale) ?? '–'
  const views = total(events, 'view'),
    clicks = total(events, 'cell'),
    dead = total(events, 'dead'),
    rage = total(events, 'rage')
  const activity = page ? pageActivity(page, events) : null
  const hint = activity && review(activity)
  const actions = {
    dead: 'bhDeadAction',
    rage: 'bhRageAction',
    scroll: 'bhScrollAction',
    partial: 'bhPartialAction',
  } as const
  const cells = events.filter((e) => e.event === layer)
  const maximum = Math.max(1, ...cells.map((c) => c.count))
  const links = events.filter((e) => e.event === 'click' && visibleLink(e.target)).slice(0, 8)
  const depths = (['25', '50', '75', '100'] as const).map((level) => ({
    level,
    recorded: total(events, level),
  }))
  return (
    <div className="stack compact">
      <Values
        items={[
          { label: t('msViews'), icon: 'pages', value: count(views) },
          { label: t('bhClicks'), icon: 'target', value: count(clicks) },
          { label: t('scDead'), icon: 'eye', value: count(dead), tone: 'neutral' },
          { label: t('bhSequenceLabel'), icon: 'activity', value: count(rage), tone: 'amber' },
        ]}
      />
      {hint && hint !== 'none' && hint !== 'small' && (
        <p className="feature-pad sub">{t(actions[hint])}</p>
      )}
      <div className="behavior-grid feature-pad">
        <section className="stack compact">
          <h3>{t('scScroll')}</h3>
          <p className="sub">{t('scDepthHint')}</p>
          {depths.every((item) => item.recorded === null) ? (
            <p className="sub">{t('bhNoDepth')}</p>
          ) : (
            depths.map(({ level, recorded }) => {
              const ratio = share(recorded, views)
              return (
                <div className="behavior-depth" key={level}>
                  <span>{level} %</span>
                  {ratio !== null && views !== null && recorded !== null ? (
                    <div className="bh-ratio">
                      <progress
                        value={ratio}
                        max={1}
                        aria-label={t('scScroll') + ' ' + level + ' %'}
                        aria-valuetext={t('bhCount', { count: recorded, views })}
                      />
                      <span className="sub" aria-hidden="true">
                        {t('bhCount', { count: recorded, views })}
                      </span>
                    </div>
                  ) : (
                    <span className="sub">
                      {recorded !== null && t('bhScrollCount', { count: recorded })}
                    </span>
                  )}
                  <strong>{ratio === null ? '–' : reachLabel(ratio, locale)}</strong>
                </div>
              )
            })
          )}
          {depths.some(({ recorded }) => recorded !== null && share(recorded, views) === null) && (
            <p className="sub">{t('bhScrollGap')}</p>
          )}
        </section>
        <section className="stack compact">
          <h3>{t('scLinks')}</h3>
          {links.length ? (
            links.map((e) => (
              <div key={e.target} className="feature-row split">
                <span className="clip">{e.target}</span>
                <Badge>{e.count.toLocaleString(locale)}</Badge>
              </div>
            ))
          ) : (
            <Notice title={t('msNoClicks')} />
          )}
        </section>
        <section className="stack compact">
          <h3>{t('scMap')}</h3>
          <Segments<MapLayer>
            label={t('bhMapFilter')}
            value={layer}
            change={change}
            options={[
              { label: t('bhClicks'), value: 'cell' },
              { label: t('bhNoTarget'), value: 'dead' },
              { label: t('bhSequences'), value: 'rage' },
            ]}
          />
          {!cells.length ? (
            <p className="sub">{t('bhNoLayer')}</p>
          ) : (
            <>
              <div className="behavior-heat">
                {Array.from({ length: 40 }, (_, i) => {
                  const n = cells.find((entry) => entry.target === String(i))?.count
                  const label =
                    n === undefined
                      ? undefined
                      : t('bhCell', { row: Math.floor(i / 4) + 1, column: (i % 4) + 1, count: n })
                  return (
                    <span
                      key={i}
                      title={label}
                      className={'weight-' + (n ? Math.ceil((n * 4) / maximum) : 0)}
                    >
                      {n !== undefined && (
                        <>
                          <span aria-hidden="true">
                            {n.toLocaleString(locale, n > 9999 ? { notation: 'compact' } : {})}
                          </span>
                          <span className="sr">{label}</span>
                        </>
                      )}
                    </span>
                  )
                })}
              </div>
              <p className="sub">{t('bhMapNote')}</p>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
