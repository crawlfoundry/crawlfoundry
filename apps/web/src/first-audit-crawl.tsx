import { useState } from 'react'
import type { AuditSummary, SiteCrawl } from '@crawlfoundry/contracts/audit'
import { exportPageLimit } from '@crawlfoundry/contracts/audit'
import { auditPageLimit, defaultPageLimit } from '@crawlfoundry/contracts/fetch'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { Badge, Button, Dialog, Notice, Select, SiteMark, TextArea } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { displayDate, underway, usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { Start, type useStartState } from './start.tsx'
import { AuditExport } from './audit-export.tsx'
import { FileSelection } from './static-export.tsx'
import type { ExportSelection } from './first-audit-files.ts'
import {
  pageLimitOptions,
  readCrawl,
  readScope,
  ScopeFields,
  unrestricted,
  type CrawlChoice,
} from './audit-scope.tsx'

type State = ReturnType<typeof useStartState>

// Header actions of the Site Audit: export, displayed run, then the new crawl or its progress.
export function AuditActions({ state, result }: { state: State; result: AuditSummary | null }) {
  const { site, t, openSite } = usePage()
  const running = site.operations.find((job) => underway(job.status))
  return (
    <>
      {result && <AuditExport key={result.auditId} result={result} />}
      <RunPicker shown={result?.auditId} />
      {running ? (
        <Button
          variant="primary"
          icon="loading"
          onClick={() => openSite(site, '/lauf', { job: running.operationId, from: 'history' })}
        >
          {running.progress && running.status === 'running'
            ? t('crProgress', running.progress)
            : t(running.status)}
        </Button>
      ) : site.offline ? (
        <NewCrawl state={state} />
      ) : (
        <Start state={state} />
      )}
    </>
  )
}

// Date and run number of every completed run known to the overview. Newest first.
function RunPicker({ shown }: { shown: AuditId | undefined }) {
  const { site, t, locale, openSite } = usePage()
  const runs = site.operations.filter((job) => job.status === 'completed' && job.auditId)
  if (!shown || !runs.length) return null
  const total = Math.max(site.counts?.completed ?? 0, runs.length)
  const options = runs.map((job, index) => ({
    value: job.auditId as string,
    label: t('crRun', { number: total - index, date: displayDate(job.createdAt, locale) }),
  }))
  if (!options.some((option) => option.value === shown))
    options.unshift({ value: shown, label: t('crRunOlder') })
  return (
    <Select
      label={t('crRunLabel')}
      value={shown}
      options={options}
      change={(id) => openSite(site, '/audit', { report: id === site.latest?.auditId ? undefined : id })}
    />
  )
}

type Mode = CrawlChoice | 'upload'

// One dialog: website crawl, sitemap only, URL list or uploaded HTML files.
function NewCrawl({ state }: { state: State }) {
  const { t, site, feed, generation, client, locale } = usePage()
  const { key, setKey, busy, setBusy, error, setError } = state
  const [mode, setMode] = useState<Mode>('links')
  const [pageLimit, setLimit] = useState(defaultPageLimit)
  const [urls, setUrls] = useState('')
  const [scope, setScope] = useState(unrestricted)
  const [files, selectFiles] = useState<ExportSelection>()
  const status = useSiteQuery(['site-crawl'], (signal) => client.crawlStatus(signal), site.canStart)
  if (!site.canStart) return <Badge icon="shield">{t('readOnly')}</Badge>
  const origin = status.data?.origin ?? null
  const upload = mode === 'upload'
  const crawl = !upload && origin ? readCrawl({ mode, urls }, origin, pageLimit) : undefined
  const selection = upload ? undefined : readScope(scope)
  const scopeInvalid = selection?.success === false
  const ready = upload
    ? !!files
    : !!origin && status.data?.online === true && crawl?.ok === true && !scopeInvalid
  const close = () => {
    if (busy) return
    setKey(undefined)
    selectFiles(undefined)
    setError(undefined)
  }
  const submit = () => {
    if (!key || busy || !ready) return
    setBusy(true)
    setError(undefined)
    const pending = upload
      ? files
        ? client.importSite(key, { pageLimit: exportPageLimit, mode: 'export', ...files })
        : Promise.reject(new RequestError('invalid_request'))
      : client.crawl(key, {
          pageLimit,
          ...(selection?.success && { scope: selection.data }),
          ...(crawl?.ok && crawl.crawl && { crawl: crawl.crawl }),
          ...(crawl?.ok && 'urls' in crawl && { urls: crawl.urls }),
        } satisfies SiteCrawl)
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
      <Button
        icon="play"
        variant="primary"
        disabled={busy}
        onClick={() => {
          setError(undefined)
          setKey(crypto.randomUUID())
        }}
      >
        {t('crNew')}
      </Button>
      {key && (
        <Dialog title={t('crNew')} close={close} closeLabel={t('close')}>
          <div className="stack fa-confirm">
            <div className="fa-target">
              <SiteMark domain={site.domain} />
              <div>
                <strong>
                  <bdi>{origin ?? site.domain}</bdi>
                </strong>
                {status.data?.ownerConfirmed && (
                  <Badge tone="teal" icon="shield">
                    {t('crOwner')}
                  </Badge>
                )}
              </div>
            </div>
            <div className="field">
              <span>{t('crMode')}</span>
              <Select
                label={t('crMode')}
                value={mode}
                disabled={busy}
                change={(next) => {
                  setMode(next)
                  setKey(crypto.randomUUID())
                  setError(undefined)
                }}
                options={[
                  { value: 'links', label: t('crLinks') },
                  { value: 'sitemap', label: t('crSitemap') },
                  { value: 'list', label: t('crList') },
                  { value: 'upload', label: t('crUpload') },
                ]}
              />
            </div>
            {upload ? (
              <FileSelection
                limit={exportPageLimit}
                disabled={busy}
                change={(next) => {
                  selectFiles(next)
                  setKey(crypto.randomUUID())
                  setError(undefined)
                }}
              />
            ) : (
              <>
                <div className="field">
                  <span>{t('pageLimit')}</span>
                  <Select
                    label={t('pageLimit')}
                    value={String(pageLimit)}
                    disabled={busy}
                    change={(value) => {
                      setLimit(Number(value))
                      setKey(crypto.randomUUID())
                    }}
                    options={pageLimitOptions(1, auditPageLimit, pageLimit).map((value) => ({
                      value: String(value),
                      label: value.toLocaleString(locale),
                    }))}
                  />
                </div>
                {mode === 'list' && (
                  <>
                    <TextArea
                      label={t('faCrawlUrls')}
                      rows={5}
                      placeholder={'/\n/leistungen\n/kontakt'}
                      disabled={busy}
                      value={urls}
                      change={(next) => {
                        setUrls(next)
                        setKey(crypto.randomUUID())
                      }}
                    />
                    {crawl?.ok === false && urls.trim() !== '' && (
                      <Notice tone="red" alert title={t('faCrawlInvalid', { limit: pageLimit })} />
                    )}
                  </>
                )}
                {mode === 'links' && (
                  <ScopeFields
                    value={scope}
                    change={(next) => {
                      setScope(next)
                      setKey(crypto.randomUUID())
                    }}
                    disabled={busy}
                    invalid={scopeInvalid}
                  />
                )}
                {status.isSuccess && !origin && <Notice tone="amber" title={t('crNoSite')} />}
                {status.isSuccess && origin && !status.data.online && (
                  <Notice tone="amber" icon="offline" title={t('crOffline')} />
                )}
              </>
            )}
            {error !== undefined && <Notice tone="red" alert title={t(errorLabel(error))} />}
            <div className="actions end">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                disabled={busy || !ready}
                icon={busy ? 'loading' : 'play'}
                variant="primary"
                onClick={submit}
              >
                {t(error ? 'retry' : 'crStart')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
