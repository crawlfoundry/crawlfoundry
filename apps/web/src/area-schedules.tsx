import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Badge, Button, Check, DataTable, Dialog, Notice, Panel } from '@crawlfoundry/ui'
import { type AreaSchedule } from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { areaAmounts } from './area-quote-data.ts'
import { AreaQuoteView, useAreaConsent } from './area-quote.tsx'
import { LastRunDialog } from './area-run.tsx'
import { euro } from './order-money.tsx'
import { intervals, utc } from './series-cadence.tsx'
import { useSiteOptions } from './site-options.ts'
import { gridLabel } from './area-setup.tsx'
import type { Translate } from './messages.ts'
import { useBinned } from './trash-api.ts'

const stateBadge = {
  draft: ['arStateDraft', 'neutral'],
  active: ['rcActive', 'teal'],
  paused: ['rcPaused', 'neutral'],
  blocked: ['koBlocked', 'amber'],
  complete: ['arStateComplete', 'blue'],
  ended: ['rcEnded', 'neutral'],
} as const

const surfaceLabel = ({ config }: AreaSchedule, t: Translate) =>
  config.business ? t('amMaps') + ' · ' + config.business.name : t('amOrganic')

function ResumeAreaDialog({
  schedule,
  close,
  updated,
}: {
  schedule: AreaSchedule
  close: () => void
  updated: () => void
}) {
  const { t, locale, client, generation, site, linked } = usePage()
  // Only reopening the dialog or an expired price may request another offer. Site
  // revision changes must not replace the terms while the operator is reviewing them.
  const quoteQuery = useQuery({
    queryKey: [
      'area-resume-quote',
      generation,
      site.workspaceId,
      site.accessRevision,
      schedule.id,
      schedule.version,
    ],
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: () =>
      client.previewAreaSchedule({
        resume: { id: schedule.id, version: schedule.version },
        config: schedule.config,
        cadence: schedule.cadence,
        maximumRuns: schedule.maximumRuns,
        capPerRunCents: schedule.capPerRunCents,
        capTotalCents: schedule.capTotalCents,
      }),
  })
  const { confirmed, setConfirmed, expired } = useAreaConsent(quoteQuery.data)
  const { pending, run, problem } = useCommand()
  const total = quoteQuery.data?.priced && areaAmounts(quoteQuery.data, linked, locale).total

  function resume() {
    const q = quoteQuery.data
    if (
      !q?.priced ||
      !q.offerId ||
      !q.validUntil ||
      q.validUntil <= Date.now() ||
      q.reason !== null ||
      q.priceVersion === null ||
      q.maximumCents === null ||
      q.totalCents === null ||
      !confirmed
    )
      return
    const now = Date.now()
    const stepMs = schedule.cadence === 'daily' ? 86400000 : 7 * 86400000
    const first = schedule.firstAt ?? now
    const resumeAt =
      schedule.cadence === 'monthly'
        ? (() => {
            const base = new Date(first)
            const today = new Date(now)
            const diff =
              (today.getUTCFullYear() - base.getUTCFullYear()) * 12 +
              (today.getUTCMonth() - base.getUTCMonth())
            const cand = new Date(base)
            cand.setUTCMonth(base.getUTCMonth() + diff)
            if (cand.getTime() <= now) cand.setUTCMonth(base.getUTCMonth() + diff + 1)
            return cand.getTime()
          })()
        : first > now
          ? first
          : first + (Math.floor((now - first) / stepMs) + 1) * stepMs

    run(async () => {
      await client.changeAreaSchedule({
        action: 'resume',
        offerId: q.offerId,
        id: schedule.id,
        version: schedule.version,
        resumeAt,
        maximumRuns: schedule.maximumRuns,
        priceVersion: q.priceVersion!,
        maximumCents: q.maximumCents!,
        totalCents: q.totalCents!,
        externalUsd: q.externalUsd,
        totalExternalUsd: q.totalExternalUsd,
        confirmed: true,
      })
      return schedule.id
    }, updated)
  }

  return (
    <Dialog title={t('arResumeAction')} closeLabel={t('close')} close={close} dismissible={!pending}>
      <div className="stack compact">
        <ResultPanel query={quoteQuery}>
          {(q) => (
            <>
              <AreaQuoteView
                quote={q}
                icon="place"
                title={schedule.config.location}
                detail={surfaceLabel(schedule, t)}
              />
              {q.priced && q.reason === null && !expired && areaAmounts(q, linked, locale).run && (
                <Check label={t('arConfirmConsent')} checked={confirmed} change={setConfirmed} />
              )}
            </>
          )}
        </ResultPanel>
        {problem}
        <div className="actions end">
          <Button variant="ghost" disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          {expired ? (
            <Button
              variant="primary"
              disabled={quoteQuery.isFetching}
              onClick={() => {
                quoteQuery.refetch().catch(() => undefined)
              }}
            >
              {t('ppRenew')}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={pending || !confirmed || !quoteQuery.data?.priced || !!quoteQuery.data.reason}
              onClick={resume}
            >
              {total
                ? t('arAtMost', { action: t('arResumeAction'), price: total })
                : t('arResumeAction')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export function AreaSchedules({ onEdit }: { onEdit: (schedule: AreaSchedule) => void }) {
  const { t, locale, site, client, generation } = usePage()
  const binned = useBinned()
  const options = useSiteOptions()
  const canManage =
    site.canStart &&
    options.isSuccess &&
    options.data.workspaceId === site.workspaceId &&
    options.data.canManage
  const [page, setPage] = useState(1)
  const [resuming, setResuming] = useState<AreaSchedule>()
  const [inspecting, inspect] = useState<AreaSchedule>()
  const queries = useQueryClient()
  const query = useSiteQuery(
    ['area-schedules', page],
    async (signal) => {
      const data = await client.areaSchedules(page, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    Boolean(canManage),
  )
  const { pending, run, problem } = useCommand()

  if (!canManage || (!query.isError && !query.data?.items.length && page === 1)) return null

  function invalidate() {
    const scope = ['feature', generation, site.workspaceId, site.accessRevision, site.revision]
    queries.invalidateQueries({ queryKey: [...scope, 'area-schedules'] }).catch(() => undefined)
  }

  function quickAction(action: 'pause' | 'end' | 'delete', row: AreaSchedule) {
    run(
      async () => {
        await client.changeAreaSchedule({ action, id: row.id, version: row.version })
        invalidate()
        return row.id
      },
      () => {
        if (action === 'delete') binned({ kind: 'local.grid', items: [row.id] })
      },
    )
  }

  const formatCaps = (row: AreaSchedule) => {
    const parts: string[] = []
    if (row.capPerRunCents !== null)
      parts.push(`${t('arPerRunLabel')}: ${euro(row.capPerRunCents, locale)}`)
    if (row.capTotalCents !== null)
      parts.push(`${t('arTotalLabel')}: ${euro(row.capTotalCents, locale)}`)
    return parts.length ? parts.join(' · ') : '–'
  }

  return (
    <Panel title={t('arSchedules')} className="table-panel">
      {problem}
      {(query.data?.service === 'stopped' || query.data?.service === 'missing') && (
        <Notice tone="amber" title={t('amStopped')} description={t('amStoppedNote')} />
      )}
      {inspecting && <LastRunDialog schedule={inspecting} close={() => inspect(undefined)} />}
      {resuming && (
        <ResumeAreaDialog
          schedule={resuming}
          close={() => setResuming(undefined)}
          updated={() => {
            setResuming(undefined)
            invalidate()
          }}
        />
      )}
      <ResultPanel query={query}>
        {({ items }) => (
          <DataTable
            caption={t('arSchedules')}
            rows={items}
            identify={(row) => row.id}
            empty={null}
            columns={[
              {
                id: 'location',
                title: t('arSetupTitle'),
                mobile: true,
                display: (row) => (
                  <div>
                    <strong>
                      <bdi>{row.config.location}</bdi>
                    </strong>
                    <div className="sub">
                      <bdi>{surfaceLabel(row, t)}</bdi>
                    </div>
                    <div className="sub">
                      {gridLabel(row.config.grid, t)} · {row.config.radiusM.toLocaleString(locale)} m ·{' '}
                      {row.config.keywords.length} Keywords
                    </div>
                  </div>
                ),
              },
              {
                id: 'cadence',
                title: t('rcCadence'),
                display: (row) => (
                  <div>
                    <span>
                      {t(intervals[row.cadence])} · {row.admitted}/{row.maximumRuns}
                    </span>
                    {row.nextAt && <div className="sub">{utc(row.nextAt, locale)}</div>}
                  </div>
                ),
              },
              {
                id: 'caps',
                title: t('arCapSummary'),
                display: (row) => formatCaps(row),
              },
              {
                id: 'state',
                title: t('status'),
                mobile: true,
                display: (row) => {
                  const [label, tone] = stateBadge[row.state]
                  return <Badge tone={tone}>{t(label)}</Badge>
                },
              },
              {
                id: 'actions',
                title: t('arActions'),
                mobile: true,
                display: (row) => (
                  <div className="feature-row">
                    {row.running && (
                      <span className="sub">
                        {row.running.until === null
                          ? t('arRunning')
                          : t('arCollecting', { time: displayDate(row.running.until, locale) })}
                      </span>
                    )}
                    {row.state !== 'draft' && (
                      <Button variant="link" onClick={() => inspect(row)}>
                        {t('amLastRun')}
                      </Button>
                    )}
                    {row.canEdit && (
                      <Button variant="link" disabled={pending} onClick={() => onEdit(row)}>
                        {t('arEditAction')}
                      </Button>
                    )}
                    {row.state === 'active' && (
                      <Button
                        variant="link"
                        disabled={pending}
                        onClick={() => quickAction('pause', row)}
                      >
                        {t('arPauseAction')}
                      </Button>
                    )}
                    {(row.state === 'paused' || row.state === 'blocked') && row.canResume && (
                      <Button variant="link" disabled={pending} onClick={() => setResuming(row)}>
                        {t('arResumeAction')}
                      </Button>
                    )}
                    {row.state !== 'ended' && row.state !== 'complete' && (
                      <Button variant="link" disabled={pending} onClick={() => quickAction('end', row)}>
                        {t('arEndAction')}
                      </Button>
                    )}
                    {!row.running &&
                      (row.state === 'draft' ||
                        row.state === 'ended' ||
                        (row.admitted === 0 && row.state !== 'active')) && (
                        <Button
                          variant="link"
                          disabled={pending}
                          onClick={() => quickAction('delete', row)}
                        >
                          {t('arDeleteAction')}
                        </Button>
                      )}
                  </div>
                ),
              },
            ]}
          />
        )}
      </ResultPanel>
      {query.data && (query.data.total > 30 || page > 1) && (
        <div className="actions end feature-pad">
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
            {t('kwEarlier')}
          </Button>
          <Button disabled={page * 30 >= query.data.total} onClick={() => setPage(page + 1)}>
            {t('kwMore')}
          </Button>
        </div>
      )}
    </Panel>
  )
}
