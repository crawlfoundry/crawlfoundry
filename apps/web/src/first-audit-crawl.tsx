import { useState } from 'react'
import type { AuditSummary, SiteCrawl } from '@crawlfoundry/contracts/audit'
import { crawlConsent, exportPageLimit } from '@crawlfoundry/contracts/audit'
import { areaPath } from './crawl-area.ts'
import type { AuditId } from '@crawlfoundry/contracts/access'
import {
  Badge,
  Button,
  Check,
  ChoiceCard,
  Dialog,
  Field,
  Icon,
  Notice,
  Select,
  SiteMark,
} from '@crawlfoundry/ui'
import { underway, usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { Start, usePublicStart, useStartDialog, type useStartState } from './start.tsx'
import { AuditExport } from './audit-export.tsx'
import { RunCounter, runEnd } from './audit-crawl.tsx'
import { grade, gradeTone, useAuditStats } from './audit-statistics-data.tsx'
import { runHealth } from '@crawlfoundry/contracts/audit-stats'
import { FileSelection } from './static-export.tsx'
import { useCrawlPrice } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'

type State = ReturnType<typeof useStartState>

// Header actions of the Site Audit: export, displayed run, then the new crawl or its progress.
// `start`: false while the empty state below carries the start button.
export function AuditActions({
  state,
  result,
  start = true,
}: {
  state: State
  result: AuditSummary | null
  start?: boolean
}) {
  const { site } = usePage()
  const running = site.operations.find((job) => underway(job.status))
  return (
    <>
      <RunPicker shown={result?.auditId} />
      {result && <AuditExport key={result.auditId} result={result} />}
      {running ? <RunCounter job={running} /> : start ? <AuditStart state={state} /> : null}
    </>
  )
}

// The start of a crawl: a dialog with every source for offline sites. With an icon label it is
// a quiet icon button in the head of another area.
export function AuditStart({ state, icon }: { state: State; icon?: string }) {
  const { site } = usePage()
  return site.offline ? <NewCrawl state={state} icon={icon} /> : <Start state={state} icon={icon} />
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
  const points = new Map(series.data?.runs.map((run) => [run.auditId, run]))
  const options = runs.map((job, index) => {
    const point = job.auditId ? points.get(job.auditId) : undefined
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
    <Select
      className="run-picker"
      face={
        <span className="run-face" aria-hidden="true">
          {current ? t('crRunNumber', { number: current.number }) : t('crRunOlder')}
          {health !== null && <span className={'run-score ' + gradeTone[grade(health)]}>{health}</span>}
          <Icon name="expand" />
        </span>
      }
      label={t('crRunLabel') + (health !== null ? ' · ' + t('asHealth') + ' ' + health : '')}
      value={shown}
      options={options}
      change={(id) => openSite(site, '/audit', { report: id === site.latest?.auditId ? undefined : id })}
    />
  )
}

// The largest areas of the shown crawl. A first crawl knows none yet.
const areaChoices = 6
function useAreas(enabled: boolean) {
  const { site, client } = usePage()
  const auditId = site.latest?.auditId
  const tree = useSiteQuery(
    ['crawl-areas', auditId],
    async (signal) => (auditId ? client.insights(auditId, { part: 'tree' }, signal) : null),
    enabled && !!auditId,
  )
  if (tree.data?.part !== 'tree') return []
  return tree.data.rows
    .flatMap(({ folder, pages }) => {
      const path = folder && areaPath(folder, site.domain)
      return path ? [{ path, pages }] : []
    })
    .sort((a, b) => b.pages - a.pages)
    .slice(0, areaChoices)
}

const startLook = (icon: string | undefined) =>
  icon
    ? ({
        icon: 'refresh',
        variant: 'ghost',
        className: 'icon-only',
        title: icon,
        'aria-label': icon,
      } as const)
    : ({ icon: 'play', variant: 'primary' } as const)

// One question: the whole website, a part of it or an HTML export, for pages that
// are not live or that the crawler cannot reach. Everything else comes from the
// crawler settings. A website without a public address only takes its export.
function NewCrawl({ state, icon }: { state: State; icon?: string | undefined }) {
  const { t, site, client, locale } = usePage()
  const { key, setKey, busy, setError } = state
  const { publicAction } = usePublicStart(busy || site.operations.some((job) => underway(job.status)))
  const { files, changeFiles, close, start, notice, retry } = useStartDialog(state)
  const [extent, setExtent] = useState<'whole' | 'part' | 'files'>('whole')
  const whole = extent === 'whole'
  const [picked, setPicked] = useState<string[]>([])
  const [other, setOther] = useState('')
  // Plan 13a. Off by default: the workspace host and its www twin only.
  const [subdomains, setSubdomains] = useState(false)
  const status = useSiteQuery(['site-crawl'], (signal) => client.crawlStatus(signal), site.canStart)
  const areas = useAreas(!!key && extent === 'part')
  const defaults = status.data?.defaults
  const rendering = status.data?.rendering && defaults ? defaults.rendering : 'off'
  const price = useCrawlPrice(rendering)
  if (!site.canStart) return <Badge icon="shield">{t('readOnly')}</Badge>
  const origin = status.data?.origin ?? null
  const upload = extent === 'files' || (status.isSuccess && !origin)
  const own = whole ? undefined : areaPath(other, site.domain)
  const include = whole ? [] : [...new Set([...picked, ...(own ? [own] : [])])]
  const ready = upload
    ? !!files
    : !!origin && status.data?.online === true && (whole || (include.length > 0 && own !== null))
  // Every change is another request.
  const edit = (change: () => void) => {
    change()
    setKey(crypto.randomUUID())
    setError(undefined)
  }
  // Files picked for an export never stay selected behind another answer.
  const choose = (next: typeof extent) => {
    setExtent(next)
    changeFiles(undefined)
  }
  const submit = () => {
    if (!ready) return
    if (upload) {
      if (files)
        start((key) => client.importSite(key, { pageLimit: exportPageLimit, mode: 'export', ...files }))
      return
    }
    if (!defaults) return
    const { maxDepth, exclude } = defaults
    const scoped = include.length > 0 || exclude.length > 0 || maxDepth !== null
    // A restricted crawl reads the homepage and at least one more page. The free first
    // audit ends at its own size.
    const limit = Math.min(
      scoped ? Math.max(2, defaults.pageLimit) : defaults.pageLimit,
      site.freeAuditPages ?? Infinity,
    )
    start((key) =>
      client.crawl(key, {
        pageLimit: limit,
        ...(scoped && {
          scope: {
            ...(maxDepth !== null && { maxDepth }),
            ...(include.length && { include }),
            ...(exclude.length && { exclude }),
          },
        }),
        ...(status.data?.rendering && rendering !== 'auto' && { rendering }),
        ...(whole && subdomains && { subdomains: true as const }),
        // The price the person saw. A newer version answers conflict.
        ...crawlConsent(site, limit),
      } satisfies SiteCrawl),
    )
  }
  function crawlTarget() {
    return (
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
    )
  }

  return (
    <>
      <Button
        {...startLook(icon)}
        disabled={busy}
        onClick={() => {
          setError(undefined)
          setKey(crypto.randomUUID())
        }}
      >
        {!icon && t('crNew')}
      </Button>
      {!icon && publicAction}
      {key && (
        <Dialog title={t('crNew')} close={close} closeLabel={t('close')}>
          <div className="stack fa-confirm">
            {crawlTarget()}
            {status.isSuccess && !origin ? (
              <Notice tone="amber" title={t('crNoSite')} />
            ) : (
              <fieldset className="fa-extent" disabled={busy}>
                <legend className="sr">{t('crExtent')}</legend>
                <ChoiceCard
                  name="crawl-extent"
                  icon="globe"
                  title={t('crWhole')}
                  description={
                    defaults
                      ? t('crWholeHint', { limit: defaults.pageLimit.toLocaleString(locale) })
                      : t(status.isError ? 'crWholePlain' : 'loading')
                  }
                  checked={whole}
                  change={() => choose('whole')}
                />
                <ChoiceCard
                  name="crawl-extent"
                  icon="folder"
                  title={t('crPart')}
                  description={t('crPartHint')}
                  checked={extent === 'part'}
                  change={() => choose('part')}
                />
                <ChoiceCard
                  name="crawl-extent"
                  icon="document"
                  title={t('crFiles')}
                  description={t('crFilesHint', { limit: exportPageLimit })}
                  checked={extent === 'files'}
                  change={() => choose('files')}
                />
              </fieldset>
            )}
            {upload ? (
              <FileSelection limit={exportPageLimit} disabled={busy} change={changeFiles} />
            ) : (
              <>
                {whole ? (
                  <Check
                    label={t('crSubdomains', { domain: site.domain.replace(/^www\./, '') })}
                    checked={subdomains}
                    disabled={busy}
                    change={(next) => edit(() => setSubdomains(next))}
                  />
                ) : (
                  <>
                    {areas.length > 0 && (
                      <div className="fa-areas" role="group" aria-label={t('crAreas')}>
                        {areas.map(({ path, pages }) => (
                          <Check
                            key={path}
                            label={path}
                            note={t('crRunPages', { count: pages })}
                            checked={picked.includes(path)}
                            disabled={busy}
                            change={(on) =>
                              edit(() =>
                                setPicked(on ? [...picked, path] : picked.filter((row) => row !== path)),
                              )
                            }
                          />
                        ))}
                      </div>
                    )}
                    <Field
                      type="text"
                      label={t(areas.length ? 'crOtherArea' : 'crArea')}
                      value={other}
                      placeholder="/blog"
                      maxLength={2048}
                      disabled={busy}
                      change={(next) => edit(() => setOther(next))}
                    />
                    {own === null && <Notice tone="red" alert title={t('crAreaInvalid')} />}
                  </>
                )}
                {status.data?.online === false && (
                  <Notice tone="amber" icon="offline" title={t('crOffline')} />
                )}
                {status.isError && (
                  <LoadProblem
                    error={status.error}
                    retry={() => {
                      status.refetch().catch(() => undefined)
                    }}
                  />
                )}
              </>
            )}
            {notice}
            <div className="fa-foot">
              {!upload && <p className="sub">{price}</p>}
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
                  {t(retry ? 'retry' : 'crStart')}
                </Button>
              </div>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
