import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { Provider, UpdateRequest } from '@crawlfoundry/contracts/sources'
import { Button, Check, Dialog } from '@crawlfoundry/ui'
import { useEffect, useRef, useState } from 'react'
import { workspaceApi, errorLabel } from './api.ts'
import { displayDate, type Page } from './context.ts'
import type { Label } from './messages.ts'
import { sourceName, sourceIssue } from './source-info.tsx'

type Board = Pick<Page, 't' | 'locale' | 'data' | 'feed' | 'generation'>
type Target = { site: WorkspaceOverview; request: UpdateRequest; provider: Provider }
type Outcome = { label: Label; at?: number }
const limit = 20
function connections(sites: WorkspaceOverview[], source?: 'b' | 'g') {
  const results: Target[] = []
  for (const site of sites) {
    for (const feature of ['monitoring', 'googleSearch'] as const) {
      const traffic = feature === 'monitoring'
      if ((source && source !== (traffic ? 'b' : 'g')) || !site.modules?.includes(feature)) continue
      const data = traffic ? site.indicators?.traffic : site.indicators?.search
      if (
        !data?.management?.permitted ||
        data.management.restored ||
        !data.history?.canRefresh ||
        !data.fetchedAt
      )
        continue
      results.push({
        site,
        provider: data.management.provider,
        request: { feature, key: data.history.key, fetchedAt: data.fetchedAt },
      })
    }
  }
  return results
}
const identity = ({ site, request }: Target) =>
  [site.workspaceId, site.accessRevision, request.key, request.fetchedAt].join('/')
export function RefreshReports({
  page,
  sites,
  source,
  title,
}: {
  page: Board
  sites: WorkspaceOverview[]
  source?: 'b' | 'g'
  // When the shown figures were retrieved. Stays in the tooltip, not beside the button.
  title?: string | undefined
}) {
  const [open, show] = useState(false)
  const targets = connections(sites, source)
  if (!targets.length) return null
  return (
    <>
      <Button className="source-update-open" icon="refresh" title={title} onClick={() => show(true)}>
        {page.t('ruOpen')}
      </Button>
      {open && (
        <RefreshDialog key={page.generation} page={page} targets={targets} close={() => show(false)} />
      )}
    </>
  )
}

function RefreshDialog({ page, targets, close }: { page: Board; targets: Target[]; close: () => void }) {
  const { t, locale, feed } = page
  const [checked, select] = useState<string[]>([])
  const [batch, start] = useState<Target[]>()
  const [results, record] = useState<Outcome[]>([])
  const running = useRef<AbortController | null>(null)
  const stopping = useRef(false)
  const [halted, halt] = useState(false)
  useEffect(() => () => running.current?.abort(), [])
  const chosen = targets.filter((row) => checked.includes(identity(row)))
  const count = chosen.length
  const finished = !!batch && results.length === batch.length
  const working = !!batch && !finished
  const updated = results.filter((row) => row.label === 'ruSaved').length
  const deferred = results.filter(
    (row) => row.label === 'ruDeferred' || row.label === 'ruSkipped',
  ).length
  function dismiss() {
    running.current?.abort()
    if (working) feed.refresh()
    close()
  }
  async function run() {
    if (running.current || !count || count > limit) return
    const controller = new AbortController()
    running.current = controller
    start(chosen)
    for (const { site, request } of chosen) {
      if (controller.signal.aborted) return
      if (stopping.current) {
        record((rows) => [...rows, { label: 'ruSkipped' }])
        continue
      }
      let outcome: Outcome
      try {
        const reply = await workspaceApi(page.data.identity.session, site).updateSource(
          request,
          controller.signal,
        )
        outcome = reply.issue
          ? { label: sourceIssue[reply.issue] }
          : reply.state === 'deferred'
            ? { label: 'ruDeferred' }
            : { label: 'ruSaved', at: reply.fetchedAt }
      } catch (error) {
        outcome = { label: errorLabel(error) }
      }
      if (controller.signal.aborted) return
      record((rows) => [...rows, outcome])
    }
    running.current = null
    feed.refresh()
  }
  const all = count === Math.min(targets.length, limit)
  return (
    <Dialog title={t('ruOpen')} closeLabel={t('close')} close={dismiss}>
      <section className="source-update">
        {batch ? (
          <div role="status">
            <strong>
              {finished
                ? t('ruDone', { count: updated, deferred, failed: results.length - updated - deferred })
                : t('ruCurrent', { done: results.length, count: batch.length })}
            </strong>
            {working && <p className="sub">{t('ruStopInfo')}</p>}
          </div>
        ) : (
          <>
            <p>{t('ruIntro')}</p>
            <div className="feature-row split">
              <Button
                variant="link"
                onClick={() => select(all ? [] : targets.slice(0, limit).map(identity))}
              >
                {t(all ? 'ruDeselect' : targets.length > limit ? 'ruFirst' : 'ruAll')}
              </Button>
              {targets.length > limit && <span className="sub">{t('ruMax')}</span>}
            </div>
          </>
        )}
        <ul aria-label={t('ruOpen')}>
          {(batch ?? targets).map((row, i) => {
            const key = identity(row)
            const picked = checked.includes(key)
            const outcome = results[i]
            const label = outcome?.label ?? (i === results.length ? 'ruWorking' : 'ruNext')
            const live = !batch
              ? row
              : targets.find(
                  (target) =>
                    target.site.workspaceId === row.site.workspaceId &&
                    target.site.accessRevision === row.site.accessRevision &&
                    target.provider === row.provider,
                )
            if (!live) return <li key={key}>{t('ruMissing')}</li>
            const name = sourceName(t, row.provider)
            return (
              <li key={key}>
                {!batch && (
                  <Check
                    label={live.site.domain + ' · ' + name + ' · ' + live.site.organization}
                    hiddenLabel
                    checked={picked}
                    disabled={!picked && count >= limit}
                    change={(on) =>
                      select(
                        on ? [...chosen.map(identity), key] : checked.filter((value) => value !== key),
                      )
                    }
                  />
                )}
                <div className="grow">
                  <strong>{live.site.domain}</strong>
                  <span className="sub">
                    {name} · {live.site.organization}
                  </span>
                </div>
                <div className="source-update-state">
                  {batch && (
                    <strong
                      data-outcome={outcome ? (label === 'ruSaved' ? 'ok' : 'warning') : undefined}
                    >
                      {t(label)}
                    </strong>
                  )}
                  <span className="sub">
                    {displayDate(outcome?.at ?? row.request.fetchedAt, locale)}
                  </span>
                </div>
              </li>
            )
          })}
        </ul>
        <div className="feature-row split">
          {!batch ? (
            <>
              <Button variant="ghost" onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                icon="refresh"
                disabled={!count}
                onClick={() => {
                  run().catch((error) => {
                    running.current = null
                    record((rows) => [
                      ...rows,
                      ...chosen.slice(rows.length).map(() => ({ label: errorLabel(error) })),
                    ])
                  })
                }}
              >
                {t('ruStart', { count })}
              </Button>
            </>
          ) : finished ? (
            <Button onClick={close}>{t('close')}</Button>
          ) : (
            <Button
              disabled={halted}
              onClick={() => {
                stopping.current = true
                halt(true)
              }}
            >
              {t('ruStop')}
            </Button>
          )}
        </div>
      </section>
    </Dialog>
  )
}
