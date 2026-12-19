import { useState } from 'react'
import { Button, Check, Dialog, Icon, Notice, Table } from '@crawlfoundry/ui'
import { isLinkModule, type OverviewModule } from '@crawlfoundry/contracts/domain-profile'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import type { Label } from './messages.ts'
import { blockNames, blocks, moduleDate } from './domain-view-data.ts'
import type { Line, Shared } from './domain-view-model.ts'
import { useProfileApi } from './domain-profile-api.ts'

export const moduleLabel = {
  ranked: 'dvModRanked',
  totals: 'dvModTotals',
  history: 'dvModHistory',
  pages: 'dvModPages',
  rivals: 'dvModRivals',
  gap: 'dvModGap',
  linkTotals: 'dvModLinkTotals',
  anchors: 'dvModAnchors',
  referrers: 'dvModReferrers',
  linkPages: 'dvModLinkPages',
  linkHistory: 'dvModLinkHistory',
  linkDays: 'dvModLinkDays',
  linkChanges: 'dvModLinkChanges',
} as const satisfies Record<OverviewModule, Label>

const keyOf = (line: Line) => line.module + (line.rival ? ':' + line.rival : '')

// One confirmation for every module of the domain overview: each line with its
// stand, rows and binding maximum, current modules free. Each checked module is
// quoted and bought on its own, so a failure never charges the rest.
export function BuyDialog({ shared }: { shared: Shared }) {
  const { t, locale, client } = usePage()
  const profile = useProfileApi()
  const { run, pending, problem, clear } = useCommand('domain-view-market')
  const initial = shared.order ?? []
  const [checked, setChecked] = useState(() => new Set(initial.map(keyOf)))
  const [blocked, setBlocked] = useState<'budget' | 'offers'>()
  const gaps = initial.filter((l) => l.module === 'gap')
  const lines: Line[] = [
    ...blockNames.flatMap((block) => blocks[block].map((module) => ({ module }))),
    ...gaps,
  ].filter(
    (l) => shared.price(l) !== undefined || !!(l.module !== 'gap' && moduleDate(shared.docs, l.module)),
  )
  const due = (l: Line) => isDue(shared, l)
  const chosen = lines.filter((l) => checked.has(keyOf(l)) && due(l) && shared.price(l) !== undefined)
  const sum = chosen.reduce((s, l) => s + (shared.price(l) ?? 0), 0)
  if (!shared.order) return null

  function buy(list: Line[]) {
    clear()
    setBlocked(undefined)
    run(
      async () => {
        // The overview counts as opened by its own fetch from the first order on.
        await profile.opened({ domain: shared.domain, surface: 'domainOverview' })
        const ordered: Line[] = []
        let checkedBudget = false
        for (const [i, line] of list.entries()) {
          const selection = {
            kind: isLinkModule(line.module) ? ('marketLinks' as const) : ('domainSnapshot' as const),
            domain: shared.domain,
            market: shared.market,
            from: shared.today,
            to: shared.today,
            page: 1,
          }
          let quote
          try {
            quote = await client.quoteMarket({
              selection,
              refresh: true,
              ...(line.module !== 'ranked' && {
                report: { type: line.module, ...(line.rival && { rival: line.rival }) },
              }),
            })
          } catch (error) {
            if (error instanceof RequestError && error.code === 'limit_reached')
              return { ordered, blocked: 'offers' as const }
            throw error
          }
          if (quote.domain !== shared.domain || quote.kind !== selection.kind)
            throw new RequestError('forbidden')
          if (quote.documentId || quote.pending || !quote.maximumCents) {
            if (quote.pending) ordered.push(line)
            continue
          }
          // Everything still to buy must fit before the first module is bought.
          const rest = checkedBudget ? 0 : list.slice(i).reduce((s, l) => s + (shared.price(l) ?? 0), 0)
          checkedBudget = true
          if (quote.availableCents < Math.max(rest, quote.maximumCents))
            return { ordered, blocked: 'budget' as const }
          const confirm = {
            id: quote.id,
            priceVersion: quote.priceVersion,
            maximumCents: quote.maximumCents,
            confirmed: true as const,
            ...(quote.pricing && { externalUsd: quote.pricing.externalUsd }),
          }
          // A lost reply is sent again with the same ID. The server books one
          // order per ID, so a repeat never charges twice.
          for (let attempt = 0; ; attempt++) {
            try {
              await client.buyMarket(confirm)
              break
            } catch (error) {
              if (error instanceof RequestError && error.code === 'limit_reached')
                return { ordered, blocked: 'budget' as const }
              const lost =
                error instanceof RequestError &&
                (error.code === 'network' || error.code === 'unavailable')
              if (!lost || attempt >= 2) throw error
              await new Promise((done) => setTimeout(done, 1500 * (attempt + 1)))
            }
          }
          ordered.push(line)
        }
        return { ordered, blocked: undefined }
      },
      (result) => {
        setBlocked(result.blocked)
        if (!result.blocked) shared.ordered()
        else shared.refresh()
      },
    )
  }

  const rows = lines.map((line) => {
    const date =
      line.module === 'gap'
        ? shared.docs.gaps.get(line.rival ?? '')?.date
        : moduleDate(shared.docs, line.module)
    const cents = shared.price(line)
    const open = due(line)
    return { line, date, cents, open }
  })
  // Only what can be bought is a row. Current parts are one line, named in its tooltip.
  const buyable = rows.filter((r) => r.open && r.cents !== undefined)
  const reused = rows.filter((r) => !r.open && r.date)
  const reusedDays = [...new Set(reused.map((r) => r.date!))].sort()
  const name = (line: Line) => t(moduleLabel[line.module]) + (line.rival ? ' · ' + line.rival : '')
  return (
    <Dialog
      title={t('dvBuyTitle', { domain: shared.domain })}
      close={() => !pending && shared.closeOrder()}
      closeLabel={t('close')}
      dismissible={!pending}
    >
      <div className="dv-buy">
        <Table caption={t('dvBuyTitle', { domain: shared.domain })}>
          <thead>
            <tr>
              <th scope="col">{t('dvBuyModule')}</th>
              <th scope="col" className="number">
                {t('dvBuyRows')}
              </th>
              <th scope="col" className="number">
                {t('dvBuyPrice')}
              </th>
            </tr>
          </thead>
          <tbody>
            {buyable.map(({ line, cents }) => (
              <tr key={keyOf(line)}>
                <th scope="row">
                  <Check
                    label={name(line)}
                    checked={checked.has(keyOf(line))}
                    disabled={pending}
                    change={(on) =>
                      setChecked((set) => {
                        const next = new Set(set)
                        if (on) next.add(keyOf(line))
                        else next.delete(keyOf(line))
                        return next
                      })
                    }
                  />
                </th>
                <td className="number">{rowsOf(shared, line)}</td>
                <td className="number">{euro(cents ?? 0, locale)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
        {reused.length > 0 && (
          <p
            className="sub dv-buy-reused"
            title={reused.map((r) => name(r.line) + ' · ' + formatDay(r.date!, locale)).join('\n')}
          >
            <Icon name="check" />
            {reusedDays.length === 1
              ? t('dvBuyReused', { count: reused.length, date: formatDay(reusedDays[0]!, locale) })
              : t('dvBuyReusedSince', { count: reused.length, date: formatDay(reusedDays[0]!, locale) })}
          </p>
        )}
        {problem}
        {blocked && (
          <Notice
            tone="amber"
            icon="clock"
            title={t(blocked === 'offers' ? 'caTooManyOffers' : 'mlOverBudget')}
          />
        )}
        <div className="dv-buy-foot">
          <span className="sub">
            {[shared.market.market, shared.market.language].join(' · ')} ·{' '}
            {formatDay(shared.today, locale)}
          </span>
          <span className="dv-grow" />
          <span className="dv-buy-sum" title={t('dvBuyTerms')}>
            {t('dvBuyMax')} <strong>{euro(sum, locale)}</strong>
            <Icon name="info" />
          </span>
          <span className="dv-buy-actions">
            <Button disabled={pending} onClick={shared.closeOrder}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              icon={pending ? 'loading' : 'wallet'}
              disabled={pending || !chosen.length}
              onClick={() => buy(chosen)}
            >
              {t('dvBuyConfirm', { price: euro(sum, locale) })}
            </Button>
          </span>
        </div>
      </div>
    </Dialog>
  )
}

function isDue(shared: Shared, line: Line) {
  return shared.isDue(line)
}
function rowsOf(shared: Shared, line: Line) {
  return shared.rowsOf(line)?.toLocaleString() ?? '–'
}
