import { useState } from 'react'
import { Button, Dialog, Loading, Notice, Select } from '@crawlfoundry/ui'
import { Market } from '@crawlfoundry/contracts/keywords'
import type {
  LocalVolumeClosed,
  LocalVolumeOrder,
  LocalVolumeQuote,
} from '@crawlfoundry/contracts/local-volume'
import type { Place } from '@crawlfoundry/contracts/market-places'
import { errorLabel, RequestError } from './api.ts'
import { seesRest } from './budget-parts.tsx'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import { volumeHint } from './local-volume-hint.ts'
import { useLocalQuote, type LocalSource } from './local-volume-query.ts'
import { euro, Price, supplierAmount } from './order-money.tsx'
import { PlaceField } from './place-field.tsx'
import { placeName } from './place-names.ts'
import { PurchasePreview } from './purchase-preview.tsx'
import { PriceShort } from './price-short.tsx'
import { SupplierLink } from './provider-link.tsx'

// A town belongs to one country and language.
export type Town = Pick<Market, 'market' | 'language'> & { place: Place | null }

export const closedReason = { account: 'lvNoAccount', sale: 'lvNoSale' } as const satisfies Record<
  LocalVolumeClosed,
  string
>

// locked: the country and language are given, for example by a keyword search.
function TownFields({
  town,
  locked,
  change,
}: {
  town: Town
  locked: boolean
  change: (town: Town) => void
}) {
  const { t, locale } = usePage()
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  return (
    <div className="stack compact lv-town">
      {!locked && (
        <div className="actions">
          <Select
            label={t('kwMarket')}
            value={town.market}
            options={marketNames(locale)}
            change={(market) => change({ ...town, market, place: null })}
          />
          <Select
            label={t('kwLanguage')}
            value={town.language}
            options={Market.shape.language.options.map((v) => ({
              value: v,
              label: languages.of(v) ?? v,
            }))}
            change={(language) => change({ ...town, language })}
          />
        </div>
      )}
      <PlaceField
        key={town.market}
        market={town.market}
        service="volume"
        value={town.place}
        change={(place) => change({ ...town, place })}
      />
    </div>
  )
}

// The choice in the toolbar. Without a town the table shows national figures.
export function PlaceDialog({
  start,
  locked = false,
  home,
  named,
  close,
  choose,
}: {
  start: Town
  locked?: boolean
  // Country and language of the website. Another choice stays as a filter without a town.
  home?: Pick<Market, 'market' | 'language'> | undefined
  // The address names a town, also one that is not known any more.
  named: boolean
  close: () => void
  choose: (town: Town) => void
}) {
  const { t, locale } = usePage()
  const [town, setTown] = useState(start)
  // What the table would still be limited to without a town.
  const other =
    home && town.market !== home.market
      ? (new Intl.DisplayNames(locale, { type: 'region' }).of(town.market) ?? town.market)
      : home && town.language !== home.language
        ? (new Intl.DisplayNames(locale, { type: 'language' }).of(town.language) ?? town.language)
        : undefined
  const changed = town.market !== start.market || town.language !== start.language
  return (
    <Dialog title={t('lvPlace')} closeLabel={t('close')} close={close} dismissible>
      <div className="stack">
        <TownFields
          town={town}
          locked={locked}
          change={(next) => {
            setTown(next)
            if (next.place && next.place !== town.place) choose(next)
          }}
        />
        <div className="actions end">
          {(named || changed) && (
            <Button icon="globe" onClick={() => choose({ ...town, place: null })}>
              {other ? t('lvOnly', { name: other }) : t('lvNoPlace')}
            </Button>
          )}
          <Button onClick={close}>{t('cancel')}</Button>
          {/* A new town is taken at once, another language for the same one on request. */}
          {changed && town.place && (
            <Button variant="primary" onClick={() => choose(town)}>
              {t('klApply')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

// What will not be part of the order, named before the purchase.
function Left({ quote }: { quote: LocalVolumeQuote }) {
  const { t } = usePage()
  const names =
    quote.refusedPhrases.join(', ') + (quote.refused > quote.refusedPhrases.length ? ' …' : '')
  return (
    <div className="lv-left">
      {quote.rest > 0 && <p className="sub">{t('lvRest', { count: quote.rest })}</p>}
      {quote.waiting > 0 && <p className="sub">{t('lvWaiting', { count: quote.waiting })}</p>}
      {quote.refused > 0 && (
        <p className="sub" title={names}>
          {t('lvRefused', { count: quote.refused, names })}
        </p>
      )}
      {quote.other > 0 && <p className="sub">{t('lvOther', { count: quote.other })}</p>}
    </div>
  )
}

type Offered = LocalVolumeQuote & { offer: NonNullable<LocalVolumeQuote['offer']> }

// Why the purchase cannot be confirmed right now, in place of a dead button without a word.
function Stopped({
  quote,
  available,
  renew,
  close,
}: {
  quote: Offered
  available: number | null
  renew: () => void
  close: () => void
}) {
  const { t, locale } = usePage()
  const { offer } = quote
  const place = placeName(quote.place, locale)
  if (offer.busy) return <Notice tone="amber" icon="clock" title={t('lvOneAtATime', { place })} />
  return (
    <PriceShort
      offer={{ ...offer, blocked: offer.short }}
      available={available}
      raised={renew}
      close={close}
    />
  )
}

function Offer({
  quote,
  renew,
  close,
  bought,
}: {
  quote: Offered
  renew: () => void
  close: () => void
  bought: (order: LocalVolumeOrder) => void
}) {
  const { t, locale, client, site, data } = usePage()
  const { offer } = quote
  const command = useCommand('local-volume')
  const expired = useExpired(offer.expiresAt)
  const place = placeName(quote.place, locale)
  const price = euro(offer.maximumCents, locale)
  const blocked = offer.short !== null || offer.busy
  // A refused offer is used up, also after its message is closed: the same button would only
  // fail again. An answer that got lost is asked for once more.
  const [refused, refuse] = useState(false)
  if (command.error && !command.retryable && !refused) refuse(true)
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const date = (at: number) => new Date(at).toLocaleDateString(locale)
  const own = offer.payer === 'operator' ? offer.pricing : null
  // An older Connect service does not say whether the rest is hidden.
  const hidden = offer.limit === undefined ? !seesRest(payer) : offer.limit?.remainingCents === null
  const available = hidden ? null : offer.availableCents
  return (
    <>
      <PurchasePreview
        icon="place"
        title={t('lvBuying', { count: quote.ordered, place })}
        detail={t('lvBuyingHint')}
        total={price}
        totalLabel={t('ppAtMost')}
        currency="EUR"
        lines={[{ label: t('lvLine'), quantity: 1, amount: price }]}
        reused={
          quote.stored > 0 && quote.storedSince !== null
            ? { label: t('lvStored', { count: quote.stored, date: date(quote.storedSince) }) }
            : undefined
        }
        payer={payerText(t, offer.payer, payer?.name ?? '', offer.simulated)}
        available={available}
        limit={{ remainingCents: available }}
        supplier={
          own
            ? {
                maximumUsd: own.externalUsd,
                budget: { eurPerUsd: own.eurPerUsd, maximumCents: offer.maximumCents },
              }
            : undefined
        }
        expiresAt={offer.expiresAt}
        blocked={blocked}
        left={quote.rest + quote.waiting + quote.refused + quote.other > 0 && <Left quote={quote} />}
        note={
          offer.simulated
            ? t('lvPlayed')
            : // The balance pays nothing for a lost answer, only the own account does.
              t('lvBilled') + (offer.payer === 'operator' ? ' ' + t('lvLost') : '')
        }
      />
      <Stopped quote={quote} available={available} renew={renew} close={close} />
      {command.problemIn(close)}
      <div className="actions end">
        <Button onClick={close}>{t('cancel')}</Button>
        {expired || refused ? (
          <Button
            variant="primary"
            icon="refresh"
            onClick={() => {
              command.clear()
              renew()
            }}
          >
            {t('ppRenew')}
          </Button>
        ) : (
          <Button
            review={offer.id}
            variant={blocked ? 'plain' : 'primary'}
            icon="place"
            disabled={blocked || command.pending}
            onClick={() =>
              command.run(
                () =>
                  client.buyLocalVolume({
                    id: offer.id,
                    confirmed: true,
                    priceVersion: offer.priceVersion,
                    maximumCents: offer.maximumCents,
                    ...(offer.pricing && { externalUsd: offer.pricing.externalUsd }),
                  }),
                bought,
              )
            }
          >
            {t('lvBuy', { price })}
          </Button>
        )}
      </div>
    </>
  )
}

// One dialog for both ways: the town of the table, or ticked keywords and a town.
export function LocalVolumeDialog({
  start,
  fixed = false,
  locked = false,
  source,
  close,
  done,
}: {
  start: Town
  // The town of the table. Otherwise the dialog asks for it.
  fixed?: boolean | undefined
  locked?: boolean
  source: LocalSource
  close: () => void
  done: (order: LocalVolumeOrder) => void
}) {
  const { t } = usePage()
  const [town, setTown] = useState(start)
  const query = useLocalQuote(
    town.place && {
      market: town.market,
      language: town.language,
      place: town.place.code,
      refresh: false,
      source,
    },
  )
  const quote = town.place ? query.data : undefined
  const renew = () => {
    query.refetch().catch(() => undefined)
  }
  function result() {
    if (!town.place) return null
    if (query.isError)
      return (
        <Notice
          alert
          tone="red"
          title={t(
            query.error instanceof RequestError && query.error.code === 'limit_reached'
              ? 'lvTooMany'
              : errorLabel(query.error),
          )}
          action={<Button onClick={renew}>{t('retry')}</Button>}
        />
      )
    if (!quote || query.isFetching) return <Loading label={t('loading')} />
    const { offer } = quote
    if (offer) return <Offer quote={{ ...quote, offer }} renew={renew} close={close} bought={done} />
    return (
      <>
        {quote.closed ? (
          <Notice tone="amber" title={t(closedReason[quote.closed])} />
        ) : (
          <Notice icon="done" title={t('lvNothing')} description={t('lvNothingHint')} />
        )}
        <Left quote={quote} />
      </>
    )
  }
  return (
    <Dialog title={t('lvTitle')} closeLabel={t('close')} close={close} dismissible>
      <div className="kd-buy">
        <div className="kd-buy-body">
          {!fixed && <TownFields town={town} locked={locked} change={setTown} />}
          {result()}
          {!quote?.offer && (
            <div className="actions end">
              <Button onClick={close}>{t('close')}</Button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}

const reasons = {
  tariff: 'lvTariff',
  balance: 'lvBalance',
  rates: 'lvTariff',
  account: 'lvAccount',
  busy: 'lvTry',
  expired: 'lvTry',
  revoked: 'lvRevoked',
  rejected: 'lvRejected',
} as const

// The newest order of the shown town, while it is unclear or ended without all of its values.
export function LocalVolumeNotice({ order }: { order: LocalVolumeOrder }) {
  const { t, locale, site } = usePage()
  const place = placeName(order.place, locale)
  const reference = t('fvReference', { id: order.id.slice(0, 8) })
  // The same words as the details of the order. Once the search has ended, only they tell.
  if (order.state === 'unresolved' && !order.searching) return null
  const hint = volumeHint(
    { ...order, lost: order.state === 'lost', finishedAt: order.settledAt },
    order.state === 'unresolved' ? 'unresolved' : 'failed',
  )
  if (hint)
    return (
      <Notice
        tone="amber"
        icon="warning"
        title={t(order.state === 'lost' ? 'lvUnread' : 'lvUnclear', { place })}
        description={
          (order.state === 'unresolved' && order.settledAt === null
            ? t('lvUnclearHint', { price: euro(order.maximumCents, locale) })
            : t(hint)) +
          ' ' +
          reference
        }
      />
    )
  const gaps = order.undelivered + order.withoutValue + order.onlySimilar
  if (order.state === 'complete' && gaps > 0) {
    const price =
      order.actualUsd === null
        ? order.chargedCents !== null && euro(order.chargedCents, locale)
        : supplierAmount(order.actualUsd, locale, site.eurPerUsd, false, order.chargedCents)
    return (
      <Notice
        icon="info"
        title={t('lvPartly', { count: gaps, place })}
        description={
          <Price
            invoice={
              order.actualUsd ? { usd: order.actualUsd, charged: true, rate: site.eurPerUsd } : undefined
            }
          >
            {[
              [
                order.withoutValue > 0 && t('lvPartlyNone', { count: order.withoutValue }),
                order.onlySimilar > 0 && t('lvPartlySimilar', { count: order.onlySimilar }),
                order.undelivered > 0 && t('lvPartlyMissing', { count: order.undelivered }),
              ]
                .filter(Boolean)
                .join(', ') + '.',
              price && t('lvPartlyPrice', { price }),
              order.undelivered > 0 && t('lvPartlyOpen'),
              reference,
            ]
              .filter(Boolean)
              .join(' ')}
          </Price>
        }
      />
    )
  }
  if (order.state !== 'failed' || !order.failure) return null
  return (
    <Notice
      tone="red"
      title={t('lvFailed', { place })}
      description={[t(reasons[order.failure]), t('lvFailedHint'), reference].join(' ')}
      action={
        reasons[order.failure] === 'lvBalance' ? (
          <SupplierLink supplier="dataforseo" need="credits" />
        ) : (
          (reasons[order.failure] === 'lvAccount' || reasons[order.failure] === 'lvTariff') && (
            <SupplierLink supplier="dataforseo" need="access" />
          )
        )
      }
    />
  )
}
