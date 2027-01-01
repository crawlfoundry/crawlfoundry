import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { BacklinkOffer } from '@crawlfoundry/contracts/agent/market-data'
import {
  directStartCents,
  type BacklinkPackage,
  type BacklinkPackagePrice,
  type BacklinkPrices,
} from '@crawlfoundry/contracts/backlinks'
import { Button, Check, Dialog, Icon, Loading, Notice, StepDialog } from '@crawlfoundry/ui'
import type { z } from 'zod'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import { isLimit, LimitNotice } from './backlinks-limit.tsx'
import { longDay, shortDay, useBacklinks, type BacklinkTarget } from './backlinks-state.ts'
import { useCommand } from './feature-state.tsx'
import { useProfileApi } from './domain-profile-api.ts'
import { useExpired } from './evidence.tsx'
import { euro } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { usePurchasePreference } from './purchase-preference.ts'
import { soldItems } from './sold-names.ts'
import { OwnLimit } from './team-spending-request.tsx'

// Fetching link data: packages to tick with the prices of the server, then one binding offer
// and one confirmation (docs/backlinks.md).

type Offer = z.infer<typeof BacklinkOffer>
type Wish = { domain: string; packages: BacklinkPackage[]; referrer?: string }
const same = (a: Wish | undefined, b: Wish) => JSON.stringify(a) === JSON.stringify(b)

// `failed` runs as well, because a purchase that ended early may have ordered some of its lists.
function useOffer(bought: () => void, failed: () => void) {
  const api = useBacklinks()
  const quote = useCommand('backlinks-offer')
  const purchase = useCommand('backlinks-buy')
  const [offer, setOffer] = useState<{ wish: Wish; value: Offer }>()
  const expired = useExpired(offer?.value.expiresAt ?? Infinity)
  const value = offer?.value
  // A spent limit refuses the same order again until the person read why.
  const ready =
    value?.state === 'ready' && !expired && value.maximumCents > 0 && !isLimit(purchase.error)
  // The offer names its lists and their prices. Exactly these are bought.
  const profile = useProfileApi()
  const mark = (domain: string) => profile.opened({ domain, surface: 'backlinks' })
  const buy = ({ maximumCents, orders }: Offer, quietCents?: number) =>
    purchase.run(async () => {
      if (offer) await mark(offer.wish.domain)
      return api.buy({ confirmed: true, maximumCents, orders }, quietCents).catch((error: unknown) => {
        failed()
        throw error
      })
    }, bought)
  return {
    ...{ offer, value, expired, ready, quote, purchase, buy },
    // Everything chosen is there already, so the page only has to show it.
    accept: (domain: string) => purchase.run(() => mark(domain), bought),
    ask: (wish: Wish, found?: (value: Offer) => void) => {
      purchase.clear()
      quote.run(
        () => api.preview(wish),
        (value) => {
          setOffer({ wish, value })
          found?.(value)
        },
      )
    },
  }
}
type OfferState = ReturnType<typeof useOffer>

const itemLabel = (item: string) =>
  (soldItems as readonly string[]).includes(item) ? (`vaItem_${item}` as 'vaItem_links') : 'vaItemOther'

function CostView({
  state,
  title,
  detail,
  again,
  close,
}: {
  state: OfferState
  title: string
  detail: string
  again: () => void
  close: () => void
}) {
  const { t, locale, site, go } = usePage()
  const { value, expired, quote, purchase } = state
  if (quote.error) return quote.problem
  if (!value) return <Loading label={t('lnCostLoading')} />
  const own = value.payer === 'supplier'
  const amount = (cents: number) => euro(cents, locale)
  const short = value.state === 'insufficient_funds'
  const limit = value.state === 'limit_reached'
  const reused = [
    value.reused.count > 0 && t('lnReused', { count: value.reused.count }),
    value.running.length > 0 && t('lnOnTheWay', { count: value.running.length }),
  ].filter((label) => label !== false)
  return (
    <div className="stack compact ln-cost">
      <PurchasePreview
        icon="link"
        title={title}
        detail={detail}
        total={amount(value.maximumCents)}
        totalLabel={t('ppAtMost')}
        currency={own ? 'USD' : 'EUR'}
        lines={value.items.map(({ item, quantity, unitPrice, cents }) => ({
          label: t(itemLabel(item)),
          quantity,
          unit: unitPrice,
          amount: amount(cents),
        }))}
        reused={reused.map((label) => ({ label }))}
        payer={payerText(t, value.payer, site.organization)}
        available={value.availableCents ?? (own ? value.budgetCents : null)}
        limit={value.limit}
        supplier={own && value.supplierUsd ? { maximumUsd: value.supplierUsd } : undefined}
        expiresAt={value.expiresAt}
        blocked={short || limit}
      />
      {expired && !purchase.pending && (
        <Notice
          tone="amber"
          title={t('lnExpired')}
          action={<Button onClick={again}>{t('lnAgain')}</Button>}
        />
      )}
      {short && (
        <Notice
          tone="amber"
          icon="wallet"
          title={t('lnShort', {
            price: amount(value.maximumCents - (value.availableCents ?? value.budgetCents ?? 0)),
          })}
          action={
            <Button icon="wallet" onClick={() => go('/org/guthaben', {})}>
              {t('payTopUp')}
            </Button>
          }
        />
      )}
      {!short && (
        <OwnLimit
          needed={value.maximumCents}
          available={value.budgetCents}
          refused={limit}
          fits={!limit}
          limit={value.limit && { ...value.limit, unjudged: true }}
          raised={again}
        >
          <Notice tone="amber" title={t('lnLimit')} />
        </OwnLimit>
      )}
      {isLimit(purchase.error) ? <LimitNotice close={purchase.clear} /> : purchase.problemIn(close)}
    </div>
  )
}

// ---------------------------------------------------------------- packages

const packageTitles = {
  overview: 'lnPackOverview',
  links: 'lnPackLinks',
  competition: 'lnPackCompetition',
} as const
const packageHints = {
  overview: 'lnPackOverviewHint',
  links: 'lnPackLinksHint',
  competition: 'lnPackCompetitionHint',
} as const
const age = (day: string) =>
  Math.round((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(day)) / 86400000)

// The year only when it is another one.
const packDay = (day: string, locale: 'de' | 'en') =>
  !day.startsWith(String(new Date().getUTCFullYear()))
    ? longDay(day, locale)
    : locale === 'de'
      ? `${day.slice(8)}.${day.slice(5, 7)}.`
      : shortDay(day, locale)

const canFetch = ({ unavailable, running, state, maximumCents }: BacklinkPackagePrice) =>
  !unavailable && !running && !(state === 'withheld' && !maximumCents)

function PackageRow({
  pack,
  on,
  change,
}: {
  pack: BacklinkPackagePrice
  on: boolean
  change: (on: boolean) => void
}) {
  const { t, locale } = usePage()
  const { id, state, date, running, unavailable, maximumCents } = pack
  const free = maximumCents === 0
  const failed = pack.parts.find((part) => part.failure)
  const rivals = new Set(pack.parts.flatMap(({ rival }) => rival ?? [])).size
  // Saved, not shown here, and an order would only find it again.
  const shut = state === 'withheld' && free
  const stand = running
    ? t('lnPackRunning')
    : unavailable
      ? t(unavailable === 'no_rivals' ? 'lnPackNoRivals' : 'lnPackOff')
      : state === 'withheld'
        ? t(free ? 'lnPackWithheld' : 'lnPackAgain')
        : !date
          ? t(failed ? 'lnPackFailed' : 'lnPackNever')
          : state === 'fresh'
            ? t('lnPackFresh', { date: packDay(date, locale) })
            : !age(date) || pack.parts.some((part) => part.state === 'never')
              ? t('lnPackPart', { date: packDay(date, locale) })
              : t('lnPackOld', { date: packDay(date, locale), count: age(date) })
  return (
    <li className={'ln-pack' + (on ? ' on' : '')}>
      <div className="ln-pack-text">
        <Check
          label={t(packageTitles[id])}
          note={t(packageHints[id]) + (rivals ? ', ' + t('lnRivalCount', { count: rivals }) : '')}
          checked={on}
          disabled={!canFetch(pack)}
          change={change}
        />
        <span
          className={
            failed
              ? 'ln-bad'
              : !running && (state === 'stale' || state === 'withheld')
                ? 'ln-warn'
                : 'sub'
          }
        >
          {stand}
          {!running && !date && !unavailable && <MarketLink issue={failed?.failure} />}
        </span>
      </div>
      <b className={'bl2-num' + (free && !shut ? ' good' : '')}>
        {maximumCents === null || shut ? '–' : free ? t('lnFree') : euro(maximumCents, locale)}
      </b>
    </li>
  )
}

export function FetchDialog({
  target,
  prices,
  first,
  close,
  done,
}: {
  target: BacklinkTarget
  prices: BacklinkPrices
  // The package a person came for. Without one, whatever is missing or old.
  first?: BacklinkPackage | undefined
  close: () => void
  done: () => void
}) {
  const { t, locale } = usePage()
  const packages = prices.packages ?? []
  const buyable = packages.filter(canFetch)
  const [picked, pick] = useState<BacklinkPackage[]>(() =>
    buyable.flatMap(({ id, selected }) => ((first ? id === first : selected) ? [id] : [])),
  )
  const [stage, setStage] = useState(0)
  const chosen = buyable.filter(({ id }) => picked.includes(id))
  const sum = chosen.reduce((total, pack) => total + (pack.maximumCents ?? 0), 0)
  const state = useOffer(() => {
    done()
    close()
  }, done)
  const wish: Wish = { domain: target.domain, packages: chosen.map(({ id }) => id) }
  const { ask, quote, offer } = state
  const current = same(offer?.wish, wish)
  const due = stage === 1 && !quote.pending && !quote.error && !current
  // A changed choice asks for a new offer once the second step is open.
  useEffect(() => {
    if (due) ask(wish)
  })
  const value = current ? state.value : undefined
  const nothing = value?.state === 'nothing_to_buy'
  return (
    <StepDialog
      title={t('lnFetch')}
      wide
      close={close}
      closeLabel={t('close')}
      busy={state.purchase.pending}
      turned={(step) => {
        quote.clear()
        setStage(step)
      }}
      steps={[
        {
          id: 'packages',
          label: t('lnStepPackages'),
          ready: chosen.length > 0,
          content: (
            <>
              <ul className="ln-packs">
                {packages.map((pack) => (
                  <PackageRow
                    key={pack.id}
                    pack={pack}
                    on={chosen.includes(pack)}
                    change={(on) =>
                      pick(on ? [...picked, pack.id] : picked.filter((id) => id !== pack.id))
                    }
                  />
                ))}
                {target.own && (
                  <li className="ln-pack">
                    <Icon name="done" />
                    <div className="ln-pack-text">
                      <strong>{t('lnOwnSources')}</strong>
                      <span className="sub">{t('lnOwnSourcesHint')}</span>
                    </div>
                    <b className="bl2-num good">{t('lnFree')}</b>
                  </li>
                )}
              </ul>
              <p className="ln-sum">
                <strong>
                  {chosen.length
                    ? sum
                      ? t('lnAtMost', { price: euro(sum, locale) })
                      : t('lnAllFree')
                    : t('lnNoneChosen')}
                </strong>
              </p>
            </>
          ),
        },
        {
          id: 'cost',
          label: t('lnStepCost'),
          content: nothing ? (
            <Notice tone="teal" icon="done" title={t('lnNothing')} />
          ) : (
            <CostView
              state={{ ...state, value }}
              title={target.domain}
              detail={chosen.map(({ id }) => t(packageTitles[id])).join(', ')}
              again={() => ask(wish)}
              close={close}
            />
          ),
        },
      ]}
      finish={{
        label: nothing
          ? t('lnDone')
          : value
            ? t('lnFetchFor', { price: euro(value.maximumCents, locale) })
            : t('lnFetch'),
        icon: nothing ? 'done' : 'refresh',
        price: value?.maximumCents,
        ready: nothing || (!!value && state.ready && prices.canBuy),
        run: () => (nothing ? state.accept(target.domain) : value && state.buy(value)),
      }}
    />
  )
}

// ---------------------------------------------------------------- one linking domain

// Its links cost a few cents, so one click is enough when the person allowed small purchases.
// Otherwise the same offer opens for one confirmation.
export function useReferrerFetch(target: BacklinkTarget, done: () => void) {
  const { t, locale } = usePage()
  const preference = usePurchasePreference()
  const [referrer, setReferrer] = useState<string>()
  const [asked, setAsked] = useState(false)
  // Bought just now, with the failure it had before, until the prices know the new order.
  const wanted = useRef<{ domain: string; failedAt: number | undefined }>(undefined)
  const [bought, setBought] = useState<typeof wanted.current>()
  const state = useOffer(() => {
    setBought(wanted.current)
    setReferrer(undefined)
    setAsked(false)
    done()
  }, done)
  const wishOf = (domain: string): Wish => ({
    domain: target.domain,
    packages: ['links'],
    referrer: domain,
  })
  const close = () => {
    setReferrer(undefined)
    setAsked(false)
    state.quote.clear()
    state.purchase.clear()
  }
  const start = (domain: string, shown: number, failedAt?: number) => {
    if (state.quote.pending || state.purchase.pending) return
    wanted.current = { domain, failedAt }
    setReferrer(domain)
    const quiet = shown < directStartCents ? preference.quietPurchase(shown) : undefined
    if (!quiet) setAsked(true)
    state.ask(wishOf(domain), (value) => {
      const direct = value.state === 'ready' && value.maximumCents <= shown
      if (value.state === 'nothing_to_buy') {
        setReferrer(undefined)
        setAsked(false)
        done()
      } else if (quiet?.allowed() && direct) state.buy(value, quiet.cents)
      else setAsked(true)
    })
  }
  const failed = !!state.quote.error || !!state.purchase.error
  const { value } = state
  let dialog: ReactNode = null
  if (referrer && (asked || failed)) {
    const busy = state.purchase.pending
    dialog = (
      <Dialog
        title={t('lnFetchLinks')}
        close={close}
        closeLabel={t('close')}
        dismissible={!busy}
        settled
      >
        <div className="stack compact">
          <CostView
            state={state}
            title={referrer}
            detail={t('lnFetchLinksHint')}
            again={() => state.ask(wishOf(referrer))}
            close={close}
          />
          <div className="actions end">
            <Button disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              review={value?.maximumCents}
              variant={value?.state === 'limit_reached' ? 'plain' : 'primary'}
              icon={busy ? 'loading' : 'refresh'}
              disabled={busy || !state.ready || !value}
              onClick={() => value && state.buy(value)}
            >
              {value ? t('lnFetchFor', { price: euro(value.maximumCents, locale) }) : t('lnFetch')}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  }
  return { start, dialog, bought, pending: referrer && !dialog ? referrer : undefined }
}
export type ReferrerFetch = ReturnType<typeof useReferrerFetch>
