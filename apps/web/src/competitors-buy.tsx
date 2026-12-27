import { useLayoutEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Notice, Table } from '@crawlfoundry/ui'
import {
  directPurchaseCents,
  type AnalysisModule,
  type AnalysisPrices,
} from '@crawlfoundry/contracts/competitors'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { usePurchasePreference, type QuietPurchase } from './purchase-preference.ts'
import { formatDay } from './analytics-labels.ts'
import { QuoteTerms } from './domain-view-buy.tsx'
import { euro, shortPrice, usdCeiling } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { marketWindow, priceOf, shortHost, type Line, type Side } from './competitors-data.ts'
import { acceptAnalysis, buyAnalysis, keyOf, type PurchaseBlock } from './competitors-purchase.ts'
import { Mark } from './competitors-chart.tsx'
import { accessLost, useCutOrder } from './backlinks-purchase.tsx'

// Market modules of the analysis as one matrix: a row per domain, a column per
// module, a box and the price in each cell. Prices come from the preview
// (/prices) without an offer. Only the purchase button requests binding offers.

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

const blockedLabels = {
  budget: 'mlOverBudget',
  spending: 'spendingLimit',
  offers: 'caTooManyOffers',
  changed: 'koStale',
  stopped: 'dvBuyStopped',
  unclear: 'dvBuyUnclear',
} as const satisfies Record<PurchaseBlock, string>

export type Stored = (line: Line) => string | undefined

export function useBuy({
  market,
  period,
  prices,
  sides,
  gapDomain,
  stored,
  due,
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
  due: (line: Line) => boolean
  done: (lines: Line[]) => void
  // Runs once before the first quote, such as marking the analysis opened.
  before?: (() => Promise<unknown>) | undefined
}) {
  const { t, locale, client, site, feed, generation, linked } = usePage()
  const queries = useQueryClient()
  const { run, pending, problem, clear } = useCommand('competitor-market')
  const preference = usePurchasePreference()
  const [matrix, setMatrix] = useState<{ scope: string; selected: Set<string>; ordered?: Line[] }>()
  const [preview, setPreview] = useState<{
    scope: string
    lines: Line[]
    review: NonNullable<Awaited<ReturnType<typeof buyAnalysis>>['review']>
  }>()
  const [blocked, setBlocked] = useState<PurchaseBlock>()
  const [short, setShort] = useState<{ needed: number; available: number }>()
  const { from, to } = marketWindow(period)
  // Without the right to edit the page asks for no prices at all.
  const stop = useCutOrder('competitors', site.canStart && prices?.canManage)
  // Not the site revision or the price list: every delivered part changes both,
  // and the rest of a confirmed order would be dropped. Each quote is compared
  // with the price shown at the click.
  const scope = JSON.stringify([
    generation,
    site.workspaceId,
    site.organizationId,
    site.accessRevision,
    market,
    from,
    to,
    gapDomain,
    sides.map((s) => s.host),
  ])
  const open = matrix?.scope === scope ? matrix.selected : undefined
  const consent = open && preview?.scope === scope ? preview : undefined
  const ordered = open ? matrix?.ordered : undefined
  const ticket = useRef(0)
  useLayoutEffect(
    () => () => {
      ticket.current++
    },
    [scope],
  )

  function close() {
    if (pending) return
    ticket.current++
    clear()
    setMatrix(undefined)
    setPreview(undefined)
  }

  // The cell of a domain and a column: its line, or undefined where it does not apply.
  function lineOf(side: Side, column: Column): Line | undefined {
    if (column.own && !side.own) return undefined
    if (column.rival) {
      if (!gapDomain || side.host === gapDomain) return undefined
      return { domain: gapDomain, module: column.module, rival: side.host }
    }
    return { domain: side.host, module: column.module }
  }
  const price = (line: Line) => {
    if (ordered?.some((l) => keyOf(l) === keyOf(line))) return undefined
    if (stored(line) && !prices?.items.some((item) => item.refresh && keyOf(item) === keyOf(line)))
      return undefined
    return priceOf(prices, [line])
  }
  const cells = sides.flatMap((side) =>
    columns.flatMap((column) => {
      const line = lineOf(side, column)
      return line ? [{ side, column, line }] : []
    }),
  )
  const buyable = cells.filter((c) => due(c.line) && price(c.line) !== undefined)
  const shown = columns.filter((column) =>
    cells.some((c) => c.column === column && (stored(c.line) || price(c.line) !== undefined)),
  )

  function buy(lines: Line[], quiet?: QuietPurchase) {
    if (pending || !prices?.canBuy || !lines.length) return
    const requestId = ++ticket.current
    const active = () =>
      ticket.current === requestId &&
      feed.getSnapshot().generation === generation &&
      marketWindow(period).to === to
    clear()
    stop.clear()
    setBlocked(undefined)
    setShort(undefined)
    run(
      async () => {
        if (!active()) return
        try {
          if (consent) return await acceptAnalysis(consent.lines, consent.review, client, active)
          await before?.()
          const result = await buyAnalysis(
            { workspaceId: site.workspaceId, prices, lines, market, from, to },
            client,
            active,
            quiet,
          )
          // A lost right or another selection. The rest was not ordered.
          const lost = feed.getSnapshot().generation !== generation
          if (result.blocked && !active() && (lost || result.ordered.length)) stop.note()
          return result
        } catch (error) {
          if (accessLost(error)) stop.note()
          throw error
        }
      },
      (result) => {
        if (!active() || !result) return
        if (result.review) {
          setPreview({ scope, lines, review: result.review })
          return
        }
        setPreview(undefined)
        if (result.declined)
          setMatrix({ scope, selected: new Set(lines.map(keyOf)), ordered: result.ordered })
        else setMatrix(undefined)
        setBlocked(result.blocked)
        setShort(result.short)
        if (result.blocked === 'changed')
          queries
            .invalidateQueries({ queryKey: ['competitor-prices', generation, site.workspaceId] })
            .catch(() => undefined)
        if (result.ordered.length) done([...(ordered ?? []), ...result.ordered])
      },
    )
  }

  // Small purchases start at once. A changed offer always needs a new review.
  function start(lines: Line[]) {
    if (pending || open || !prices?.canBuy) return
    const wanted = lines.filter((l) => due(l) && price(l) !== undefined)
    const cents = priceOf(prices, wanted)
    if (cents === undefined || !wanted.length) return
    const quiet = preference.quietPurchase(cents)
    setPreview(undefined)
    if (!wanted.some(stored) && cents < directPurchaseCents && !blocked && quiet) buy(wanted, quiet)
    else setMatrix({ scope, selected: new Set(wanted.map(keyOf)) })
  }

  const checked = open ?? new Set<string>()
  const chosen = buyable.filter((c) => checked.has(keyOf(c.line))).map((c) => c.line)
  const sum = priceOf(prices, chosen) ?? 0
  function toggle(lines: Line[], on: boolean) {
    // A previous retry action belongs to the old selection only.
    ticket.current++
    clear()
    const selected = new Set(checked)
    for (const line of lines) {
      if (on) selected.add(keyOf(line))
      else selected.delete(keyOf(line))
    }
    setMatrix({ ...matrix, scope, selected })
  }

  const renewal = chosen.some(stored)
  const total =
    consent &&
    (consent.review.externalUsd === null || linked
      ? euro(consent.review.maximumCents, locale)
      : usdCeiling(consent.review.externalUsd, locale))
  const dialog =
    consent && total ? (
      <Dialog title={t('caRefresh')} close={close} closeLabel={t('close')} dismissible={!pending}>
        <div className="ca-buy">
          <Table caption={t('caRefresh')}>
            <tbody>
              {consent.review.offers.map(({ request, quote }, index) => {
                const line = consent.lines[index]!
                const rate = linked || !quote.maximumCents ? undefined : quote.pricing
                return (
                  <tr key={quote.id}>
                    <th scope="row">
                      {line.domain} · {t(moduleNames[line.module])} {line.rival}
                      {request.refresh && ' · ' + t('caRefresh')}
                    </th>
                    <td>
                      {rate ? (
                        <>
                          {t('ppBaseFee')} {shortPrice(rate.baseUsd, locale, 'USD')} + {quote.rows} ×{' '}
                          {shortPrice(rate.rowUsd, locale, 'USD')} ·{' '}
                          {usdCeiling(rate.externalUsd, locale)}
                        </>
                      ) : (
                        quote.rows
                      )}
                    </td>
                    <td>
                      {quote.pending
                        ? t('caRunning')
                        : quote.documentId
                          ? t('ppFree')
                          : euro(quote.maximumCents, locale)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
          <QuoteTerms review={consent.review} />
          {problem}
          <div className="ca-buy-foot">
            <span>
              {t('caConfirmTotal')} {total}
            </span>
            <Button disabled={pending} onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={pending || consent.review.short}
              onClick={() => buy(consent.lines)}
            >
              {consent.review.short
                ? t('mlOverBudget')
                : !consent.review.maximumCents
                  ? t('dvOpenView')
                  : t('caConfirmBuy', { price: total })}
            </Button>
          </div>
        </div>
      </Dialog>
    ) : (
      open && (
        <Dialog title={t('caConfirmTitle')} close={close} closeLabel={t('close')} dismissible={!pending}>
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
                            ) : date && (!due(line) || cents === undefined) ? (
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
                                {date && (
                                  <span>
                                    {t('caRenewAge', {
                                      days: Math.floor((Date.parse(to) - Date.parse(date)) / 86400000),
                                    })}
                                  </span>
                                )}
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
                {[
                  market.market,
                  market.language,
                  t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
                ].join(' · ')}{' '}
                · {formatDay(from, locale)} – {formatDay(to, locale)}
              </span>
              <span className="ca-grow" />
              <span className="ca-buy-sum">
                {t('caConfirmTotal')} <strong>{euro(sum, locale)}</strong>
              </span>
              <Button disabled={pending} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                icon={pending ? 'loading' : 'wallet'}
                disabled={pending || !chosen.length}
                onClick={() => buy(chosen)}
              >
                {renewal ? t('caReviewRefresh') : t('caConfirmBuy', { price: euro(sum, locale) })}
              </Button>
            </div>
          </div>
        </Dialog>
      )
    )
  // A running fetch shows on the button of the page, a failure here.
  const notice = (
    <>
      {!open && problem}
      {!blocked && stop.notice}
      {blocked && (
        <OwnLimit refused={blocked === 'spending'} {...short} close={() => setBlocked(undefined)}>
          <Notice
            tone="amber"
            icon="clock"
            title={t(blockedLabels[blocked])}
            action={<Button onClick={() => setBlocked(undefined)}>{t('close')}</Button>}
          />
        </OwnLimit>
      )}
    </>
  )
  return {
    start,
    busy: pending,
    blocked: blocked === 'budget',
    dialog,
    notice,
  }
}
