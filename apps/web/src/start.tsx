import { useState } from 'react'
import { FileSelection } from './static-export.tsx'
import { CancelAuditAction } from './cancel-audit.tsx'
import { PublicAuditAction } from './public-audit.tsx'
import { defaultPageLimit, PublicHttpsOrigin, unverifiedPageLimit } from '@crawlfoundry/contracts/fetch'
import { auditSource } from './first-audit.tsx'
import { recheckProblem, type ExportSelection } from './first-audit-files.ts'
import { crawlConsent, type Accepted, type Operation } from '@crawlfoundry/contracts/audit'
import type { ProofValue } from '@crawlfoundry/contracts/evidence'
import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  Badge,
  Button,
  HeadNote,
  Notice,
  Panel,
  SiteMark,
  StepDialog,
  type DialogStep,
} from '@crawlfoundry/ui'
import { useSiteOptions } from './site-options.ts'
import { errorLabel, RequestError } from './api.ts'
import { OwnLimit } from './team-spending-request.tsx'
import { jobCount, statusTone, underway, usePage } from './context.ts'
import { crawlPriceChanged, useCrawlPrice } from './empty-state-owner.tsx'
// Owned by the page so refetching a work package cannot reset the pending request key.
export function useStartState() {
  const [key, setKey] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  return { key, setKey, busy, setBusy, error, setError }
}

// Keep selected files local to the dialog. Only the page owns an in-flight start.
export function useStartDialog(state: ReturnType<typeof useStartState>) {
  const { t, feed, generation } = usePage()
  const { key, setKey, busy, setBusy, error, setError } = state
  const [files, selectFiles] = useState<ExportSelection>()
  const changeFiles = (next: ExportSelection | undefined) => {
    selectFiles(next)
    setKey(crypto.randomUUID())
    setError(undefined)
  }
  const close = () => {
    if (busy) return
    setKey(undefined)
    selectFiles(undefined)
    setError(undefined)
  }
  const start = (request: (key: string) => Promise<Accepted>) => {
    if (!key || busy) return
    setBusy(true)
    setError(undefined)
    request(key)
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
          return feed.restart()
        // A changed price needs a new confirmation. Other retries keep their key.
        if (crawlPriceChanged(failure)) {
          feed.refresh()
          setKey(crypto.randomUUID())
        }
        setError(failure)
      })
      .finally(() => setBusy(false))
  }
  const changed = crawlPriceChanged(error)
  const notice = error !== undefined && (
    <OwnLimit error={error}>
      <Notice
        tone={changed ? 'amber' : 'red'}
        alert
        title={t(changed ? 'crPriceChanged' : errorLabel(error))}
      />
    </OwnLimit>
  )
  return { files, changeFiles, close, start, notice, retry: !!error && !changed }
}

type Recheck = { packageId: PackageId; baseline: ProofValue }

// Keep the verified HTTPS service separate from the ordinary workspace crawl.
export function usePublicStart(disabled: boolean, recheck?: Recheck) {
  const { site } = usePage()
  const prefs = useSiteOptions()
  const [publicOpen, setPublicOpen] = useState(false)
  const renderRequired = recheck?.baseline.source === 'rendered'
  const publicAction =
    site.canStart &&
    site.offline &&
    prefs.data?.operator &&
    prefs.data.owner &&
    PublicHttpsOrigin.safeParse('https://' + site.domain).success &&
    (!recheck || recheck.baseline.source === 'http' || renderRequired) ? (
      <PublicAuditAction
        open={publicOpen}
        setOpen={setPublicOpen}
        disabled={disabled}
        pageLimit={recheck?.baseline.pageLimit ?? site.pageLimit ?? defaultPageLimit}
        packageId={recheck?.packageId}
        renderRequired={renderRequired}
      />
    ) : null
  return { publicAction, publicOpen, renderRequired, prefs }
}

export function Start({
  state,
  recheck,
  disabled = false,
  icon,
}: {
  state: ReturnType<typeof useStartState>
  recheck?: Recheck
  disabled?: boolean
  // The label of a quiet icon button in the head of another area.
  icon?: string | undefined
}) {
  const { t, site, client } = usePage()
  const { key, setKey, busy } = state
  const { files, changeFiles, close, start, notice, retry } = useStartDialog(state)
  // Starts without an owner check stay within the unverified page limit.
  const [chosenLimit, setLimit] = useState(
    Math.min(site.pageLimit ?? defaultPageLimit, unverifiedPageLimit),
  )
  const packageId = recheck?.packageId
  const pageLimit = recheck?.baseline.pageLimit ?? chosenLimit
  const problem = site.offline && files && recheck ? recheckProblem(files, recheck.baseline) : undefined
  const incomplete = Boolean(site.offline && (!files || problem))
  const current = jobCount(site, underway) > 0
  const { publicAction, publicOpen, renderRequired, prefs } = usePublicStart(
    disabled || busy || current,
    recheck,
  )
  // Only a crawl of the live website is priced, imports and the local example are free.
  const price = useCrawlPrice('off', pageLimit)
  if (!site.canStart) return <Badge icon="shield">{t('readOnly')}</Badge>
  const source = auditSource(site)
  if (renderRequired)
    return publicAction ?? <Notice tone="amber" title={t('faPublicRenderUnavailable')} />
  if (site.offline && recheck?.baseline.source === 'http')
    return publicAction ?? <Badge icon="shield">{t('faPublicOpen')}</Badge>
  const https = source === 'httpsSource'
  if (site.origin && !site.httpReady)
    return icon ? null : (
      <HeadNote>
        <Notice
          icon="offline"
          tone="amber"
          title={t(https ? 'faHttpsUnavailable' : 'faUnavailable')}
          description={t(https ? 'faHttpsDisconnected' : 'faDisconnected')}
        />
      </HeadNote>
    )
  const submit = () => {
    if (current || disabled || incomplete) return
    const request = { pageLimit, ...(packageId ? { packageId } : {}) }
    // A crawl of the live website sends the price version the person saw.
    start((key) =>
      site.offline && files
        ? client.importSite(key, { ...request, mode: 'export', ...files })
        : client.start(
            key,
            site.origin
              ? {
                  ...request,
                  mode: 'http',
                  ...crawlConsent(site, pageLimit),
                }
              : { ...request, mode: 'sample' },
          ),
    )
  }
  function confirmationDialog() {
    if (!key) return null
    const steps: DialogStep[] = [
      // An export first needs its files.
      ...(site.offline
        ? [
            {
              id: 'files',
              label: t('exportFiles'),
              ready: !incomplete,
              content: (
                <div className="stack fa-confirm">
                  {packageId && <p>{t('exportAgain')}</p>}
                  <FileSelection
                    limit={pageLimit}
                    packageId={packageId}
                    disabled={busy}
                    change={changeFiles}
                  />
                  {problem && recheck && (
                    <Notice
                      tone="amber"
                      alert
                      title={t(problem, { path: decodeURIComponent(recheck.baseline.path) })}
                    />
                  )}
                </div>
              ),
            },
          ]
        : []),
      {
        id: 'confirm',
        label: t('auditSite'),
        content: (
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
              <dd>{site.origin && !site.offline ? price : t('cost')}</dd>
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
            {notice}
          </div>
        ),
      },
    ]
    return (
      <StepDialog
        title={t('confirmTitle')}
        closeLabel={t('close')}
        close={close}
        busy={busy}
        steps={steps}
        finish={{
          label: t(retry ? 'retry' : packageId ? 'recheck' : 'start'),
          icon: 'play',
          ready: !current && !disabled && !incomplete,
          run: submit,
        }}
      />
    )
  }

  function startButton() {
    return (
      <Button
        icon={current ? 'loading' : site.latest ? 'refresh' : 'play'}
        disabled={Boolean(current) || disabled || busy}
        variant={icon ? 'ghost' : key || publicOpen ? 'plain' : 'primary'}
        {...(icon && { className: 'icon-only', title: icon, 'aria-label': icon })}
        onClick={() => {
          setLimit(
            Math.min(site.pageLimit ?? prefs.data?.pageLimit ?? defaultPageLimit, unverifiedPageLimit),
          )
          setKey(crypto.randomUUID())
        }}
      >
        {!icon &&
          t(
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
    )
  }

  return (
    <>
      {startButton()}
      {!icon && publicAction}
      {confirmationDialog()}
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
