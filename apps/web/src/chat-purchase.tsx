import { useState } from 'react'
import type { KeywordId, KeywordRow } from '@crawlfoundry/contracts/keywords'
import { Button } from '@crawlfoundry/ui'
import type { Wish } from './chat-wish.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { DataOrder } from './keyword-data-order.tsx'
import { OrderWindow, useKeywordOrders } from './keyword-orders.tsx'
import { useRankings } from './rankings-data.ts'
import { useMeasure } from './rankings-measure.tsx'

// The way from a suggestion into the window where a person sees the price and buys. The window
// is the one of the area, with what the answer selected.

function Ranks({ wish }: { wish: Extract<Wish, { kind: 'ranks' }> }) {
  const { t } = usePage()
  const measure = useMeasure(useRankings())
  const { selection, depth } = wish
  return (
    <>
      <Button
        variant="primary"
        icon={measure.busy ? 'loading' : undefined}
        disabled={measure.busy}
        onClick={() =>
          'ids' in selection
            ? measure.start.ids(selection.ids, undefined, depth)
            : measure.start.query(selection.query, undefined, depth)
        }
      >
        {t('chatBuyPrice')}
      </Button>
      {measure.elements}
    </>
  )
}

function Figures({ wish }: { wish: Extract<Wish, { kind: 'figures' }> }) {
  const { t } = usePage()
  const orders = useKeywordOrders(true)
  return (
    <DataOrder
      status={orders}
      request={wish.request}
      label={t('chatBuyPrice')}
      disabled={!orders.allowed && !orders.figures}
    />
  )
}

// Search results are ordered for whole rows, whose market and version the window shows.
const mostRows = 20
function Results({ wish: { ids } }: { wish: Extract<Wish, { kind: 'results' }> }) {
  const { t, client, site, go, href } = usePage()
  const orders = useKeywordOrders(true)
  const command = useCommand()
  const [rows, open] = useState<KeywordRow[]>()
  const library = { site: site.workspaceId }
  if (ids.length > mostRows)
    return (
      <Button
        variant="primary"
        href={href('/datenbank', library)}
        onClick={() => go('/datenbank', library)}
      >
        {t('chatOpen', { name: t('keywordLibrary') })}
      </Button>
    )
  const load = (id: KeywordId) => client.keyword(id, AbortSignal.timeout(20_000))
  return (
    <>
      <Button
        variant="primary"
        icon={command.pending ? 'loading' : undefined}
        disabled={command.pending || !orders.allowed}
        onClick={() =>
          command.run(
            () => Promise.all(ids.map(load)),
            (found) => open(found.map(({ entry }) => entry)),
          )
        }
      >
        {t('chatBuyPrice')}
      </Button>
      {rows && <OrderWindow status={orders} rows={rows} close={() => open(undefined)} />}
      {command.error !== undefined && command.problemIn(command.clear)}
    </>
  )
}

export function Purchase({ wish }: { wish: Wish }) {
  if (wish.kind === 'ranks') return <Ranks wish={wish} />
  if (wish.kind === 'results') return <Results wish={wish} />
  return <Figures wish={wish} />
}
