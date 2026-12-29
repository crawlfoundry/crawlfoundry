import { useEffect, useState, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { firstAuditPages, welcomeGift } from '@crawlfoundry/contracts/signup'
import { Button, Dialog, Field, Icon, Loading, Notice, Radio } from '@crawlfoundry/ui'
import { api, errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { DomainField } from './domain-field.tsx'
import { foundDomain } from './domain-input.ts'
import { EntryForm, EntryPage, Head, Steps } from './entry.tsx'
import { LoadProblem } from './evidence.tsx'
import {
  addFirst,
  isCovered,
  isFree,
  NotStarted,
  startAudit,
  useOffer,
  type Offer,
} from './first-site.ts'
import { Problem, Submit } from './signup.tsx'
import type { Label } from './messages.ts'
import { administered } from './new-site.tsx'
import { euro } from './order-money-data.ts'
import { pendingView } from './paths.ts'

const day = (at: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)

// A new website brings another page around this step while its first audit still starts, so the
// step waits outside of it.
type Step =
  | { busy: true }
  | { busy?: undefined; error: Label }
  // The website exists, but its first audit did not start.
  | { busy?: undefined; error?: undefined; site: string; reason?: Label }
let step: Step | undefined
let left = false
const listeners = new Set<() => void>()
const flow = {
  read: () => step,
  set(next: Step | undefined) {
    step = next
    for (const listener of listeners) listener()
  },
  seen: () => listeners.size > 0,
  // What it shows stays until the next page stands.
  leave() {
    if (listeners.size) left = true
    else step = undefined
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!left || listeners.size) return
      left = false
      step = undefined
    }
  },
}
const useStep = () => useSyncExternalStore(flow.subscribe, flow.read)

function Money({ offer }: { offer: Offer }) {
  const { t, locale } = useSessionPage()
  const { welcome, availableCents } = offer
  const gift = welcome.state === 'claimed' && availableCents > 0
  return (
    <ul className="entry-list">
      {(gift || welcome.state === 'review') && (
        <li>
          <Icon name="wallet" />
          <strong>{t('osBalance')}</strong>
          <span>{gift ? euro(availableCents, locale) : t('osReview')}</span>
          <small>
            {gift
              ? t('osGift', {
                  daily: euro(welcomeGift.dailyCents, locale),
                  until: welcome.firstUntil ? day(welcome.firstUntil, locale) : '',
                  topUp: euro(welcomeGift.topUpCents, locale),
                  more: euro(welcomeGift.secondCents, locale),
                })
              : t('osReviewText')}
          </small>
        </li>
      )}
      <li>
        <Icon name="audit" />
        <strong>{t('osAudit', { count: firstAuditPages.toLocaleString(locale) })}</strong>
        <span>
          {isFree(offer)
            ? t('osFree')
            : t('osAtMost', { amount: euro(welcome.auditCents ?? 0, locale) })}
        </span>
        <small>
          {t(
            welcome.auditCents !== null && welcome.freeAudit
              ? 'osAuditOnce'
              : isCovered(offer)
                ? 'osAuditPublic'
                : 'osAuditLater',
          )}
        </small>
      </li>
    </ul>
  )
}

// Domain, whose website and price on one card. The button is the consent.
function FirstSite({ org, steps }: { org: Organization; steps?: number }) {
  const page = useSessionPage()
  const { t, data } = page
  const { session } = data.identity
  const query = useOffer(page, org)
  const [text, setText] = useState('')
  const [clients, setClients] = useState(false)
  const [client, setClient] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const now = useStep()
  const busy = !!now?.busy
  const stopped = now && 'site' in now ? now : undefined
  const domain = foundDomain(text)
  const offer = query.isSuccess ? query.data : undefined
  const covered = isCovered(offer)
  const ready = !!domain && (!clients || !!client.trim()) && !query.isPending
  const open = (target: '/uebersicht' | '/org/guthaben', site: string) => {
    flow.leave()
    pendingView.set(target, target === '/uebersicht' ? { site } : { org: org.organizationId }, true)
  }
  async function add(host: string) {
    const workspaceId = await addFirst(page, org, host, clients ? client : undefined)
    const stop = (reason?: Label) =>
      // Without the card on screen the overview says what is missing.
      flow.seen()
        ? flow.set({ site: workspaceId, ...(reason && { reason }) })
        : open('/uebersicht', workspaceId)
    if (!offer) return open('/uebersicht', workspaceId)
    if (!covered) return stop()
    try {
      await startAudit(session, workspaceId, key, offer)
    } catch (e) {
      return stop(e instanceof NotStarted ? e.label : errorLabel(e))
    }
    return open('/uebersicht', workspaceId)
  }
  const submit = () => {
    if (busy || !ready || !domain) return
    flow.set({ busy: true })
    add(domain).catch((e: unknown) => flow.set({ error: errorLabel(e) }))
  }
  if (stopped)
    return (
      <div className="stack">
        <Head title={t('osAdded')}>
          {stopped.reason !== 'osUnreachable' && t(stopped.reason ? 'osNotStarted' : 'osNoFunds')}
        </Head>
        {stopped.reason && <Notice alert tone="amber" title={t(stopped.reason)} />}
        {stopped.reason === 'osCrawlerOff' && data.directory?.operator && (
          <p className="entry-hint">
            {t('osCrawlerOn')} <code>node dist/cf.mjs crawler --enable</code>
          </p>
        )}
        <div className="actions end">
          <Button
            variant={stopped.reason ? 'primary' : 'plain'}
            onClick={() => open('/uebersicht', stopped.site)}
          >
            {t('osToOverview')}
          </Button>
          {!stopped.reason && (
            <Button variant="primary" icon="wallet" onClick={() => open('/org/guthaben', stopped.site)}>
              {t('osTopUp')}
            </Button>
          )}
        </div>
      </div>
    )
  return (
    <EntryForm submit={submit} focus>
      {steps && (
        <>
          <Steps t={t} at={steps} of={steps} />
          <Head title={t('osTitle')}>
            {t('osText')} {covered && t('osTextTime')}
          </Head>
        </>
      )}
      <DomainField t={t} value={text} change={setText} disabled={busy} />
      <fieldset className="entry-choice" disabled={busy}>
        <legend>{t('osWhose')}</legend>
        <div>
          <Radio name="whose" label={t('osOwn')} checked={!clients} change={() => setClients(false)} />
          <Radio name="whose" label={t('osClients')} checked={clients} change={() => setClients(true)} />
        </div>
      </fieldset>
      {clients && (
        <Field
          type="text"
          label={t('clNewName')}
          value={client}
          change={setClient}
          maxLength={120}
          disabled={busy}
          autoComplete="off"
        />
      )}
      {query.isPending && <Loading label={t('loading')} />}
      {query.isError && !busy && (
        <>
          <LoadProblem query={query} />
          <p className="entry-note">{t('osAuditDeferred')}</p>
        </>
      )}
      {offer && <Money offer={offer} />}
      <Problem t={t} error={now && 'error' in now ? now.error : undefined} />
      <Submit busy={busy} ready={ready} icon={covered ? 'play' : 'plus'}>
        {t(covered ? 'osStart' : 'addSite')}
      </Submit>
    </EntryForm>
  )
}

// The last step after signing up, before the first look inside.
export function FirstSitePage() {
  const page = useSessionPage()
  const { t, data, go } = page
  const [org] = administered(page)
  const running = useStep()
  // The new website appears while its audit starts, that is not too late.
  const late = !org || (data.sites.length > 0 && !running)
  useEffect(() => {
    if (late && !pendingView.read()) go('/dashboard', {}, true)
  }, [late, go])
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  if (late || !org || capabilities.isPending)
    return (
      <EntryPage shell={page}>
        <Loading label={t('loading')} />
      </EntryPage>
    )
  const hosted = !!capabilities.data?.hosted
  return (
    <EntryPage
      shell={page}
      title={t('osTitle')}
      news={hosted ? 'cloud' : 'selfhost'}
      foot={
        !running?.busy && (
          <Button
            variant="link"
            onClick={() => {
              flow.set(undefined)
              go('/dashboard')
            }}
          >
            {t('osLook')}
          </Button>
        )
      }
    >
      <FirstSite org={org} steps={3} />
    </EntryPage>
  )
}

// The same form for everybody who looked around first.
export function FirstSiteDialog({ org, close }: { org: Organization; close: () => void }) {
  const { t } = useSessionPage()
  const now = useStep()
  return (
    <Dialog
      title={t('osTitle')}
      closeLabel={t('close')}
      close={() => {
        if (now?.busy) return
        flow.set(undefined)
        close()
      }}
    >
      <div className="site-dialog entry-dialog">
        <FirstSite org={org} />
      </div>
    </Dialog>
  )
}
