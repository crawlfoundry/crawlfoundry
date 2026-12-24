import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import {
  RankDepth,
  rankDepths,
  type KeywordQuote,
  type Measurement,
  type QuoteRequest,
} from '@crawlfoundry/contracts/keyword-orders'
import { Badge, Check, Select } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { readingLabel } from './keyword-library-data.ts'
import { BudgetAmounts, euro, unitPrice, usdCeiling } from './order-money.tsx'
import { lineLabels } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { channels, kinds, OrderLabel } from './keyword-orders-history.tsx'
import { ObservedResults } from './ranking-evidence.tsx'

// Bind the confirmation screen to the saved rows and exact options that
// were reviewed. Do not construct a payable request from local estimates.
export function matches(quote: KeywordQuote, request: QuoteRequest) {
  const noNewUnits = quote.items.every((item) => item.unit === null)
  return (
    quote.kind === request.kind &&
    quote.depth === request.depth &&
    quote.fresh === request.fresh &&
    (!noNewUnits || (quote.maximumCents === 0 && !/[1-9]/.test(quote.externalUsd ?? ''))) &&
    (quote.channel === 'selfhost'
      ? quote.maximumCents === 0 && quote.externalUsd !== null
      : quote.externalUsd === null) &&
    quote.expiresAt > quote.createdAt &&
    quote.items.length === request.targets.length &&
    request.targets.every(({ id, version }) =>
      quote.items.some((item) => item.id === id && item.version === version),
    ) &&
    quote.items.every((item) => {
      if (item.pending) return item.unit === null
      return item.unit === null
        ? !request.fresh && item.measuredAt !== null
        : quote.items.some((unit) => unit.id === item.unit && unit.unit === unit.id)
    })
  )
}

export function quoteCounts({ items }: KeywordQuote) {
  const pending = items.filter((item) => item.pending).length
  const cached = items.filter((item) => item.unit === null && !item.pending).length
  const units = items.filter((item) => item.id === item.unit).length
  return { pending, cached, units }
}
export function Selection({
  rows,
  kind,
  quote,
}: {
  rows: KeywordRow[]
  kind: Measurement
  quote?: KeywordQuote
}) {
  const { t, locale } = usePage()
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const market = (row: KeywordRow) => countries.of(row.market) + ' · ' + languages.of(row.language)
  const device = (row: KeywordRow) => t(row.device === 'mobile' ? 'kwMobile' : 'kwDesktop')
  const items = (
    <ul className="ko-selection">
      {rows.map((row) => {
        const item = quote?.items.find((i) => i.id === row.id)
        const saved = kind === 'metrics' ? row.metrics : row.position
        const showSaved = saved && (saved.source !== 'provider' || saved.observedAt !== item?.measuredAt)
        return (
          <li key={row.id}>
            <div>
              <strong>{row.phrase}</strong>
              <div className="sub">
                {market(row)} · {device(row)}
                {row.location && ' · ' + row.location}
              </div>
            </div>
            <div className="ko-stand">
              {item?.pending ? (
                <Badge tone="blue">{t('koPending')}</Badge>
              ) : (
                item && (
                  <Badge tone={item.unit === null ? 'teal' : 'neutral'}>
                    {t(
                      item.unit === null ? 'koCached' : item.unit === item.id ? 'koFetch' : 'koMatched',
                    )}
                  </Badge>
                )
              )}
              {showSaved && (
                <span className="sub">
                  {t(readingLabel(saved.source))} · {displayDate(saved.observedAt, locale)}
                  {'depth' in saved && ' · ' + t('koDepth', { count: saved.depth })}
                </span>
              )}
              {item?.measuredAt && (
                <span className="sub">
                  {t(readingLabel('provider'))} · {displayDate(item.measuredAt, locale)}
                </span>
              )}
              {!saved && !item?.measuredAt && !item?.pending && (
                <span className="sub">{t('koMissing')}</span>
              )}
              {showSaved && item?.unit && !item.measuredAt && !quote?.fresh && (
                <span className="sub">{t('koSavedOnly')}</span>
              )}
              {quote?.kind === 'serp' &&
                quote.depth &&
                !quote.fresh &&
                item?.unit === null &&
                !item.pending &&
                item.version === row.version &&
                item.measuredAt !== null && (
                  <ObservedResults
                    row={row}
                    point={{ source: 'provider', observedAt: item.measuredAt, depth: quote.depth }}
                  />
                )}
            </div>
          </li>
        )
      })}
    </ul>
  )
  if (rows.length <= 3) return items
  const markets = [...new Set(rows.map(market))]
  const devices = [...new Set(rows.map(device))]
  return (
    <div>
      <p className="sub">
        {markets.join(', ')} · {devices.join(', ')}
      </p>
      <details>
        <summary>
          {t('koScope')} · {t('koCount', { count: rows.length })}
        </summary>
        {items}
      </details>
    </div>
  )
}
type Choices = {
  kind: Measurement
  depth: RankDepth
  fresh: boolean
}
export function Options({
  value,
  choose,
  tracked,
  busy,
}: {
  value: Choices
  choose: (value: Choices) => void
  tracked: boolean
  busy: boolean
}) {
  const { t } = usePage()
  const hints = { metrics: 'koMetricsHint', serp: 'koSerpHint', tracking: 'koTrackingHint' } as const
  const types: Measurement[] = tracked ? ['metrics', 'serp', 'tracking'] : ['metrics', 'serp']
  return (
    <fieldset className="ko-options" disabled={busy}>
      <legend className="sr">{t('koRequest')}</legend>
      <Select<Measurement>
        label={t('koRequest')}
        value={value.kind}
        change={(kind) => choose({ ...value, kind, fresh: kind === 'tracking' })}
        options={types.map((kind) => ({ value: kind, label: t(kinds[kind]) }))}
      />
      {value.kind !== 'metrics' && (
        <Select
          label={t('kwDepth')}
          value={String(value.depth)}
          change={(size) => choose({ ...value, depth: RankDepth.parse(Number(size)) })}
          options={rankDepths.map((n) => ({
            value: String(n),
            label: t('koDepth', { count: n }),
          }))}
        />
      )}
      <div className="sub">{t(hints[value.kind])}</div>
      {value.kind !== 'tracking' && (
        <div>
          <Check
            label={t('koNew')}
            checked={value.fresh}
            change={(fresh) => choose({ ...value, fresh })}
          />
          {!value.fresh && <p className="sub">{t('koReuse')}</p>}
        </div>
      )}
    </fieldset>
  )
}

type Pricing = Pick<
  KeywordQuote,
  'channel' | 'depth' | 'breakdown' | 'maximumCents' | 'availability' | 'lines' | 'recheck'
>

const reasons = {
  balance: 'koNoBalance',
  limit: 'koNoBudget',
  capacity: 'koNoCapacity',
  overlap: 'koOverlap',
} as const

export function Coverage({ terms, scheduled = false }: { terms: Pricing; scheduled?: boolean }) {
  const { t, locale } = usePage()
  if (!terms.availability) return null
  const { availableCents, giftCents, reason, checkedAt } = terms.availability
  const external = terms.channel === 'selfhost'
  return (
    <div className="stack compact">
      <div className="feature-row split">
        <strong>{t(scheduled ? 'koNextCheck' : 'koThisOrder')}</strong>
        <Badge tone={reason ? 'amber' : 'teal'}>{t(reason ? reasons[reason] : 'koCovered')}</Badge>
      </div>
      {terms.availability.budget && (
        <dl className="confirmation">
          <BudgetAmounts budget={terms.availability.budget} />
        </dl>
      )}
      {availableCents !== null && (
        <div className="feature-row split">
          <span>{t(external ? 'koDailyRemaining' : 'koAvailable')}</span>
          <strong>{euro(availableCents, locale)}</strong>
        </div>
      )}
      {(reason === 'balance' || reason === 'limit') && (
        <OwnLimit
          needed={terms.availability.budget?.maximumCents ?? terms.maximumCents}
          available={availableCents}
        />
      )}
      {!reason && giftCents !== null && giftCents > 0 && (
        <div className="sub">
          {t('koGiftShare', {
            gift: euro(giftCents, locale),
            paid: euro(terms.maximumCents - giftCents, locale),
          })}
        </div>
      )}
      <span className="sub">
        {t('checkedAt')} · {displayDate(checkedAt, locale)} · {t(scheduled ? 'koCheckEach' : 'koNoHold')}
      </span>
    </div>
  )
}

export function PriceDetails({ terms, units }: { terms: Pricing; units: number }) {
  const { t, locale, site, linked } = usePage()
  const { breakdown, channel, maximumCents } = terms
  const external = channel === 'selfhost'
  const payer = external
    ? t(linked ? 'cnBalanceAt' : 'koOwn')
    : channel === 'connect'
      ? t('koConnectedPayer')
      : site.organization
  const price = (value: string) => unitPrice(value, locale, external ? 'USD' : '€')
  return (
    <>
      <div className="sub">{t('koPayer', { name: payer })}</div>
      {breakdown && (
        <>
          {/* The wallet pays in euro, the unit prices are the supplier's dollars. */}
          {breakdown.request !== '0' && !linked && (
            <div className="feature-row split">
              <span>{t(external ? 'koEstimatedBase' : 'koBase')}</span>
              <span>{price(breakdown.request)}</span>
            </div>
          )}
          {terms.lines?.map((line) => (
            <div key={line.id} className="feature-row split">
              <span>
                {linked
                  ? t(line.id === 'recheck' ? 'koLineCountUpTo' : 'koLineCount', {
                      label: t(lineLabels[line.id]),
                      count: line.quantity,
                    })
                  : t(line.id === 'recheck' ? 'ppLineUpTo' : 'ppLine', {
                      label: t(lineLabels[line.id]),
                      count: line.quantity,
                      price: price(line.unit),
                    })}
              </span>
              <span>
                {external && !linked && line.externalUsd !== null
                  ? usdCeiling(line.externalUsd, locale)
                  : euro(line.cents, locale)}
              </span>
            </div>
          ))}
          {!terms.lines && (!external || units > 1 || breakdown.request !== '0') && (
            <div className="feature-row split">
              <span>{t(linked ? 'koNewLookups' : external ? 'koEstimatedLookup' : 'koLookup')}</span>
              <span>
                {linked ? (
                  units
                ) : (
                  <>
                    {units} × {price(breakdown.lookup)}
                  </>
                )}
              </span>
            </div>
          )}
          {terms.recheck && <div className="sub">{t('ppRecheckNote')}</div>}
          <div className="sub">{t(external ? 'odRounding' : 'koRounding')}</div>
        </>
      )}
      {external && terms.depth !== null && <div className="sub">{t('koPageBilling')}</div>}
      {maximumCents > 0 && !terms.availability?.giftCents && <div className="sub">{t('koFunding')}</div>}
    </>
  )
}

export function Bounds({
  quote,
  counts,
}: {
  quote: KeywordQuote
  counts: ReturnType<typeof quoteCounts>
}) {
  const { t, locale, linked } = usePage()
  const { units, cached, pending } = counts
  const held = linked ? quote.availability?.budget?.maximumCents : undefined
  const external = quote.externalUsd
  return (
    <>
      <div>
        <strong>
          <OrderLabel kind={quote.kind} depth={quote.depth} /> · {t(channels[quote.channel])}
        </strong>
        <div className="sub">
          {t('koUnits', { count: units })} · {t('koReuseCount', { count: cached })}
          {pending > 0 && ' · ' + t('koPendingCount', { count: pending })}
        </div>
        {units + cached + pending < quote.items.length && <p className="sub">{t('koGrouped')}</p>}
        {pending > 0 && units > 0 && <p>{t('koPendingRest')}</p>}
      </div>
      {units > 0 && (
        <div className="ko-price">
          <PriceDetails terms={quote} units={units} />
          <div className="feature-row split">
            <strong>
              {t(quote.channel === 'selfhost' && held === undefined ? 'koPlatformPrice' : 'koPrice')}
            </strong>
            <strong className="ko-amount">{euro(held ?? quote.maximumCents, locale)}</strong>
          </div>
          {external !== null && (
            <>
              {held === undefined && (
                <strong>{t('koExternal', { cost: usdCeiling(external, locale) })}</strong>
              )}
              <div className="sub">{t('koOwnBilling')}</div>
            </>
          )}
          <Coverage terms={quote} />
          <div className="feature-row split sub">
            <span>{t('koValid')}</span>
            <time dateTime={new Date(quote.expiresAt).toISOString()}>
              {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long' }).format(
                quote.expiresAt,
              )}
            </time>
          </div>
        </div>
      )}
    </>
  )
}
