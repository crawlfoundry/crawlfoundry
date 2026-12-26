import { useEffect, useState } from 'react'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { usePage } from './context.ts'
import { euro } from './order-money.tsx'
import { DataOrder } from './keyword-data-order.tsx'
import { KeywordOrderButton, OrderWindow, type OrderAccess } from './keyword-orders.tsx'

// Every preview stores a short-lived offer and the server keeps at most 30
// open offers per person. Reuse an offer until it expires and preview at most
// a few new selections in its lifetime, so a later real order never hits the cap.
const kept = new Map<string, KeywordQuote>()
const asked: number[] = []
const window5 = 5 * 60_000
const budget = 10

function previewKey(workspace: string, rows: KeywordRow[]) {
  return (
    workspace +
    '|' +
    rows
      .map((row) => row.id + ':' + row.version)
      .sort()
      .join(',')
  )
}

// The price of fetching figures for these rows, asked before any click.
function usePrice(status: OrderAccess, rows: KeywordRow[]) {
  const { client, site } = usePage()
  const ready =
    status.allowed &&
    rows.length > 0 &&
    rows.length <= 100 &&
    rows.every((row) => row.location === null) &&
    new Set(rows.map((row) => row.market + '/' + row.language)).size === 1
  const key = ready ? previewKey(site.workspaceId, rows) : ''
  const [found, keep] = useState<{ key: string; quote: KeywordQuote | null }>()
  useEffect(() => {
    if (!key) return
    const cached = kept.get(key)
    if (cached && cached.expiresAt - Date.now() > 15_000) {
      keep({ key, quote: cached })
      return
    }
    let live = true
    const timer = window.setTimeout(() => {
      const now = Date.now()
      while (asked.length && now - asked[0]! > window5) asked.shift()
      if (asked.length >= budget) return
      asked.push(now)
      client
        .keywordQuote({
          kind: 'metrics',
          depth: null,
          fresh: false,
          targets: rows.map(({ id, version }) => ({ id, version })),
        })
        .then((quote) => {
          if (quote.workspaceId !== site.workspaceId) throw new Error('forbidden')
          kept.set(key, quote)
          if (live) keep({ key, quote })
        })
        .catch(() => live && keep({ key, quote: null }))
    }, 700)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // The key holds every row id and version.
  }, [key, client, site.workspaceId])
  return found?.key === key ? found.quote : undefined
}

// The data purchase button with its price next to it, before the click. With a second supplier
// one price covers both: the leading one and, for what it has no value for, the other one.
export function PricedOrder(props: Priced) {
  const { t } = usePage()
  const [other, show] = useState(false)
  const { status, rows, disabled, tracking, label } = props
  if (tracking || !status.figures) return <SinglePrice {...props} />
  if (!rows.length || rows.length > 100) return null
  const first = status.data?.enabled === true
  const missing = rows.every((row) => !row.metrics)
  return (
    <>
      <DataOrder
        status={status}
        request={{
          selection: { kind: 'ids', ids: rows.map((row) => row.id) },
          source: first ? 'leading' : 'seranking',
          fillGaps: first,
          fresh: props.fresh === true,
        }}
        rows={rows}
        label={label ?? t(missing ? 'kdoMissing' : 'koRequest', { count: rows.length })}
        disabled={disabled}
        other={status.allowed ? () => show(true) : undefined}
      />
      {other && <OrderWindow status={status} rows={rows} close={() => show(false)} />}
    </>
  )
}
type Priced = {
  status: OrderAccess
  rows: KeywordRow[]
  disabled: boolean
  tracking?: boolean
  label?: string | undefined
  // Asks again for current figures too.
  fresh?: boolean
}
function SinglePrice({ status, rows, disabled, tracking = false, label }: Priced) {
  const { t, locale } = usePage()
  const quote = usePrice(status, tracking ? [] : rows)
  if (!status.allowed || !rows.length || rows.length > 100) return null
  return (
    <span className="kl-priced">
      <KeywordOrderButton
        status={status}
        rows={rows}
        tracking={tracking}
        disabled={disabled}
        label={label}
      />
      {quote && (
        <span className="kl-price" title={t('klPriceHint')}>
          {quote.maximumCents
            ? t('klPriceAbout', { price: euro(quote.maximumCents, locale) })
            : t('klPriceNone')}
        </span>
      )}
    </span>
  )
}
