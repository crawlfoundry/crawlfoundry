import { useState } from 'react'
import { Button, Check, Dialog, Notice, Table } from '@crawlfoundry/ui'
import {
  directPurchaseCents,
  type AnalysisModule,
  type AnalysisPrices,
} from '@crawlfoundry/contracts/competitors'
import { reportKind } from '@crawlfoundry/contracts/market-reports'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import { marketWindow, priceOf, shortHost, type Line, type Side } from './competitors-data.ts'
import { Mark } from './competitors-chart.tsx'

// Market modules of the analysis as one matrix: a row per domain, a column per
// module, a box and the price in each cell. Prices come from the preview
// (/prices) without an offer. Offers are only made while buying, one checked
// cell after the other, and each is accepted right away, so opening the dialog
// again never adds open offers.

type Column = {
  module: AnalysisModule
  label:
    | 'caColHistory'
    | 'caColRivals'
    | 'caColTotals'
    | 'caColPages'
    | 'caColLinks'
    | 'caColLinkHistory'
    | 'caColGap'
    | 'caColLinkGap'
  own?: boolean
  rival?: boolean
}
const columns: Column[] = [
  { module: 'history', label: 'caColHistory' },
  { module: 'rivals', label: 'caColRivals', own: true },
  { module: 'totals', label: 'caColTotals' },
  { module: 'pages', label: 'caColPages' },
  { module: 'linkTotals', label: 'caColLinks' },
  { module: 'linkHistory', label: 'caColLinkHistory' },
  { module: 'gap', label: 'caColGap', rival: true },
  { module: 'linkGap', label: 'caColLinkGap', rival: true },
]
export const moduleNames = {
  totals: 'caModuleTotals',
  linkTotals: 'caModuleLinkTotals',
  pages: 'caModulePages',
  rivals: 'caModuleRivals',
  gap: 'caModuleGap',
  linkGap: 'caModuleLinkGap',
  history: 'caModuleHistory',
  linkHistory: 'caModuleLinkHistory',
} as const satisfies Record<AnalysisModule, string>

const keyOf = (line: Line) => [line.domain, line.module, line.rival ?? ''].join('|')

export type Stored = (line: Line) => string | undefined

export function useBuy({
  market,
  period,
  prices,
  sides,
  gapDomain,
  stored,
  done,
  before,
}: {
  market: Market
  period: { from: string }
  prices: AnalysisPrices | undefined
  sides: Side[]
  // The domain whose gaps against the others are bought.
  gapDomain: string | undefined
  stored: Stored
  done: (lines: Line[]) => void
  // Runs once before the first quote, such as marking the analysis opened.
  before?: (() => Promise<unknown>) | undefined
}) {
  const { t, locale, client } = usePage()
  const { run, pending, problem, clear } = useCommand('competitor-market')
  const [open, setOpen] = useState<Set<string>>()
  // Another request of the website (such as a rankings measurement) or the budget
  // holds the purchase back. The quote says so before anything is ordered.
  const [blocked, setBlocked] = useState<'budget' | 'offers'>()
  const { from, to } = marketWindow(period)

  // The cell of a domain and a column: its line, or undefined where it does not apply.
  function lineOf(side: Side, column: Column): Line | undefined {
    if (column.own && !side.own) return undefined
    if (column.rival) {
      if (!gapDomain || side.host === gapDomain) return undefined
      return { domain: gapDomain, module: column.module, rival: side.host }
    }
    return { domain: side.host, module: column.module }
  }
  const price = (line: Line) => priceOf(prices, [line])
  const cells = sides.flatMap((side) =>
    columns.flatMap((column) => {
      const line = lineOf(side, column)
      return line ? [{ side, column, line }] : []
    }),
  )
  const buyable = cells.filter((c) => !stored(c.line) && price(c.line) !== undefined)
  const shown = columns.filter((column) =>
    cells.some((c) => c.column === column && (stored(c.line) || price(c.line) !== undefined)),
  )

  function buy(lines: Line[]) {
    clear()
    setBlocked(undefined)
    run(
      async () => {
        await before?.()
        const ordered: Line[] = []
        let checkedBudget = false
        for (const [i, line] of lines.entries()) {
          const selection = {
            kind: reportKind(line.module),
            domain: line.domain,
            market,
            from,
            to,
            page: 1,
          }
          let quote
          try {
            quote = await client.quoteMarket({
              selection,
              refresh: false,
              report: { type: line.module, ...(line.rival && { rival: line.rival }) },
            })
          } catch (error) {
            // Only too many open offers keep a new one from being made.
            if (error instanceof RequestError && error.code === 'limit_reached')
              return { ordered, blocked: 'offers' as const }
            throw error
          }
          if (quote.domain !== line.domain || quote.kind !== selection.kind)
            throw new RequestError('forbidden')
          if (quote.documentId || quote.pending || !quote.maximumCents) {
            if (quote.pending) ordered.push(line)
            continue
          }
          // Everything still to buy must fit before the first module is bought.
          const rest = checkedBudget ? 0 : (priceOf(prices, lines.slice(i)) ?? 0)
          checkedBudget = true
          if (quote.availableCents < Math.max(rest, quote.maximumCents))
            return { ordered, blocked: 'budget' as const }
          try {
            await client.buyMarket({
              id: quote.id,
              priceVersion: quote.priceVersion,
              maximumCents: quote.maximumCents,
              confirmed: true,
              ...(quote.pricing && { externalUsd: quote.pricing.externalUsd }),
            })
          } catch (error) {
            if (error instanceof RequestError && error.code === 'limit_reached')
              return { ordered, blocked: 'budget' as const }
            throw error
          }
          ordered.push(line)
        }
        return { ordered, blocked: undefined }
      },
      (result) => {
        setOpen(undefined)
        setBlocked(result.blocked)
        // Whatever was ordered arrives without a reload.
        if (result.ordered.length) done(result.ordered)
      },
    )
  }

  // Small purchases start at once. From ten cents the matrix opens with the
  // modules of the button already checked.
  function start(lines: Line[]) {
    const wanted = lines.filter((l) => !stored(l) && price(l) !== undefined)
    const cents = priceOf(prices, wanted)
    if (cents === undefined || !wanted.length) return
    if (cents < directPurchaseCents) buy(wanted)
    else setOpen(new Set(wanted.map(keyOf)))
  }

  const checked = open ?? new Set<string>()
  const chosen = buyable.filter((c) => checked.has(keyOf(c.line))).map((c) => c.line)
  const sum = priceOf(prices, chosen) ?? 0
  const toggle = (lines: Line[], on: boolean) =>
    setOpen((set) => {
      const next = new Set(set)
      for (const line of lines) {
        if (on) next.add(keyOf(line))
        else next.delete(keyOf(line))
      }
      return next
    })

  const dialog = open && (
    <Dialog
      title={t('caConfirmTitle')}
      close={() => {
        if (!pending) setOpen(undefined)
      }}
      closeLabel={t('close')}
      dismissible={!pending}
    >
      <div className="ca-buy">
        <p className="sub">{t('caBuyText')}</p>
        <div className="ca-buy-grid">
          <Table caption={t('caConfirmTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('caDomain')}</th>
                {shown.map((column) => {
                  const lines = buyable.filter((c) => c.column === column).map((c) => c.line)
                  const all = lines.length > 0 && lines.every((l) => checked.has(keyOf(l)))
                  return (
                    <th key={column.module} scope="col">
                      <span className="ca-buy-head">
                        {lines.length > 0 && (
                          <Check
                            hiddenLabel
                            label={t('caBuyColumn', { module: t(column.label) })}
                            checked={all}
                            disabled={pending}
                            change={(on) => toggle(lines, on)}
                          />
                        )}
                        <span>{t(column.label)}</span>
                      </span>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {sides.map((side) => (
                <tr key={side.host} className={side.own ? 'ca-own' : undefined}>
                  <th scope="row">
                    <span className={'ca-domain' + (side.own ? ' own' : '')}>
                      <Mark side={side} />
                      <bdi className="ca-truncate" title={side.host}>
                        {shortHost(side.host)}
                      </bdi>
                      {side.own && <span className="ca-you">{t('caYou')}</span>}
                    </span>
                  </th>
                  {shown.map((column) => {
                    const line = lineOf(side, column)
                    const date = line && stored(line)
                    const cents = line && price(line)
                    return (
                      <td key={column.module}>
                        {!line ? (
                          <span className="ca-buy-none">–</span>
                        ) : date ? (
                          <span className="ca-buy-have" title={t('caBuyHaveHint')}>
                            {t('caBuyHave', { date: formatDay(date, locale, false) })}
                          </span>
                        ) : cents === undefined ? (
                          <span className="ca-buy-none">–</span>
                        ) : (
                          <span className="ca-buy-cell">
                            <Check
                              hiddenLabel
                              label={t('caBuyCell', {
                                domain: side.host,
                                module: t(moduleNames[column.module]),
                              })}
                              checked={checked.has(keyOf(line))}
                              disabled={pending}
                              change={(on) => toggle([line], on)}
                            />
                            <span>{euro(cents, locale)}</span>
                          </span>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
        {problem}
        <div className="ca-buy-foot">
          <span className="sub">
            {[market.market, market.language, t('kwDesktop')].join(' · ')} · {formatDay(from, locale)} –{' '}
            {formatDay(to, locale)}
          </span>
          <span className="ca-grow" />
          <span className="ca-buy-sum">
            {t('caConfirmTotal')} <strong>{euro(sum, locale)}</strong>
          </span>
          <Button disabled={pending} onClick={() => setOpen(undefined)}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'wallet'}
            disabled={pending || !chosen.length}
            onClick={() => buy(chosen)}
          >
            {t('caConfirmBuy', { price: euro(sum, locale) })}
          </Button>
        </div>
      </div>
    </Dialog>
  )
  // A running fetch shows on the button of the page, a failure here.
  const notice = (
    <>
      {!open && problem}
      {blocked && (
        <Notice
          tone="amber"
          icon="clock"
          title={t(blocked === 'offers' ? 'caTooManyOffers' : 'mlOverBudget')}
          action={<Button onClick={() => setBlocked(undefined)}>{t('close')}</Button>}
        />
      )}
    </>
  )
  return { start, busy: pending, blocked: !!blocked, dialog, notice }
}
