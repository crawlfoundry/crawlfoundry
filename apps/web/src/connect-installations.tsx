import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  ConnectedInstallation,
  LinkChange,
  LinkOutcome,
} from '@crawlfoundry/contracts/connect-link'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, DataTable, Field, Loading, Panel, State } from '@crawlfoundry/ui'
import { Row, Two } from './admin-parts.tsx'
import { api, errorLabel } from './api.ts'
import { connectCloudApi } from './connect-api.ts'
import {
  amountText,
  ConnectDialog,
  CutDialog,
  limitText,
  monthOf,
  parseCents,
  StopBox,
  useContact,
} from './connect-parts.tsx'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { orgApi } from './organization-api.ts'
import { euro } from './order-money.tsx'

const hostOf = (origin: string) => new URL(origin).host
const refusals = {
  same: undefined,
  changed: undefined,
  ended: 'cnIssue_ended',
  copied: 'cnCopied',
  invalid: 'cnIssue_invalid',
  conflict: 'cnIssue_conflict',
} as const satisfies Record<LinkOutcome['state'], Label | undefined>
type Open = { kind: 'edit' | 'cut' | 'twice'; id: string } | { kind: 'new' }

// The installations that buy from the balance of one organization.
export function ConnectedPanel({ organization: o }: { organization: Organization }) {
  const { t, locale, data, go, href } = useSessionPage()
  const { session } = data.identity
  const queries = useQueryClient()
  const queryKey = ['connected-installations', session, o.organizationId, o.accessRevision]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => connectCloudApi(session).list(o.organizationId, signal),
    refetchInterval: 30000,
  })
  const wallet = useQuery({
    queryKey: ['connected-balance', session, o.organizationId, o.accessRevision],
    queryFn: ({ signal }) => orgApi(session, o).balance(signal),
    refetchInterval: 30000,
  })
  const contact = useContact()
  const [open, setOpen] = useState<Open>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Label>()
  const show = (next: Open | undefined) => {
    setFailed(undefined)
    setOpen(next)
  }
  const reload = () => queries.invalidateQueries({ queryKey })
  function change(id: string, json: LinkChange) {
    setBusy(true)
    setFailed(undefined)
    connectCloudApi(session)
      .change(o.organizationId, id, json)
      .then(async ({ state }) => {
        const refused = refusals[state]
        await reload()
        if (refused) setFailed(refused)
        else setOpen(undefined)
      })
      .catch((error: unknown) => setFailed(errorLabel(error)))
      .finally(() => setBusy(false))
  }
  if (query.isPending) return <Loading label={t('loading')} />
  if (query.isError)
    return (
      <Panel>
        <State
          kind="error"
          title={t(errorLabel(query.error))}
          action={
            <Button
              icon="refresh"
              onClick={() => {
                query.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      </Panel>
    )
  const { at, items, stopped } = query.data
  const month = monthOf(at, locale)
  const balance = wallet.data?.balance
  const cents = balance?.source === 'wallet' ? balance.availableCents : undefined
  const current = open && 'id' in open ? items.find((item) => item.id === open.id) : undefined
  const dialog = { close: () => show(undefined), busy, error: failed }
  const seen = (item: ConnectedInstallation) =>
    item.state === 'copied' ? (
      <span className="state-text amber">{t('cnTwice')}</span>
    ) : item.state === 'paused' ? (
      <span className="state-text amber">{t('cnPaused')}</span>
    ) : item.state === 'pending' ? (
      t('cnPending')
    ) : (
      contact(item.seenAt, at)
    )
  return (
    <>
      {stopped && items.length > 0 && <StopBox reason={stopped} />}
      <Panel title={t('cnBalance')}>
        <ul className="ad-rows">
          <Row
            top={cents === undefined ? '–' : euro(cents, locale)}
            sub={t('cnAllUsed', {
              month,
              amount: euro(
                items.reduce((sum, item) => sum + item.monthCents, 0),
                locale,
              ),
            })}
          >
            {o.billing && (
              <Button
                variant={stopped && stopped !== 'held' ? 'primary' : 'plain'}
                href={href('/org/guthaben', { org: o.organizationId })}
                onClick={() => go('/org/guthaben', { org: o.organizationId })}
              >
                {t(stopped === 'held' ? 'cnShowFunds' : 'cnTopUp')}
              </Button>
            )}
          </Row>
        </ul>
      </Panel>
      <Panel
        title={t('cnInstalls')}
        className="cn-table cn-links"
        tools={
          <Button icon="plus" onClick={() => show({ kind: 'new' })}>
            {t('cnNew')}
          </Button>
        }
      >
        <DataTable<ConnectedInstallation>
          caption={t('cnInstalls')}
          rows={items}
          identify={(item) => item.id}
          empty={<p className="cn-none">{t('cnNoInstalls')}</p>}
          columns={[
            {
              id: 'name',
              title: t('cnInstall'),
              mobile: true,
              sort: (item) => item.label,
              display: (item) => {
                const host = hostOf(item.origin)
                return (
                  <>
                    <Two top={item.label} sub={item.label === host ? undefined : host} />
                    {item.state !== 'active' && <span className="mobile cn-state">{seen(item)}</span>}
                  </>
                )
              },
            },
            {
              id: 'used',
              title: t('cnInMonth', { month }),
              numeric: true,
              mobile: true,
              sort: (item) => item.monthCents,
              display: (item) => (
                <Two
                  top={euro(item.monthCents, locale)}
                  sub={t('cnOf', { limit: limitText(item.monthlyLimit, locale) })}
                />
              ),
            },
            {
              id: 'seen',
              title: t('cnLastContact'),
              sort: (item) => item.seenAt ?? 0,
              display: seen,
            },
            {
              id: 'act',
              title: '',
              mobile: true,
              display: (item) => {
                const twice = item.state === 'copied'
                const label = t(twice ? 'cnDecide' : 'cnEdit')
                return (
                  <Button
                    icon={twice ? 'warning' : 'settings'}
                    aria-label={label + ': ' + item.label}
                    onClick={() => show({ kind: twice ? 'twice' : 'edit', id: item.id })}
                  >
                    <span className="desktop">{label}</span>
                  </Button>
                )
              },
            },
          ]}
        />
      </Panel>
      {open?.kind === 'new' && (
        <TicketDialog
          organization={o}
          close={() => {
            show(undefined)
            reload().catch(() => undefined)
          }}
        />
      )}
      {current && open?.kind === 'edit' && (
        <EditDialog
          key={current.id}
          item={current}
          {...dialog}
          change={(json) => change(current.id, json)}
          cut={() => show({ kind: 'cut', id: current.id })}
        />
      )}
      {current && open?.kind === 'twice' && (
        <ConnectDialog
          title={t('cnCopied')}
          {...dialog}
          foot={
            <>
              <Button onClick={() => show({ kind: 'cut', id: current.id })}>{t('cnCut')}</Button>
              <Button variant="primary" onClick={() => show(undefined)}>
                {t('close')}
              </Button>
            </>
          }
        >
          <p>{t('cnTwiceText')}</p>
          <p>{t('cnTwiceDo')}</p>
          <p>
            {t('cnReconnectTracking')} {t('cnTrackingCleanup')}
          </p>
        </ConnectDialog>
      )}
      {current && open?.kind === 'cut' && (
        <CutDialog
          title={t('cnCutHost', { name: current.label })}
          {...dialog}
          cut={() => change(current.id, { action: 'end' })}
        />
      )}
    </>
  )
}

function EditDialog({
  item,
  close,
  busy,
  error,
  change,
  cut,
}: {
  item: ConnectedInstallation
  close: () => void
  busy: boolean
  error: Label | undefined
  change: (json: LinkChange) => void
  cut: () => void
}) {
  const { t } = useSessionPage()
  const [name, setName] = useState(item.label)
  const [most, setMost] = useState(amountText(item.monthlyLimit))
  const [day, setDay] = useState(item.dailyLimit === null ? '' : amountText(item.dailyLimit))
  const monthlyLimit = parseCents(most)
  const dailyLimit = day.trim() ? parseCents(day) : null
  const valid = !!name.trim() && monthlyLimit > 0 && dailyLimit !== 0
  const paused = item.state === 'paused'
  return (
    <ConnectDialog
      title={t('cnEditTitle')}
      close={close}
      busy={busy}
      error={error}
      save={() => {
        if (valid) change({ action: 'limits', label: name.trim(), monthlyLimit, dailyLimit })
      }}
      foot={
        <>
          <Button disabled={busy} onClick={cut}>
            {t('cnCut')}
          </Button>
          {item.state !== 'pending' && (
            <Button disabled={busy} onClick={() => change({ action: paused ? 'resume' : 'pause' })}>
              {t(paused ? 'cnResume' : 'cnPause')}
            </Button>
          )}
          <span className="cn-push" />
          <Button variant="primary" type="submit" disabled={busy || !valid}>
            {t('save')}
          </Button>
        </>
      }
    >
      <Field type="text" label={t('cnLabel')} maxLength={120} value={name} change={setName} />
      <div className="cn-pair">
        <Field type="text" label={t('cnLimitField')} maxLength={12} value={most} change={setMost} />
        <Field
          type="text"
          optional
          label={t('cnDayField')}
          placeholder={t('cnNoDay')}
          maxLength={12}
          value={day}
          change={setDay}
        />
      </div>
      {item.state !== 'pending' && <p className="sub">{t('cnPauseHint')}</p>}
    </ConnectDialog>
  )
}

// The command carries a one-time approval. The new installation starts connected.
function TicketDialog({ organization: o, close }: { organization: Organization; close: () => void }) {
  const { t, locale, data } = useSessionPage()
  const [limit, setLimit] = useState(10000)
  const [text, setText] = useState('100')
  const [edit, setEdit] = useState(false)
  const [copied, setCopied] = useState<Label>()
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  // One ticket for each amount. The query keeps it while the dialog is open.
  const ticket = useQuery({
    queryKey: ['connect-ticket', data.identity.session, o.organizationId, limit],
    queryFn: () => connectCloudApi(data.identity.session).ticket(o.organizationId, limit),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const failed = ticket.error ?? capabilities.error
  const release = capabilities.data?.release
  const command =
    ticket.data &&
    release &&
    'docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ' +
      `ghcr.io/crawlfoundry/crawlfoundry:${release} install --connect ${ticket.data.code}`
  const cents = parseCents(text)
  return (
    <ConnectDialog
      title={t('cnNew')}
      close={close}
      busy={false}
      error={failed ? errorLabel(failed) : undefined}
      save={() => {
        if (!edit || !cents) return
        setLimit(cents)
        setEdit(false)
        setCopied(undefined)
      }}
      foot={
        edit ? (
          <Button variant="primary" type="submit" disabled={!cents}>
            {t('save')}
          </Button>
        ) : (
          <Button
            variant="primary"
            icon="copy"
            disabled={!command}
            onClick={() => {
              if (command)
                navigator.clipboard.writeText(command).then(
                  () => setCopied('cnTicketCopied'),
                  () => setCopied('cnTicketFailed'),
                )
            }}
          >
            {t(copied === 'cnTicketCopied' ? copied : 'cnTicketCopy')}
          </Button>
        )
      }
    >
      <p>{t('cnTicketText')}</p>
      {command ? (
        <div className="cn-code">
          <code>{command}</code>
        </div>
      ) : (
        ticket.isPending && <Loading label={t('loading')} />
      )}
      {copied === 'cnTicketFailed' && <p role="alert">{t(copied)}</p>}
      {edit ? (
        <Field type="text" label={t('cnLimitField')} maxLength={12} value={text} change={setText} />
      ) : (
        <ul className="ad-rows ad-framed">
          <Row
            top={t('cnPays', { name: o.name })}
            sub={t('cnMostMonth', { limit: limitText(limit, locale) })}
          >
            <Button onClick={() => setEdit(true)}>{t('cnChange')}</Button>
          </Row>
        </ul>
      )}
      <p className="sub">{t('cnTicketHint')}</p>
    </ConnectDialog>
  )
}
