import { useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { LinkInsight } from '@crawlfoundry/contracts/audit-insights'
import type { UrlId } from '@crawlfoundry/contracts/access'
import { usePage } from './context.ts'
import { useAuditSearch } from './audit-state.tsx'

type Node = LinkInsight['source'] & { count: number; index: number }
type Connection = { from: Node; to: Node; count: number; broken: boolean; redirect: boolean }
function buildGraph(rows: LinkInsight[]) {
  const sources = new Map<UrlId, Node>(),
    targets = new Map<UrlId, Node>()
  const connections = new Map<string, Connection>()
  function add(points: Map<UrlId, Node>, end: LinkInsight['source'], count: number) {
    const node = points.get(end.urlId) ?? { ...end, count: 0, index: points.size }
    node.count += count
    points.set(end.urlId, node)
    return node
  }
  for (const row of rows) {
    const from = add(sources, row.source, row.count)
    const to = add(targets, row.target, row.count)
    const id = from.urlId + '/' + to.urlId
    const edge = connections.get(id) ?? { from, to, count: 0, broken: false, redirect: false }
    edge.count += row.count
    edge.broken ||= row.status !== null && row.status >= 400
    edge.redirect ||= row.requested !== null
    connections.set(id, edge)
  }
  return {
    sources: [...sources.values()],
    targets: [...targets.values()],
    connections: [...connections.values()],
  }
}

export function LinkGraph({ rows }: { rows: LinkInsight[] }) {
  const { t, search, locale } = usePage()
  const update = useAuditSearch()
  const [zoom, setZoom] = useState(100)
  const [hover, setHover] = useState<string>()
  const { sources, targets, connections } = buildGraph(rows)
  const height = Math.max(sources.length, targets.length, 3) * 52
  function nodes(entries: Node[], side: 'in' | 'out') {
    return (
      <div className="audit-map-nodes">
        {entries.map(({ path, count, urlId }) => {
          const focus = side + '/' + urlId
          return (
            <Button
              className="audit-map-node"
              key={urlId}
              title={path}
              active={search.url === urlId && search.auditSide === side}
              aria-label={t(side === 'in' ? 'auGraphTo' : 'auGraphFrom', { path, count })}
              onFocus={() => setHover(focus)}
              onBlur={() => setHover(undefined)}
              onPointerEnter={() => setHover(focus)}
              onPointerLeave={() => setHover(undefined)}
              onClick={() => update({ auditSide: side, url: urlId })}
            >
              <bdi>{path}</bdi>
              <span>{count.toLocaleString(locale)}</span>
            </Button>
          )
        })}
      </div>
    )
  }
  return (
    <section className="audit-map" aria-label={t('auGraphView')}>
      <div className="toolbar">
        <strong>{t('auGraphView')}</strong>
        <div className="actions">
          <Button
            aria-label={t('auGraphZoomOut')}
            disabled={zoom <= 75}
            onClick={() => setZoom(zoom - 25)}
          >
            −
          </Button>
          <Button
            variant="ghost"
            aria-label={t('auGraphZoomReset') + ' · ' + zoom + '%'}
            onClick={() => setZoom(100)}
          >
            {zoom}%
          </Button>
          <Button
            aria-label={t('auGraphZoomIn')}
            disabled={zoom >= 175}
            icon="plus"
            onClick={() => setZoom(zoom + 25)}
          />
        </div>
      </div>
      <div className="audit-map-scroller" role="region" aria-label={t('auGraphScope')} tabIndex={0}>
        <div className={'audit-map-plane zoom-' + zoom}>
          <div className="audit-map-labels">
            <span>{t('auSourcePage')}</span>
            <span>{t('auTargetPage')}</span>
          </div>
          {nodes(sources, 'out')}
          <svg
            viewBox={`0 0 480 ${height}`}
            width="100%"
            height={height}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {connections.map(({ from, to, count, broken, redirect }) => {
              const y = ((from.index + 0.5) * height) / sources.length
              const end = ((to.index + 0.5) * height) / targets.length
              const dimmed = hover && hover !== 'out/' + from.urlId && hover !== 'in/' + to.urlId
              const strength = Math.min(9, 1.5 + Math.log2(count + 1))
              return (
                <g
                  key={from.urlId + '/' + to.urlId}
                  className={
                    'audit-map-connection ' +
                    (broken ? 'broken' : redirect ? 'via' : 'direct') +
                    (dimmed ? ' muted' : '')
                  }
                >
                  <path
                    d={`M0 ${y} C 235 ${y} 245 ${end} 464 ${end}`}
                    stroke="currentColor"
                    fill="none"
                    strokeWidth={strength}
                  />
                  <path d={`M461 ${end - 5} L480 ${end} L461 ${end + 5}Z`} fill="currentColor" />
                </g>
              )
            })}
          </svg>
          {nodes(targets, 'in')}
        </div>
      </div>
      <div className="audit-body">
        <div className="actions audit-map-key">
          <span className="direct">{t('auGraphDirect')}</span>
          {connections.some((edge) => edge.redirect && !edge.broken) && (
            <span className="via">{t('auGraphVia')}</span>
          )}
          {connections.some((edge) => edge.broken) && <span className="broken">{t('auGraphBad')}</span>}
        </div>
        <p className="sub">{t('auGraphScope')}</p>
      </div>
    </section>
  )
}
