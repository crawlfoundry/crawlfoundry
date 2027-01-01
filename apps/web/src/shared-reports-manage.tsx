import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Button,
  Check,
  Dialog,
  Field,
  HeadNote,
  Notice,
  PageHeader,
  Select,
  ToolButton,
  Badge,
} from '@crawlfoundry/ui'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import type {
  CreatedPublicLink,
  PublicLinkExpiry,
  ReleaseState,
} from '@crawlfoundry/contracts/shared-reports'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useDocument } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { CopyButton } from './program-copy.tsx'
import { reportUrl } from './reports-mail.tsx'
import { useReportsTrail } from './reports-trail.ts'
import { useSiteOptions } from './site-options.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { RowPages } from './reports-preview.tsx'
import { publicLinkApi, releaseApi } from './shared-reports-api.ts'
import { CustomerCopy } from './shared-reports-document.tsx'

export type ShowRelease = (state: ReleaseState) => void

export function ReleasedPreview({ release, close }: { release: ReleaseState; close: () => void }) {
  const { site, data, locale, generation, t } = usePage()
  const trail = useReportsTrail()
  const name = useDocument('report', release.id).data?.title ?? t('rsReport')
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
  const place = { title: t('rpCustomerCopy'), trail: [...trail, { label: name, open: close }] }
  return (
    <div className="stack">
      <ResultPanel query={result} head={<PageHeader {...place} />}>
        {(report) => (
          <CustomerCopy
            {...place}
            report={report}
            locale={locale}
            reload={async () => (await result.refetch({ throwOnError: true })).data}
          />
        )}
      </ResultPanel>
    </div>
  )
}

export function useRelease(record: DocumentInfo) {
  const { site, data } = usePage()
  const options = useSiteOptions()
  const canManage = !!options.data?.canManage && !options.isError && site.canStart
  const client = releaseApi(data.identity.session, site)
  const state = useSiteQuery(
    ['report-release', record.id, record.version],
    (signal) => client.state(record.id, signal),
    canManage,
  )
  return { state, canManage, client }
}
export function ReportRelease({ record, preview }: { record: DocumentInfo; preview: ShowRelease }) {
  const { site, t, locale } = usePage()
  const { state, canManage, client } = useRelease(record)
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
  const value = state.data
  const publishing = dialog?.releasedAt === null
  return (
    <>
      {state.isError ? (
        <HeadNote>
          <LoadProblem query={state} />
        </HeadNote>
      ) : !value ? (
        <ToolButton icon="team" label={t('rpRelease')} busy />
      ) : value.id !== record.id || value.version !== record.version ? (
        <HeadNote>
          <Notice title={t('conflict')} tone="amber" />
        </HeadNote>
      ) : (
        <>
          {value.releasedAt && value.eligible && (
            <ToolButton icon="eye" label={t('rpCustomerView')} onClick={() => preview(value)} />
          )}
          <ToolButton
            icon={value.releasedAt ? 'close' : 'team'}
            label={t(value.releasedAt ? 'rpWithdraw' : 'rpRelease')}
            disabled={!value.eligible && !value.releasedAt}
            hint={[
              t(value.releasedAt ? 'rpWithdraw' : 'rpRelease'),
              ...(value.restricted
                ? [t('rpReportPrivate')]
                : value.eligible || value.releasedAt
                  ? []
                  : [t('rpReleaseBlocked')]),
            ].join('. ')}
            onClick={() => open(value)}
          />
        </>
      )}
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
                {dialog.restricted && <p className="sub">{t('rpReportPrivate')}</p>}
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

const expiries = ['30d', '90d', '1y', 'never'] as const satisfies readonly PublicLinkExpiry[]
const expiryLabel = {
  '30d': 'plExpiry30d',
  '90d': 'plExpiry90d',
  '1y': 'plExpiry1y',
  never: 'plExpiryNever',
} as const

// Public read-only link of one report: created, copied once and revoked in one modal.
export function PublicReportLinks({ record }: { record: DocumentInfo }) {
  const { site, t, data, locale } = usePage()
  const options = useSiteOptions()
  const canManage = !!options.data?.canManage && !options.isError && site.canStart
  const client = publicLinkApi(data.identity.session, site)
  const [open, setOpen] = useState(false)
  const links = useSiteQuery(
    ['report-links', record.id],
    (signal) => client.list(record.id, signal),
    canManage && open,
  )
  const [expiry, setExpiry] = useState<PublicLinkExpiry>('90d')
  const [password, setPassword] = useState('')
  const [created, setCreated] = useState<CreatedPublicLink>()
  const { run, pending, problem, retryable, clear } = useCommand()
  if (!canManage) return null
  const close = () => {
    if (pending) return
    setOpen(false)
    setCreated(undefined)
    setPassword('')
    clear()
  }
  const passwordValid = !password || (password.length >= 8 && password.length <= 200)
  const now = Date.now()
  return (
    <>
      <ToolButton icon="link" label={t('plOpen')} onClick={() => setOpen(true)} />
      {open && (
        <Dialog close={close} closeLabel={t('close')} title={t('plTitle')} settled={!!created}>
          <div className="stack rp-release">
            <p>{t('plIntro')}</p>
            {created ? (
              <div className="stack compact">
                <Notice title={t('plCreated')} tone="amber" />
                <code className="break">{reportUrl(created)}</code>
                <div className="actions">
                  <CopyButton text={reportUrl(created)} label="plCopy" t={t} />
                </div>
              </div>
            ) : (
              <div className="stack compact">
                <Select
                  label={t('plExpiry')}
                  value={expiry}
                  options={expiries.map((value) => ({
                    value,
                    label: t('plExpiry') + ': ' + t(expiryLabel[value]),
                  }))}
                  change={setExpiry}
                  disabled={pending}
                />
                <Field
                  type="password"
                  name="public-link-password"
                  label={t('plPassword')}
                  value={password}
                  change={setPassword}
                  autoComplete="new-password"
                  optional
                  minLength={8}
                  maxLength={200}
                  disabled={pending}
                />
                <span className="sub">{t('plPasswordHint')}</span>
                <div className="actions">
                  <Button
                    icon="link"
                    disabled={pending || retryable || !passwordValid}
                    onClick={() =>
                      run(
                        () =>
                          client.create(record.id, {
                            expiry,
                            ...(password ? { password } : {}),
                            confirmed: true,
                          }),
                        (link) => {
                          setCreated(link)
                          setPassword('')
                          links.refetch().catch(() => undefined)
                        },
                      )
                    }
                  >
                    {t('plCreate')}
                  </Button>
                </div>
              </div>
            )}
            {problem}
            <ResultPanel query={links}>
              {(value) =>
                value.items.length === 0 ? (
                  <span className="sub">{t('plNone')}</span>
                ) : (
                  <RowPages label={t('plTitle')} items={value.items} size={3}>
                    {(link) => {
                      const state = link.revokedAt
                        ? 'plRevoked'
                        : link.expiresAt !== null && link.expiresAt <= now
                          ? 'plExpired'
                          : 'plActive'
                      return (
                        <li key={link.id}>
                          <span>
                            <Badge {...(state === 'plActive' ? { tone: 'teal' as const } : {})}>
                              {t(state)}
                            </Badge>{' '}
                            {displayDate(link.createdAt, locale)}
                            {link.expiresAt !== null &&
                              ' · ' + t('plUntil', { date: displayDate(link.expiresAt, locale) })}
                            {' · ' + t('plViews', { count: link.views })}
                            {link.password && ' · ' + t('plProtected')}
                          </span>
                          {state === 'plActive' && (
                            <Button
                              icon="close"
                              className="danger"
                              disabled={pending}
                              onClick={() =>
                                run(
                                  () => client.revoke(record.id, link.id),
                                  () => {
                                    if (created?.id === link.id) setCreated(undefined)
                                    links.refetch().catch(() => undefined)
                                  },
                                )
                              }
                            >
                              {t('plRevoke')}
                            </Button>
                          )}
                        </li>
                      )
                    }}
                  </RowPages>
                )
              }
            </ResultPanel>
            <div className="actions">
              <Button onClick={close} disabled={pending}>
                {t('close')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
