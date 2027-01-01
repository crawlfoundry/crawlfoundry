import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Loading, Notice, TextArea } from '@crawlfoundry/ui'
import {
  indexCheckLimit,
  type IndexCheckResult,
  type IndexState,
} from '@crawlfoundry/contracts/index-monitor'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { automationApi } from './automation-api.ts'
import { usePage } from './context.ts'
import { Paged } from './paged.tsx'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { auditedInspectionUrl } from './google-index-data.ts'
import { InspectionFacts } from './google-index.tsx'
import { useIndexCommands, useIndexPage } from './index-monitor-api.ts'
import { checkInput, consoleUrl, isPending } from './index-monitor-parts.ts'
import { shortDay, StatusText, useAgo } from './index-monitor-text.tsx'
import { SourceError } from './source-info.tsx'

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.flatMap(([name, value]) => [<dt key={name}>{name}</dt>, <dd key={name + '-v'}>{value}</dd>])}
    </dl>
  )
}

export function StartDialog({
  source,
  offer,
  close,
  failed,
}: {
  source: Connection
  offer: NonNullable<IndexState['offer']>
  close: () => void
  // The watch runs, but its alert could not be stored.
  failed: () => void
}) {
  const { t, locale, site, data } = usePage()
  const queries = useQueryClient()
  const { command } = useIndexCommands()
  const { run, pending, problem } = useCommand()
  const [alert, setAlert] = useState(site.canStart)
  const n = (value: number) => value.toLocaleString(locale)
  const skipped = offer.found - offer.pages
  async function start() {
    await command({ source: source.id, action: 'start' })
    const { session, subject } = data.identity
    if (!alert) return true
    // The same daily evaluation the dialog of the schedules offers first.
    return automationApi
      .create(session, site.accessRevision, site.workspaceId, {
        toolKind: 'index',
        name: t('ixAlertName'),
        scope: { kind: 'index' },
        rhythm: {
          frequency: 'daily',
          timeOfDay: '08:00',
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          startDate: new Date().toISOString().slice(0, 10),
        },
        rules: [
          {
            event: 'threshold_reached',
            enabled: true,
            threshold: { metric: 'index_dropped', value: 1 },
            channels: ['in_app'],
            recipients: [subject],
            bundling: 'immediate',
          },
        ],
      })
      .then(
        async () => {
          for (const key of ['automation-schedules', 'automation-org-schedules', 'automation-calendar'])
            await queries.invalidateQueries({ queryKey: [key] })
          return true
        },
        () => false,
      )
  }
  return (
    <Dialog title={t('ixStartDialog')} closeLabel={t('close')} close={() => !pending && close()}>
      <div className="stack ix-detail">
        <Facts
          rows={[
            [t('ixStartPages'), t('ixPages', { count: offer.pages })],
            [t('ixStartDaily'), t('ixUpTo', { count: n(offer.limit) })],
            [t('ixStartRound'), t('ixStartDays', { count: offer.days })],
            [t('ixStartCost'), t('ixStartNone')],
          ]}
        />
        {skipped > 0 && (
          <p className="sub">{t('ixStartSkipped', { found: n(offer.found), skipped: n(skipped) })}</p>
        )}
        {site.canStart && (
          <Check label={t('ixStartAlert')} checked={alert} disabled={pending} change={setAlert} />
        )}
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : undefined}
            disabled={pending}
            onClick={() =>
              run(start, (complete) => {
                if (!complete) failed()
                close()
              })
            }
          >
            {t('ixStart')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function CheckResults({ urls, result }: { urls: string[]; result: IndexCheckResult }) {
  const { t } = usePage()
  if (!result.ok) return <SourceError issue={result.issue} />
  const found = new Map(result.items.map((item) => [item.inspection.url, item]))
  return (
    <ul className="ix-results">
      {urls.map((url) => {
        const item = found.get(url)
        return (
          <li key={url}>
            {item ? (
              <details>
                <summary>
                  <span className="ix-status">
                    <i className="ix-mark" data-state={item.status} />
                    <strong>{t(`ixStatus_${item.status}`)}</strong>
                    <bdi>{url}</bdi>
                  </span>
                </summary>
                <InspectionFacts row={item.inspection} />
              </details>
            ) : (
              <span className="ix-status">
                <i className="ix-mark" />
                <strong>{t('ixCheckMissing')}</strong>
                <bdi>{url}</bdi>
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export function CheckDialog({
  source,
  initial,
  close,
}: {
  source: Connection
  initial: string
  close: () => void
}) {
  const { t, site } = usePage()
  const { check } = useIndexCommands()
  const { run, pending, problem, clear } = useCommand(source.id)
  const [text, type] = useState(initial)
  const [invalid, warn] = useState(false)
  const [answer, show] = useState<{ urls: string[]; result: IndexCheckResult }>()
  const input = checkInput(text, site, source)
  const count = input.urls.length
  if (answer?.result.ok)
    return (
      <Dialog title={t('ixCheck')} closeLabel={t('close')} close={close} settled>
        <div className="stack">
          <CheckResults {...answer} />
          <div className="actions end">
            <Button
              onClick={() => {
                show(undefined)
                type('')
              }}
            >
              {t('ixCheckMore')}
            </Button>
            <Button variant="primary" onClick={close}>
              {t('ixFinish')}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  return (
    <Dialog title={t('ixCheck')} closeLabel={t('close')} close={() => !pending && close()}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (pending || !count) return
          warn(!!input.issue)
          show(undefined)
          if (!input.issue)
            run(
              () => check({ source: source.id, paths: input.urls }),
              (result) => show({ urls: input.urls, result }),
            )
        }}
      >
        <TextArea
          label={t('ixCheckLabel', { limit: indexCheckLimit })}
          value={text}
          rows={5}
          maxLength={32_768}
          disabled={pending}
          invalid={input.issue === 'many'}
          change={(value) => {
            type(value)
            warn(false)
            clear()
          }}
        />
        <p className="sub">
          {input.issue === 'many'
            ? t('ixCheckMany', { count, extra: count - indexCheckLimit })
            : t('ixCheckHint')}
        </p>
        {invalid && <Notice alert tone="amber" icon="warning" title={t('giInvalid')} />}
        {problem}
        {answer && <CheckResults {...answer} />}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={pending ? 'loading' : undefined}
            disabled={pending || !text.trim() || input.issue === 'many'}
          >
            {t('ixCheckRun', { count: Math.max(1, count) })}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

export function PageDialog({
  source,
  page,
  paused,
  close,
}: {
  source: Connection
  page: number
  paused: boolean
  close: () => void
}) {
  const { t, locale, site } = usePage()
  const query = useIndexPage(source.id, page)
  const { check } = useIndexCommands()
  const { run, pending, problem } = useCommand(source.id + page)
  const [refused, refuse] = useState<IndexCheckResult & { ok: false }>()
  const ago = useAgo()
  const n = (value: number) => value.toLocaleString(locale)
  return (
    <Dialog title={query.data?.row.path ?? t('ixDetail')} closeLabel={t('close')} close={close}>
      <ResultPanel query={query}>
        {({ row, canonical, nextAt, history }) => {
          const { status } = row
          const url = auditedInspectionUrl(row.path, site, source)
          const pending_ = isPending(row)
          return (
            <div className="stack ix-detail">
              <strong>
                <StatusText row={row} />
              </strong>
              <p>
                {pending_
                  ? t('ixPendingNote')
                  : status
                    ? t(`ixWhy_${status}`)
                    : row.impressions
                      ? t('ixOpenSeen', { count: n(row.impressions) })
                      : t('ixOpenNote')}
              </p>
              {status && status !== 'indexed' && (
                <p>
                  <strong>{t('ixHelp')}:</strong> {t(`ixAct_${status}`)}
                </p>
              )}
              <Facts
                rows={[
                  ...(canonical ? ([[t('ixChosen'), <bdi key="url">{canonical}</bdi>]] as const) : []),
                  [t('ixClicks'), n(row.clicks)],
                  [t('ixImpressions'), n(row.impressions)],
                  [t('ixCrawled'), row.crawledAt ? ago(row.crawledAt) : '–'],
                  [t('ixChecked'), row.checkedAt ? ago(row.checkedAt) : t('ixNotYet')],
                  [t('ixNext'), nextAt && !paused ? shortDay(nextAt, locale) : '–'],
                ].map(([name, value]) => [name, value])}
              />
              {history.length > 0 && (
                <div className="stack compact">
                  <strong>{t('ixHistory')}</strong>
                  <Paged items={history} most={5}>
                    {(shown) => (
                      <ol className="ix-past">
                        {shown.map((entry) => (
                          <li key={entry.at}>
                            <span className="sub">{shortDay(entry.at, locale)}</span>
                            <span>{t(`ixStatus_${entry.status}`)}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </Paged>
                </div>
              )}
              {pending && <Loading label={t('giBusy')} />}
              {problem}
              {refused && <SourceError issue={refused.issue} stale />}
              {url && (
                <div className="actions end">
                  <a
                    className="btn"
                    href={consoleUrl(source.target, url)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('ixConsole')}
                  </a>
                  <Button
                    variant="primary"
                    disabled={pending || paused}
                    onClick={() => {
                      refuse(undefined)
                      run(
                        () => check({ source: source.id, paths: [url] }),
                        (result) => refuse(result.ok ? undefined : result),
                      )
                    }}
                  >
                    {t('ixCheckPage')}
                  </Button>
                </div>
              )}
            </div>
          )
        }}
      </ResultPanel>
    </Dialog>
  )
}
