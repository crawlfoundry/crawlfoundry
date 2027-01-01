import { useState, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import type {
  CandidatePage,
  CandidateQuery,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { localVolumeLimit } from '@crawlfoundry/contracts/local-volume'
import type { Place } from '@crawlfoundry/contracts/market-places'
import { usePage } from './context.ts'
import { useRefresh, type Discovery } from './keyword-discovery-data.ts'
import { townStop } from './keyword-library-town.tsx'
import type { ShownTown } from './local-volume-cells.tsx'
import { running, useLocalOrders, type LocalSource } from './local-volume-query.ts'
import { LocalVolumeDialog, LocalVolumeNotice, PlaceDialog, type Town } from './local-volume.tsx'
import { placeName } from './place-names.ts'
import { useSiteOptions } from './site-options.ts'

export type ResearchTown = {
  // Undefined until the answer names the town, so earlier rows never carry a new name.
  place: Place | null | undefined
  shown: ShownTown | undefined
  choice: ReactNode
  button: ReactNode
  note: ReactNode
  notice: ReactNode
  dialog: ReactNode
  // Left out for people who cannot buy and for languages without local values.
  buy: ((source: LocalSource) => void) | undefined
}

// The town of a keyword search: its choice, its missing values and their purchase. A run
// has one country and language, so the address names the town alone.
export function useResearchTown(
  discovery: Discovery,
  run: RunSummary | undefined,
  page: CandidatePage | undefined,
  query: CandidateQuery,
  inform: (text: string) => void,
): ResearchTown {
  const { t, locale, search, go, path, site } = usePage()
  const options = useSiteOptions()
  const refresh = useRefresh(discovery)
  const [dialog, open] = useState<{ source?: LocalSource; fixed?: boolean }>()
  const language = run?.language === 'de' || run?.language === 'en' ? run.language : undefined
  const mayBuy = !!language && site.canStart && !!options.data?.canBuy
  const orders = useLocalOrders(mayBuy, refresh)
  const canBuy = mayBuy && orders.closed === null
  const nothing = { choice: null, button: null, note: null, notice: null, dialog: null }
  if (!run || !language) return { ...nothing, place: undefined, shown: undefined, buy: undefined }
  const { market } = run
  const local = page?.local
  const place = local?.place
  const name = place ? placeName(place, locale) : t('lvGone')
  const country = new Intl.DisplayNames(locale, { type: 'region' }).of(market) ?? market
  const latest = place
    ? orders.orders.find(
        (o) => o.place.code === place.code && o.market === market && o.language === language,
      )
    : undefined
  const loading = !!latest && running(latest)
  const start: Town = { market, language, place: place ?? null }
  const retired = !!local?.retired
  const why = townStop(mayBuy && !!local?.open, retired, orders.closed)
  const show = (code: number | undefined) =>
    go(
      path,
      {
        ...{ ...search, tcLook: 'keywords', kbPlace: code },
        ...{ kwSort: undefined, kwAsc: undefined, page: undefined },
      },
      true,
    )
  const close = () => open(undefined)
  function renderDialog() {
    if (!dialog) return null
    if (!dialog.source)
      return (
        <PlaceDialog
          locked
          start={start}
          named={search.kbPlace !== undefined}
          close={close}
          choose={(next) => {
            close()
            show(next.place?.code)
          }}
        />
      )
    return (
      <LocalVolumeDialog
        locked
        start={retired ? { ...start, place: null } : start}
        fixed={dialog.fixed}
        source={dialog.source}
        close={close}
        done={(order) => {
          close()
          orders.check()
          inform(t('lvStarted', { place: placeName(order.place, locale) }))
          if (order.place.code !== search.kbPlace) show(order.place.code)
        }}
      />
    )
  }
  function renderButton() {
    if (loading)
      return (
        <Button icon="loading" disabled>
          {t('lvBusy', { place: name })}
        </Button>
      )
    if (!canBuy || !place || retired || !local?.open || !run) return null
    return (
      <Button
        variant="primary"
        icon="place"
        onClick={() =>
          open({
            fixed: true,
            source: { kind: 'run', run: run.number, filter: { ...query, page: 1 } },
          })
        }
      >
        {t('lvLoad', {
          count: Math.min(local.open, localVolumeLimit).toLocaleString(locale),
          place: name,
        })}
      </Button>
    )
  }
  return {
    place,
    shown: local && { name, country, loading },
    choice: (
      <Button
        icon="place"
        aria-haspopup="dialog"
        title={t('lvPlace') + ': ' + (local ? name : country)}
        onClick={() => open({})}
      >
        <span className="table-place">{local ? name : country}</span>
      </Button>
    ),
    button: renderButton(),
    note:
      local?.since || why ? (
        <p className="sub kd-town-note">
          {local?.since &&
            t('lvSince', { place: name, date: new Date(local.since).toLocaleDateString(locale) }) +
              ' ' +
              t('lvUsd') +
              ' '}
          {why && t(why, { place: name })}
        </p>
      ) : null,
    notice: latest ? <LocalVolumeNotice order={latest} /> : null,
    dialog: renderDialog(),
    buy: canBuy ? (source) => open({ source }) : undefined,
  }
}
