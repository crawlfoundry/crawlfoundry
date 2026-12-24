// What the keyword database shows and offers for one town or region.
import { Button, type SelectionAction } from '@crawlfoundry/ui'
import type {
  BulkFilter,
  KeywordId,
  KeywordRow,
  Library,
  Market,
} from '@crawlfoundry/contracts/keywords'
import { localVolumeLimit, type LocalVolumeClosed } from '@crawlfoundry/contracts/local-volume'
import { usePage, type Search } from './context.ts'
import { placeSearch } from './keyword-library-state.ts'
import { closedReason, LocalVolumeDialog, PlaceDialog, type Town } from './local-volume.tsx'
import type { ShownTown } from './local-volume-cells.tsx'
import { running, useLocalOrders, type LocalSource } from './local-volume-query.ts'
import type { Translate } from './messages.ts'
import { placeName } from './place-names.ts'
import { useSiteOptions } from './site-options.ts'

export function useLibraryTown(data: Library | undefined, saved: number) {
  const { t, locale, site, search } = usePage()
  const { data: options } = useSiteOptions()
  const mayBuy = site.canStart && !!options?.canBuy
  const { orders, check, closed } = useLocalOrders(mayBuy && saved > 0)
  const canBuy = mayBuy && closed === null
  // The answer names the town, so the previous rows keep their own while the next ones load.
  const place = data?.local?.place ?? null
  const home = { market: options?.market ?? 'DE', language: options?.language ?? 'de' } as const
  const start: Town = {
    market: search.kwMarket ?? home.market,
    language: search.kwLanguage ?? home.language,
    place,
  }
  const latest =
    place &&
    orders.find(
      (o) => o.place.code === place.code && o.market === start.market && o.language === start.language,
    )
  const town: ShownTown = {
    name: place ? placeName(place, locale) : t('lvGone'),
    country: new Intl.DisplayNames(locale, { type: 'region' }).of(start.market) ?? start.market,
    loading: !!latest && running(latest),
  }
  const chosen = search.kbPlace !== undefined && !!search.kwMarket && !!search.kwLanguage
  const open = data?.local?.states.open ?? 0
  const retired = !!data?.local?.retired
  return {
    ...town,
    ...{ town, home, start, canBuy, latest, check, open, retired },
    // Undefined without a town, also while its figures load.
    chosen: chosen ? town : undefined,
    // Why nothing new comes for this town. Only for people who could buy it.
    why: townStop(mayBuy && open > 0, retired, closed),
    buy: canBuy && !!place && !retired && open > 0,
  }
}
export function townStop(
  asked: boolean,
  retired: boolean,
  closed: LocalVolumeClosed | null | undefined,
) {
  if (!asked) return null
  return retired ? ('lvRetired' as const) : closed ? closedReason[closed] : null
}
export type LibraryTown = ReturnType<typeof useLibraryTown>

export function TownLoad({ town, offer, buy }: { town: LibraryTown; offer: boolean; buy: () => void }) {
  const { t, locale } = usePage()
  if (town.loading)
    return (
      <Button icon="loading" disabled>
        {t('lvBusy', { place: town.name })}
      </Button>
    )
  if (!offer) return null
  return (
    <Button variant="primary" icon="place" onClick={buy}>
      {t('lvLoad', {
        count: Math.min(town.open, localVolumeLimit).toLocaleString(locale),
        place: town.name,
      })}
    </Button>
  )
}

export function TownNote({
  data,
  town: { name, why },
  cpc,
}: {
  data: Library | undefined
  town: Pick<LibraryTown, 'name' | 'why'>
  cpc: boolean
}) {
  const { t, locale } = usePage()
  const since = data?.local?.since
  if (!since && !why) return null
  return (
    <p className="sub">
      {since && t('lvSince', { place: name, date: new Date(since).toLocaleDateString(locale) }) + ' '}
      {since && cpc && t('lvUsd') + ' '}
      {why && t(why, { place: name })}
    </p>
  )
}

// fixed: for the town of the table.
export type TownDialog = { kind: 'place' } | { kind: 'local'; source: LocalSource; fixed: boolean }
export function TownDialogs({
  dialog,
  home,
  start,
  retired,
  close,
  choose,
  ordered,
}: {
  dialog: TownDialog | { kind: string } | undefined
  home: Pick<Market, 'market' | 'language'>
  start: Town
  // Nothing new can be bought for the shown town, so the purchase asks for another.
  retired: boolean
  close: () => void
  choose: (next: Search) => void
  ordered: (place: string) => void
}) {
  const { locale, search } = usePage()
  if (dialog?.kind === 'place')
    return (
      <PlaceDialog
        home={home}
        start={start}
        named={search.kbPlace !== undefined}
        close={close}
        choose={(next) => {
          close()
          // Back at the country and language of the website the table is unfiltered again.
          const plain = !next.place && next.market === home.market && next.language === home.language
          choose(placeSearch(plain ? undefined : { ...next, place: next.place?.code }))
        }}
      />
    )
  if (!dialog || !('source' in dialog)) return null
  return (
    <LocalVolumeDialog
      start={retired ? { ...start, place: null } : start}
      fixed={dialog.fixed}
      source={dialog.source}
      close={close}
      done={(order) => {
        close()
        ordered(placeName(order.place, locale))
        // The table turns to the town that was just ordered.
        if (order.place.code !== search.kbPlace)
          choose(placeSearch({ ...order, place: order.place.code }))
      }}
    />
  )
}

// A purchase names its keywords, so single exceptions of a whole result do not fit.
export function townAction(
  t: Translate,
  load: ((source: LocalSource) => void) | undefined,
  picked: { all: boolean; except: KeywordId[]; filter: BulkFilter; rows: KeywordRow[]; count: number },
): SelectionAction[] {
  const { all, except, filter, rows, count } = picked
  if (!load || (all && except.length) || count > localVolumeLimit) return []
  return [
    {
      id: 'local',
      label: t('lvAction'),
      short: t('lvActionShort'),
      icon: 'place',
      priority: 1,
      run: () => load(all ? { kind: 'filter', filter } : { kind: 'ids', ids: rows.map((r) => r.id) }),
    },
  ]
}
