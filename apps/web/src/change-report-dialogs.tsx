import { useState } from 'react'
import { Button, Check, Dialog, Loading, Notice } from '@crawlfoundry/ui'
import type { ChangedPage, ChangeReport } from '@crawlfoundry/contracts/change-reports'
import type { PingIssue } from '@crawlfoundry/contracts/index-ping'
import { openAtGoogle, type useGoogleCheck } from './change-report-check.ts'
import { ChangeSteps, PageAtGoogle } from './change-report-steps.tsx'
import { PagePath } from './chrome-speed-parts.tsx'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { issueText, KeyFile } from './index-now-connection.tsx'
import { shortDay } from './index-monitor-text.tsx'
import { Paged } from './paged.tsx'

export const unreported = ({ report }: ChangedPage) => !report || report.state === 'failed'

const refusedText = {
  busy: 'cwRefused_busy',
  unavailable: 'cwRefused_unavailable',
  invalid: 'cwRefused_invalid',
} as const satisfies Partial<Record<PingIssue, string>>

// The pages of one or several changes, checked before they go out. A website without its key file
// gets it here, nobody has to leave for the settings.
export function ReportDialog({
  changes,
  close,
  say,
}: {
  changes: ChangeReport[]
  close: () => void
  say: (text: string) => void
}) {
  const { t, client, locale } = usePage()
  const ping = useSiteQuery(['index-now'], (signal) => client.indexNow(signal))
  const { run, pending, problem } = useCommand()
  const [left, leave] = useState<string[]>([])
  const [refused, refuse] = useState<PingIssue>()
  const pages = new Map(
    changes.flatMap(({ liveAt, pages }) =>
      pages.filter(unreported).map(({ path }) => [path, liveAt] as const),
    ),
  )
  const chosen = [...pages.keys()].filter((path) => !left.includes(path))
  const { data } = ping
  // The first look creates the key, later ones find the file.
  const prove = async () => !!(await client.checkIndexNow()).host
  const send = () =>
    run(
      async () => {
        if (!data?.host && !(await prove())) return undefined
        return client.reportPages(chosen)
      },
      (sent) => {
        if (!sent || sent.state === 'unproven') return
        if (sent.state === 'failed') return refuse(sent.reason ?? 'invalid')
        say(t('cwSent', { count: sent.addresses }))
        close()
      },
    )
  return (
    <Dialog title={t('cwReportTitle')} closeLabel={t('close')} close={() => !pending && close()}>
      <div className="stack cw-dialog">
        <p>{t('cwReportAbout')}</p>
        {!data ? (
          <Loading label={t('loading')} />
        ) : (
          <>
            {!data.host && <KeyFile ping={data} />}
            <Paged items={[...pages]} most={7}>
              {(shown) => (
                <ul className="cw-pages">
                  {shown.map(([path, liveAt]) => (
                    <li key={path} title={path}>
                      <Check
                        label={path}
                        checked={!left.includes(path)}
                        disabled={pending}
                        change={(on) => leave(on ? left.filter((one) => one !== path) : [...left, path])}
                      />
                      <span className="sub">{t('acLiveSince', { date: shortDay(liveAt, locale) })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Paged>
            {refused && (
              <Notice
                alert
                tone="amber"
                icon="warning"
                title={t(
                  refused in refusedText
                    ? refusedText[refused as keyof typeof refusedText]
                    : issueText(refused),
                )}
              />
            )}
            {problem}
            <div className="feature-row split">
              <span className="sub">
                {t('cwReportFree', { left: (data.limit - data.used).toLocaleString(locale) })}
              </span>
              <Button
                variant="primary"
                icon={pending ? 'loading' : 'globe'}
                disabled={pending || !chosen.length}
                onClick={send}
              >
                {data.host
                  ? t('cwReportPages', { count: chosen.length })
                  : t(data.key ? 'cwCheckAndReport' : 'inStart')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}

// One change with every page: what was reported and what Google says about it.
export function ChangeDialog({
  change,
  title,
  google,
  connected,
  mayCheck,
  report,
  close,
}: {
  change: ChangeReport
  title: string
  google: ReturnType<typeof useGoogleCheck>
  connected: boolean
  mayCheck: boolean
  report?: (() => void) | undefined
  close: () => void
}) {
  const { t, locale, site, openSite } = usePage()
  const open = change.pages.filter(openAtGoogle).map(({ path }) => path)
  const state = ({ report }: ChangedPage) =>
    report
      ? report.state === 'failed'
        ? t('cwFailed')
        : t('cwReported') + ' ' + shortDay(report.at, locale)
      : t(change.report === 'late' ? 'cwLate' : 'cwOpen')
  return (
    <Dialog title={title} closeLabel={t('close')} close={close}>
      <div className="stack cw-dialog wide">
        <ChangeSteps
          change={change}
          act={{
            ...{ busy: google.busy, connected, report },
            check: mayCheck && open.length ? () => google.check(open) : undefined,
          }}
        />
        <Paged items={change.pages} most={6}>
          {(shown) => (
            <ul className="cw-pages">
              {shown.map((page) => {
                const { path } = page
                return (
                  <li key={path}>
                    <strong title={path}>
                      <PagePath path={path} />
                    </strong>
                    <span className="sub">{state(page)}</span>
                    <PageAtGoogle page={page} busy={google.busy.includes(path)} connected={connected} />
                    {mayCheck && (
                      <Button
                        icon="refresh"
                        disabled={google.pending || !page.checkable}
                        aria-label={t('cwCheckPage', { page: path })}
                        onClick={() => google.check([path])}
                      >
                        {t('cwCheckLong')}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </Paged>
        {google.problem}
        <div className="feature-row split">
          <Button
            variant="link"
            onClick={() => openSite(site, '/action', { task: change.id, action: 'meldungen' })}
          >
            {t('cwTask')}
          </Button>
          {report ? (
            <Button variant="primary" icon="globe" onClick={report}>
              {t('cwReportPages', { count: change.counts.open })}
            </Button>
          ) : (
            <Button variant="primary" onClick={close}>
              {t('close')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
