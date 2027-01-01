import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Dialog, Notice, SourcedValue } from '@crawlfoundry/ui'
import { limitOf } from './budget-data.ts'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { euro, shortPrice } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import type { SecondConsent, SecondTerms, Stored } from './supplied-data.ts'
import { displayDay } from './supplied-figures.ts'

// Buys domain or link data from the second supplier: its price beside the button, one preview
// with one maximum and one confirmation. A second click never buys twice.
type Props = {
  // What is asked for. Another name is another price.
  name: readonly unknown[]
  load: () => Promise<SecondTerms>
  buy: (consent: SecondConsent, key: string) => Promise<unknown>
  stored: Stored
  label: string
  title?: string | undefined
  // What the values are about, such as the domain.
  subject: string
  // The day of the stored values that stay beside the new ones or make way for them.
  stays?: number | undefined
  replaces?: number | undefined
  variant?: 'primary' | 'plain' | 'ghost'
  icon?: 'refresh' | 'compare' | 'download'
  // Choices of the preview, directly below its items.
  children?: ReactNode
}

export function SecondOrder(props: Props) {
  const { stored, label, variant = 'plain', icon = 'refresh' } = props
  const { t, locale, site, generation } = usePage()
  const [key, open] = useState<string>()
  const scope = [
    ...[generation, site.workspaceId, site.accessRevision, ...props.name],
    // The offer of a purchase that failed is used up.
    stored.failed?.id,
  ]
  const price = useQuery({
    queryKey: ['supplied-price', ...scope],
    queryFn: props.load,
    enabled: !stored.running,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Every price is stored by the server, so the same question is asked once while it is valid.
    staleTime: ({ state }) =>
      state.data?.offer ? Math.max(0, state.data.offer.expiresAt - 15000 - state.dataUpdatedAt) : 0,
  })
  const failure = stored.failed?.reason
  const offer = price.data?.offer
  // Everything is current: there is nothing to buy.
  if (price.data && !offer && !key && !stored.running) return null
  // Whether stored values are due is known with the price. Until then nothing is offered.
  if (props.replaces && !price.data && !price.error && !key && !stored.running) return null
  const reason = failure ? t(failure === 'too_large' ? 'dsoTooLarge' : `kdoWhy_${failure}`) : undefined
  const button = (
    <Button
      icon={stored.running ? 'loading' : failure ? 'warning' : icon}
      variant={stored.running ? 'plain' : variant}
      disabled={stored.running || failure === 'too_large'}
      onClick={() => {
        if (!offer || offer.expiresAt - Date.now() < 15000) price.refetch().catch(() => undefined)
        open(crypto.randomUUID())
      }}
    >
      {stored.running ? t('kdoRunning') : label}
    </Button>
  )
  return (
    <span className="kl-priced">
      {reason ? (
        <SourcedValue
          mark={failure === 'too_large'}
          tip={{ title: t('dvFailed'), rows: [], note: reason }}
        >
          {button}
        </SourcedValue>
      ) : (
        button
      )}
      {!stored.running && (
        // The place of the price is kept, so nothing moves when it arrives.
        <span
          className={'kl-price' + (offer ? '' : ' pending')}
          aria-hidden={offer ? undefined : true}
          title={offer ? t('klPriceHint') : undefined}
        >
          {t('ppAtMostPrice', { price: euro(offer?.maximumCents ?? 0, locale) })}
        </span>
      )}
      {key && (
        <Dialog title={props.title ?? label} closeLabel={t('close')} close={() => open(undefined)}>
          <Review
            {...props}
            reason={reason}
            terms={price.isFetching ? undefined : price.data}
            failed={price.isFetching ? null : price.error}
            renew={() => {
              open(crypto.randomUUID())
              price.refetch().catch(() => undefined)
            }}
            order={key}
            close={() => open(undefined)}
          />
        </Dialog>
      )}
    </span>
  )
}

// What is bought, what is already there and what it may cost.
function OrderPreview({
  terms,
  total,
  ...props
}: Props & { terms: SecondTerms | undefined; total: string }) {
  const { t, locale, site } = usePage()
  const offer = terms?.offer
  const day = (at: number) => displayDay(at, locale)
  const free = [
    ...(terms?.current.length
      ? [
          {
            label: terms.current.join(', ') + ' · ' + t('dvsAsOf', { date: day(terms.currentAt) }),
          },
        ]
      : []),
    ...(props.stays ? [{ label: t('kdoStays', { date: day(props.stays) }) }] : []),
  ]
  return (
    <PurchasePreview
      icon={props.icon ?? 'refresh'}
      title={props.subject}
      detail={props.replaces ? t('kdoReplaces', { date: day(props.replaces) }) : t('dsoOnce')}
      total={offer ? total : '–'}
      totalLabel={t('ppAtMost')}
      currency="EUR"
      lines={[
        {
          label: terms?.due.join(', ') ?? '…',
          amount: total,
          upTo: true,
          note: offer
            ? t('kdoUnits', {
                units: offer.units,
                price: shortPrice(offer.eurPer1000Units, locale),
              })
            : undefined,
        },
      ]}
      reused={free}
      payer={payerText(t, offer?.channel ?? 'selfhost', site.organization)}
      available={offer?.remainingCents}
      limit={offer?.limit}
      daily={!offer?.channel}
      expiresAt={offer?.expiresAt ?? null}
      blocked={!!offer?.blocked}
    >
      {props.children}
    </PurchasePreview>
  )
}

function Review({
  terms,
  failed,
  reason,
  order,
  renew,
  close,
  ...props
}: Props & {
  terms: SecondTerms | undefined
  failed: Error | null
  reason: string | undefined
  order: string
  renew: () => void
  close: () => void
}) {
  const { t, locale } = usePage()
  const command = useCommand('supplied')
  const offer = terms?.offer
  const uncertain = command.retryable
  const expired = useExpired(offer?.expiresAt ?? Infinity) && !uncertain
  const total = euro(offer?.maximumCents ?? 0, locale)
  const buy = () => {
    if (!offer) return
    const { id, priceVersion, maximumCents } = offer
    // Repeating the confirmation keeps the key, so nothing is ever bought twice.
    command.run(
      () => props.buy({ id, priceVersion, maximumCents, confirmed: true }, order),
      () => {
        close()
        props.stored.follow()
      },
    )
  }
  return (
    <div className="stack kd-buy" aria-busy={!terms && !failed}>
      <div className="kd-buy-body">
        {reason && (
          <Notice
            tone="amber"
            title={t('dsoLast')}
            description={reason}
            action={<MarketLink issue={props.stored.failed} />}
          />
        )}
        {terms && !offer && <Notice tone="teal" title={t('koAllCurrent')} />}
        {(offer || !terms) && !failed && <OrderPreview {...props} terms={terms} total={total} />}
        {offer && (
          <OwnLimit
            needed={offer.maximumCents}
            available={offer.remainingCents}
            fits={!offer.blocked}
            limit={limitOf([offer])}
            raised={renew}
          >
            <Notice tone="amber" title={t('koNoBudget')} />
          </OwnLimit>
        )}
        {failed && (
          <OwnLimit error={failed}>
            <LoadProblem error={failed} retry={renew} />
          </OwnLimit>
        )}
        {uncertain && <Notice tone="amber" title={t('koUncertain')} />}
        {command.error !== undefined && command.problemIn(close)}
      </div>
      <div className="actions end">
        <Button onClick={close}>{t(terms && !offer ? 'close' : 'cancel')}</Button>
        {!failed && (offer || !terms) && (
          <Button
            review={expired ? undefined : total}
            variant={offer?.blocked ? 'plain' : 'primary'}
            icon={command.pending || !terms ? 'loading' : 'refresh'}
            disabled={command.pending || !terms || !!offer?.blocked}
            onClick={expired ? renew : buy}
          >
            {expired ? t('ppRenew') : uncertain ? t('koRetry') : t('kdoFetchFor', { price: total })}
          </Button>
        )}
      </div>
    </div>
  )
}
