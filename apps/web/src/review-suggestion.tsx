import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import { longestAnswer, type AnswerOffer, type WrittenAnswer } from '@crawlfoundry/contracts/evaluations'
import { errorLabel, RequestError } from './api.ts'
import { connectTextPrice, textConsent } from './agents-labels.ts'
import { usePage } from './context.ts'
import { useEvaluations } from './evaluations-api.ts'
import { ProblemReference } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { TopUpButton } from './top-up.tsx'

// The answer a person writes, with the texts it replaced, the newest last.
export type Draft = { text: string; before: readonly string[] }
const kept = 20
// A suggestion takes the place of the text. What stood there comes back with one click.
export const replaced = ({ text, before }: Draft, next: string): Draft =>
  text === next
    ? { text, before }
    : { text: next, before: text.trim() ? [...before, text].slice(-kept) : before }
export const undone = ({ text, before }: Draft): Draft => ({
  text: before.at(-1) ?? text,
  before: before.slice(0, -1),
})

type Failed = Extract<WrittenAnswer, { free: boolean }>
type State = 'taken' | 'waiting' | Failed

// Below the field: the way back, the number of characters, and a suggestion with its price. Every
// state has the same place, so nothing moves while a text is written or when it fails.
export function Suggestion({
  review,
  draft,
  change,
}: {
  review: string
  draft: Draft
  // Also runs after the window was closed, so a text that arrives later is not lost.
  change: (next: (draft: Draft) => Draft) => void
}) {
  const { t, locale } = usePage()
  const api = useEvaluations()
  const query = useSiteQuery(
    ['review-answer', { part: review }],
    (signal) => api.answer(review, signal),
    true,
    (data) => data.open,
  )
  const command = useCommand('review-answer')
  const [state, setState] = useState<State>()
  // The same one for a repeated click after a lost answer, so nothing is bought twice.
  const request = useRef<string>(crypto.randomUUID())
  const { data, refetch } = query
  const offer = data?.offer
  // The last suggestion at the time of the click, to tell a new one from it.
  const earlier = useRef<string | null>(null)
  const take = (text: string) => {
    change((now) => replaced(now, text))
    setState('taken')
  }
  // Another tab or server writes it. It is taken as soon as it is there.
  const arrived = state === 'waiting' && data?.open === false
  const finish = useRef(() => {})
  finish.current = () => {
    if (data?.text && data.text !== earlier.current) take(data.text)
    else setState({ status: 'failed', free: false })
  }
  useEffect(() => {
    if (arrived) finish.current()
  }, [arrived])
  const send = async (maximumCents: number) => {
    try {
      const result = await api.writeAnswer(review, {
        request: request.current,
        maximumCents,
        ...(offer?.connect && textConsent(offer.connect)),
      })
      if (result.status === 'ready') change((now) => replaced(now, result.text))
      if (result.status !== 'open') request.current = crypto.randomUUID()
      return result
    } finally {
      // The price, the balance or a limit may be another one now.
      await refetch()
    }
  }
  const write = () => {
    if (!offer) return
    setState(undefined)
    earlier.current = data.text
    command.run(
      () => send(offer.maximumCents),
      (result) =>
        setState(result.status === 'ready' ? 'taken' : result.status === 'open' ? 'waiting' : result),
    )
  }
  const busy = command.pending || state === 'waiting' || data?.open === true
  const again = !!data?.text || state === 'taken'
  const last = data?.text && data.text !== draft.text ? data.text : undefined
  return (
    <>
      <div className="lp-under">
        {draft.before.length ? (
          <Button variant="link" onClick={() => change(undone)}>
            {t('evUndo')}
          </Button>
        ) : (
          last && (
            <Button variant="link" onClick={() => take(last)}>
              {t('lpSuggestLast')}
            </Button>
          )
        )}
        <span className="sub">
          {t('lpSigns', {
            count: draft.text.length.toLocaleString(locale),
            most: longestAnswer.toLocaleString(locale),
          })}
        </span>
      </div>
      <div className="lp-suggest" aria-busy={busy || !data}>
        <Button
          icon={busy ? 'loading' : again ? 'refresh' : 'bot'}
          disabled={busy || !offer || offer.short}
          aria-describedby="lp-suggest-price"
          onClick={write}
        >
          {t(offer?.connect ? 'abBuy' : again ? 'lpSuggestNew' : 'lpSuggest')}
        </Button>
        <Terms
          data={data}
          busy={busy}
          state={state}
          error={command.error ?? (query.isError ? query.error : undefined)}
          retry={query.isError ? () => void refetch().catch(() => undefined) : undefined}
        />
      </div>
    </>
  )
}

const reasons = {
  right: ['lpSuggestRight', 'lpSuggestRightNext'],
  setup: ['lpSuggestSetup', 'lpSuggestSetupNext'],
  limit: ['lpSuggestLimit', 'lpSuggestLimitNext'],
  account: ['lpSuggestClosed', 'lpSuggestClosedNext'],
  closed: ['lpSuggestClosed', 'lpSuggestClosedNext'],
} as const satisfies Record<NonNullable<AnswerOffer['missing']>, readonly [Label, Label]>
// The next step of the person who runs the installation.
const operate = { setup: 'lpSuggestSetupOperator', account: 'lpSuggestAccountOperator' } as const

// What it costs and who pays, and below that what happens or what is missing.
function Terms({
  data,
  busy,
  state,
  error,
  retry,
}: {
  data: AnswerOffer | undefined
  busy: boolean
  state: State | undefined
  error: unknown
  // Only the price itself is missing.
  retry: (() => void) | undefined
}) {
  const page = usePage()
  const { t, locale, site, data: session, href, go } = page
  const team = session.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const operator = !!session.directory?.operator
  const offer = data?.offer
  const missing = data?.missing
  let head = ''
  let line = ''
  let bad = false
  let action: ReactNode = null
  let reference: ReactNode = null
  if (offer)
    head = offer.connect
      ? connectTextPrice(t, locale, offer.connect)
      : t(offer.payer === 'balance' ? 'lpSuggestBalance' : 'lpSuggestAccount', {
          ...{ price: euro(offer.maximumCents, locale), name: team?.name ?? '' },
        })
  if (busy) line = t('lpSuggestBusy')
  else if (missing) {
    const [why, next] = reasons[missing]
    head = t(why)
    const own = operator && (missing === 'setup' || missing === 'account') ? operate[missing] : undefined
    line = t(own ?? next)
    action = own && (
      <Button
        href={href('/betreiber', { s: 'providers' })}
        onClick={() => go('/betreiber', { s: 'providers' })}
      >
        {t('kdSetupOpen')}
      </Button>
    )
  } else if (offer?.short) {
    line = t('lpSuggestShort')
    action = !offer.connect && team && <TopUpButton {...page} view={{ organization: team }} />
  } else if (error !== undefined) {
    const changed = error instanceof RequestError && error.code === 'conflict'
    ;[line, bad] = [t(changed ? 'lpSuggestChanged' : errorLabel(error)), true]
    action = retry && (
      <Button icon="refresh" onClick={retry}>
        {t('retry')}
      </Button>
    )
    reference = !retry && <ProblemReference error={error} />
  } else if (state === 'taken') line = t('lpSuggestTaken')
  else if (typeof state === 'object') {
    const why = t(state.status === 'little' ? 'lpSuggestLittle' : 'lpSuggestFailed')
    ;[line, bad] = [why + ' ' + (state.free ? t('lpSuggestFree') : ''), true]
  } else if (offer) line = t(offer.payer === 'balance' ? 'lpSuggestUsable' : 'lpSuggestEvery')
  return (
    <div className="lp-suggest-terms">
      <strong id="lp-suggest-price" title={head}>
        {head}
      </strong>
      <div>
        <p>
          <span role="status" className={bad ? 'bad' : 'sub'}>
            {line}
          </span>{' '}
          {reference}
        </p>
        {action}
      </div>
    </div>
  )
}
