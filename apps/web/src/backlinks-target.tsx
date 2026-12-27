import { useState } from 'react'
import type { BacklinkTable, BacklinkTableName } from '@crawlfoundry/contracts/backlinks'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { targetText, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import { Button, Dialog, EmptyState, GhostTable } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import type { Locale, Translate } from './messages.ts'
import { useCommand } from './feature-state.tsx'
import { emptyDocs } from '@crawlfoundry/contracts/domain-view'
import type { TargetLine } from './domain-view-model.ts'
import { BuyDialog } from './domain-view-buy.tsx'
import { checkedTable, loadedText } from './export-backlinks.ts'
import { longDay, number, useBacklinks, type BacklinkTarget } from './backlinks-state.ts'
import { AimState, useAimText } from './target-fetch.tsx'
import { useTargetLists, type TargetAim } from './target-lists.ts'
import { useBinned } from './trash-api.ts'

// The link lists of one folder, page or host name: fetch, state and deletion.

const listOf = {
  domains: 'targetReferrers',
  links: 'targetLinks',
  anchors: 'targetLinks',
  pages: undefined,
} as const satisfies Record<BacklinkTableName, TargetLine['module'] | undefined>

// An earlier day shows what was saved then, so nothing is fetched there.
export function useTargetLinks(target: BacklinkTarget, market: Market | undefined) {
  const { domain, part, at } = target
  const lists = useTargetLists({
    domain,
    market,
    target: at ? undefined : part,
    group: 'backlinks',
    enabled: true,
  })
  const [order, setOrder] = useState<TargetLine[]>()
  const close = () => setOrder(undefined)
  return {
    ...lists,
    aimOf: (table: BacklinkTableName) => lists.aim(listOf[table]),
    buy: setOrder,
    dialog: order && market && (
      <BuyDialog
        surface="backlinks"
        shared={{
          domain,
          market,
          today: new Date().toISOString().slice(0, 10),
          docs: emptyDocs(),
          order,
          // The price of such a list comes with its offer.
          price: () => undefined,
          rowsOf: () => undefined,
          isDue: () => true,
          closeOrder: close,
          ordered: () => {
            close()
            lists.refresh()
          },
          refresh: lists.refresh,
        }}
      />
    ),
  }
}
export type TargetLinks = ReturnType<typeof useTargetLinks>

// Day of the saved list and how much of it the table counts.
export function standText(
  data: BacklinkTable,
  part: MarketTarget | undefined,
  t: Translate,
  locale: Locale,
): string {
  const { date, reported, excerpt, total } = data
  const shown = excerpt?.rows ?? total
  const amount = part
    ? date && loadedText(data, t, locale)
    : reported !== null && reported > shown && t('b2Excerpt', { count: number(reported, locale) })
  return [date && t('b2Stand', { date: longDay(date, locale) }), amount].filter(Boolean).join(' · ')
}

// Why a table shows no row. A folder or page without links leads back to the domain.
export function NoRows({
  data,
  part,
  withheld,
  columns,
  whole,
  aim,
  buy,
}: {
  data: BacklinkTable
  part: MarketTarget | undefined
  withheld: boolean
  columns: string[]
  whole: () => void
  aim: TargetAim | undefined
  buy: (lines: TargetLine[]) => void
}) {
  const { t, locale } = usePage()
  const text = useAimText()
  const { table } = data
  if (!part || data.counts.all || (!data.date && !aim))
    return (
      <p className="sub bl2-empty-list">
        {t(
          data.date
            ? 'b2NoRows'
            : withheld
              ? 'b2Withheld'
              : checkedTable(table, part) !== table
                ? 'tgNeedsLinks'
                : 'b2NoModule',
        )}
      </p>
    )
  const pages = table === 'pages'
  const state = aim?.status.state
  const running = state === 'running'
  const failed = state === 'failed'
  const nothing = data.partial
    ? t(pages ? 'tgNonePages' : 'tgNoneLinks', { count: number(data.loaded ?? 0, locale) })
    : t(pages ? 'tgNoPages' : 'tgNoLinks')
  return (
    <EmptyState
      state={running ? 'running' : failed ? 'failed' : 'filtered'}
      backdrop={<GhostTable label={t(('b2Table_' + table) as 'b2Table_domains')} columns={columns} />}
      title={
        running
          ? t('dvRunning')
          : failed
            ? t('dvEsFailed')
            : data.date
              ? nothing
              : t(aim?.withheld ? 'tgClosed' : 'dvNoData')
      }
      note={
        failed && aim ? (
          <>
            {text(aim)} <MarketLink issue={aim.status} />
          </>
        ) : aim?.withheld ? (
          t('tgWithheld')
        ) : undefined
      }
      action={
        <>
          {aim?.line && (
            <Button
              variant="primary"
              icon={failed ? 'refresh' : 'download'}
              title={t('tgFetchHint')}
              onClick={() => buy([aim.line!])}
            >
              {t(failed ? 'dvRetry' : 'dvFetch')}
            </Button>
          )}
          <Button onClick={whole}>{t('tgShowWhole')}</Button>
        </>
      }
    />
  )
}

// At the end of the tool line: fetch or state of the list, and its deletion.
export function TargetTools({
  data,
  target,
  links,
}: {
  data: BacklinkTable
  target: BacklinkTarget
  links: TargetLinks
}) {
  const { t, locale } = usePage()
  const api = useBacklinks()
  const command = useCommand('backlinks-target-remove')
  const binned = useBinned()
  const [asking, ask] = useState(false)
  const { part } = target
  const aim = links.aimOf(data.table)
  const { date, domain, fetched } = data
  // Only lists this website fetched itself are its own to delete.
  const removable = !!part && !!date && !!fetched && links.canBuy && links.own(fetched.type)
  return (
    <>
      {aim && !!data.counts.all && <AimState aim={aim} buy={links.buy} />}
      {removable && (
        <Button
          variant="ghost"
          icon="trash"
          title={t('tgRemove')}
          aria-label={t('tgRemove')}
          onClick={() => ask(true)}
        />
      )}
      {asking && removable && (
        <Dialog title={t('tgRemove')} close={() => ask(false)} closeLabel={t('close')}>
          <div className="bl3-confirm">
            <p>{t('tgRemoveText', { target: targetText(domain, part), date: longDay(date, locale) })}</p>
            <div className="bl2-detail-actions">
              <Button onClick={() => ask(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                icon="trash"
                disabled={command.pending}
                onClick={() =>
                  command.run(
                    () => api.removeCheck({ domain, date, target: part }),
                    ({ trash }) => {
                      binned({
                        kind: 'backlinks.snapshot',
                        entries: trash,
                        name: targetText(domain, part) + ', ' + longDay(date, locale),
                        count: 1,
                      })
                      ask(false)
                      links.refresh()
                    },
                  )
                }
              >
                {t('b3RemoveConfirm')}
              </Button>
            </div>
            {command.problem}
          </div>
        </Dialog>
      )}
    </>
  )
}
