import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  Assistant,
  ComparisonInput,
  ComparisonOutput,
  ComparisonPreview,
  ComparisonView,
} from '@crawlfoundry/contracts/content-comparison'
import type { ProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { Button, GhostLine, SourcedValue, Table, type SymbolName, type ValueTip } from '@crawlfoundry/ui'
import { personalPrice } from './ai-payer-api.ts'
import { errorLabel, RequestError } from './api.ts'
import { useComparisonPrice } from './content-comparison-api.ts'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import type { Label, Locale, Translate } from './messages.ts'
import { euro } from './order-money-data.ts'
import { itemText, payerText } from './program-budget.tsx'
import { Said } from './source-parts.tsx'
import { under } from './supplier-money.ts'
import { OwnLimit } from './team-spending-request.tsx'
import { TopUpButton } from './top-up.tsx'

export type Consent = ComparisonInput['start']
type Price = ComparisonOutput['preview']

const assistants: Record<Exclude<Assistant, 'google_ai_overview'>, string> = {
  openai: 'ChatGPT',
  gemini: 'Gemini',
  perplexity: 'Perplexity',
  anthropic: 'Claude',
  openrouter: 'OpenRouter',
  local: 'Ollama',
}
export const nameOf = (t: Translate, provider: Assistant) =>
  provider === 'google_ai_overview' ? t('cvGoogleAi') : assistants[provider]

export const severalPayers = (error: unknown) =>
  error instanceof RequestError && error.fields.some(({ issue }) => issue === 'several_payers')

const refusal = (error: unknown, kind: ProviderKind): Label =>
  !(error instanceof RequestError)
    ? errorLabel(error)
    : error.code === 'forbidden'
      ? 'cvNoBuy'
      : error.code === 'not_configured'
        ? kind === 'dataforseo'
          ? 'cvNoSupply'
          : 'cvNoAi'
        : errorLabel(error)

// The price stands beside the click with everything it consists of. The click buys for exactly this
// price or not at all. Another price is shown and waits for another click. One price leads to one
// request, so a second click or a lost answer never buys twice.
export function useComparisonOrder({
  input,
  place,
  done,
}: {
  input: ComparisonPreview | undefined
  place: (consent: Consent) => Promise<ComparisonView>
  done: (view: ComparisonView) => void
}) {
  const query = useComparisonPrice(input)
  const command = useCommand('content-comparison-buy')
  const [renewed, renew] = useState(false)
  const key = JSON.stringify(input ?? null)
  const [attempt, hold] = useState<{ key: string; offer: Price; consent: Consent }>()
  // An answer that got lost may belong to a purchase. Until that is known its price stays on screen
  // and every click repeats exactly this request, whatever a new price would say.
  const uncertain = command.retryable && attempt?.key === key ? attempt : undefined
  // A running order is refused a new price. Meanwhile the price that was clicked stays as well.
  const held = command.pending && attempt?.key === key ? attempt : uncertain
  const offer = held?.offer ?? query.data
  const refetch = useRef(query.refetch)
  refetch.current = query.refetch
  const again = () => {
    refetch.current().catch(() => undefined)
  }
  const until = query.data?.expiresAt
  const expired = useExpired(until ? Date.parse(until) : Infinity)
  useEffect(() => {
    if (expired) again()
  }, [expired])
  useEffect(() => renew(false), [key])
  const previewId = offer?.state === 'ready' ? offer.previewId : null
  const ready = !!previewId && !command.pending && (!!uncertain || (!query.isFetching && !expired))
  function buy() {
    if (!offer || !previewId || !ready) return
    renew(false)
    const same = attempt?.key === key && attempt.consent.previewId === previewId
    const consent = same
      ? attempt.consent
      : { previewId, request: crypto.randomUUID(), maximumCents: offer.maximumCents }
    hold({ key, offer, consent })
    command.run(
      () =>
        place(consent).catch((error: unknown) => {
          if (error instanceof RequestError && error.code === 'conflict') {
            renew(true)
            again()
          }
          throw error
        }),
      done,
    )
  }
  return {
    offer,
    error: !held && query.isError ? query.error : undefined,
    asked: !!input,
    fetching: !held && query.isFetching,
    pending: command.pending,
    ready,
    buy,
    again,
    // The new price is on screen and somebody has to look at it.
    renewed,
    problem: renewed ? null : command.problem,
  }
}
export type ComparisonOrder = ReturnType<typeof useComparisonOrder>

const priceText = (t: Translate, cents: number, text: string) =>
  cents ? t('ppAtMostPrice', { price: text }) : t('cvFree')

// The only button that spends money here.
export function ComparisonBuy({
  order,
  label,
  icon = 'search',
  primary = false,
  submit = false,
  tip,
}: {
  order: ComparisonOrder
  label: string
  icon?: SymbolName
  primary?: boolean
  submit?: boolean
  // Where the items are not on screen they are in the tip.
  tip?: ValueTip | undefined
}) {
  const { t, locale } = usePage()
  const { offer, ready } = order
  const button = (
    <Button
      review={offer?.maximumCents}
      type={submit ? 'submit' : 'button'}
      className="cv-buy"
      variant={primary ? 'primary' : 'plain'}
      icon={order.pending ? 'loading' : icon}
      disabled={!ready}
      onClick={(event) => {
        if (submit) return
        if (event.detail <= 1) order.buy()
      }}
    >
      {label}
      <span className="cv-buy-price">
        {offer && !order.error
          ? priceText(t, offer.maximumCents, euro(offer.maximumCents, locale))
          : order.asked && !order.error && t('kvPriceWait')}
      </span>
    </Button>
  )
  return tip ? (
    <SourcedValue tile={ready ? 'button' : 'still'} tip={tip}>
      {button}
    </SourcedValue>
  ) : (
    button
  )
}

// Who pays what. A person's own subscription stands by its name, everything else as on any purchase.
// Google bills a key of one's own directly, so its maximum is a sentence of its own.
export function usePayers() {
  const page = usePage()
  const { t, site } = page
  return (offer: Price) => {
    const { charges = [] } = offer.comparison
    const names = charges.flatMap(({ payer, invoice }) =>
      invoice
        ? []
        : payer === 'own_key' || payer === 'local'
          ? [t('cvOwnKey')]
          : payer === 'wallet' || payer === 'connect' || payer === 'supplier'
            ? [payerText(t, { payer, payerName: site.organization })]
            : [personalPrice(page, { way: payer })],
    )
    const invoices = charges.flatMap(({ invoice }) =>
      invoice ? [personalPrice(page, { google: invoice })] : [],
    )
    return { names: [...new Set(names)], invoices }
  }
}

// Only the sum is rounded up, so a line of less than a cent can hold none. It is not free.
const linePrice = (t: Translate, line: Price['items'][number], locale: Locale) =>
  line.cents
    ? euro(line.cents, locale)
    : /[1-9]/.test(line.unitPrice + (line.fee ?? ''))
      ? under(euro(1, locale), locale)
      : t('cvFree')

export function usePriceTip() {
  const { t, locale } = usePage()
  const payers = usePayers()
  return (title: string, offer: Price | undefined): ValueTip | undefined =>
    offer?.state === 'ready'
      ? {
          title,
          rows: [
            ...offer.items.map((line) => ({
              name: itemText(t, line.item),
              value: linePrice(t, line, locale),
            })),
            { name: t('cvAtMost'), value: euro(offer.maximumCents, locale) },
            ...payers(offer).names.map((value) => ({ name: t('vaSumPayer'), value })),
          ],
          note: [...payers(offer).invoices, t('cvOnlyUsed')].join(' '),
        }
      : undefined
}

type Row = { name: string; count: string; price: string }
// A line that is still coming, such as an assistant whose offer loads.
export const openSlot = ''
// The rows of an offer. With `slots` every expected item keeps its line from the first look to the
// price, also when it is here already or not needed.
function useRows() {
  const { t, locale } = usePage()
  const times = (count: number) => t('cvTimes', { count: count.toLocaleString(locale) })
  return (offer: Price | undefined, slots: string[] = []): Row[] => {
    if (!offer) return slots.map((item) => ({ name: item && itemText(t, item), count: '', price: '–' }))
    const { items, reused, comparison } = offer
    const row = (line: Price['items'][number]): Row => ({
      name: itemText(t, line.item),
      count: times(line.quantity),
      price: linePrice(t, line, locale),
    })
    const stored = new Set([
      ...(comparison.serpStored ? ['result_page'] : []),
      ...comparison.assistants.flatMap(({ provider, state }) =>
        state === 'stored' ? ['answers_' + provider] : [],
      ),
    ])
    if (slots.length)
      return [
        ...slots.flatMap((item): Row[] => {
          const lines = items.filter((line) => line.item === item)
          if (lines.length) return lines.map(row)
          // Without an AI the words are compared, on the line of the evaluation.
          if (item === 'comparison_text' && comparison.method === 'words')
            return [{ name: t('cvWordsRow'), count: '', price: t('cvFree') }]
          const price = t(stored.has(item) ? 'cvReusedRow' : 'cvNotNeeded')
          return [{ name: itemText(t, item), count: '', price }]
        }),
        ...items.filter(({ item }) => !slots.includes(item)).map(row),
      ]
    return [
      ...items.map(row),
      ...(reused.count > 0
        ? [{ name: t('cvReusedRow'), count: times(reused.count), price: t('cvFree') }]
        : []),
    ]
  }
}

// Every item with its amount, who pays, what is left and until when it holds.
export function PriceTable({
  order,
  empty,
  slots,
}: {
  order: ComparisonOrder
  empty?: string
  slots?: string[]
}) {
  const { t, locale } = usePage()
  const payers = usePayers()
  const rowsOf = useRows()
  const offer = order.error ? undefined : order.offer
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  const words = offer?.comparison.method === 'words'
  const off = words && offer.comparison.unavailableWay
  const table = (rows: Row[], total: string) => (
    <Table caption={t('cvPrice')}>
      <tbody>
        {rows.map(({ name, count, price }, i) => (
          <tr key={i}>
            <th scope="row">{name || <GhostLine width={60} />}</th>
            <td>{count}</td>
            <td>{price}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">{t('cvAtMost')}</th>
          <td />
          <td>{total}</td>
        </tr>
      </tfoot>
    </Table>
  )
  if (!offer)
    return (
      <div className="cv-price" data-bare={slots && !order.error ? true : undefined}>
        {slots && table(rowsOf(undefined, slots), '–')}
        <Obstacle order={order} />
        {!order.error && <p role="status">{order.asked ? t('cvPriceLoad') : empty}</p>}
      </div>
    )
  const { availableCents } = offer
  const { names, invoices } = payers(offer)
  const paid = [
    ...names,
    availableCents !== null && t('cvAvailable', { amount: euro(availableCents, locale) }),
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <div className="cv-price">
      {table(rowsOf(offer, slots), euro(offer.maximumCents, locale))}
      <Obstacle order={order} />
      <p>
        {[
          paid && t('cvPaid', { payer: paid }),
          ...invoices,
          slots && off && t('cvWayOff'),
          // What stands in the way comes first, the terms of a price follow once it can be paid.
          offer.state === 'ready' && t('cvOnlyUsed'),
          offer.state === 'ready' &&
            offer.expiresAt &&
            t('cvValid', { time: time.format(Date.parse(offer.expiresAt)) }),
        ]
          .filter(Boolean)
          .join(' ')}
      </p>
      {!slots && words && <p>{t(off ? 'cvWayOff' : 'cvWordsOnly')}</p>}
    </div>
  )
}

// Why nothing can be bought, with the way out right there.
export function Obstacle({
  order,
  kind = 'dataforseo',
}: {
  order: ComparisonOrder
  // Whose access is missing when nothing is set up.
  kind?: ProviderKind | undefined
}) {
  const page = usePage()
  const { t, locale, site, data } = page
  const [connecting, connect] = useState(false)
  const { offer, error, again } = order
  const team = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const retry = (
    <Button variant="link" onClick={again}>
      {t('retry')}
    </Button>
  )
  const say = (text: string, action?: ReactNode) => (
    <Said tone="bad" action={action}>
      {text}
    </Said>
  )
  function stands() {
    if (severalPayers(error)) return null
    if (error) {
      const setup = error instanceof RequestError && error.code === 'not_configured'
      const final = error instanceof RequestError && error.code === 'forbidden'
      const way = setup
        ? data.directory?.operator && (
            <Button variant="link" onClick={() => connect(true)}>
              {t('cvConnect')}
            </Button>
          )
        : !final && retry
      return say(t(refusal(error, kind)), way)
    }
    if (!offer || offer.state === 'ready') return null
    if (offer.state === 'insufficient_funds')
      return say(
        offer.missingCents
          ? t('cvMoney', { amount: euro(offer.missingCents, locale) })
          : t('cvMoneyAny'),
        team?.billing && <TopUpButton {...page} view={{ organization: team }} renew={again} />,
      )
    if (offer.state !== 'limit_reached') return say(t('cvNoPrice'), retry)
    return (
      <OwnLimit
        needed={offer.maximumCents}
        available={offer.limit?.remainingCents}
        limit={offer.limit}
        raised={again}
      >
        {say(t('cvLimit'))}
      </OwnLimit>
    )
  }
  return (
    <>
      {stands()}
      {order.renewed && say(t('cvNewPrice'))}
      {order.problem}
      {connecting && (
        <ProviderSetUp
          kind={kind}
          close={() => {
            connect(false)
            again()
          }}
        />
      )}
    </>
  )
}
