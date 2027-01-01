import { useState } from 'react'
import { Button, Table } from '@crawlfoundry/ui'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { partialLists, type WordLists, type Words } from './competitors-words-data.ts'
import { gapLines } from './competitors-gap.tsx'
import { DomainName, FetchButton, type Shared } from './competitors-parts.tsx'
import { OrderPage, useOffers } from './domain-view-buy.tsx'
import { Paged } from './paged.tsx'
import { euro, invoiceOf, Price } from './order-money.tsx'

// What the comparison lacks and how it gets it: the reason in words, the lists that can be
// fetched and the window with their binding price.

// The most rows one purchase of a list holds. A longer list never becomes whole.
export const listRows = 1000

// The lists a purchase helps with. A list that is longer than one purchase stays incomplete, so
// it is not offered again.
export const buyable = (lists: WordLists) =>
  lists.items.filter(
    ({ canBuy, state, missing, total }) =>
      canBuy && state !== undefined && state !== 'running' && (missing || (total ?? 0) <= listRows),
  )

// One sentence on why the numbers may be too low or a kind has none. Undefined: nothing is missing.
export function useGapReason(shared: Shared, words: Words) {
  const { t, locale } = usePage()
  const { found, shown } = words
  if (!found) return undefined
  const names = (domains: string[]) =>
    domains.length > 3
      ? t('cgAndMore', { names: domains.slice(0, 3).join(', '), count: domains.length - 3 })
      : domains.join(', ')
  if (found.unavailable === 'no_rivals') return t('cgNoRivals')
  if (found.missing.length)
    return t(shown === 'gap' ? 'cgMissingGap' : 'cgMissingList', {
      names: names(found.missing),
      count: found.missing.length,
    })
  // The own list says nothing about a competitor and the other way round.
  const partial = partialLists(found, shown)
  if (!partial.length) return undefined
  const saved = shown === 'gap' && partial.length === 1 && shared.keywordGaps.get(partial[0]!.domain)
  if (saved && saved.total != null)
    return t('cgPartialOf', {
      name: partial[0]!.domain,
      rows: saved.report.rows.length.toLocaleString(locale),
      total: saved.total.toLocaleString(locale),
    })
  return t('cgPartial', { names: names(partial.map(({ domain }) => domain)), count: partial.length })
}

// The purchase that closes the gap of this kind: the comparisons for the gap, also outdated ones,
// else the lists.
export function FetchMissing({
  shared,
  words,
  lists,
  open,
  first = false,
}: {
  shared: Shared
  words: Words
  lists: WordLists
  open: () => void
  // The one action in place of the rows.
  first?: boolean
}) {
  const { t, site } = usePage()
  if (!site.canStart || words.old) return null
  if (words.shown === 'gap') {
    const lines = gapLines(shared, shared.gapDomain, words.compared.slice(1))
    return lines.length ? (
      <FetchButton
        {...{ shared, lines, first }}
        domain={t('caKeywordGap')}
        label={t(first ? 'cgFetchLists' : 'cgFetchRest')}
      />
    ) : null
  }
  return buyable(lists).length ? (
    <Button
      variant={first ? 'primary' : 'ghost'}
      icon="download"
      className={first ? undefined : 'ca-fetch'}
      onClick={open}
    >
      {t(first ? 'cgFetchLists' : 'cgFetchRest')}
    </Button>
  ) : null
}

const today = () => new Date().toISOString().slice(0, 10)
export function ListsWindow({
  shared,
  lists,
  close,
  ordered,
}: {
  shared: Shared
  lists: WordLists
  close: () => void
  ordered: () => void
}) {
  const { t, locale } = usePage()
  // What stood here when it opened. A list that arrives meanwhile changes nothing below the hand.
  const [items] = useState(() => buyable(lists))
  const [day] = useState(today)
  const offers = useOffers(
    items.map(({ domain }) => ({
      key: domain,
      request: {
        selection: {
          ...{ kind: 'domainSnapshot', domain, market: shared.market },
          ...{ from: day, to: day, page: 1 },
        },
        refresh: false,
        rows: listRows,
      } satisfies QuoteMarket,
    })),
    'competitors',
  )

  const { byLine } = offers
  const amount = (quote: ReturnType<typeof byLine.get>) =>
    !quote ? (
      '–'
    ) : quote.documentId ? (
      t('ppFree')
    ) : (
      <Price invoice={quote.pricing && invoiceOf(quote.pricing, quote.rows)}>
        {euro(quote.maximumCents, locale)}
      </Price>
    )

  return (
    <OrderPage
      lists
      title={t('cgFetchLists')}
      name={t('cgListsText', { rows: listRows.toLocaleString(locale) })}
      facts={[
        shared.market.market,
        shared.market.language,
        t(shared.market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
        formatDay(day, locale),
      ].join(' · ')}
      offers={offers}
      selected={items.length}
      close={close}
      done={(result) => {
        ordered()
        if (result === 'done') close()
      }}
    >
      {({ trouble }) => (
        <Paged items={items} most={trouble ? 2 : 3}>
          {(shown) => (
            <div className="dv-buy">
              <Table caption={t('cgFetchLists')}>
                <thead>
                  <tr>
                    <th scope="col">{t('caDomain')}</th>
                    <th scope="col" className="number">
                      {t('caKeywordsCol')}
                    </th>
                    <th scope="col" className="number">
                      {t('dvBuyPrice')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ domain, side }) => {
                    const quote = byLine.get(domain)
                    return (
                      <tr key={domain}>
                        <th scope="row">{side ? <DomainName side={side} /> : <bdi>{domain}</bdi>}</th>
                        <td className="number">{quote?.rows.toLocaleString(locale) ?? '–'}</td>
                        <td className="number">{amount(quote)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </Table>
            </div>
          )}
        </Paged>
      )}
    </OrderPage>
  )
}
