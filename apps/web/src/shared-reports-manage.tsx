import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Badge, Button, Check, Dialog, Notice } from '@crawlfoundry/ui'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import type { ReleaseState } from '@crawlfoundry/contracts/shared-reports'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useSiteOptions } from './site-options.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { releaseApi } from './shared-reports-api.ts'
import { CustomerCopy } from './shared-reports-document.tsx'

export type ShowRelease = (state: ReleaseState) => void

export function ReleasedPreview({ release, close }: { release: ReleaseState; close: () => void }) {
  const { site, data, locale, generation, t } = usePage()
  const result = useQuery({
    queryKey: [
      'report-preview',
      generation,
      site.workspaceId,
      site.accessRevision,
      site.revision,
      release.id,
      release.version,
      release.releasedAt,
    ],
    queryFn: async ({ signal }) => {
      const request = AbortSignal.any([signal, AbortSignal.timeout(8500)])
      const client = releaseApi(data.identity.session, site)
      const preview = await client.preview(release.id, request)
      const current = await client.state(release.id, request)
      request.throwIfAborted()
      if (
        !current.eligible ||
        !current.releasedAt ||
        current.id !== release.id ||
        current.version !== release.version ||
        current.releasedAt !== release.releasedAt ||
        preview.domain !== site.domain
      )
        throw new RequestError('not_found')
      return preview
    },
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: 10000,
  })
  const back = (
    <Button icon="left" variant="ghost" onClick={close}>
      {t('rpInternalView')}
    </Button>
  )
  return (
    <div className="stack">
      {(!result.data || result.isError) && <div>{back}</div>}
      <ResultPanel query={result}>
        {(report) => (
          <CustomerCopy
            report={report}
            locale={locale}
            back={back}
            reload={async () => (await result.refetch({ throwOnError: true })).data}
          />
        )}
      </ResultPanel>
    </div>
  )
}

export function ReportRelease({ record, preview }: { record: DocumentInfo; preview: ShowRelease }) {
  const { site, t, data, locale } = usePage()
  const options = useSiteOptions()
  const canManage = !!options.data?.canManage && !options.isError && site.canStart
  const client = releaseApi(data.identity.session, site)
  const state = useSiteQuery(
    ['report-release', record.id, record.version],
    (signal) => client.state(record.id, signal),
    canManage,
  )
  const [dialog, open] = useState<ReleaseState>()
  const [reviewed, check] = useState(false)
  const { run, pending, problem, retryable, clear } = useCommand()
  if (!canManage) return null
  const close = () => {
    if (!pending) {
      open(undefined)
      check(false)
      clear()
    }
  }
  const publishing = dialog?.releasedAt === null
  return (
    <>
      <ResultPanel query={state}>
        {(value) =>
          value.id !== record.id || value.version !== record.version ? (
            <Notice title={t('conflict')} tone="amber" />
          ) : !value.eligible && !value.releasedAt ? (
            <span className="sub">{t('rpReleaseBlocked')}</span>
          ) : (
            <>
              {value.releasedAt && (
                <Badge tone="teal" icon="eye">
                  {t('rpReleased')}
                </Badge>
              )}
              {value.releasedAt && value.eligible && (
                <Button icon="eye" onClick={() => preview(value)}>
                  {t('rpCustomerView')}
                </Button>
              )}
              <Button icon={value.releasedAt ? 'close' : 'eye'} onClick={() => open(value)}>
                {t(value.releasedAt ? 'rpWithdraw' : 'rpRelease')}
              </Button>
            </>
          )
        }
      </ResultPanel>
      {dialog && (
        <Dialog close={close} closeLabel={t('close')} title={t(publishing ? 'rpRelease' : 'rpWithdraw')}>
          <div className="stack rp-release">
            <div className="stack compact">
              <strong>
                <bdi>{record.title}</bdi>
              </strong>
              <div className="sub">
                {site.domain} · {t('docVersion', { number: dialog.version + 1 })}
              </div>
            </div>
            {publishing ? (
              <>
                <p>{t('rpReleaseScope', { count: dialog.recipients })}</p>
                <p className="sub">{t('rpReleaseFields')}</p>
                <Check
                  checked={reviewed}
                  change={check}
                  disabled={pending || retryable}
                  label={t('rpReviewed')}
                />
              </>
            ) : (
              <>
                <p>
                  {t('rpReleaseSince', { date: displayDate(dialog.releasedAt ?? undefined, locale) })}
                </p>
                <p>{t('rpWithdrawHelp')}</p>
              </>
            )}
            {problem}
            <div className="actions">
              <Button onClick={close} disabled={pending}>
                {t('cancel')}
              </Button>
              <Button
                icon={publishing ? 'check' : 'close'}
                className={publishing ? '' : 'danger'}
                disabled={pending || retryable || (publishing && !reviewed)}
                onClick={() =>
                  run(
                    () =>
                      client.change({
                        id: dialog.id,
                        version: dialog.version,
                        siteRevision: dialog.siteRevision,
                        action: publishing ? 'release' : 'withdraw',
                        confirmed: true,
                      }),
                    () => {
                      open(undefined)
                      check(false)
                      state.refetch().catch(() => undefined)
                    },
                  )
                }
              >
                {t(publishing ? 'rpReleaseConfirm' : 'rpWithdrawConfirm')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
