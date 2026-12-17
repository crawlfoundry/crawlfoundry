import { useState } from 'react'
import type { AuditSummary, SiteCrawl } from '@crawlfoundry/contracts/audit'
import { exportPageLimit } from '@crawlfoundry/contracts/audit'
import { auditPageLimit, defaultPageLimit } from '@crawlfoundry/contracts/fetch'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { Badge, Button, Check, Dialog, Icon, Notice, Select, SiteMark, TextArea } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { underway, usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { Start, type useStartState } from './start.tsx'
import { AuditExport } from './audit-export.tsx'
import { PeriodPicker } from './audit-period.tsx'
import { RunCounter, runEnd } from './audit-crawl.tsx'
import { grade, gradeTone, useAuditStats } from './audit-statistics-data.tsx'
import { runHealth } from '@crawlfoundry/contracts/audit-stats'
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
  const { site, search } = usePage()
  const running = site.operations.find((job) => underway(job.status))
  // Only views with charts over time offer the period.
  const trends =
    !search.ansicht ||
    search.ansicht === 'statistik' ||
    search.ansicht === 'history' ||
    (search.ansicht === 'links' && !search.auditMap && !search.auditSide && !search.url)
  return (
    <>
      {result && trends && <PeriodPicker />}
      <RunPicker shown={result?.auditId} />
      {result && <AuditExport key={result.auditId} result={result} />}
      {running ? (
        <RunCounter job={running} />
      ) : site.offline ? (
        <NewCrawl state={state} />
      ) : (
        <Start state={state} />
      )}
    </>
  )
}

// Every completed run known to the overview, newest first. Closed it shows
// only the run number and the Health Score of the shown run, the open list
// names date, time, pages and status.
function RunPicker({ shown }: { shown: AuditId | undefined }) {
  const { site, t, locale, openSite } = usePage()
  const series = useAuditStats({ part: 'series' }, !!shown)
  const runs = site.operations.filter((job) => job.status === 'completed' && job.auditId)
  if (!shown || !runs.length) return null
  const total = Math.max(site.counts?.completed ?? 0, runs.length)
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const points = new Map(series.data?.runs.map((run) => [run.auditId as string, run]))
  const options = runs.map((job, index) => {
    const point = points.get(job.auditId as string)
    const pages = point?.pagesChecked
    return {
      value: job.auditId as string,
      number: total - index,
      label: [
        t('crRunNumber', { number: total - index }),
        when.format(job.createdAt),
        pages === undefined ? null : t('crRunPages', { count: pages }),
        // The end of the run tells runs of different size apart.
        point?.extent ? runEnd(point.extent, t, locale).text : t(job.status),
      ]
        .filter(Boolean)
        .join(' · '),
    }
  })
  const current = options.find((option) => option.value === shown)
  if (!current) options.unshift({ value: shown, number: 0, label: t('crRunOlder') })
  const point = points.get(shown)
  const health = point?.stats ? runHealth(point.stats) : null
  return (
    <label className="run-picker">
      <span className="run-face" aria-hidden="true">
        {current ? t('crRunNumber', { number: current.number }) : t('crRunOlder')}
        {health !== null && <span className={'run-score ' + gradeTone[grade(health)]}>{health}</span>}
        <Icon name="expand" />
      </span>
      <select
        aria-label={t('crRunLabel') + (health !== null ? ' · ' + t('asHealth') + ' ' + health : '')}
        value={shown}
        onChange={(event) => {
          const id = event.currentTarget.value
          openSite(site, '/audit', { report: id === site.latest?.auditId ? undefined : id })
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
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
  const [rendering, setRendering] = useState<NonNullable<SiteCrawl['rendering']>>('auto')
  // Plan 13a. Off by default: the workspace host and its www twin only.
  const [subdomains, setSubdomains] = useState(false)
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
          ...(status.data?.rendering && rendering !== 'auto' && { rendering }),
          ...(mode === 'links' && subdomains && { subdomains: true as const }),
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
                {status.data?.rendering && (
                  <div className="field">
                    <span>{t('crRendering')}</span>
                    <Select
                      label={t('crRendering')}
                      value={rendering}
                      disabled={busy}
                      change={(next) => {
                        setRendering(next)
                        setKey(crypto.randomUUID())
                      }}
                      options={[
                        { value: 'auto', label: t('crRenderAuto') },
                        { value: 'all', label: t('crRenderAll') },
                        { value: 'off', label: t('crRenderOff') },
                      ]}
                    />
                  </div>
                )}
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
                  <Check
                    label={t('crSubdomains', { domain: site.domain.replace(/^www\./, '') })}
                    checked={subdomains}
                    disabled={busy}
                    change={(next) => {
                      setSubdomains(next)
                      setKey(crypto.randomUUID())
                    }}
                  />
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
