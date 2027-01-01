import { useState } from 'react'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { HandoverEntry, HandoverResult } from '@crawlfoundry/contracts/site-transfer'
import { Button, Dialog, Field, Loading, Notice, StepTrail } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { announce } from './closure-api.ts'
import { displayDate, usePage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { CopyButton } from './program-copy.tsx'
import {
  HandoverFacts,
  movesText,
  Pair,
  staysText,
  useHandoverCheck,
  useHandoverStep,
} from './site-handover-parts.tsx'

type Issued = Extract<HandoverResult, { action: 'create' }>
type Claimed = HandoverEntry & { recipient: NonNullable<HandoverEntry['recipient']> }
const claimedBy = (entry: HandoverEntry | undefined): entry is Claimed => !!entry?.recipient

// What stands in the way after somebody accepted.
function Hurdle({ entry }: { entry: Claimed }) {
  const { t } = usePage()
  const { scope, recipient, blockers } = entry
  const { organization } = recipient
  const reason = blockers.includes('changed')
    ? t('hoChanged')
    : blockers.includes('jobs')
      ? t('hoNotYetText')
      : blockers.includes('capacity')
        ? t('hoTheirRoom', { organization })
        : t('hoTheirDomain', { organization, domain: scope.domain })
  return <Notice tone="amber" icon="clock" title={t('hoNotYet')} description={reason} />
}

// The current owner checks what moves, passes on a code and confirms who gets the website.
// Days can lie between the steps, so the window opens where the handover stands.
export function GiveDialog({
  org,
  entry,
  close,
}: {
  org: Organization
  // The open handover of this website, read again while the window is open.
  entry: HandoverEntry | undefined
  close: () => void
}) {
  const { t, locale, site } = usePage()
  const { domain } = site
  const [issued, keep] = useState<Issued>()
  const [renewing, renew] = useState(false)
  const [email, setEmail] = useState('')
  const [sentTo, setSent] = useState('')
  const step = useHandoverStep({ conflict: 'hoRetry', not_found: 'hoRetry' })
  const expired = useDeadlines(issued ? [issued.expiresAt] : []) > 0
  const fresh = expired ? undefined : issued
  // Somebody who accepts while the code is on screen changes no button under the pointer.
  // The last step opens on request.
  const accepted = claimedBy(entry) && (!fresh || fresh.id === entry.id) ? entry : undefined
  const [deciding, decideNow] = useState(!!accepted)
  const claimed = deciding ? accepted : undefined
  const at = claimed ? 2 : fresh || (entry && !renewing) ? 1 : 0
  const check = useHandoverCheck(org, site.workspaceId, at === 0)
  const scope = check.data?.scope
  const held = !!check.data?.blockers.length
  const until = (time: number) => displayDate(time, locale)

  function create() {
    if (!scope) return
    const to = check.data?.mailUnavailable ? '' : email.trim()
    step.run(org, { action: 'create', scope, ...(to && { email: to }) }, (result) => {
      if (result.action !== 'create') return
      keep(result)
      setSent(result.mailed ? to : '')
      renew(false)
    })
  }
  const withdraw = (id: string) =>
    step.run(org, { action: 'withdraw', id }, () => {
      announce({ text: accepted ? t('hoDeclined', { domain }) : t('hoWithdrawn') })
      close()
    })
  function confirm({ id, expiresAt, scope: agreed, recipient }: Claimed) {
    step.run(
      org,
      { action: 'confirm', id, expiresAt, scope: agreed, recipient, confirmed: true },
      (result) => {
        if (result.action !== 'confirm') return
        announce({
          text: t('hoDone', { domain, organization: recipient.organization }),
          org: org.organizationId,
          place: 'archive',
        })
        close()
      },
    )
  }

  function review() {
    if (check.isError && !scope) return <Notice alert tone="red" title={t(errorLabel(check.error))} />
    if (!scope) return <Loading label={t('loading')} />
    return (
      <>
        <HandoverFacts
          facts={[
            { icon: 'done', tone: 'good', title: t('hoMoves'), text: movesText(scope, t, locale) },
            { icon: 'offline', title: t('hoEnds'), text: t('hoEndsText') },
            ...(scope.stays.length
              ? [
                  {
                    icon: 'folder' as const,
                    title: t('hoStays'),
                    text: staysText(scope, t, locale),
                  },
                ]
              : []),
            ...(held
              ? [
                  {
                    icon: 'clock' as const,
                    tone: 'bad' as const,
                    title: t('hoNotYet'),
                    text: t('hoNotYetText'),
                  },
                ]
              : []),
          ]}
        />
        {check.data?.mailUnavailable && <p className="sub">{t('tmLinkOnly')}</p>}
        {!check.data?.mailUnavailable && (
          <div className="handover-entry">
            <Field
              label={t('hoEmail')}
              type="email"
              value={email}
              change={(value) => {
                setEmail(value)
                step.dismiss()
              }}
              disabled={step.busy}
              optional
              autoComplete="off"
            />
            <p className="sub">{t('hoEmailHint')}</p>
          </div>
        )}
        {entry && <p className="sub">{t('hoRenewHint')}</p>}
      </>
    )
  }
  function passOn() {
    if (accepted) {
      const { name, organization } = accepted.recipient
      return (
        <>
          <Pair from={org.name} to={organization} waiting />
          <Notice
            tone="teal"
            icon="user"
            title={t('hoTileClaimed', { name, organization })}
            action={
              <Button variant="primary" onClick={() => decideNow(true)}>
                {t('hoStepConfirm')}
              </Button>
            }
          />
        </>
      )
    }
    const delivery = fresh && fresh.id !== entry?.id ? fresh.delivery : entry?.delivery
    const status =
      delivery &&
      t(
        (
          {
            pending: 'hoMailPending',
            sent: 'hoSent',
            failed: fresh ? 'tmDeliveryFailed' : 'hoFailed',
          } as const
        )[delivery],
      )
    if (!fresh)
      return (
        <>
          <Pair from={org.name} to={undefined} waiting />
          {status && <p role="status">{status}</p>}
          <p className="handover-text">
            {entry?.blockers.includes('changed')
              ? t('hoChangedCode')
              : t('hoHidden', { date: until(entry?.expiresAt ?? 0) })}
          </p>
        </>
      )
    return (
      <>
        <Pair from={org.name} to={undefined} waiting={false} />
        <p className="handover-text">
          {status ?? (sentTo ? t('hoMailed', { email: sentTo }) : t('hoSend'))}
        </p>
        <div className="handover-code">
          <code>{fresh.code}</code>
          <div className="actions">
            <CopyButton t={t} text={fresh.code} label="hoCopyCode" />
            <CopyButton t={t} text={new URL(fresh.link, location.origin).href} label="plCopy" />
          </div>
        </div>
        <p className="sub handover-text">{t('hoOnce', { date: until(fresh.expiresAt) })}</p>
      </>
    )
  }
  function decide({ recipient, own, blockers, ...offer }: Claimed) {
    const { name, organization } = recipient
    return (
      <>
        <Pair from={org.name} to={organization} waiting />
        <p className="handover-text">{t('hoAsk', { name, organization })}</p>
        <p className="sub handover-text">{own ? t('hoAfter', { domain }) : t('hoOther')}</p>
        {blockers.length > 0 && <Hurdle entry={{ recipient, own, blockers, ...offer }} />}
      </>
    )
  }
  const taken = fresh?.id ?? entry?.id
  return (
    <Dialog
      title={t('hoTitle', { domain })}
      close={() => {
        if (!step.busy) close()
      }}
      closeLabel={t('close')}
      settled={at > 0}
    >
      <form
        className="step-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (step.busy) return
          if (claimed) confirm(claimed)
          else if (at === 0) create()
          else if (fresh || accepted) close()
          else renew(true)
        }}
      >
        <StepTrail labels={[t('hoStepCheck'), t('hoStepCode'), t('hoStepConfirm')]} at={at} />
        <div className="stack compact handover-step">
          {claimed ? decide(claimed) : at ? passOn() : review()}
          {step.problem && <Notice alert tone="red" title={t(step.problem)} />}
        </div>
        <div className="actions end">
          {taken && at > 0 ? (
            <Button
              variant="ghost"
              className="handover-stop"
              disabled={step.busy}
              onClick={() => withdraw(taken)}
            >
              {t(accepted ? 'hoDecline' : 'hoWithdraw')}
            </Button>
          ) : (
            <Button disabled={step.busy} onClick={close}>
              {t('cancel')}
            </Button>
          )}
          {claimed ? (
            claimed.own && (
              <Button
                type="submit"
                variant="primary"
                icon={step.busy ? 'loading' : undefined}
                disabled={step.busy || claimed.blockers.length > 0}
              >
                {t('hoFinish')}
              </Button>
            )
          ) : at === 0 ? (
            <Button
              type="submit"
              variant="primary"
              icon={step.busy ? 'loading' : undefined}
              disabled={step.busy || !scope || held}
            >
              {t(entry ? 'hoRenew' : 'hoCreate')}
            </Button>
          ) : (
            <Button type="submit" variant="primary" disabled={step.busy}>
              {t(fresh || accepted ? 'hoFinished' : 'hoRenew')}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
