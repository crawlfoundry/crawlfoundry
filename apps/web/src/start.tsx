import { useId, useState } from 'react'
import { FileSelection } from './static-export.tsx'
import { CancelAuditAction } from './cancel-audit.tsx'
import { PublicAuditAction } from './public-audit.tsx'
import { defaultPageLimit, PublicHttpsOrigin, unverifiedPageLimit } from '@crawlfoundry/contracts/fetch'
import { auditSource } from './first-audit.tsx'
import { recheckProblem, type ExportSelection } from './first-audit-files.ts'
import type { Operation } from '@crawlfoundry/contracts/audit'
import type { ProofValue } from '@crawlfoundry/contracts/evidence'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { Badge, Button, Dialog, Icon, Notice, Panel, SiteMark } from '@crawlfoundry/ui'
import { useSiteOptions } from './site-options.ts'
import { errorLabel, RequestError } from './api.ts'
import { jobCount, statusTone, underway, usePage } from './context.ts'
// Owned by the page so refetching a work package cannot reset the pending request key.
export function useStartState() {
  const [key, setKey] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  return { key, setKey, busy, setBusy, error, setError }
}
export function Start({
  state,
  recheck,
  disabled = false,
}: {
  state: ReturnType<typeof useStartState>
  recheck?: { packageId: PackageId; baseline: ProofValue }
  disabled?: boolean
}) {
  const { t, site, feed, generation, client, search } = usePage()
  const { key, setKey, busy, setBusy, error, setError } = state
  const prefs = useSiteOptions()
  const sourceId = useId()
  const [files, selectFiles] = useState<ExportSelection>()
  // Starts without an owner check stay within the unverified page limit.
  const [chosenLimit, setLimit] = useState(Math.min(site.pageLimit ?? 25, unverifiedPageLimit))
  const [publicOpen, setPublicOpen] = useState(false)
  const packageId = recheck?.packageId
  const approveOnce = packageId && search.action === 'agenten'
  const pageLimit = recheck?.baseline.pageLimit ?? chosenLimit
  const problem = site.offline && files && recheck ? recheckProblem(files, recheck.baseline) : undefined
  const incomplete = Boolean(site.offline && (!files || problem))
  const current = jobCount(site, underway) > 0
  if (!site.canStart) return <Badge icon="shield">{t('readOnly')}</Badge>
  const source = auditSource(site)
  const renderRequired = recheck?.baseline.source === 'rendered'
  const publicAction =
    site.offline &&
    prefs.data?.operator &&
    prefs.data.owner &&
    PublicHttpsOrigin.safeParse('https://' + site.domain).success &&
    (!recheck || recheck.baseline.source === 'http' || renderRequired) ? (
      <PublicAuditAction
        open={publicOpen}
        setOpen={setPublicOpen}
        disabled={disabled || busy || current}
        pageLimit={recheck?.baseline.pageLimit ?? site.pageLimit ?? defaultPageLimit}
        packageId={packageId}
        renderRequired={renderRequired}
      />
    ) : null
  if (renderRequired)
    return publicAction ?? <Notice tone="amber" title={t('faPublicRenderUnavailable')} />
  if (site.offline && recheck?.baseline.source === 'http')
    return publicAction ?? <Badge icon="shield">{t('faPublicOpen')}</Badge>
  const https = source === 'httpsSource'
  if (site.origin && !site.httpReady)
    return (
      <Notice
        icon="offline"
        tone="amber"
        title={t(https ? 'faHttpsUnavailable' : 'faUnavailable')}
        description={t(https ? 'faHttpsDisconnected' : 'faDisconnected')}
      />
    )
  const close = () => {
    if (!busy) {
      setKey(undefined)
      selectFiles(undefined)
      setError(undefined)
    }
  }
  const submit = () => {
    if (!key || busy || current || disabled || incomplete) return
    setBusy(true)
    setError(undefined)
    const request = { pageLimit, ...(packageId ? { packageId } : {}) }
    const pending =
      site.offline && files
        ? client.importSite(key, { ...request, mode: 'export', ...files })
        : client.start(key, { ...request, mode: site.origin ? 'http' : 'sample' })
    pending
      .then(() => {
        if (feed.getSnapshot().generation !== generation) return
        setKey(undefined)
        selectFiles(undefined)
        feed.refresh()
      })
      .catch((failure: unknown) => {
        if (feed.getSnapshot().generation !== generation) return
        if (
          failure instanceof RequestError &&
          ['unauthorized', 'forbidden', 'not_found'].includes(failure.code)
        )
          feed.restart()
        else setError(failure)
      })
      .finally(() => setBusy(false))
  }
  return (
    <>
      {source && (
        <span className="fa-source" id={sourceId}>
          <Icon name={source === 'faExport' ? 'folder' : 'globe'} />
          <span>
            {t(current ? 'running' : 'faNext')} · <span>{t(source)}</span>
          </span>
        </span>
      )}
      <Button
        icon={current ? 'loading' : site.latest ? 'refresh' : 'play'}
        aria-describedby={source ? sourceId : undefined}
        disabled={Boolean(current) || disabled || busy}
        variant={key || publicOpen ? 'plain' : 'primary'}
        onClick={() => {
          setLimit(Math.min(site.pageLimit ?? prefs.data?.pageLimit ?? 25, unverifiedPageLimit))
          setKey(crypto.randomUUID())
        }}
      >
        {t(
          current
            ? 'running'
            : packageId
              ? 'recheck'
              : publicAction
                ? 'faPublicImport'
                : site.latest
                  ? 'again'
                  : site.origin || site.offline
                    ? 'auditSite'
                    : 'startSample',
        )}
      </Button>
      {publicAction}
      {key && (
        <Dialog title={t('confirmTitle')} close={close} closeLabel={t('close')}>
          <div className="stack fa-confirm">
            <div className="fa-target">
              <SiteMark domain={site.domain} />
              <div>
                <strong>
                  <bdi>{site.origin ?? site.domain}</bdi>
                </strong>
                <span className="sub">
                  <bdi>{site.organization}</bdi>
                  {source && <> · {t(source)}</>}
                </span>
              </div>
            </div>
            {recheck && (
              <div className="stack compact">
                <strong>{t(recheck.baseline.rule)}</strong>
                <bdi className="url-path">
                  {recheck.baseline.domain}
                  {recheck.baseline.path}
                </bdi>
                <p className="sub">{t('apOneCheck')}</p>
              </div>
            )}
            {site.offline && (
              <>
                {packageId && <p>{t('exportAgain')}</p>}
                <FileSelection
                  limit={pageLimit}
                  packageId={packageId}
                  disabled={busy}
                  change={(next) => {
                    selectFiles(next)
                    setKey(crypto.randomUUID())
                    setError(undefined)
                  }}
                />
                {problem && recheck && (
                  <Notice
                    tone="amber"
                    alert
                    title={t(problem, { path: decodeURIComponent(recheck.baseline.path) })}
                  />
                )}
              </>
            )}
            <dl className="confirmation">
              {packageId && (
                <>
                  <dt>{t('packageId')}</dt>
                  <dd>
                    <code>{packageId}</code>
                  </dd>
                </>
              )}
              <dt>{t('pageLimit')}</dt>
              <dd>{pageLimit}</dd>
              <dt>{t('rendering')}</dt>
              <dd>{t('staticOnly')}</dd>
              <dt>{t('duration')}</dt>
              <dd>{t(site.origin ? 'httpDuration' : 'sampleDuration')}</dd>
              <dt>{t('amount')}</dt>
              <dd>{t('cost')}</dd>
            </dl>
            <p className="fa-info">
              {t(
                site.offline
                  ? 'exportInfo'
                  : https
                    ? 'faHttpsInfo'
                    : site.origin
                      ? 'httpInfo'
                      : 'priceInfo',
              )}
            </p>
            {error !== undefined && <Notice tone="red" alert title={t(errorLabel(error))} />}
            <div className="actions end">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                disabled={busy || Boolean(current) || disabled || incomplete}
                icon={busy ? 'loading' : 'play'}
                variant="primary"
                onClick={submit}
              >
                {t(error ? 'retry' : approveOnce ? 'apOnce' : packageId ? 'recheck' : 'start')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

function progressDescription(job: Operation) {
  if (job.status === 'cancelled') return 'auditCancelled'
  if (job.cancelRequested && underway(job.status)) return 'cancelAuditPending'
  if (job.cancelRequested && job.status === 'acceptance_unknown') return 'cancelAuditReconcile'
  if (job.reason === 'access_changed') return 'accessChanged'
  if (job.reason === 'timed_out') return 'timeOut'
  if (job.reason === 'check_failed') return 'failedCheck'
  return job.reason ?? 'worker'
}

export function Progress({ job }: { job: Operation }) {
  const { t, site, path, openSite } = usePage()
  if (job.status === 'completed' || job.workspaceId !== site.workspaceId) return null
  const cancelled = job.status === 'cancelled'
  const stopping = job.cancelRequested && underway(job.status)
  return (
    <Panel>
      <Notice
        title={t(stopping ? 'cancellingAudit' : job.status)}
        tone={statusTone[job.status]}
        icon={cancelled ? 'close' : underway(job.status) ? 'loading' : 'warning'}
        description={
          job.progress && job.status === 'running' && !stopping
            ? t('crawlProgress', job.progress)
            : t(progressDescription(job))
        }
        action={
          cancelled && path === '/lauf' && !job.packageId && site.canStart ? (
            <Button icon="next" onClick={() => openSite(site, '/audit')}>
              {t('goAudit')}
            </Button>
          ) : (
            <CancelAuditAction key={job.operationId} job={job} />
          )
        }
      />
    </Panel>
  )
}
