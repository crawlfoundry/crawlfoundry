import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { PaymentStatus } from '@crawlfoundry/contracts/payments'
import { Button } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { BalanceCourse } from './balance-course.tsx'
import { holdBalance } from './balance-lift.ts'
import { useInstallation } from './connect-return.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { wayBack } from './return-page.ts'
import { openDocument, sourceNames, usePayments, type TopUpPage } from './top-up-data.ts'
import './top-up-result.css'

type Tone = 'good' | 'busy' | 'bad' | 'warn' | 'quiet'
type Words = {
  tone: Tone
  title: string
  lines: string[]
  // The large amount. Left out where the order does not say what was booked.
  cents?: number | undefined
  // Another attempt is the next step.
  again?: boolean
}
type Say = { t: TopUpPage['t']; euros: (cents: number) => string }

const provided = (status: PaymentStatus | undefined, t: Say['t']) =>
  status && status.provider !== 'bank' ? sourceNames[status.provider] : t('payProvider')

// Money that went back, or may still go back, comes before the good news of the purchase.
function returnedWords(status: PaymentStatus, { t, euros }: Say): Words | undefined {
  const { creditedCents, refundedGrossCents, refundedNetCents, reversedBonusCents, pendingCents } =
    status
  const lines = reversedBonusCents
    ? [t('payResultBonusGone', { amount: euros(reversedBonusCents) })]
    : []
  if (status.dispute === 'open')
    return {
      tone: 'warn',
      title: t('payStateDispute'),
      lines: [t('payResultDisputed')],
      cents: creditedCents,
    }
  if (status.dispute === 'lost')
    return {
      tone: 'bad',
      title: t('payResultLost'),
      lines: [t('payResultLostText'), ...lines],
      cents: creditedCents,
    }
  if (pendingCents)
    return {
      tone: 'warn',
      title: t('payResultAsked'),
      lines: [t('payResultAskedText')],
      cents: pendingCents,
    }
  if (!refundedNetCents && !refundedGrossCents) return undefined
  return {
    tone: 'quiet',
    title: t(refundedNetCents < creditedCents ? 'payResultPart' : 'payResultRefunded'),
    lines: [t('payResultRefundedText', { amount: euros(refundedGrossCents) }), ...lines],
    cents: refundedNetCents,
  }
}

function paidWords(status: PaymentStatus, offer: boolean, { t, euros }: Say): Words {
  const { creditedCents, paidCents, bonusCents } = status
  if (!status.usable)
    return {
      tone: 'good',
      title: t('payTestDone', { amount: euros(status.netCents) }),
      lines: [t('payTestDoneText')],
    }
  const back = returnedWords(status, { t, euros })
  if (back) return back
  function next() {
    if (!bonusCents) return t(offer && creditedCents < 1000 ? 'payResultOffer' : 'payResultReady')
    const text: Label = status.bonusIncluded ? 'payResultBonus' : 'payResultBonusLater'
    return t(text, { amount: euros(bonusCents) })
  }
  return {
    tone: 'good',
    title: t('payResultDone'),
    lines: [...(paidCents === null ? [] : [t('payResultPaid', { amount: euros(paidCents) })]), next()],
    cents: creditedCents,
  }
}

function resultWords(
  status: PaymentStatus | undefined,
  { left, long, offer }: { left: boolean; long: boolean; offer: boolean },
  say: Say,
): Words {
  const { t } = say
  const provider = provided(status, t)
  const cents = status?.netCents
  // Only the server may say that no money has moved.
  const free = status?.notCharged
  const open = (title: Label, text: Label, tone: Tone = 'quiet'): Words => ({
    tone,
    title: t(title),
    lines: [t(text, { provider }), t(free ? 'payLeftText' : 'payResultUnclear', { provider })],
    cents,
    again: true,
  })
  const state = status?.state ?? 'checking'
  if (status?.state === 'paid') return paidWords(status, offer, say)
  switch (state) {
    case 'review':
      return { tone: 'warn', title: t('payReview'), lines: [t('payReviewText')] }
    case 'failed':
      return open('payResultFailed', 'payResultFailedText', 'bad')
    case 'cancelled':
      return open('payLeft', 'payResultCancelledText')
    case 'expired':
      return open('payResultExpired', 'payResultExpiredText')
    case 'paid':
    case 'checking':
  }
  if (left)
    return {
      tone: 'quiet',
      title: t('payResultLeft'),
      lines: [t(free ? 'payLeftText' : 'payResultLeftText')],
      cents,
      again: true,
    }
  return long
    ? { tone: 'busy', title: t('payLong'), lines: [t('payLongText', { provider })], cents }
    : { tone: 'busy', title: t('payChecking'), lines: [t('payCheckingText', { provider })], cents }
}

// Before and after as the server booked them. The parts are drawn only if they add up to what
// it says. Starting credit becomes fully available with a purchase, then the whole balance adds up.
function courseOf(status: PaymentStatus) {
  const { before, after, creditedCents } = status
  if (!before || !after) return undefined
  const bonus = status.bonusIncluded ? status.bonusCents : 0
  const added = creditedCents + bonus
  const adds = (key: keyof typeof before) => before[key] + added === after[key]
  const kind: 'available' | 'balance' | 'owed' = adds('availableCents')
    ? 'available'
    : adds('balanceCents')
      ? 'balance'
      : 'owed'
  const key = kind === 'balance' ? 'balanceCents' : 'availableCents'
  return {
    ...{ kind, bonus, credited: creditedCents, from: before[key], to: after[key] },
    today: kind === 'balance' && after.availableCents < after.balanceCents ? after.availableCents : null,
  }
}

const part = (ms: number, from: number, to: number) =>
  1 - (1 - Math.min(1, Math.max(0, (ms - from) / (to - from)))) ** 3
const show = 2400
// Milliseconds since the celebration began. Without one the final picture stands at once.
function useShow(playing: boolean) {
  const [ms, set] = useState(0)
  useLayoutEffect(() => {
    if (!playing) return undefined
    let frame = 0
    const begin = performance.now()
    const tick = (now: number) => {
      const passed = Math.min(show, Math.max(0, now - begin))
      set(passed)
      if (passed < show) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing])
  return playing ? ms : show
}

// Rays around the seal: angle, length and color. Chosen once, so every run looks the same.
const rays = [-3, 24, 37, 144, 157, 184, 197, 224, 237, 264, 277, 304, 317, 344].map((angle, i) => ({
  angle,
  length: [54, 34, 30, 42, 60, 68][i % 6] ?? 0,
  bonus: i % 3 === 1,
}))
const marks: Record<Tone, string> = {
  good: 'M27 41.5 36.5 51 54 32',
  busy: '',
  bad: 'M31 31 49 49M49 31 31 49',
  warn: 'M40 26v18M40 54v.1',
  quiet: 'M30 40h20',
}
function Seal({ tone }: { tone: Tone }) {
  return (
    <span className="pay-seal" aria-hidden="true">
      <svg className="rays" viewBox="-120 -120 240 240">
        {rays.map(({ angle, length, bonus }) => (
          <line
            key={angle}
            className={bonus ? 'bonus' : undefined}
            x1="50"
            x2={50 + length}
            y1="0"
            y2="0"
            pathLength="1"
            transform={`rotate(${angle})`}
          />
        ))}
      </svg>
      <svg viewBox="0 0 80 80">
        <circle className="track" cx="40" cy="40" r="36" />
        <circle className="wave" cx="40" cy="40" r="36" />
        <circle className="ring" cx="40" cy="40" r="36" pathLength="1" />
        <circle className="disc" cx="40" cy="40" r="30" />
        {marks[tone] && <path className="sign" d={marks[tone]} pathLength="1" />}
      </svg>
    </span>
  )
}

// The way out of the window. Inside a purchase the draft below goes on, otherwise it leads to
// the page or the installation somebody came from.
function useLeave(page: TopUpPage, status: PaymentStatus | undefined, inside: boolean) {
  const link = inside ? null : status?.connectId
  const origin = useInstallation(page, link)
  const site = origin.data?.origin
  // Without a valid link the server names no origin, then the window only closes.
  if (link && status?.returnPath && !origin.isError && site !== null) {
    const href = site && new URL(status.returnPath, site).href
    return { label: 'cnAskBack' as const, href, open: undefined, waiting: !href }
  }
  if (!link && !inside && status?.returnPath)
    return { ...wayBack(page, status.returnPath), waiting: false }
  return undefined
}

function useStatus(page: TopUpPage, id: string | undefined) {
  const { api, query, refresh, scope } = usePayments(page)
  const [since] = useState(() => Date.now())
  const [claimed, claim] = useState(false)
  const status = useQuery({
    queryKey: ['payment', ...scope, id],
    queryFn: async ({ signal }) => {
      const visible = document.visibilityState === 'visible'
      const found = await api.check(id!, visible, signal)
      if (found.celebrate) claim(true)
      return found
    },
    enabled: !!id,
    retry: false,
    gcTime: 0,
    // A page confirmed in the background celebrates once somebody looks at it.
    refetchOnWindowFocus: 'always',
    // A refreshed session asks again. The window keeps what it shows meanwhile.
    placeholderData: keepPreviousData,
    refetchInterval: ({ state: { data, error } }) => {
      if (error instanceof RequestError && error.code === 'not_found') return false
      if (data?.state === 'paid' || data?.state === 'review') return false
      // A late payment still counts after the provider has closed its page.
      const waiting = !data || data.state === 'checking'
      return waiting && Date.now() - since < 60000 ? 3000 : 15000
    },
  })
  const state = status.data?.state
  const { fail } = page.feed
  const renew = useRef(refresh)
  useEffect(() => {
    renew.current = refresh
  })
  useEffect(() => {
    if (state === 'paid') renew.current().catch(fail)
  }, [state, fail])
  const credit = query.data?.credit
  return {
    api,
    status,
    // Claimed once by the server, kept for as long as this window is open.
    claimed,
    long: status.dataUpdatedAt - since > 45000,
    offer: !!credit?.qualifyUntil && credit.qualifyUntil > (query.data?.asOf ?? 0),
  }
}

function refusal(error: unknown, t: Say['t']): Words {
  return error instanceof RequestError && error.code === 'not_found'
    ? { tone: 'quiet', title: t('payResultForeign'), lines: [t('payResultForeignText')] }
    : { tone: 'warn', title: t('payUnread'), lines: [t('payUnreadText')] }
}

// The address only names the purchase. Whether it is paid comes from the server, which asks the
// provider. Every figure is the server's, the browser only draws them.
export function TopUpResult({
  id,
  left,
  inside,
  again,
  close,
  ...page
}: TopUpPage & {
  id: PaymentStatus['id'] | undefined
  left: boolean
  inside: boolean
  again: (() => void) | undefined
  close: () => void
}) {
  const { t, locale } = page
  const euros = (cents: number) => euro(cents, locale)
  const { api, status, claimed, long, offer } = useStatus(page, id)
  // Another choice explains the open bonus and needs more room. The window has it from the start
  // and keeps it, even when this payment earns the bonus.
  const [roomy, setRoomy] = useState(offer)
  if (offer && !roomy) setRoomy(true)
  const [warning, setWarning] = useState<Label>()
  const [still] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const { data } = status
  const words =
    status.isError && !data
      ? refusal(status.error, t)
      : resultWords(data, { left, long, offer }, { t, euros })
  const { tone, cents } = words
  const done = tone === 'good' && !!data?.usable
  const ms = useShow(done && claimed && !still)
  const from = done && claimed ? data.before?.availableCents : undefined
  const { organizationId } = page.view.organization
  useEffect(
    () => (from === undefined ? undefined : holdBalance(organizationId, from)),
    [organizationId, from],
  )
  const course = done ? courseOf(data) : undefined
  const leave = useLeave(page, data, inside)
  const first = !(words.again && again) && tone !== 'busy'
  const own = data?.seller === 'operator'
  const team = { org: organizationId }
  const invoice = own ? (
    <Button
      icon="download"
      href={page.href('/org/rechnungen', team)}
      onClick={() => page.go('/org/rechnungen', team, true)}
    >
      {t('payInvoice')}
    </Button>
  ) : (
    <Button
      icon="download"
      onClick={() => {
        setWarning(undefined)
        openDocument(api, id!).then(setWarning).catch(page.feed.fail)
      }}
    >
      {t('payInvoice')}
    </Button>
  )
  return (
    <div className="pay-result" data-tone={tone} data-plays={ms < show} data-roomy={roomy}>
      <div className="pay-stage" role="status">
        <Seal tone={tone} />
        {/* The amount has its room before the first answer. */}
        {cents === undefined && !data && tone === 'busy' && (
          <span className="pay-large" aria-hidden="true">
            &nbsp;
          </span>
        )}
        {cents !== undefined && (
          <strong className="pay-large">
            <span className="sr">{euros(cents)}</span>
            <span aria-hidden="true">{euros(Math.round(cents * part(ms, 350, 1250)))}</span>
          </strong>
        )}
        <strong className="pay-what">{words.title}</strong>
        <div className="sub">
          {words.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      </div>
      {course && (
        <BalanceCourse
          {...course}
          filled={[part(ms, 1000, 1700), part(ms, 1650, 2250)]}
          notes={[
            course.kind === 'owed' && t('payResultOwed'),
            course.today !== null && t('payResultToday', { amount: euros(course.today) }),
          ]}
          t={t}
          locale={locale}
        />
      )}
      <div className="pay-next">
        {words.again && again && (
          <Button variant="primary" onClick={again}>
            {t('payAgain')}
          </Button>
        )}
        {leave ? (
          <Button
            variant={first ? 'primary' : 'plain'}
            href={leave.href}
            disabled={leave.waiting}
            onClick={leave.open}
          >
            {t(leave.label)}
          </Button>
        ) : (
          <Button variant={first ? 'primary' : 'plain'} onClick={close}>
            {t(first ? 'payFinish' : 'close')}
          </Button>
        )}
        {done && (again || !inside || !own) && (
          <div className="pay-pair">
            {again && (
              <Button icon="plus" onClick={again}>
                {t('payMore')}
              </Button>
            )}
            {/* Our own invoices have a page of their own, which would end an open purchase. */}
            {!(inside && own) && invoice}
          </div>
        )}
        {warning && (
          <p className="sub" role="alert">
            {t(warning)}
          </p>
        )}
        {tone === 'busy' && !long && <p className="sub">{t('payResultWait')}</p>}
      </div>
    </div>
  )
}
