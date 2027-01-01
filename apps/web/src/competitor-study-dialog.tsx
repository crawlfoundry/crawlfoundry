import { useEffect, useState } from 'react'
import {
  type StudyPlan,
  type StudyQuote,
  type StudyScope,
} from '@crawlfoundry/contracts/competitor-study'
import { Button, Dialog, Icon, Loading } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useStudyApi } from './competitor-study-api.ts'
import { missingModule, useStudyRefresh, type MissingPart } from './competitor-study-data.ts'
import { BuyLine, OrderPage, useOffers, type Row } from './domain-view-buy.tsx'
import { domainRequest } from './domain-view-purchase.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { marketChoices, marketKey } from './market-choices.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'

// The lists a comparison still lacks, in the usual window for purchases. What is missing is
// chosen, and everything can be left out.
export function StudyLists({
  scope: { host, market },
  missing,
  close,
  ordered,
}: {
  scope: StudyScope
  missing: StudyPlan['missing']
  close: () => void
  ordered: (parts: MissingPart[]) => void
}) {
  const { t, locale, site } = usePage()
  const [parts, choose] = useState<MissingPart[]>(missing)
  const [prices, keep] = useState<Partial<Record<MissingPart, number>>>({})
  const today = new Date().toISOString().slice(0, 10)
  const offers = useOffers(
    parts.map((part) => ({
      key: part,
      request: domainRequest(
        { domain: part === 'gap' ? site.domain : host, market, today },
        { module: missingModule[part], ...(part === 'gap' && { rival: host }) },
      ),
    })),
    'competitors',
  )
  // A list that is left out keeps the price it had.
  const known = missing.map((part) => offers.byLine.get(part)?.maximumCents)
  useEffect(() => {
    keep((before) => ({
      ...before,
      ...Object.fromEntries(
        missing.flatMap((part, i) => (known[i] === undefined ? [] : [[part, known[i]]])),
      ),
    }))
  }, [known.join()])
  const rows = missing.map((part): Row => {
    const quote = offers.byLine.get(part)
    return {
      ...{ key: part, name: t(`cyMissing_${part}`), quote, rows: quote?.rows },
      cents: prices[part],
    }
  })
  const place = marketChoices(locale).find(({ value }) => value === marketKey(market))?.label
  return (
    <OrderPage
      title={t('cyGetData')}
      name={host}
      facts={[place, t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop')].join(' · ')}
      offers={offers}
      selected={parts.length}
      close={close}
      done={(result) => {
        if (result === 'done') ordered(parts)
      }}
    >
      {({ locked, clear }) => (
        <div className="dv-order-lines">
          <ul>
            {rows.map((row) => {
              const part = row.key as MissingPart
              return (
                <BuyLine
                  key={part}
                  row={row}
                  checked={parts.includes(part)}
                  disabled={locked}
                  change={(on) => {
                    clear()
                    choose(on ? [...parts, part] : parts.filter((one) => one !== part))
                  }}
                />
              )
            })}
          </ul>
        </div>
      )}
    </OrderPage>
  )
}

const closed = {
  closed: 'cyWordingClosed',
  setup: 'kxSetup',
  limit: 'kxLimit',
  account: 'kxAccount',
  running: 'cyWordingRuns',
  reused: 'cyWordingReused',
} as const satisfies Record<Exclude<StudyQuote['status'], 'ready'>, Label>

// Better wording for the strategies of a finished run. The price comes from the server, and only
// the last button spends money.
export function WordingWindow({ id, close }: { id: string; close: () => void }) {
  const { t, locale } = usePage()
  const api = useStudyApi()
  const refresh = useStudyRefresh()
  const command = useCommand('competitor-study-wording')
  const language = locale.startsWith('de') ? 'de' : 'en'
  const query = useSiteQuery(['competitor-study-wording', id, language], () =>
    api.wordingPrice({ id, language }),
  )
  const { data } = query
  const offer = data?.status === 'ready' && !query.isFetching ? data.offer : null
  const expired = useExpired(offer?.expiresAt ?? Infinity)
  const renew = () => {
    command.clear()
    query.refetch().catch(() => undefined)
  }
  // Another price or a price of the past. The new one is asked for, never paid unseen.
  const changed = command.error instanceof RequestError && command.error.code === 'conflict'
  const price = offer ? euro(offer.maximumCents, locale) : ''
  const buy = () => {
    if (!offer || expired) return
    const { previewId, maximumCents } = offer
    command.run(
      () => api.wordingBuy({ id, language, previewId, maximumCents, confirmed: true }),
      () => {
        refresh().catch(() => undefined)
        close()
      },
    )
  }
  return (
    <Dialog title={t('cyWording')} close={close} closeLabel={t('close')} dismissible>
      <div className="stack cst-window">
        <p>{t('cyWordingText')}</p>
        {query.isError ? (
          <LoadProblem priceCheck query={query} />
        ) : !data || query.isFetching ? (
          <Loading label={t('loading')} />
        ) : offer ? (
          <Offer offer={offer} />
        ) : (
          data.status !== 'ready' && (
            <p className="cst-say" role="status">
              <Icon name="info" />
              {t(closed[data.status])}
            </p>
          )
        )}
        {changed || expired ? (
          <p className="cst-say" role="status">
            <Icon name="info" />
            {t('kxNewPrice')}
          </p>
        ) : (
          command.problem
        )}
        <div className="actions end">
          <Button disabled={command.pending} onClick={close}>
            {t(offer ? 'cancel' : 'close')}
          </Button>
          {changed || expired ? (
            <Button variant="primary" icon="refresh" onClick={renew}>
              {t('koReview')}
            </Button>
          ) : (
            offer && (
              <Button
                review={offer.previewId}
                variant="primary"
                icon={command.pending ? 'loading' : 'edit'}
                disabled={command.pending}
                onClick={buy}
              >
                {t('cyWordingBuy', { price })}
              </Button>
            )
          )}
        </div>
      </div>
    </Dialog>
  )
}
function Offer({ offer }: { offer: NonNullable<StudyQuote['offer']> }) {
  const { t, locale, site } = usePage()
  const own = offer.payer === 'supplier'
  const { connectPayer, ideas, supplierUsd, maximumCents } = offer
  const line = t('cyWordingLine', { count: ideas })
  return (
    <PurchasePreview
      icon="edit"
      title={line}
      detail={site.domain}
      total={euro(maximumCents, locale)}
      totalLabel={t('ppAtMost')}
      currency={own ? 'USD' : 'EUR'}
      lines={[
        {
          label: line,
          amount: euro(maximumCents, locale),
          usd: supplierUsd ?? undefined,
        },
      ]}
      payer={
        connectPayer
          ? t('kxConnectPayer', { name: connectPayer })
          : t(own ? 'ppOwnAccess' : 'ppBalanceOf', { name: site.organization })
      }
      available={offer.availableCents}
      expiresAt={offer.expiresAt}
      note={connectPayer ? t('kxConnectTerms') : undefined}
    />
  )
}
