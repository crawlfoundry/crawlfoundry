import { useState } from 'react'
import type { OperatorBoard } from '@crawlfoundry/contracts/operator-board'
import { welcomeGift, type SignupRequests, type WelcomeOverview } from '@crawlfoundry/contracts/signup'
import type { UpdateNotice } from '@crawlfoundry/contracts/update-notice'
import { Button, Loading, Meter } from '@crawlfoundry/ui'
import {
  Broken,
  Facts,
  Failure,
  Pane,
  Reason,
  Section,
  ServerLine,
  useDecision,
  type Fact,
} from './admin-board-parts.tsx'
import type { AdminProblem, AdminSection } from './admin-checks.ts'
import { notices, type Notice } from './admin-desk-data.ts'
import { advice, ageText, type Cause } from './admin-runs-data.ts'
import { CauseBody } from './admin-runs.tsx'
import type { Admin } from './admin-state.ts'
import { lastBackup } from './backup-state.ts'
import { displayDate, useSessionPage } from './context.ts'
import { mailFailures } from './mail-store.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { useOrganization } from './operator-board-api.ts'
import { operatorEntry } from './operator-places.ts'
import { euro } from './order-money.tsx'
import { ProviderLink } from './provider-link.tsx'
import { accessPage, providerLinks, type ProviderPages } from './provider-links.ts'
import { problemPage } from './provider-problem.ts'
import { providerNames } from './provider-store.ts'
import type { useSignups, useWelcome } from './registration-store.ts'

type Close = { close: () => void }

// The page where it is settled, as the one button of the pane.
function Go({ to, label }: { to: AdminSection; label: Label }) {
  const { t, go, href } = useSessionPage()
  return (
    <Button
      variant="primary"
      href={href('/betreiber', { s: to })}
      onClick={() => go('/betreiber', { s: to })}
    >
      {t(label, { name: t(operatorEntry(to).label) })}
    </Button>
  )
}

// ---------- Problems ----------
export function problemText(t: Translate, locale: Locale, problem: AdminProblem, admin: Admin) {
  const values = {
    name: problem.provider ? t(providerNames[problem.provider]) : '',
    at: displayDate(problem.at, locale),
    used: euro(problem.used ?? 0, locale),
    limit: euro(problem.limit ?? 0, locale),
    file: problem.file ?? '',
    reason: t(mailFailures[admin.mail?.test?.failure ?? 'unavailable']),
  }
  return { title: t(problem.title, values), text: t(problem.effect, values) }
}
export function ProblemPane({ problem, admin, close }: Close & { problem: AdminProblem; admin: Admin }) {
  const { t, locale } = useSessionPage()
  const { title, text } = problemText(t, locale, problem, admin)
  // A refused access is renewed at the provider, an empty account is topped up there.
  const pages: ProviderPages | null = problem.provider ? providerLinks[problem.provider] : null
  const access = pages && problem.title === 'adProviderAuth' && accessPage(pages)
  const settle = access
    ? { page: access }
    : problemPage(pages, problem.title === 'adProviderEmpty' ? 'balance' : undefined)
  const { used, limit } = problem
  return (
    <Pane
      title={title}
      close={close}
      foot={
        <>
          <Go
            to={problem.section}
            label={problem.section === 'providers' ? 'obToProviders' : 'obToSection'}
          />
          {pages && settle && <ProviderLink t={t} to={pages} {...settle} />}
        </>
      }
    >
      <p>{text}</p>
      {used !== undefined && limit !== undefined && limit > 0 && (
        <div className="ob-used" data-tone="amber">
          <Meter value={(used / limit) * 100} />
        </div>
      )}
    </Pane>
  )
}

export function CausePaneOf({
  cause,
  since,
  selling,
  close,
}: Close & { cause: Cause; since: number; selling: boolean }) {
  const { t, locale, go, href } = useSessionPage()
  return (
    <Pane
      title={t(advice(cause, selling).title)}
      sub={t('obRunsSince', {
        count: cause.runs,
        age: ageText(Date.now() - cause.oldestAt, locale),
      })}
      close={close}
      foot={
        <Button
          icon="activity"
          href={href('/betreiber', { s: 'runs' })}
          onClick={() => go('/betreiber', { s: 'runs' })}
        >
          {t('obAllRuns')}
        </Button>
      }
    >
      <CauseBody cause={cause} since={since} selling={selling} brief />
    </Pane>
  )
}

// ---------- What comes closer ----------
export function noticeText(
  t: Translate,
  locale: Locale,
  notice: Notice,
  board: OperatorBoard | undefined,
) {
  const used = board?.attention.connectUsedCents ?? 0
  const limit = board?.attention.connectLimitCents ?? 0
  const values = {
    part: limit ? Math.min(100, Math.floor((used / limit) * 100)) : 100,
    used: euro(used, locale),
    limit: euro(limit, locale),
    count: board?.attention.backlog ?? 0,
  }
  const { title, text } = notices[notice]
  return { title: t(title, values), text: t(text, values) }
}
export function NoticePane({
  notice,
  board,
  close,
}: Close & { notice: Notice; board: OperatorBoard | undefined }) {
  const { t, locale } = useSessionPage()
  const { title, text } = noticeText(t, locale, notice, board)
  const { to, act } = notices[notice]
  const attention = board?.attention
  return (
    <Pane title={title} close={close} foot={<Go to={to} label={act} />}>
      {notice === 'limit' && attention?.connectLimitCents ? (
        <LimitUse
          used={attention.connectUsedCents}
          limit={attention.connectLimitCents}
          refused={attention.connectRefused}
        />
      ) : (
        <p>{text}</p>
      )}
      {notice === 'limit' && <p>{t(attention?.connectRefused ? 'obLimitStops' : 'obLimitThen')}</p>}
      {notice === 'welcome' && attention && <GiftBudget welcome={attention.welcome} />}
    </Pane>
  )
}
// Spent of the month's limit, with the mark from which on it gets tight.
export function LimitUse({
  used,
  limit,
  refused = false,
}: {
  used: number
  limit: number
  refused?: boolean
}) {
  const { t, locale } = useSessionPage()
  const part = limit ? (used / limit) * 100 : 100
  const tone = refused || part >= 100 ? 'red' : part >= 80 ? 'amber' : undefined
  return (
    <div className="ob-used" data-tone={tone}>
      <span>
        <strong>{euro(used, locale)}</strong>{' '}
        <span className="sub">{t('adOfLimit', { limit: euro(limit, locale) })}</span>
      </span>
      <Meter value={Math.min(100, part)} />
    </div>
  )
}
function GiftBudget({ welcome }: { welcome: OperatorBoard['attention']['welcome'] }) {
  const { t, locale } = useSessionPage()
  const { budget, daily, monthly, total } = welcome
  const line = (name: Label, used: number, limit: number | null): Fact[] =>
    limit === null ? [] : [{ name: t(name), value: `${euro(used, locale)} / ${euro(limit, locale)}` }]
  return (
    <Facts
      facts={[
        ...line('obToday', budget.todayCents, daily),
        ...line('obThisMonth', budget.monthCents, monthly),
        ...line('obInTotal', budget.committedCents, total),
      ]}
    />
  )
}

// ---------- A list that did not arrive ----------
export function QueuePane({
  title,
  query,
  close,
}: Close & {
  title: string
  query: {
    error: unknown
    isError: boolean
    isFetching: boolean
    refetch: () => Promise<unknown>
  }
}) {
  const { t } = useSessionPage()
  return (
    <Pane title={title} close={close}>
      {query.isError ? (
        <Broken title="obQueueUnread" text="obQueueUnreadText" query={query} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </Pane>
  )
}

// ---------- Accounts ----------
type Request = SignupRequests['requests'][number]
export function SignupPane({
  request,
  expired,
  signups,
  close,
  done,
}: Close & {
  request: Request
  expired: boolean
  signups: ReturnType<typeof useSignups>
  done: () => void
}) {
  const { t, locale } = useSessionPage()
  const { busy, failure, decide } = useDecision(done)
  const send = (approve: boolean) => decide(() => signups.store(signups.decide(request.id, approve)))
  return (
    <Pane
      title={t(expired ? 'obSignupExpired' : 'obSignup')}
      sub={request.email}
      close={close}
      foot={
        <>
          <Button
            variant="primary"
            disabled={busy || expired || request.known}
            title={request.known ? t('obKnownText') : undefined}
            onClick={() => send(true)}
          >
            {t('rgApprove')}
          </Button>
          <Button disabled={busy || expired} onClick={() => send(false)}>
            {t('rgDecline')}
          </Button>
        </>
      }
    >
      <p>{t(expired ? 'obSignupOver' : request.known ? 'obKnownText' : 'obSignupText')}</p>
      <Facts
        facts={[
          { name: t('rgAsked'), value: displayDate(request.createdAt, locale) },
          { name: t('email'), value: request.email },
        ]}
      />
      <Failure label={failure} />
    </Pane>
  )
}

export function GiftPane({
  review,
  welcome,
  close,
  done,
}: Close & {
  review: WelcomeOverview['reviews'][number]
  welcome: ReturnType<typeof useWelcome>
  done: () => void
}) {
  const { t, locale } = useSessionPage()
  const { busy, failure, decide } = useDecision(done)
  const [reason, setReason] = useState('')
  const name = useOrganization(review.organizationId).data?.name
  const refunded = review.reason === 'refund'
  const amount = euro(refunded ? welcomeGift.secondCents : welcomeGift.firstCents, locale)
  const send = (allowed: boolean) =>
    decide(() => welcome.store(welcome.decide(review.userId, { allowed, reason: reason.trim() })))
  return (
    <Pane
      title={t('wgReviews')}
      sub={review.email}
      close={close}
      foot={
        <>
          <Button variant="primary" disabled={busy || !reason.trim()} onClick={() => send(true)}>
            {t('obGive', { amount })}
          </Button>
          <Button disabled={busy || !reason.trim()} onClick={() => send(false)}>
            {t('wgRefuse')}
          </Button>
        </>
      }
    >
      <p>{t(refunded ? 'obGiftRefund' : 'obGiftAddress')}</p>
      <Facts
        facts={[
          { name: t('obAmount'), value: <strong>{amount}</strong>, hint: t('obGiftHint') },
          { name: t('adOrganization'), value: name ?? '–' },
          { name: t('rgAsked'), value: displayDate(review.at, locale) },
        ]}
      />
      <Reason
        value={reason}
        change={setReason}
        placeholder={t('obOnlyYou')}
        picks={[t('obKnownCustomer'), t('obSecondAccount')]}
      />
      <Failure label={failure} />
    </Pane>
  )
}

// ---------- A new release ----------
type Offer = Extract<UpdateNotice, { target: string }>
export function UpdateGuide({ offer }: { offer: Offer }) {
  const { t } = useSessionPage()
  return (
    <>
      <p>{t(offer.status === 'available' ? 'obUpdateText' : 'obUpdateBlocked')}</p>
      <ServerLine
        line={
          offer.status === 'available' ? 'update --home "$INSTANCE" --archive "$NEW_ARCHIVE"' : undefined
        }
        guide="backup"
      />
    </>
  )
}

export function UpdatePane({ offer, admin, close }: Close & { offer: Offer; admin: Admin }) {
  const { t, locale } = useSessionPage()
  const saved = lastBackup(admin.backup, admin.status).at
  const { features, steps } = offer.notes[locale]
  return (
    <Pane
      title={t('obUpdate', { version: offer.target })}
      sub={t('obReleased', { at: displayDate(Date.parse(offer.notes.published), locale) })}
      close={close}
    >
      <UpdateGuide offer={offer} />
      <Facts
        facts={[
          { name: t('obInstalled'), value: offer.current },
          { name: t('obNew'), value: <strong>{offer.target}</strong> },
          { name: t('obLastBackup'), value: saved ? displayDate(saved, locale) : t('noBackup') },
        ]}
      />
      <Section title={t('obNews')}>
        <ul className="ob-steps">
          {[...steps, ...features].slice(0, 6).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Section>
    </Pane>
  )
}
