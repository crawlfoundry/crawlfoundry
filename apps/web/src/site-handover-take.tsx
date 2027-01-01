import { useEffect, useRef, useState } from 'react'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { HandoverBlocker, HandoverResult } from '@crawlfoundry/contracts/site-transfer'
import { Button, Field, Loading, Notice, Select, StepTrail } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { ClientPick, isChosen, type ClientChoice } from './client-pick.tsx'
import { announce, placeSearch } from './closure-api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { handoverLink, typedCode } from './handover-link.ts'
import { madeSoFar } from './new-site-steps.ts'
import { useSiteView } from './new-site-view.ts'
import { orgApi } from './organization-api.ts'
import { awaitSite } from './site-handover-arrival.ts'
import { HandoverFacts, movesText, Pair, useHandovers, useHandoverStep } from './site-handover-parts.tsx'

// What the window around this shows while a step is open.
export type TakeFrame = { title?: string; busy: boolean; settled: boolean }
export type TakeProps = {
  // Organizations this person owns. Only an owner takes over a website.
  owners: Organization[]
  organizationId: string | undefined
  client: string | undefined
  code: string | undefined
  frame: (frame: TakeFrame) => void
  close: () => void
}
type Offer = Extract<HandoverResult, { action: 'inspect' }>

// Why the website cannot move to this organization now, and the way to the reason.
function Obstacle({
  blocker,
  offer,
  org,
  close,
}: {
  blocker: HandoverBlocker
  offer: Offer
  org: Organization
  close: () => void
}) {
  const { t, data, go, openSite } = useSessionPage()
  const { domain, sourceName: organization } = offer.scope
  const own = data.sites.find(
    (site) =>
      site.organizationId === org.organizationId && site.domain === domain && site.archived !== true,
  )
  switch (blocker) {
    case 'domain':
      return (
        <Notice
          alert
          tone="red"
          title={t('hoHave', { domain })}
          description={t('hoHaveText')}
          action={
            own && (
              <Button
                onClick={() => {
                  close()
                  openSite(own)
                }}
              >
                {t('hoOpenSite')}
              </Button>
            )
          }
        />
      )
    case 'archived':
      return (
        <Notice
          alert
          tone="red"
          icon="folder"
          title={t('hoHaveAway', { domain })}
          description={t('hoHaveAwayText')}
          action={
            <Button
              onClick={() => {
                close()
                go('/org/einstellungen', placeSearch(org.organizationId, 'archive'))
              }}
            >
              {t('arcOpenArchive')}
            </Button>
          }
        />
      )
    case 'capacity':
      return <Notice alert tone="red" title={t('hoFull')} description={t('hoFullText')} />
    case 'changed':
      return <Notice alert tone="red" title={t('hoCodeWrong')} />
    case 'jobs':
      return (
        <Notice
          tone="amber"
          icon="clock"
          title={t('hoBusy', { organization })}
          description={t('hoBusyText')}
        />
      )
  }
}

// Accepted earlier and still open: the other side has to confirm.
function Pending({ org }: { org: Organization }) {
  const { t, locale } = useSessionPage()
  const step = useHandoverStep()
  const items = useHandovers(org).filter((item) => item.direction === 'incoming')
  useEffect(() => {
    for (const { scope } of items) awaitSite(org.organizationId, scope.domain)
  })
  if (!items.length) return null
  return (
    <ul className="handover-facts">
      {items.map(({ id, expiresAt, scope, blockers }) => (
        <li key={id}>
          <div>
            <strong>{scope.domain}</strong>
            <span className="sub">
              {blockers.includes('changed')
                ? t('hoChangedCode')
                : t('hoPending', {
                    organization: scope.sourceName,
                    date: displayDate(expiresAt, locale),
                  })}
            </span>
          </div>
          <Button
            disabled={step.busy}
            onClick={() =>
              step.run(org, { action: 'withdraw', id }, () => {
                announce({ text: t('hoWithdrawn') })
              })
            }
          >
            {t('hoWithdraw')}
          </Button>
        </li>
      ))}
      {step.problem && (
        <li role="alert">
          <span>{t(step.problem)}</span>
        </li>
      )}
    </ul>
  )
}

// The new owner enters the code, sees what comes and waits for the last word of the other side.
export function TakeSite({ owners, organizationId, client, code, frame, close }: TakeProps) {
  const { t, locale, data } = useSessionPage()
  const [choice, choose] = useState(organizationId)
  const org = owners.find((o) => o.organizationId === choice) ?? owners[0]
  const [text, setText] = useState(code ?? '')
  const [offer, setOffer] = useState<Offer>()
  const [picked, pick] = useState<ClientChoice | undefined>(client)
  const [mailed, setMailed] = useState<boolean>()
  // An opened link without a valid code says so at once.
  const [wrong, setWrong] = useState(code === '')
  const step = useHandoverStep({ not_found: 'hoCodeWrong' })
  const query = useSiteView(org)
  const clients = query.data?.customers ?? []
  const chosen = picked ?? (clients.length ? undefined : '')
  const found = typedCode(text)
  const at = mailed !== undefined ? 2 : offer ? 1 : 0
  const domain = offer?.scope.domain
  const { busy } = step

  const title = domain && t('hoTakeTitle', { domain })
  useEffect(() => {
    frame({ ...(title && { title }), busy, settled: at === 2 })
  }, [frame, title, busy, at])

  function inspect(target: Organization, value: string) {
    step.run(target, { action: 'inspect', code: value }, (result) => {
      if (result.action === 'inspect') setOffer(result)
    })
  }
  // The code of a link needs no further click.
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current || !org || !code) return
    opened.current = true
    inspect(org, code)
  })
  if (!org) return null
  const owner = org

  // A new client exists before the website moves to it. A repeated attempt finds it again.
  async function clientOf(target: ClientChoice) {
    if (typeof target !== 'object') return { org: owner, customerId: target || null }
    const { session } = data.identity
    const view = (of: Organization) => orgApi(session, of).view(new AbortController().signal)
    const draft = { domain: domain ?? '', client: target }
    let now = await view(owner)
    if (!madeSoFar(now, draft).client) {
      await orgApi(session, now.organization).change({ action: 'addCustomer', name: target.name.trim() })
      now = await view(owner)
    }
    const made = madeSoFar(now, draft).client
    if (!made) throw new Error('The client is missing')
    return { org: now.organization, customerId: made.id }
  }
  function claim(taken: Offer, target: ClientChoice) {
    const { id, expiresAt, scope } = taken
    step.after(
      async () => {
        const { org: receiving, customerId } = await clientOf(target)
        return {
          org: receiving,
          change: {
            action: 'claim',
            id,
            expiresAt,
            scope,
            customerId,
            code: found ?? '',
            receipt: handoverLink.receipt(found ?? ''),
          },
        }
      },
      (result) => {
        if (result.action === 'blocked') setOffer({ ...taken, blockers: result.blockers })
        if (result.action !== 'claim') return
        awaitSite(owner.organizationId, scope.domain)
        setMailed(result.mailed)
      },
    )
  }
  const hurdles = offer?.blockers ?? []
  // Another attempt helps against a running job, not against the rest.
  const closed = hurdles.some((blocker) => blocker !== 'jobs')

  function enter() {
    if (busy && code) return <Loading label={t('loading')} />
    return (
      <>
        {owners.length > 1 && (
          <div className="field client-pick">
            {t('organization')}
            <Select
              label={t('organization')}
              value={owner.organizationId}
              disabled={busy}
              options={owners.map((o) => ({ value: o.organizationId, label: o.name }))}
              change={(next) => {
                choose(next)
                pick(undefined)
                step.dismiss()
              }}
            />
          </div>
        )}
        <div className="handover-entry">
          <Field
            label={t('hoCode')}
            type="text"
            value={text}
            // A complete code takes its readable form, a pasted link becomes its code.
            change={(value) => {
              setText(typedCode(value) ?? value)
              setWrong(false)
              step.dismiss()
            }}
            disabled={busy}
            maxLength={2048}
            autoComplete="off"
            placeholder="XXXX-XXXX-XXXX-XXXX"
          />
          {wrong || step.problem ? (
            <p role="alert" className="detail-problem">
              {t(step.problem ?? 'hoCodeWrong')}
            </p>
          ) : (
            <p className="sub">{t('hoCodeHelp')}</p>
          )}
        </div>
        <Pending key={owner.organizationId} org={owner} />
      </>
    )
  }
  function look(taken: Offer) {
    const { scope, expiresAt } = taken
    return (
      <>
        <p className="sub">
          {t('hoFrom', { organization: scope.sourceName, date: displayDate(expiresAt, locale) })}
        </p>
        {hurdles.map((blocker) => (
          <Obstacle key={blocker} blocker={blocker} offer={taken} org={owner} close={close} />
        ))}
        <HandoverFacts
          facts={[
            { icon: 'done', tone: 'good', title: t('hoGet'), text: movesText(scope, t, locale) },
            { icon: 'plug', title: t('hoConnect'), text: t('hoConnectText') },
            ...(closed ? [] : [{ icon: 'wallet' as const, title: t('hoFree'), text: t('hoFreeText') }]),
          ]}
        />
        {!closed && (clients.length > 0 || typeof picked === 'object') && (
          <ClientPick t={t} clients={clients} value={picked} change={pick} disabled={busy} />
        )}
        {query.isError && !query.data && <Notice alert tone="red" title={t(errorLabel(query.error))} />}
        {step.problem && <Notice alert tone="red" title={t(step.problem)} />}
      </>
    )
  }
  const wait = (organization: string) => (
    <>
      <Pair from={organization} to={owner.name} waiting />
      <p className="handover-text" role="status">
        {t(mailed ? 'hoWaitMail' : 'hoWait', { organization })}
      </p>
    </>
  )
  return (
    <form
      className="step-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        if (at === 2) close()
        else if (offer) {
          if (isChosen(chosen) && !closed) claim(offer, chosen)
        } else if (found) inspect(owner, found)
      }}
    >
      {offer && <StepTrail labels={[t('hoStepCode'), t('hoLook'), t('hoStepWait')]} at={at} />}
      <div className="stack compact handover-step">
        {!offer ? enter() : at === 1 ? look(offer) : wait(offer.scope.sourceName)}
      </div>
      <div className="actions end">
        {at < 2 && (
          <Button
            disabled={busy}
            onClick={() => {
              if (!offer) return close()
              step.dismiss()
              setOffer(undefined)
            }}
          >
            {t(offer ? 'back' : 'cancel')}
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          icon={busy ? 'loading' : undefined}
          disabled={
            busy || (at === 0 && !found) || (at === 1 && (closed || !query.data || !isChosen(chosen)))
          }
        >
          {t(at === 2 ? 'hoFinished' : offer ? 'hoAccept' : 'next')}
        </Button>
      </div>
    </form>
  )
}
