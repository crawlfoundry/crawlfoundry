import { useCallback, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Site } from '@crawlfoundry/contracts/access'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  TransferCode,
  type SiteTransferChange,
  type SiteTransferResult,
  type SiteTransfers,
} from '@crawlfoundry/contracts/site-transfer'
import { Button, Dialog, Field, LockedField, Notice, Panel } from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { orgApi } from './organization-api.ts'
import { TransferBlocks, TransferReview, type Review } from './site-transfer-review.tsx'
import { currentAddress } from './paths.ts'

type Props = { org: Organization; site?: Site; dialogActive: (open: boolean) => void }
type Issued = Extract<SiteTransferResult, { action: 'issue' }>
type Modal =
  | Review
  | { mode: 'send' }
  | { mode: 'issued'; issued: Issued }
  | { mode: 'cancel'; id: string; title: Label; domain?: string }

function Code({ issued, name, close }: { issued: Issued; name: string; close: () => void }) {
  const { t, locale } = useSessionPage()
  const [copy, setCopy] = useState<Label>('stCopy')
  const copyCode = async () => {
    await navigator.clipboard.writeText(issued.code)
    setCopy('copied')
  }
  const expired = useDeadlines([issued.expiresAt]) >= issued.expiresAt
  return (
    <div className="stack">
      {expired ? (
        <Notice alert title={t('stExpired')} />
      ) : (
        <>
          <p>{t('stIssued', { name })}</p>
          <LockedField label={t('stCode')} value={issued.code} secret />
          <span className="sub">{t('stValid', { date: displayDate(issued.expiresAt, locale) })}</span>
        </>
      )}
      <div className="actions">
        {!expired && (
          <Button
            variant="primary"
            icon="copy"
            onClick={() => {
              copyCode().catch(() => setCopy('copyFailed'))
            }}
          >
            {t(copy)}
          </Button>
        )}
        <Button onClick={close}>{t('close')}</Button>
      </div>
    </div>
  )
}

function TransferList({
  org,
  site,
  value,
  refresh,
  dialogActive,
}: {
  org: Organization
  site: Site | undefined
  value: SiteTransfers
  refresh: () => void
  dialogActive: Props['dialogActive']
}) {
  const { t, locale, data, feed, generation, go } = useSessionPage()
  const [modal, open] = useState<Modal>()
  useEffect(() => {
    if (!modal) return
    dialogActive(true)
    return () => dialogActive(false)
  }, [modal, dialogActive])
  const [code, setCode] = useState('')
  const [error, warn] = useState<Label>()
  const [busy, working] = useState(false)
  const { ticket, transfers } = value
  const elapsed = useDeadlines([
    ...transfers.map((t) => t.expiresAt),
    ...(ticket ? [ticket.expiresAt] : []),
  ])
  useEffect(() => {
    if (elapsed) {
      refresh()
      feed.refresh()
    }
  }, [elapsed, feed, refresh])
  const current = transfers.filter(
    (item) => item.expiresAt > elapsed && (!site || item.workspaceId === site.workspaceId),
  )
  const active = ticket && ticket.expiresAt > elapsed ? ticket : null
  const select = (next?: Modal) => {
    warn(undefined)
    setCode('')
    open(next)
  }
  const close = () => {
    if (!busy) select()
  }
  async function run(change: SiteTransferChange) {
    if (busy) return
    const origin = currentAddress()
    working(true)
    warn(undefined)
    try {
      const answer = await orgApi(data.identity.session, org).transfer(change)
      // The new website changes what this session may see, so the page may have started
      // anew before the answer arrived. The way to the website stays the same.
      if (
        answer.action === 'accept' &&
        feed.getSnapshot().phase !== 'login' &&
        currentAddress() === origin
      )
        go('/dashboard', { org: org.organizationId })
      if (feed.getSnapshot().generation !== generation) return
      if (answer.action === 'issue') select({ mode: 'issued', issued: answer })
      else if (answer.action === 'preview' && change.action === 'preview') {
        select({ mode: 'offer', code: change.code, transfer: answer.transfer })
        return
      } else if (
        answer.action === 'blocked' &&
        modal &&
        (modal.mode === 'accept' || modal.mode === 'offer')
      ) {
        select({ ...modal, transfer: { ...modal.transfer, blockers: answer.blockers } })
      } else select()
      refresh()
      if (answer.action !== 'issue') feed.refresh()
    } catch (e) {
      if (feed.getSnapshot().generation !== generation) return
      if (e instanceof RequestError && e.code === 'unauthorized') {
        feed.fail(e)
        return
      }
      if (e instanceof RequestError && e.code === 'not_found' && change.action === 'preview')
        warn('stInvalid')
      else {
        warn(e instanceof RequestError && e.code === 'conflict' ? 'stChanged' : errorLabel(e))
        refresh()
        feed.refresh()
      }
    } finally {
      working(false)
    }
  }
  const submit = (change: SiteTransferChange) => {
    run(change).catch(feed.fail)
  }
  const title =
    modal?.mode === 'cancel'
      ? modal.title
      : modal?.mode === 'send'
        ? 'stSend'
        : modal?.mode === 'issued'
          ? 'stCode'
          : modal?.mode === 'accept'
            ? 'stReview'
            : 'stVerify'
  const notice = error && <Notice alert title={t(error)} />
  const valid = TransferCode.safeParse(code).success
  return (
    <>
      <div className="org-form st-panel">
        {current.map((item) => {
          const incoming = item.target === org.organizationId
          const date = displayDate(item.expiresAt, locale)
          return (
            <div className="st-item" key={item.id}>
              <strong>{item.domain}</strong>
              <p className="sub">
                {t(incoming ? 'stIncoming' : 'stPending', {
                  name: incoming ? item.sourceName : item.targetName,
                  date,
                })}
              </p>
              {!incoming && item.blockers.length > 0 && <TransferBlocks items={item.blockers} />}
              <div className="actions">
                {incoming && (
                  <Button disabled={busy} onClick={() => select({ mode: 'accept', transfer: item })}>
                    {t('stReview')}
                  </Button>
                )}
                <Button
                  disabled={busy}
                  onClick={() =>
                    select({
                      mode: 'cancel',
                      title: incoming ? 'stDecline' : 'stWithdraw',
                      id: item.id,
                      domain: item.domain,
                    })
                  }
                >
                  {t(incoming ? 'stDecline' : 'stWithdraw')}
                </Button>
              </div>
            </div>
          )
        })}
        {site ? (
          !current.length && (
            <>
              <p className="sub">{t('stSendHelp', { domain: site.domain })}</p>
              <div className="actions">
                <Button disabled={busy} onClick={() => select({ mode: 'send' })}>
                  {t('stSend')}
                </Button>
              </div>
            </>
          )
        ) : (
          <>
            <p className="sub">{t('stIssueHelp')}</p>
            <div className="actions">
              {active ? (
                <>
                  <span className="sub">
                    {t('stValid', { date: displayDate(active.expiresAt, locale) })}
                  </span>
                  <Button
                    disabled={busy}
                    onClick={() => select({ mode: 'cancel', title: 'stWithdrawCode', id: active.id })}
                  >
                    {t('stWithdrawCode')}
                  </Button>
                </>
              ) : (
                <Button disabled={busy} onClick={() => submit({ action: 'issue', replace: null })}>
                  {t('stIssue')}
                </Button>
              )}
            </div>
          </>
        )}
        {!modal && notice}
      </div>
      {modal && (
        <Dialog title={t(title)} closeLabel={t('close')} close={close}>
          <div className="stack st-dialog">
            {notice}
            {modal.mode === 'issued' ? (
              <Code issued={modal.issued} name={org.name} close={close} />
            ) : modal.mode === 'send' && site ? (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (valid) submit({ action: 'preview', workspaceId: site.workspaceId, code })
                }}
              >
                <p>{t('stCodeHelp')}</p>
                <Field
                  label={t('stCode')}
                  type="password"
                  autoComplete="one-time-code"
                  disabled={busy}
                  value={code}
                  change={(value) => {
                    warn(undefined)
                    setCode(value.trim())
                  }}
                />
                {code && !valid && (
                  <span role="status" className="sub">
                    {t('stCodeFormat')}
                  </span>
                )}
                <div className="actions">
                  <Button disabled={busy} onClick={close}>
                    {t('cancel')}
                  </Button>
                  <Button type="submit" variant="primary" disabled={busy || !valid}>
                    {t('stCheck')}
                  </Button>
                </div>
              </form>
            ) : modal.mode === 'cancel' ? (
              <>
                <p>
                  {modal.domain
                    ? t('stCancelHint', { domain: modal.domain })
                    : t('stRevokeHint', { name: org.name })}
                </p>
                <div className="actions">
                  <Button disabled={busy} onClick={close}>
                    {t('cancel')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => submit({ action: 'cancel', id: modal.id })}
                  >
                    {t(modal.title)}
                  </Button>
                </div>
              </>
            ) : modal.mode === 'offer' || modal.mode === 'accept' ? (
              <TransferReview review={modal} busy={busy} close={close} submit={submit} />
            ) : null}
          </div>
        </Dialog>
      )}
    </>
  )
}

export function TransferPanel({ org, site, dialogActive }: Props) {
  const { data, t, generation } = useSessionPage()
  const key = [generation, org.organizationId, org.accessRevision, org.revision, site?.workspaceId]
  const query = useQuery({
    queryKey: ['site-transfers', ...key],
    queryFn: ({ signal }) => orgApi(data.identity.session, org).transfers(signal),
    retry: false,
    gcTime: 0,
    enabled: org.role === 'owner',
  })
  const { refetch } = query
  const refresh = useCallback(() => {
    refetch().catch(() => undefined)
  }, [refetch])
  if (org.role !== 'owner' || (site && org.organizationId !== site.organizationId)) return null
  return (
    <Panel title={t(site ? 'stSend' : 'stReceive')}>
      <ResultPanel query={query}>
        {(value) => (
          <TransferList
            key={key.join('/')}
            org={org}
            site={site}
            value={value}
            refresh={refresh}
            dialogActive={dialogActive}
          />
        )}
      </ResultPanel>
    </Panel>
  )
}
