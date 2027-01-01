import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import { longestAnswer, type AnswerOffer, type WrittenAnswer } from '@crawlfoundry/contracts/evaluations'
import { errorLabel, RequestError } from './api.ts'
import { personalPrice } from './ai-payer-api.ts'
import { useAiText, type AiText } from './ai-text.tsx'
import { connectTextPrice, textConsent } from './agents-labels.ts'
import { useAi } from './ai-display.ts'
import type { Payer } from './ai-connect-state.ts'
import { usePage, type Page } from './context.ts'
import { useEvaluations } from './evaluations-api.ts'
import { ProblemReference } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { euro, GooglePrice } from './order-money.tsx'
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
  const on = useAi()
  const api = useEvaluations()
  const [writing, setWriting] = useState(false)
  const reread = useRef<() => unknown>(() => {})
  const ai = useAiText({ busy: writing, changed: () => reread.current() })
  const { payWith } = ai
  const query = useSiteQuery(
    ['review-answer', { part: review, payWith: payWith ?? null }],
    (signal) => api.answer(review, signal, payWith),
    on,
    (data) => data.open,
  )
  const command = useCommand('review-answer')
  const [state, setState] = useState<State>()
  // The same one for a repeated click after a lost answer, so nothing is bought twice.
  const request = useRef<string>(crypto.randomUUID())
  const { data, refetch } = query
  useEffect(() => {
    reread.current = refetch
  })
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
        way: offer?.way,
        planStamp: offer?.planStamp,
        ...(payWith && { payWith }),
        ...(offer?.connect && textConsent(offer.connect)),
      })
      if (result.status === 'ready') change((now) => replaced(now, result.text))
      if (result.status !== 'open') request.current = crypto.randomUUID()
      return result
    } finally {
      // The price, the balance or a limit may be another one now.
      await Promise.all([refetch(), ai.ended()])
    }
  }
  const write = () => {
    if (!offer) return
    setState(undefined)
    ai.begin()
    earlier.current = data.text
    command.run(
      () => send(offer.maximumCents),
      (result) =>
        setState(result.status === 'ready' ? 'taken' : result.status === 'open' ? 'waiting' : result),
    )
  }
  const busy = command.pending || state === 'waiting' || data?.open === true
  useEffect(() => setWriting(busy), [busy])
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
      {on && (
        <div className="lp-suggest" aria-busy={busy || !data}>
          <Button
            review={offer ? [offer.maximumCents, offer.google?.maximum].join(':') : undefined}
            icon={busy ? 'loading' : again ? 'refresh' : 'bot'}
            disabled={busy || !offer || offer.short || ai.stuck}
            aria-describedby="lp-suggest-price"
            onClick={write}
          >
            {t(offer?.connect ? 'abBuy' : again ? 'lpSuggestNew' : 'lpSuggest')}
          </Button>
          {ai.stuck && ai.payer && !busy ? (
            <Stuck ai={ai} payer={ai.payer} failed={typeof state === 'object'} />
          ) : (
            <Terms
              ai={ai}
              data={data}
              busy={busy}
              state={state}
              error={command.error ?? (query.isError ? query.error : undefined)}
              renew={() => refetch()}
              retry={query.isError ? () => void refetch().catch(() => undefined) : undefined}
            />
          )}
        </div>
      )}
      {ai.window}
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

function priceText(page: Page, offer: NonNullable<AnswerOffer['offer']>, name = '') {
  const { t, locale } = page
  if (offer.planStamp) return personalPrice(page, offer)
  if (offer.connect) return connectTextPrice(t, locale, offer.connect)
  const price = euro(offer.maximumCents, locale)
  return t(offer.payer === 'balance' ? 'lpSuggestBalance' : 'lpSuggestAccount', { price, name })
}

type GoogleBill = NonNullable<AnswerOffer['offer']>['google']
// The same two lines in every state.
function Lines({
  head,
  line,
  bad = false,
  action,
  reference,
  google,
}: {
  head: string
  line: string
  bad?: boolean
  action: ReactNode
  reference?: ReactNode
  google?: GoogleBill
}) {
  return (
    <div className="lp-suggest-terms">
      <strong id="lp-suggest-price" title={google ? undefined : head}>
        <GooglePrice invoice={google}>{head}</GooglePrice>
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

// The own AI is chosen and cannot write now. The person gets it going or asks for the balance.
function Stuck({ ai, payer, failed }: { ai: AiText; payer: Payer; failed: boolean }) {
  const { t } = usePage()
  return (
    <Lines
      head={t(payer.who)}
      line={(failed && ai.failed) || t(payer.state)}
      action={
        <span className="lp-suggest-ways">
          {ai.other}
          {ai.connect}
        </span>
      }
    />
  )
}

const ownStep = (missing: string) =>
  missing === 'setup' || missing === 'account' ? operate[missing] : undefined
// Without a model of the installation the own AI still writes.
const ownWrites = (missing: string) => missing !== 'right' && missing !== 'limit'

function Providers() {
  const { t, href, go } = usePage()
  const at = ['/betreiber', { s: 'providers' }] as const
  return (
    <Button href={href(...at)} onClick={() => go(...at)}>
      {t('kdSetupOpen')}
    </Button>
  )
}

function outcomeText(t: Page['t'], state: Exclude<State, string>) {
  if (state.status === 'model_price') return t('aiModelPrice')
  const why = t(state.status === 'little' ? 'lpSuggestLittle' : 'lpSuggestFailed')
  return why + ' ' + (state.free ? t('lpSuggestFree') : '')
}

// What it costs and who pays, and below that what happens or what is missing.
function Terms({
  ai,
  data,
  busy,
  state,
  error,
  renew,
  retry,
}: {
  ai: AiText
  data: AnswerOffer | undefined
  busy: boolean
  state: State | undefined
  error: unknown
  renew: () => unknown
  // Only the price itself is missing.
  retry: (() => void) | undefined
}) {
  const page = usePage()
  const { t, site, data: session } = page
  const team = session.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const operator = !!session.directory?.operator
  const offer = data?.offer
  const missing = data?.missing
  let head = ''
  let line = ''
  let bad = false
  let action: ReactNode = null
  let reference: ReactNode = null
  if (offer) head = priceText(page, offer, team?.name)
  if (busy) {
    line = ai.line ?? t('lpSuggestBusy')
    action = ai.stop
  } else if (missing) {
    const [why, next] = reasons[missing]
    head = t(why)
    const own = operator ? ownStep(missing) : undefined
    line = t(own ?? next)
    action = own && <Providers />
    if (ownWrites(missing)) action = ai.connect || action
  } else if (offer?.short) {
    line = t('lpSuggestShort')
    action = !offer.connect && team && (
      <TopUpButton {...page} view={{ organization: team }} renew={renew} />
    )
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
    line = (state.status === 'failed' && ai.failed) || outcomeText(t, state)
    bad = true
  } else if (offer && !offer.planStamp)
    line = t(offer.payer === 'balance' ? 'lpSuggestUsable' : 'lpSuggestEvery')
  else if (offer && ai.payer) line = t(ai.payer.state)
  if (!busy) action ||= ai.other || ai.connect
  return (
    <Lines {...{ head, line, bad, action, reference }} google={missing ? undefined : offer?.google} />
  )
}
