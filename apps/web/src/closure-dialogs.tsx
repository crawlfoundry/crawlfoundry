import './closure.css'
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ClosurePreview } from '@crawlfoundry/contracts/closure'
import { canAdminister, type Organization } from '@crawlfoundry/contracts/organization'
import {
  Button,
  ChoiceCard,
  Dialog,
  Field,
  Icon,
  Loading,
  Notice,
  type SymbolName,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { closureApi, day, period, useClosureChange, type Target, type Team } from './closure-api.ts'
import { sameText } from './closure-rows.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { orgApi } from './organization-api.ts'
import { euro } from './order-money.tsx'

// The frame of every dialog here: text, problem, and a foot that stays in view.
export function ClosureFrame({
  title,
  label,
  danger = false,
  busy,
  blocked = false,
  problem,
  close,
  submit,
  children,
}: {
  title: string
  label: string
  danger?: boolean
  busy: boolean
  blocked?: boolean
  problem?: string | undefined
  close: () => void
  submit: () => void
  children: ReactNode
}) {
  const { t } = useSessionPage()
  const dismiss = () => {
    if (!busy) close()
  }
  return (
    <Dialog title={title} close={dismiss} closeLabel={t('close')}>
      <form
        className="stack closure-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && !blocked) submit()
        }}
      >
        {children}
        {problem && <Notice alert tone="red" title={problem} />}
        <footer className="closure-foot">
          <Button variant="ghost" disabled={busy} onClick={dismiss}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            className={danger ? 'closure-danger' : undefined}
            icon={busy ? 'loading' : undefined}
            disabled={busy || blocked}
          >
            {label}
          </Button>
        </footer>
      </form>
    </Dialog>
  )
}

export function Facts({ title, rows }: { title: string; rows: [string, string][] }) {
  if (!rows.length) return null
  return (
    <section className="closure-list">
      <h3>{title}</h3>
      <dl>
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function Typed({
  text,
  value,
  change,
}: {
  text: string
  value: string
  change: (value: string) => void
}) {
  const { t } = useSessionPage()
  return (
    <div className="closure-typed">
      <p>{text}</p>
      <Field label={t('arcConfirm')} type="text" autoComplete="off" value={value} change={change} />
    </div>
  )
}

function Stops({ preview }: { preview: ClosurePreview }) {
  const { t } = useSessionPage()
  const rows: [SymbolName, Label, number][] = [
    ['clock', 'arcStopSchedules', preview.schedules],
    ['bot', 'arcStopAgents', preview.agents],
    ['link', 'arcStopLinks', preview.links],
  ]
  const shown = rows.filter(([, , count]) => count > 0)
  if (!shown.length) return null
  return (
    <section className="closure-list">
      <h3>{t('arcStops')}</h3>
      <ul>
        {shown.map(([icon, label, count]) => (
          <li key={label}>
            <Icon name={icon} />
            {t(label, { count })}
          </li>
        ))}
      </ul>
    </section>
  )
}

function Lost({ preview, target, sites }: { preview: ClosurePreview; target: Target; sites: boolean }) {
  const { t, locale } = useSessionPage()
  const number = (value: number) => value.toLocaleString(locale)
  const rows: [Label, number, string?][] = [
    ...(target.kind === 'organization'
      ? ([
          ['arcLostSites', preview.sites.length],
          ['arcLostClients', preview.customers ?? 0],
        ] as [Label, number][])
      : []),
    [
      target.kind === 'customer' ? 'arcLostAccess' : 'arcLostTeam',
      preview.members ?? 0,
      t('arcPeople', { count: preview.members ?? 0 }),
    ],
    ...((sites
      ? [
          [
            'arcLostAudits',
            preview.audits,
            t('arcAuditPages', { audits: number(preview.audits), pages: number(preview.pages) }),
          ],
          ['arcLostKeywords', preview.keywords],
          ['arcLostReports', preview.reports],
          ['arcLostTasks', preview.tasks],
          ['arcLostDocuments', preview.documents],
          ['arcLostGift', preview.funds?.giftCents ?? 0, euro(preview.funds?.giftCents ?? 0, locale)],
        ]
      : []) as [Label, number, string?][]),
  ]
  return (
    <Facts
      title={t(preview.erases ? 'arcLost' : 'arcAway')}
      rows={rows.flatMap(([label, count, text]) =>
        count > 0 ? [[t(label), text ?? number(count)] as [string, string]] : [],
      )}
    />
  )
}

// A website that is offered to another organization stays where it is until then.
function Transfer({ org, sites, retry }: { org: Organization; sites: string[]; retry: () => void }) {
  const { t, data, feed } = useSessionPage()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Label>()
  const owner = org.role === 'owner'
  const api = orgApi(data.identity.session, org)
  const query = useQuery({
    queryKey: ['closure-transfer', org.organizationId, org.accessRevision, org.revision],
    queryFn: ({ signal }) => api.transfers(signal),
    enabled: owner,
    retry: false,
    gcTime: 0,
  })
  const offer = query.data?.transfers.find(
    (entry) => entry.source === org.organizationId && sites.includes(entry.domain),
  )
  async function withdraw(id: string) {
    setBusy(true)
    try {
      await api.transfer({ action: 'cancel', id })
      feed.refresh()
      retry()
    } catch (error) {
      setProblem(errorLabel(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Notice
      tone="amber"
      icon="compare"
      title={t('arcTransfer')}
      description={
        problem
          ? t(problem)
          : offer
            ? t('arcTransferText', { domain: offer.domain, name: offer.targetName })
            : t('arcTransferAsk')
      }
      action={
        offer && (
          <Button
            disabled={busy}
            onClick={() => {
              withdraw(offer.id).catch(feed.fail)
            }}
          >
            {t('arcWithdraw')}
          </Button>
        )
      }
    />
  )
}

function Reach({
  target,
  sites,
  all,
  change,
  removes,
}: {
  target: Target
  sites: string[]
  all: boolean
  change: (all: boolean) => void
  removes: boolean
}) {
  const { t } = useSessionPage()
  const count = sites.length
  const shown = sites.slice(0, 3).join(', ')
  const names = count > 3 ? t('arcMore', { names: shown, count: count - 3 }) : shown
  return (
    <div className="closure-choices" role="radiogroup" aria-label={target.name}>
      <ChoiceCard
        name="closure-reach"
        checked={all}
        change={() => change(true)}
        title={t('arcWithSites', { count })}
        description={t(removes ? 'arcWithDelete' : 'arcWithArchive', { names, count })}
      />
      <ChoiceCard
        name="closure-reach"
        checked={!all}
        change={() => change(false)}
        title={t('arcOnlyClient')}
        description={t('arcOnlyClientText', { count })}
      />
    </div>
  )
}

function Purse({ preview, removes }: { preview: ClosurePreview; removes: boolean }) {
  const { t, locale } = useSessionPage()
  const paid = preview.funds?.paidCents ?? 0
  return (
    <>
      {preview.sentOrders > 0 && (
        <Notice
          icon="wallet"
          title={t('arcSent', { count: preview.sentOrders })}
          description={t('arcSentText', { amount: euro(preview.sentMaximumCents, locale) })}
        />
      )}
      {paid > 0 && (
        <Notice
          icon="wallet"
          title={t('arcPaid', { amount: euro(paid, locale) })}
          description={t(!removes ? 'arcPaidKeep' : preview.erases ? 'arcPaidDelete' : 'arcPaidTrash')}
        />
      )}
    </>
  )
}

type DialogProps = { org: Organization; target: Target; close: () => void; after?: () => void }

// Archiving and moving to the trash. Both show first what stops and what is lost.
export function ClosureDialog({
  org,
  target,
  close,
  after,
  step,
  reachable = true,
}: DialogProps & { step: 'archive' | 'delete'; reachable?: boolean }) {
  const { t, data, locale } = useSessionPage()
  const { busy, problem, run } = useClosureChange(org)
  const [word, setWord] = useState('')
  const [password, setPassword] = useState('')
  const [chosen, choose] = useState(true)
  const [now] = useState(Date.now)
  const query = useQuery({
    queryKey: ['closure-preview', org.organizationId, org.accessRevision, target.kind, target.id],
    queryFn: ({ signal }) => closureApi.preview(data.identity.session, org, target, signal),
    placeholderData: (before) => before,
    retry: false,
    gcTime: 0,
  })
  const preview = query.data
  const removes = step === 'delete'
  const { kind, id, name } = target
  // Only who administers changes assignments. An archived client keeps its websites.
  const choice = kind === 'customer' && !!preview?.sites.length && canAdminister(org) && reachable
  const all = !choice || chosen
  const sites = kind !== 'customer' || (all && !!preview?.sites.length)
  const transfer = sites && !!preview?.blocks.includes('transfer')
  const typed = !removes || (sameText(word, name) && (kind !== 'organization' || !!password))
  function submit() {
    const base = {
      kind,
      target: id,
      ...(kind === 'customer' && !!preview?.sites.length && { withSites: all }),
    }
    run(
      removes
        ? // The server compares exactly. Case and spaces are no reason to refuse.
          { ...base, action: 'delete', confirm: name, ...(password && { password }) }
        : { ...base, action: 'archive' },
      target,
      () => {
        close()
        after?.()
      },
    ).catch(() => undefined)
  }
  return (
    <ClosureFrame
      title={t(removes ? 'arcDeleteAsk' : 'arcArchiveAsk', { name })}
      label={t(removes ? 'arcToTrash' : 'arcDo')}
      danger={removes}
      busy={busy}
      blocked={!preview || transfer || !typed}
      problem={problem && t(problem)}
      close={close}
      submit={submit}
    >
      <p>
        {removes
          ? t(preview?.erases ? 'arcDeleteText' : 'arcDeleteKept', {
              name,
              date: day(now + period, locale),
            })
          : t(
              kind === 'organization' ? 'arcArchiveOrg' : sites ? 'arcArchiveSites' : 'arcArchiveClient',
              { name },
            )}
      </p>
      {query.isError ? (
        <Notice alert tone="red" title={t(errorLabel(query.error))} />
      ) : !preview ? (
        <Loading label={t('loading')} />
      ) : (
        <>
          {choice && (
            <Reach target={target} sites={preview.sites} all={all} change={choose} removes={removes} />
          )}
          {transfer && (
            <Transfer
              org={org}
              sites={preview.sites}
              retry={() => {
                query.refetch().catch(() => undefined)
              }}
            />
          )}
          {removes ? (
            <Lost preview={preview} target={target} sites={sites} />
          ) : (
            sites && <Stops preview={preview} />
          )}
          {sites && <Purse preview={preview} removes={removes} />}
          {removes && (
            <>
              <Typed
                text={t(kind === 'site' ? 'arcTypeDomain' : 'arcTypeName', { name })}
                value={word}
                change={setWord}
              />
              {kind === 'organization' && (
                <Field
                  label={t('arcOwnPassword')}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  change={setPassword}
                />
              )}
              {preview.erases ? (
                <details className="closure-more">
                  <summary>{t('arcStays')}</summary>
                  <p>{t(kind === 'organization' ? 'arcStaysOrg' : 'arcStaysText')}</p>
                </details>
              ) : (
                kind === 'organization' && (
                  <details className="closure-more">
                    <summary>{t('arcInvoices')}</summary>
                    <p>{t('arcInvoicesText')}</p>
                  </details>
                )
              )}
            </>
          )}
        </>
      )}
    </ClosureFrame>
  )
}

export type Back = Target & { state: 'archived' | 'scheduled'; dueAt: number | null; sites: number }

export function RestoreDialog({
  org,
  target,
  close,
  after,
}: {
  org: Team
  target: Back
  close: () => void
  after?: () => void
}) {
  const { t } = useSessionPage()
  const { busy, problem, run } = useClosureChange(org)
  const { kind, id, name, sites } = target
  return (
    <ClosureFrame
      title={t('arcRestoreAsk', { name })}
      label={t('arcRestore')}
      busy={busy}
      problem={problem && t(problem)}
      close={close}
      submit={() => {
        run({ action: 'restore', kind, target: id }, target, () => {
          close()
          after?.()
        }).catch(() => undefined)
      }}
    >
      <p>{sites ? t('arcRestoreSites', { name, count: sites }) : t('arcRestoreText', { name })}</p>
      <p>
        {t('arcRestorePaused')}
        {target.state === 'scheduled' && ' ' + t('arcRestoreLinks')}
      </p>
    </ClosureFrame>
  )
}

export function PurgeDialog({ org, target, close }: { org: Team; target: Back; close: () => void }) {
  const { t, locale } = useSessionPage()
  const { busy, problem, run } = useClosureChange(org)
  const [word, setWord] = useState('')
  const [password, setPassword] = useState('')
  const { kind, id, name } = target
  return (
    <ClosureFrame
      title={t('arcEraseAsk', { name })}
      label={t('arcEraseButton')}
      danger
      busy={busy}
      blocked={!sameText(word, name) || (kind === 'organization' && !password)}
      problem={problem && t(problem)}
      close={close}
      submit={() => {
        run(
          {
            action: 'purge',
            kind,
            target: id,
            confirm: name,
            ...(password && { password }),
          },
          target,
          close,
        ).catch(() => undefined)
      }}
    >
      <p>{t('arcEraseText', { name, date: day(target.dueAt ?? Date.now(), locale) })}</p>
      <Typed
        text={t(kind === 'site' ? 'arcTypeDomain' : 'arcTypeName', { name })}
        value={word}
        change={setWord}
      />
      {kind === 'organization' && (
        <Field
          label={t('arcOwnPassword')}
          type="password"
          autoComplete="current-password"
          value={password}
          change={setPassword}
        />
      )}
    </ClosureFrame>
  )
}
