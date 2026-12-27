import { useState, type ReactNode } from 'react'
import { Button, Dialog, Notice, SourcedValue, type SymbolName, type ValueTip } from '@crawlfoundry/ui'
import {
  isAppProvider,
  visibilityRunCents,
  type VisibilityAction,
  type VisibilityProvider,
  type VisibilityQuote,
  type VisibilityState,
} from '@crawlfoundry/contracts/visibility'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label, Locale } from './messages.ts'
import { euro } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { directPayer } from './visibility-payer.ts'
import { nameOf } from './visibility-parts.tsx'

type Batch = Extract<VisibilityAction, { action: 'run-batch' }>
// The same questions for every assistant of one order.
export type Order = Pick<Batch, 'prompts' | 'providers'>
type Issue = NonNullable<VisibilityState['issue']>
type Stop =
  | { kind: 'raised'; cents: number }
  | { kind: 'short'; quotes: VisibilityQuote[] }
  | { kind: 'issue'; issue: Issue }

const issues: Record<Issue, Label> = {
  quota: 'visRunQuota',
  balance: 'visRunBalance',
  limit: 'visRunBudgetLimit',
  unresolved: 'visRunUnresolved',
  busy: 'visRunBusy',
}
const maximumOf = (quote: VisibilityQuote) =>
  quote.totalMaximumCents + quote.approval.externalMaximumCents
const sum = (quotes: readonly VisibilityQuote[]) =>
  quotes.reduce((total, quote) => total + maximumOf(quote), 0)
const fromWallet = (quote: VisibilityQuote) => quote.totalMaximumCents > 0
// What is left for this purchase. Only a balance of this installation is known here.
const room = (quote: VisibilityQuote) => {
  const limit = quote.limitRemainingCents ?? Infinity
  return fromWallet(quote) ? Math.min(quote.availableCents, limit) : limit
}
const perAnswer = (micros: number, locale: Locale) =>
  (micros / 10_000).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' ct'

class Refused extends Error {
  readonly issue: Issue
  constructor(issue: Issue) {
    super('refused')
    this.issue = issue
  }
}

// Questions that are measured, their price and the one click that buys them. The price stands on
// the button before. The click asks for it once more and only buys while it is not higher.
export function useBuy(
  page: VisibilitySchedulePage,
  orders: readonly Order[],
  done: () => void,
  enabled = true,
) {
  const { client, site, t, locale } = usePage()
  const command = useCommand('visibility-buy')
  const [stop, halt] = useState<Stop>()
  const [agreed, agree] = useState<{ key: string; cents: number }>()
  const wanted = orders.filter((order) => order.prompts.length && order.providers.length)
  // Only how much is asked decides the price, not what.
  const key = JSON.stringify(
    wanted.map(({ prompts, providers }) => [
      prompts.length,
      providers,
      prompts
        .flatMap((row) => ('draft' in row ? [row.draft.market, row.draft.language] : []))
        .slice(0, 2),
    ]),
  )
  const quotes = (signal?: AbortSignal) =>
    Promise.all(
      wanted.map(async (order) => {
        const reply = await client.visibilityRuns(
          { action: 'quote', target: { action: 'run-batch', ...order } },
          signal,
        )
        if (reply.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        if (reply.issue && !reply.quote) throw new Refused(reply.issue)
        if (!reply.quote) throw new RequestError('conflict')
        return reply.quote
      }),
    )
  const price = useSiteQuery(
    ['visibility-price', key],
    (signal) =>
      quotes(signal).catch((failure: unknown) => {
        if (failure instanceof Refused) return failure.issue
        throw failure
      }),
    enabled && wanted.length > 0 && page.canBuy,
  )
  const found = Array.isArray(price.data) ? price.data : undefined
  const cents = agreed?.key === key ? agreed.cents : found && sum(found)

  function buy(limit = cents) {
    if (limit === undefined) return
    halt(undefined)
    // Kept for a repeated send after a lost answer, so nothing is ever bought twice.
    let fresh: VisibilityQuote[] | undefined
    let next = 0
    command.run(
      async (): Promise<Stop | undefined> => {
        try {
          fresh ??= await quotes()
        } catch (failure) {
          if (failure instanceof Refused) return { kind: 'issue', issue: failure.issue }
          throw failure
        }
        if (!next && sum(fresh) > limit) return { kind: 'raised', cents: sum(fresh) }
        if (!next && fresh.some((quote) => !quote.affordable)) return { kind: 'short', quotes: fresh }
        while (next < fresh.length) {
          const quote = fresh[next]!
          const reply = await client.visibilityRuns({
            action: 'run-batch',
            ...wanted[next]!,
            approval: quote.approval,
            profiles: quote.lines.map((line) => line.profile),
            maximumCents: quote.totalMaximumCents,
            priceVersion: quote.priceVersion,
            confirmed: true,
            request: quote.approval.request,
          })
          if (reply.priceChanged && reply.quote)
            return { kind: 'raised', cents: maximumOf(reply.quote) + sum(fresh.slice(next + 1)) }
          if (reply.issue) return { kind: 'issue', issue: reply.issue }
          next++
        }
        return undefined
      },
      (outcome) => {
        agree(outcome?.kind === 'raised' ? { key, cents: outcome.cents } : undefined)
        if (outcome) halt(outcome)
        else done()
      },
    )
  }
  const tip: ValueTip | undefined = found && {
    title: t('kvPriceTitle', {
      count: found.reduce((total, quote) => total + quote.quantity * quote.lines.length, 0),
      amount: euro(
        wanted.reduce(
          (total, { prompts, providers }) =>
            total +
            visibilityRunCents(
              page.offers.filter((offer) => providers.includes(offer.provider)),
              prompts.length,
            ).estimated,
          0,
        ),
        locale,
      ),
    }),
    rows: found.flatMap((quote) =>
      quote.lines.map((line, at) => ({
        name: nameOf(line.provider) + (line.webSearch ? '' : ' · ' + t('visWebSearchOff')),
        value:
          quote.answerMicros?.[at] === undefined
            ? String(quote.quantity)
            : quote.answerMicros[at]
              ? t('kvPriceLine', {
                  count: quote.quantity,
                  price: perAnswer(quote.answerMicros[at], locale),
                })
              : t('vsFree'),
      })),
    ),
    note: [
      paidBy(page, found, t, locale),
      ...found
        .slice(0, 1)
        .flatMap(({ limitRemainingCents: left }) =>
          left === null ? [] : [t('kvLimitLeft', { amount: euro(left, locale) })],
        ),
      t(
        wanted.some(({ providers }) => providers.some(isAppProvider)) ? 'vsAppsPaid' : 'kvOnlyDelivered',
      ),
      t('kvPriceChecked'),
    ].join(' '),
  }
  const close = () => {
    command.clear()
    halt(undefined)
  }
  return {
    cents,
    tip,
    buy: () => buy(),
    pending: command.pending,
    ready: cents !== undefined && !command.pending && !command.error,
    // Nothing can be bought right now, for a reason that stands here.
    refusal: typeof price.data === 'string' ? t(issues[price.data]) : undefined,
    price,
    wanted: wanted.length > 0,
    trouble:
      stop || command.error ? (
        <Trouble
          stop={stop}
          problem={command.problemIn(close)}
          busy={command.pending}
          again={() => buy()}
          close={close}
        />
      ) : null,
    // For a window that already is one.
    inline: command.error
      ? command.problemIn(close)
      : stop && <Reason stop={stop} busy={command.pending} again={undefined} />,
  }
}
export type Buying = ReturnType<typeof useBuy>

function paidBy(
  page: VisibilitySchedulePage,
  quotes: readonly VisibilityQuote[],
  t: ReturnType<typeof usePage>['t'],
  locale: Locale,
) {
  if (page.payer === 'operator')
    return (
      t(
        directPayer(
          quotes.flatMap((quote) => quote.lines),
          'vsOperator',
        ),
      ) + '.'
    )
  const [quote] = quotes
  return page.availableCents === null || !quote
    ? t('kvFromBalance')
    : t('kvFromWallet', { amount: euro(quote.availableCents, locale) })
}

function Reason({ stop, busy, again }: { stop: Stop; busy: boolean; again: (() => void) | undefined }) {
  const { t, locale } = usePage()
  if (stop.kind === 'raised')
    return (
      <Notice
        tone="amber"
        icon="warning"
        title={t('kvRaised', { amount: euro(stop.cents, locale) })}
        description={t('kvRaisedNote')}
        action={
          again && (
            <Button variant="primary" icon={busy ? 'loading' : 'check'} disabled={busy} onClick={again}>
              {t('kvMeasureFor', { amount: euro(stop.cents, locale) })}
            </Button>
          )
        }
      />
    )
  if (stop.kind === 'issue')
    return stop.issue === 'balance' ? (
      <NoBalance />
    ) : (
      <Notice tone="amber" icon="warning" title={t(issues[stop.issue])} />
    )
  const needed = sum(stop.quotes)
  const available = Math.min(...stop.quotes.map(room))
  const wallet = stop.quotes.some((quote) => fromWallet(quote) && quote.availableCents < needed)
  return (
    <OwnLimit needed={needed} available={available}>
      {wallet ? <NoBalance /> : <Notice tone="amber" icon="warning" title={t('visRunBudgetLimit')} />}
    </OwnLimit>
  )
}

function NoBalance() {
  const { t, data, site, go } = usePage()
  const { organizationId } = site
  const pays = data.directory?.organizations.some(
    (one) => one.organizationId === organizationId && one.billing,
  )
  return (
    <Notice
      tone="amber"
      icon="wallet"
      title={t('visRunBalance')}
      description={pays ? undefined : t('kvTopUpOthers')}
      action={
        pays && (
          <Button icon="wallet" onClick={() => go('/org/guthaben', { org: organizationId })}>
            {t('payTopUp')}
          </Button>
        )
      }
    />
  )
}

// Only opens when the click could not buy. Nothing was ordered then.
function Trouble({
  stop,
  problem,
  busy,
  again,
  close,
}: {
  stop: Stop | undefined
  problem: ReactNode
  busy: boolean
  again: () => void
  close: () => void
}) {
  const { t } = usePage()
  return (
    <Dialog
      title={t('kvNotStarted')}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
    >
      {stop ? <Reason stop={stop} busy={busy} again={again} /> : problem}
    </Dialog>
  )
}

// The most this click can cost, as part of its button.
export function PriceLabel({ buying: { cents, refusal, wanted } }: { buying: Buying }) {
  const { t, locale } = usePage()
  if (!wanted || refusal) return null
  return (
    <span className="kv-price">
      {cents === undefined
        ? t('kvPriceWait')
        : cents
          ? t('ppAtMostPrice', { price: euro(cents, locale) })
          : t('vsFree')}
    </span>
  )
}

export function BuyButton({
  buying,
  label,
  icon = 'refresh',
  variant = 'primary',
  submit = false,
  disabled = false,
}: {
  buying: Buying
  label: string
  icon?: SymbolName
  variant?: 'primary' | 'plain'
  // Part of a form that buys when it is sent.
  submit?: boolean
  disabled?: boolean
}) {
  const { t } = usePage()
  const { tip, pending, ready, price, refusal } = buying
  if (price.isError)
    return (
      <Button
        icon="refresh"
        onClick={() => {
          price.refetch().catch(() => undefined)
        }}
      >
        {t('kvPriceAgain')}
      </Button>
    )
  const button = (
    <Button
      type={submit ? 'submit' : 'button'}
      variant={variant}
      icon={pending ? 'loading' : icon}
      className="kv-buy"
      disabled={disabled || !ready}
      title={refusal}
      onClick={submit ? undefined : buying.buy}
    >
      {label}
      <PriceLabel buying={buying} />
    </Button>
  )
  return tip ? (
    <SourcedValue tile="button" tip={tip}>
      {button}
    </SourcedValue>
  ) : (
    button
  )
}

// The missing answers of the newest run: assistants that miss the same questions share one order.
export function missingOrders(
  page: VisibilitySchedulePage,
  only?: { prompt?: string; provider?: VisibilityProvider },
): Order[] {
  const orders = new Map<string, Order>()
  for (const { provider } of page.offers) {
    if (page.locked.some((app) => app === provider)) continue
    if (only?.provider && only.provider !== provider) continue
    const prompts = page.missing
      .filter((row) => row.provider === provider && (!only?.prompt || row.prompt === only.prompt))
      .map(({ prompt, version }) => ({ prompt, version }))
    if (!prompts.length) continue
    const key = prompts
      .map((row) => row.prompt)
      .sort()
      .join()
    const same = orders.get(key)
    if (same) same.providers.push(provider)
    else orders.set(key, { prompts, providers: [provider] })
  }
  return [...orders.values()]
}

// Every watched question, or some of them, to the assistants of this website.
export const measureOrder = (
  page: VisibilitySchedulePage,
  providers: readonly VisibilityProvider[],
  prompts: readonly { prompt: string; version: number }[] = page.questions,
): Order => ({
  prompts: prompts.map(({ prompt, version }) => ({ prompt, version })) as Order['prompts'],
  providers: providers.filter(
    (provider) =>
      page.offers.some((offer) => offer.provider === provider) &&
      !page.locked.some((app) => app === provider),
  ),
})

// The answers that are still missing from the newest run, with their own price.
export function useRetry(
  { page }: { page: VisibilitySchedulePage },
  only?: Parameters<typeof missingOrders>[1],
) {
  const { t } = usePage()
  const orders = page.canBuy ? missingOrders(page, only) : []
  const buying = useBuy(page, orders, () => undefined)
  const count = orders.reduce((sum, row) => sum + row.prompts.length * row.providers.length, 0)
  return {
    count,
    button: count ? <BuyButton buying={buying} label={t('kvRetry')} variant="plain" /> : null,
    trouble: buying.trouble,
  }
}
