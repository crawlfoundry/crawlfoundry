// Who gets a report by mail and what applies to each address. Through Connect every new
// address is asked once, an own mail server writes to everybody (docs/public/connect.md).
import { useCallback, useState, useTransition, type ReactNode } from 'react'
import { Button, EntryLine, Icon, State, type SymbolName } from '@crawlfoundry/ui'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import {
  recipientLimit,
  type ReportDeliveries,
  type SentReport,
} from '@crawlfoundry/contracts/shared-reports'
import { liveLink } from './admin-connect.tsx'
import { RequestError } from './api.ts'
import { useConnect } from './connect-api.ts'
import { displayDate, usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import type { AccessSetUp } from './instance-providers.tsx'
import type { Label } from './messages.ts'
import { CopyButton } from './program-copy.tsx'
import { reportApi } from './reports-api.ts'
import { mailLabels } from './reports-library-messages.ts'
import { Turn } from './reports-preview.tsx'
import { screenModule } from './screen-module.tsx'

export type Mail = ReportDeliveries['items'][number]
type Recipient = Mail['recipients'][number]
// Unclear is no answer of the recipient. This report may have reached them already.
type Consent = NonNullable<Recipient['connect']>['consent'] | 'unclear'

const consents = {
  confirmed: ['teal', 'rxYes', 'rxGets'],
  new: ['amber', 'rxNew', 'rxAskFirst'],
  asked: ['amber', 'rxAsked', 'rxNoAnswer'],
  declined: ['red', 'rxDeclined', 'rxDeclinedText'],
  blocked: ['red', 'rxBlocked', 'rxBlockedText'],
  unclear: ['amber', 'rxOpen', 'rxUnclear'],
} as const satisfies Record<Consent, readonly [tone: string, word: Label, text: Label]>
const refused = (consent: Consent) => ['declined', 'blocked', 'unclear'].includes(consent)

export function useMailWay(enabled = true) {
  const { site, data } = usePage()
  const [setup, setSetup] = useState(false)
  const known = useSiteQuery(
    ['report-known-recipients'],
    (signal) => reportApi(data.identity.session, site).recipients(signal),
    enabled,
    // Somebody may be setting it up right now.
    ({ way }) => way === null,
  )
  const { isError, error, refetch } = known
  // The route may have changed while the dialog was open.
  const learn = useCallback(
    (failure: unknown) => {
      if (
        failure instanceof RequestError &&
        (failure.code === 'unavailable' ||
          failure.fields.some(({ issue }) => issue === 'own_mail_server_required'))
      )
        refetch().catch(() => undefined)
    },
    [refetch],
  )
  const items = known.data?.items ?? []
  const status = (address: string) =>
    items.find((item) => item.address.toLowerCase() === address.toLowerCase())?.connect
  return {
    // A background refresh must not close the setup before the test mail.
    way: setup ? null : known.data?.way,
    setup,
    openSetup: () => setSetup(true),
    query: { isError, error, refetch },
    addresses: items.flatMap(({ address, state }) => (state === 'allowed' ? address : [])),
    consent: (address: string): Consent => status(address)?.consent ?? 'new',
    askedAt: (address: string) => status(address)?.askedAt,
    learn,
    closeSetup: () => {
      setSetup(false)
      refetch().catch(() => undefined)
    },
  }
}
export type MailWay = ReturnType<typeof useMailWay>

// The address somebody types until it joins the list.
export function useRecipientEntry(list: string[], change: (list: string[]) => void) {
  const [text, setText] = useState('')
  const address = text.trim().replace(/[,;]$/, '')
  const valid = list.length < recipientLimit && MailAddress.safeParse(address).success
  const add = () => {
    if (!valid) return
    if (!list.some((a) => a.toLowerCase() === address.toLowerCase())) change([...list, address])
    setText('')
  }
  return { text, setText, valid, add }
}

const perPage = 3
// The recipients of a mail through Connect. The list keeps its height, more turn over.
export function ConnectRecipients({
  list,
  change,
  mail,
  gets,
  more,
  children,
}: {
  list: string[]
  change: (list: string[]) => void
  mail: MailWay
  // What a confirmed address gets.
  gets?: Label
  // Beside the count.
  more?: ReactNode
  // Takes the place of the explanation, such as a failure.
  children?: ReactNode
}) {
  const { t, locale } = usePage()
  const { text, setText, valid, add } = useRecipientEntry(list, (next) => {
    change(next)
    turn(Math.ceil(next.length / perPage))
  })
  const [chosen, turn] = useState(1)
  const pages = Math.max(1, Math.ceil(list.length / perPage))
  const page = Math.min(chosen, pages)
  const full = list.length >= recipientLimit
  return (
    <>
      <EntryLine
        label={t('rsRecipient')}
        placeholder={full ? t('rxFull', { limit: recipientLimit }) : t('rsRecipient')}
        value={text}
        change={setText}
        add={add}
        action={t('rxAdd')}
        ready={valid}
        full={full}
        suggestions={mail.addresses.filter((address) => !list.includes(address))}
      />
      <ul className="rs-people rs-people-fixed" aria-label={t('rsRecipients')}>
        {!list.length && <li className="sub">{t('rxNobody')}</li>}
        {list.slice((page - 1) * perPage, page * perPage).map((address) => {
          const consent = mail.consent(address)
          const [tone, word, text] = consents[consent]
          const since = consent === 'asked' ? mail.askedAt(address) : undefined
          return (
            <li key={address}>
              <Who address={address}>
                {since
                  ? t('rxNoAnswerSince', { date: displayDate(since, locale) })
                  : t(consent === 'confirmed' && gets ? gets : text)}
              </Who>
              <span className={'state-text ' + tone}>{t(word)}</span>
              <Button
                variant="ghost"
                className="icon-only"
                icon="close"
                aria-label={t('rsRemoveRecipient', { address })}
                onClick={() => change(list.filter((a) => a !== address))}
              />
            </li>
          )
        })}
      </ul>
      <div className="rs-foot">
        <span>{t('rsRecipientCount', { count: list.length, limit: recipientLimit })}</span>
        <Turn page={page} pages={pages} go={turn} />
        {more}
      </div>
      {children || (
        <Hint>
          {t('rxOnce')} {t('rxPlain')}
        </Hint>
      )}
    </>
  )
}

// One quiet place for what applies here, also when it is why nothing went out.
export function Hint({ wrong = false, children }: { wrong?: boolean; children: ReactNode }) {
  return (
    <p className={wrong ? 'rs-hint wrong' : 'rs-hint'} role={wrong ? 'alert' : undefined}>
      <Icon name={wrong ? 'warning' : 'info'} />
      <span>{children}</span>
    </p>
  )
}

function Who({ address, children }: { address: string; children: ReactNode }) {
  return (
    <span className="rs-who">
      <strong title={address}>{address}</strong>
      <small>{children}</small>
    </span>
  )
}

// Whether a mail goes to anybody of these.
export const reaches = (list: string[], mail: MailWay) =>
  !!mail.way && list.some((address) => mail.way !== 'connect' || !refused(mail.consent(address)))
// What the button does for these addresses. Nothing without anybody who can get it.
export function sendLabel(t: ReturnType<typeof usePage>['t'], list: string[], mail: MailWay) {
  const open = list.map(mail.consent).filter((consent) => !refused(consent))
  const count = (consent: Consent) => open.filter((c) => c === consent).length
  const [yes, fresh] = [count('confirmed'), count('new')]
  if (!open.length) return undefined
  if (fresh) return yes ? t('rxSendAsk') : t('rxAsk', { count: fresh })
  return yes ? t('rlSend', { count: yes }) : t('rxHold')
}

type Outcome = { icon: SymbolName; tone: string; say: Label; at?: number | null }
const wrong = (say: Label): Outcome => ({ icon: 'warning', tone: 'red', say })
const open = (say: Label, tone = 'amber'): Outcome => ({ icon: 'clock', tone, say })
// What a reason of the server means for one address.
type Status = NonNullable<Recipient['connect']>
const failures: Record<NonNullable<Status['failure']>, Outcome> = {
  access: wrong('rxFailAccess'),
  report: wrong('rxFailDomain'),
  not_shared: wrong('rxFailShared'),
  limit_reached: wrong(mailLabels.limit_reached),
  recipients: { icon: 'refresh', tone: 'neutral', say: 'rxFailReplaced' },
  unavailable: wrong('rxFailSilent'),
  unresolved: wrong('rxFailUnresolved'),
  server_changed: wrong('rxFailServer'),
}
// None of these is a failure. It goes on by itself for up to 14 days.
const waits: Record<NonNullable<Status['waiting']>, Label> = {
  unavailable: 'rxNoOffer',
  delayed: 'rxDelayed',
  limit: 'rxDailyLimit',
  recipient_limit: 'rxTooMany',
  confirmation: 'rxWaiting',
}
function outcome(
  mail: Mail,
  { address, state, connect }: Recipient,
  known: MailWay['consent'],
): Outcome {
  if (mail.state === 'cancelled') return { icon: 'close', tone: 'neutral', say: 'rlStateCancelled' }
  if (mail.state === 'failed') return wrong(mailLabels[mail.failure ?? 'failed'])
  const consent = connect?.consent ?? known(address)
  if (mail.state === 'planned') {
    if (refused(consent)) return wrong(consents[consent][2])
    if (consent === 'asked') return open('rxNoAnswer')
    return consent === 'new' ? open('rxAskLater') : open('rxGetsLater', 'teal')
  }
  if (!connect)
    return state === 'sent'
      ? { icon: 'done', tone: 'teal', say: 'rsSent' }
      : state === 'failed'
        ? wrong('rsFailed')
        : open('rsQueued', 'teal')
  if (connect.sentAt) return { icon: 'done', tone: 'teal', say: 'rxArrived', at: connect.sentAt }
  if (refused(connect.consent)) return wrong(consents[connect.consent][2])
  if (connect.failure === 'unavailable' && connect.consent === 'asked') return wrong('rxFailUnanswered')
  if (connect.failure) return failures[connect.failure]
  if (connect.unclear) return open('rxUnclear')
  if (connect.consent === 'asked' && (!connect.waiting || connect.waiting === 'confirmation'))
    return open('rxWaiting')
  if (connect.waiting) return open(waits[connect.waiting])
  return connect.consent === 'new' ? open('rxAsking') : open('rxMoving', 'teal')
}

export function useMailOutcome() {
  const { t, locale } = usePage()
  return (mail: Mail, recipient: Recipient, known: MailWay['consent']) => {
    const { icon, tone, say, at } = outcome(mail, recipient, known)
    const { askedAt, nextAttemptAt, consent, unclear } = recipient.connect ?? {}
    const parts = [at ? t(say, { date: displayDate(at, locale) }) : t(say)]
    if (askedAt) {
      const date = displayDate(askedAt, locale)
      if (say === 'rxWaiting') parts[0] = t('rxWaitingSince', { date })
      else parts.push(t('rxAskedAt', { date }))
    }
    if (nextAttemptAt)
      parts.push(
        t(unclear || consent === 'asked' ? 'rxNextCheck' : 'rxNextAttempt', {
          date: displayDate(nextAttemptAt, locale),
        }),
      )
    return { icon, tone, text: parts.join(' ') }
  }
}

// Who got a mail at once, who was asked first and whom it did not reach, with the way on.
export function MailPeople({ mail, known }: { mail: Mail; known: MailWay['consent'] }) {
  const { t } = usePage()
  const describe = useMailOutcome()
  return (
    <ul className="rs-people" aria-label={t('rsRecipients')}>
      {mail.recipients.map((recipient) => {
        const { icon, tone, text } = describe(mail, recipient, known)
        return (
          <li key={recipient.address}>
            <span className={'state-text ' + tone}>
              <Icon name={icon} />
            </span>
            <Who address={recipient.address}>{text}</Who>
          </li>
        )
      })}
    </ul>
  )
}
// The full address of a report link. It is known only right after creating it.
export const reportUrl = ({ id, secret }: SentReport['link']) =>
  new URL('/r/' + id + '#' + secret, location.origin).href
// The mail of an answer until the list of all mails names it.
export const mailOf = ({ link, connect = [] }: SentReport): Mail => ({
  id: link.id,
  state: 'sent',
  at: Date.now(),
  note: null,
  linkId: link.id,
  failure: null,
  recipients: connect.map(({ address, ...connect }) => ({ address, state: 'pending', connect })),
})
// Leaves within moments. An open question or a disruption may take days.
const fresh = ({ at }: Mail) => Date.now() - at < 600_000
export const moving = (mail: Mail) =>
  mail.state === 'sent' &&
  fresh(mail) &&
  mail.recipients.some(
    ({ connect }) =>
      connect &&
      !connect.sentAt &&
      !connect.failure &&
      (connect.consent === 'new' || connect.consent === 'confirmed'),
  )

const Access = screenModule<Parameters<typeof AccessSetUp>[0]>(() =>
  import('./instance-providers.tsx').then((m) => m.AccessSetUp),
)
function MailServerSetUp({ close }: { close: () => void }) {
  const { t } = usePage()
  return <Access t={t} word="mail" close={close} />
}

type Missing = {
  mail: MailWay
  // A schedule goes on without it for a while.
  waits?: boolean
  // The window has nothing else to do.
  main?: boolean
}
// Nothing sends mails here yet. Whoever runs the installation goes on right in this window.
export function MailMissing({ mail, waits = false, main = false }: Missing) {
  const { t, data, href } = usePage()
  if (data.directory?.operator) return <SetUpHere mail={mail} waits={waits} main={main} />
  const address = href('/betreiber', { s: 'providers', setup: 'mail' })
  return (
    <State
      icon="mail"
      title={t('rxMissing')}
      description={[t('rxMissingOther'), waits && t('rxMissingWaits')].filter(Boolean).join(' ')}
      action={<CopyButton t={t} text={new URL(address, location.origin).href} label="esProviderCopy" />}
    />
  )
}
function SetUpHere({ mail, waits, main }: Missing) {
  const [opening, start] = useTransition()
  const { t } = usePage()
  const { view, busy, issue, act } = useConnect()
  const attempt = view?.attempt
  const offered = !!view?.available && !liveLink(view)
  // The approval opens beside this window, which goes on by itself afterwards.
  const connect = () => {
    act({ action: 'start' })
      .then((result) => {
        const url = !result?.issue && result?.view.attempt?.url
        if (url) window.open(url, '_blank', 'noopener')
      })
      .catch(() => undefined)
  }
  const text = attempt ? 'fsConnectOpen' : liveLink(view) ? 'rxMissingLinked' : 'rxMissingText'
  return (
    <State
      icon="mail"
      title={t('rxMissing')}
      description={
        issue ? (
          <span role="alert">{t(issue)}</span>
        ) : (
          [t(text), waits && t('rxMissingWaits')].filter(Boolean).join(' ')
        )
      }
      action={
        <div className="actions rs-ways">
          {offered &&
            (attempt ? (
              <a
                className={main ? 'btn primary' : 'btn'}
                href={attempt.url}
                target="_blank"
                rel="noopener"
              >
                <Icon name="external" />
                {t('fsConfirm')}
              </a>
            ) : (
              <Button
                variant={main ? 'primary' : 'plain'}
                icon={busy ? 'loading' : 'link'}
                disabled={busy}
                onClick={connect}
              >
                {t('rxConnect')}
              </Button>
            ))}
          <Button
            variant={main && !offered ? 'primary' : 'plain'}
            icon={opening ? 'loading' : 'mail'}
            disabled={opening}
            onClick={() => start(mail.openSetup)}
          >
            {t('fsMailOwn')}
          </Button>
          {mail.setup && <MailServerSetUp close={mail.closeSetup} />}
        </div>
      }
    />
  )
}
