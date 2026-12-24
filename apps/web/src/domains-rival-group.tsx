import { useMemo, useState } from 'react'
import type { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import type { Comparison, Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { Button, Check, DataTable, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { comparisonGroup, overviewRivals, type RivalPoint } from './domains-rival-data.ts'
import { regionParams } from './keyword-region.ts'

function scale(values: number[]) {
  const max = Math.max(1, ...values)
  const step = Math.ceil(max / 4)
  const count = Math.ceil(max / step)
  return { max: step * count, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) }
}

function plot(points: RivalPoint[]) {
  const known = points.filter(({ shared, union, found }) => shared !== null && (union > 0 || !found))
  const horizontal = scale(known.map((point) => point.found))
  const vertical = scale(known.map((point) => point.shared ?? 0))
  const x = (n: number) => 52 + (292 * n) / horizontal.max
  const y = (n: number) => 170 - (145 * n) / vertical.max
  const markers: { x: number; y: number; labelY: number; domains: string[] }[] = []
  for (const point of known) {
    const cx = x(point.found)
    const cy = y(point.shared ?? 0)
    const duplicate = markers.find((marker) => marker.x === cx && marker.y === cy)
    if (duplicate) {
      duplicate.domains.push(point.domain)
      continue
    }
    // Keep exact positions and move only the numbered label in a dense cluster.
    const labelY = [0, -23, 23, -46, 46, -69, 69, -92, 92]
      .map((offset) => cy + offset)
      .find((v) => v >= 14 && v <= 177 && markers.every((m) => Math.hypot(m.x - cx, m.labelY - v) > 21))
    markers.push({ x: cx, y: cy, labelY: labelY ?? cy, domains: [point.domain] })
  }
  return { markers, horizontal, vertical, x, y }
}

export function RivalPlot({
  reference,
  points,
  total,
  analyze,
  selection,
}: {
  reference: string
  points: RivalPoint[]
  total: number
  analyze?: ((domain: string) => void) | undefined
  selection?: { domains: string[]; change: (domains: string[]) => void }
}) {
  const { t, locale } = usePage()
  const { markers, horizontal, vertical, x, y } = plot(points)
  const base = t('dmRivalBase', { domain: reference, count: total })
  const fraction = (n: number | null, base: number) =>
    n === null || !base ? '–' : n.toLocaleString(locale) + ' / ' + base.toLocaleString(locale)
  return (
    <div className="dm-rivals">
      <div className="feature-pad sub">{base}</div>
      <div className="dm-rival-visual">
        {markers.length ? (
          <svg viewBox="0 0 372 226" role="img" aria-label={t('dmRivalPlot') + ' · ' + base}>
            {horizontal.ticks.map((n) => (
              <g key={n}>
                <line x1={x(n)} x2={x(n)} y1={25} y2={170} />
                <text x={x(n)} y={193}>
                  {n.toLocaleString(locale)}
                </text>
              </g>
            ))}
            {vertical.ticks.map((n) => (
              <g key={n}>
                <line x1={52} x2={344} y1={y(n)} y2={y(n)} />
                <text x={37} y={y(n) + 4}>
                  {n.toLocaleString(locale)}
                </text>
              </g>
            ))}
            <text className="dm-axis" x={198} y={217}>
              {t('dmRivalX')}
            </text>
            <text className="dm-axis" transform="translate(12 98) rotate(-90)">
              {t('dmRivalY')}
            </text>
            {markers.map(({ x, y, labelY, domains }, index) => (
              <g className="dm-point" key={domains[0]}>
                <title>{domains.join(', ')}</title>
                {labelY !== y && (
                  <>
                    <line x1={x} y1={y} x2={x} y2={labelY} />
                    <circle cx={x} cy={y} r={3} />
                  </>
                )}
                <circle cx={x} cy={labelY} r={10} />
                <text x={x} y={labelY + 4}>
                  {index + 1}
                </text>
              </g>
            ))}
          </svg>
        ) : (
          <p className="sub feature-pad">{t('dmUncertain')}</p>
        )}
        <DataTable
          caption={t('doRivals')}
          rows={points}
          identify={(point) => point.domain}
          empty={null}
          columns={[
            {
              id: 'domain',
              title: t('docDomain'),
              mobile: true,
              display: ({ domain, ahead, behind }) => {
                const number = markers.findIndex((marker) => marker.domains.includes(domain)) + 1
                return (
                  <div className="dm-rival-choice">
                    {selection && (
                      <Check
                        hiddenLabel
                        label={t('dmRivalChoose', { domain })}
                        checked={selection.domains.includes(domain)}
                        change={(checked) =>
                          selection.change(
                            checked
                              ? [...selection.domains, domain]
                              : selection.domains.filter((item) => item !== domain),
                          )
                        }
                      />
                    )}
                    <div>
                      <div className="dm-rival-name">
                        {!!number && (
                          <span className="dm-rival-key" title={t('dmRivalDetails', { number })}>
                            {number}
                          </span>
                        )}
                        {analyze ? (
                          <Button variant="link" onClick={() => analyze(domain)}>
                            <bdi>{domain}</bdi>
                          </Button>
                        ) : (
                          <bdi>{domain}</bdi>
                        )}
                      </div>
                      {!!behind && <div className="sub">{t('dmRivalAhead', { count: behind })}</div>}
                      {!!ahead && <div className="sub">{t('dmYouAhead', { count: ahead })}</div>}
                    </div>
                  </div>
                )
              },
            },
            {
              id: 'found',
              title: t('dmFound'),
              mobile: true,
              numeric: true,
              display: (row) => fraction(row.found, row.checked),
            },
            {
              id: 'shared',
              title: t('dmOverlap'),
              mobile: true,
              numeric: true,
              display: (row) =>
                row.shared === null ? (
                  t('dmUncertain')
                ) : (
                  <>
                    {row.union ? fraction(row.shared, row.union) : row.found ? t('dmUncertain') : 0}
                    {!!row.union && (
                      <div className="sub">
                        {(row.shared / row.union).toLocaleString(locale, {
                          style: 'percent',
                          maximumFractionDigits: 1,
                        })}
                      </div>
                    )}
                  </>
                ),
            },
            {
              id: 'checked',
              title: t('dmRivalChecked'),
              numeric: true,
              display: (row) => fraction(row.pairSize, total),
            },
          ]}
        />
      </div>
      <div className="feature-pad sub">{t('dmRivalMethod')}</div>
    </div>
  )
}

export function RivalGroup({
  data,
  market,
  analyze,
}: {
  data: DomainSnapshot | Comparison
  market: Market
  analyze?: (domain: string) => void
}) {
  const { t, site, openSite, search } = usePage()
  const [picked, select] = useState<string[]>([])
  const rivals = useMemo(() => overviewRivals(data, site.domain), [data, site.domain])
  if (!rivals.total || !rivals.points.length || !site.modules?.includes('competition')) return null
  const group = picked.filter((domain) => rivals.points.some((point) => point.domain === domain))
  const valid = comparisonGroup(group.join(','), site.domain)
  const imported = 'kind' in data
  return (
    <Panel title={t('doRivals')}>
      <RivalPlot {...rivals} analyze={analyze} selection={{ domains: group, change: select }} />
      <div className="feature-footer feature-row split">
        <span className="sub">{t('dmRivalLink')}</span>
        <Button
          icon="layers"
          disabled={!valid}
          onClick={() => {
            if (!valid) return
            openSite(site, '/domains', {
              ...regionParams(market),
              kwLocation: market.location ?? undefined,
              zeit: search.zeit ?? '30',
              term:
                imported && marketDomain(data.domain) !== marketDomain(site.domain)
                  ? data.domain
                  : undefined,
              marketDoc: imported ? search.marketDoc : undefined,
              linkDoc: imported ? search.linkDoc : undefined,
              page: imported ? undefined : search.page,
              rivals: valid.join(','),
            })
          }}
        >
          {t('dmRivalCompare')} · {group.length}
        </Button>
      </div>
    </Panel>
  )
}
