import type { ReactNode } from 'react'
import { Badge, Loading, Panel } from '@crawlfoundry/ui'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import {
  labStatus,
  labWorking,
  resourceKeys,
  type AuditPerformance,
  type AuditPerformanceQuery,
  type LabMeasurement,
  type PageResources,
} from '@crawlfoundry/contracts/audit-performance'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { Meter, type PartTone, type Tone } from './audit-statistics-charts.tsx'
import { duration, rate, ratingTone, size, Timeline } from './audit-performance-charts.tsx'

export type Perf<K extends AuditPerformance['part']> = Extract<AuditPerformance, { part: K }>

export function usePerformance<Q extends AuditPerformanceQuery>(
  auditId: AuditId,
  query: Q,
  enabled = true,
) {
  const { client, site, search } = usePage()
  // Rule set 13. The lab values of the device in the address.
  const asked = search.device === 'desktop' ? { ...query, device: 'desktop' as const } : query
  return useSiteQuery<Perf<Q['part']>>(
    ['audit-performance', auditId, asked.device, asked],
    async (signal) => {
      const value = await client.performance(auditId, asked, signal)
      if (
        value.workspaceId !== site.workspaceId ||
        value.auditId !== auditId ||
        value.part !== query.part
      )
        throw new RequestError('not_found')
      return value as Perf<Q['part']>
    },
    enabled,
    (data: AuditPerformance) =>
      labWorking(data.part === 'summary' ? data.summary.lab.state : data.labState),
  )
}

export function QueryState({
  query,
}: {
  query: { isError: boolean; error: unknown; refetch: () => Promise<unknown> }
}) {
  const { t } = usePage()
  if (query.isError) return <LoadProblem query={query} />
  return <Loading label={t('loading')} />
}

// Lab bounds per metric, as returned with the summary distributions.
export const labBounds = {
  lcp: [2500, 4000],
  tbt: [200, 600],
  cls: [0.1, 0.25],
  fcp: [1800, 3000],
  ttfb: [800, 1800],
} as const
export const scoreTone = (score: number | null | undefined): Tone =>
  score == null ? 'neutral' : ratingTone[labStatus(score)]
export const metricTone = (key: keyof typeof labBounds, value: number | null | undefined): Tone => {
  const rating = rate(value, labBounds[key])
  return rating ? ratingTone[rating] : 'neutral'
}
export const cls = (value: number | null | undefined, locale: string) =>
  value == null ? '–' : value.toLocaleString(locale, { maximumFractionDigits: 3 })

const transferKeys = [
  'document',
  'script',
  'stylesheet',
  'image',
  'font',
  'media',
  'fetch',
  'other',
] as const
const transferTone: Record<(typeof transferKeys)[number], PartTone> = {
  document: 'part1',
  script: 'part2',
  stylesheet: 'part3',
  image: 'part4',
  font: 'neutral',
  media: 'neutral',
  fetch: 'neutral',
  other: 'neutral',
}
export function transferRows(transfer: LabMeasurement['transfer']) {
  return transferKeys
    .map((key) => ({ key, value: transfer[key], tone: transferTone[key] }))
    .filter((row) => row.value > 0)
    .sort((a, b) => b.value - a.value)
}
// Bytes per type as compact rows with a bar, the share of the total and the size.
export function TransferRows({ rows, total }: { rows: ReturnType<typeof transferRows>; total: number }) {
  const { t, locale } = usePage()
  return (
    <ul className="as-breakdown bars pf-bytes">
      {rows.map((row) => (
        <li key={row.key}>
          <span className={'as-dot ' + row.tone} aria-hidden="true" />
          <span className="as-label">{t(`pfType_${row.key}`)}</span>
          <Meter value={row.value} total={total} tone={row.tone} />
          <span className="as-share">
            {total ? (row.value / total).toLocaleString(locale, { style: 'percent' }) : '–'}
          </span>
          <span className="as-count">{size(row.value, locale)}</span>
        </li>
      ))}
    </ul>
  )
}

export function phaseRows(
  phases: NonNullable<LabMeasurement['lcpPhases']>,
  t: ReturnType<typeof usePage>['t'],
) {
  return [
    { key: 'ttfb', label: t('pfPhaseTtfb'), value: phases.ttfb, tone: 'part1' as const },
    { key: 'loadDelay', label: t('pfPhaseDelay'), value: phases.loadDelay, tone: 'part2' as const },
    { key: 'loadDuration', label: t('pfPhaseLoad'), value: phases.loadDuration, tone: 'part3' as const },
    { key: 'renderDelay', label: t('pfPhaseRender'), value: phases.renderDelay, tone: 'part4' as const },
  ]
}

function Figures({ items }: { items: [string, ReactNode, Tone][] }) {
  return (
    <div className="ax-figures pf-figures">
      {items.map(([label, value, tone]) => (
        <div key={label} className={'ax-figure ' + tone}>
          <strong>{value}</strong>
          <span>{label}</span>
        </div>
      ))}
    </div>
  )
}

export function ResourceFigures({ resources }: { resources: PageResources }) {
  const { t, locale } = usePage()
  return (
    <Figures
      items={resourceKeys.map((key) => [
        t(`pfRes_${key}`),
        resources[key].toLocaleString(locale),
        (key === 'blockingScripts' || key === 'blockingStyles') && resources[key] ? 'amber' : 'neutral',
      ])}
    />
  )
}

function Diagnostics({ detail }: { detail: LabMeasurement }) {
  const { t, locale } = usePage()
  const { renderBlocking, cache, images } = detail.diagnostics
  const path = (value: string | null) => <bdi>{value ?? t('pfPrivatePath')}</bdi>
  const rows: { key: string; title: ReactNode; info: string; tone: Tone; mark: string }[] = [
    ...renderBlocking.map((item, i) => ({
      key: 'b' + i,
      title: path(item.path),
      info:
        t(`pfKind_${item.type}`) + ' · ' + duration(item.ms, locale) + ' · ' + size(item.bytes, locale),
      tone: 'red' as const,
      mark: t('pfRenderBlocking'),
    })),
    ...images.map((item, i) => ({
      key: 'i' + i,
      title: path(item.path),
      info:
        t(`pfImage_${item.issue}`) +
        ' · ' +
        size(item.bytes, locale) +
        (item.saving ? ' · ' + t('pfSaving', { size: size(item.saving, locale) }) : ''),
      tone: 'amber' as const,
      mark: t('pfImages'),
    })),
    ...cache.map((item, i) => ({
      key: 'c' + i,
      title: path(item.path),
      info:
        t(`pfType_${item.type}`) +
        ' · ' +
        size(item.bytes, locale) +
        ' · ' +
        (item.ttl === null ? t('pfNoTtl') : t('pfTtl', { time: ttl(item.ttl, locale) })),
      tone: 'amber' as const,
      mark: t('pfCache'),
    })),
  ]
  if (!rows.length) return <p className="as-empty sub">{t('pfNoDiagnostics')}</p>
  return (
    <ul className="pf-diagnostics">
      {rows.map((row) => (
        <li key={row.key}>
          <span className="pf-diag-main">
            {row.title}
            <small>{row.info}</small>
          </span>
          <Badge tone={row.tone}>{row.mark}</Badge>
        </li>
      ))}
    </ul>
  )
}
function ttl(seconds: number, locale: string) {
  if (seconds < 3600) return Math.round(seconds / 60).toLocaleString(locale) + ' min'
  if (seconds < 86400 * 2) return Math.round(seconds / 3600).toLocaleString(locale) + ' h'
  return Math.round(seconds / 86400).toLocaleString(locale) + ' d'
}

// Lab metrics of one page with its load timeline, bytes and concrete diagnostics.
export function LabDetail({ detail }: { detail: LabMeasurement }) {
  const { t, locale, search } = usePage()
  const phases = detail.lcpPhases ? phaseRows(detail.lcpPhases, t) : null
  const bytes = transferRows(detail.transfer)
  return (
    <Panel
      className="pf-page"
      title={t('pfPageTitle')}
      tools={<Badge tone={scoreTone(detail.score)}>{detail.score}/100</Badge>}
    >
      <Figures
        items={[
          [
            t(search.device === 'desktop' ? 'pfDesktopScore' : 'pfScore'),
            detail.score + '/100',
            scoreTone(detail.score),
          ],
          ['LCP', duration(detail.lcp, locale), metricTone('lcp', detail.lcp)],
          ['TBT', duration(detail.tbt, locale), metricTone('tbt', detail.tbt)],
          ['CLS', cls(detail.cls, locale), metricTone('cls', detail.cls)],
          ['FCP', duration(detail.fcp, locale), metricTone('fcp', detail.fcp)],
          ['TTFB', duration(detail.ttfb, locale), metricTone('ttfb', detail.ttfb)],
          ['TTI', duration(detail.tti, locale), 'neutral'],
          [t('pfMainThread'), duration(detail.mainThread.total, locale), 'neutral'],
          [t('pfTransfer'), size(detail.transfer.total, locale), 'neutral'],
          [t('pfRequests'), detail.requests.toLocaleString(locale), 'neutral'],
          [t('pfDom'), detail.domElements.toLocaleString(locale), 'neutral'],
          [
            t('pfLongTasks'),
            detail.longTasks.toLocaleString(locale),
            detail.longTasks ? 'amber' : 'neutral',
          ],
        ]}
      />
      <div className="pf-page-body">
        <div className="stack compact">
          <h3 className="as-label-head">{t('pfTimeline')}</h3>
          {phases ? (
            <Timeline phases={phases} label={t('pfTimeline')} />
          ) : (
            <p className="as-empty sub">{t('pfNoPhases')}</p>
          )}
          {detail.lcpElement && (
            <p className="sub pf-note">
              {t('pfLcpElement')}: <code>{detail.lcpElement.tag}</code>
              {detail.lcpElement.path && (
                <>
                  {' '}
                  · <bdi>{detail.lcpElement.path}</bdi>
                </>
              )}
            </p>
          )}
          <h3 className="as-label-head">{t('pfBytes')}</h3>
          <TransferRows rows={bytes} total={detail.transfer.total} />
          <p className="sub pf-note">
            {[
              t('pfMainScript', { time: duration(detail.mainThread.script, locale) }),
              t('pfMainLayout', {
                time: duration(detail.mainThread.layout + detail.mainThread.style, locale),
              }),
              detail.document.protocol,
              detail.document.encoding,
              detail.blocked ? t('pfBlocked', { count: detail.blocked }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="stack compact">
          <h3 className="as-label-head">{t('pfDiagnostics')}</h3>
          <Diagnostics detail={detail} />
        </div>
      </div>
    </Panel>
  )
}

// Performance block of the page detail. A page outside the lab sample shows its resource counts.
export function PagePerformance({ auditId, urlId }: { auditId: AuditId; urlId: UrlId }) {
  const { t } = usePage()
  const query = usePerformance(auditId, { part: 'page', urlId })
  // Shared with the performance tab. Without a lab browser no page is sampled.
  const summary = usePerformance(auditId, { part: 'summary' })
  const state = query.data?.labState ?? summary.data?.summary.lab.state
  // Runs before the performance record answer not found. They keep the other blocks.
  if (query.error instanceof RequestError && query.error.code === 'not_found') return null
  if (!query.data) return <QueryState query={query} />
  const { row, detail } = query.data
  if (detail?.state === 'measured') return <LabDetail detail={detail} />
  if (!row.resources) return null
  return (
    <Panel
      className="pf-page"
      title={t('pfResources')}
      tools={
        detail?.state === 'failed' ? (
          <Badge tone="amber">{t(`pfFail_${detail.reason}`)}</Badge>
        ) : (
          <span className="sub">
            {t(
              state && (labWorking(state) || state === 'disabled') ? `pfState_${state}` : 'pfNotSampled',
            )}
          </span>
        )
      }
    >
      <ResourceFigures resources={row.resources} />
    </Panel>
  )
}
