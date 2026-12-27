import './local-rankings-window.css'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Field, Icon, Loading, Popover } from '@crawlfoundry/ui'
import {
  BusinessSearchConfig,
  findBusiness,
  hasOperator,
  listingKey,
  localBusinessLimit,
  mapsDepth,
  projectPoint,
  readMapsDetails,
  readMapsReference,
  type AreaSchedule,
  type BusinessSearch,
  type Coordinate,
  type LocalBusiness,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import { normalize, type Market } from '@crawlfoundry/contracts/keywords'
import type { Place } from '@crawlfoundry/contracts/market-places'
import { GhostRing, GridMap } from './area-grid-map.tsx'
import { Refusal, RunFailure, ShortLine } from './area-measure.tsx'
import { AreaQuoteView } from './area-quote.tsx'
import type { BusinessChoice } from './area-draft.ts'
import { consentOf, usePlanOffer } from './area-offer.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { PlaceField } from './place-field.tsx'
import { placeName } from './place-names.ts'
import { useBinned } from './trash-api.ts'

const active = ({ run }: BusinessSearch) => run.state === 'waiting' || run.state === 'running'

// The database compares the same four values before it accepts a search (jobs.search_key).
const sameSearch = (
  row: Pick<BusinessSearch, 'phrase' | 'placeCode' | 'market' | 'language'>,
  config: BusinessSearchConfig,
) =>
  row.phrase.normalize('NFC').toLowerCase() === config.keywords[0]?.normalize('NFC').toLowerCase() &&
  row.placeCode === config.place.code &&
  row.market === config.market &&
  row.language === config.language

// Looks again every five seconds while a search is under way.
export function useBusinesses(enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['maps-businesses'],
    async (signal) => {
      const page = await client.businesses(signal)
      if (page.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return page
    },
    enabled,
    ({ searches }) => searches.some(active),
  )
}

// Saves a listing as a business of this website. It costs nothing. A known one stays what it is.
export function useAdopt() {
  const { client, site } = usePage()
  const cache = useQueryClient()
  return async ({ saved, details }: BusinessChoice) => {
    if (saved) return saved
    const { cid, placeId, name, address, position } = details
    const page = await client.changeBusiness({
      ...{ action: 'save', cid, placeId, name, address, position },
    })
    if (page.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    const found = page.items[findBusiness(page.items, details)]
    if (!found) throw new RequestError('conflict')
    cache
      .invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes('maps-businesses') })
      .catch(() => undefined)
    return found
  }
}

export function BusinessDialog({
  market,
  language,
  listings,
  close,
  pick,
  removed,
}: {
  market: Market['market']
  language: Market['language']
  // Listings of the open measurement. Following one of them is free.
  listings: readonly MapsPlace[]
  close: () => void
  pick: (business: LocalBusiness) => void
  removed: (id: LocalBusiness['id']) => void
}) {
  const { t } = usePage()
  const query = useBusinesses()
  const adopt = useAdopt()
  const command = useCommand()
  const [choice, choose] = useState<BusinessChoice>()
  const take = () => {
    if (!choice) return
    let found: LocalBusiness | undefined
    command.run(
      async () => {
        const { id } = await adopt(choice)
        const page = await query.refetch()
        found = page.data?.items.find((item) => item.id === id)
      },
      () => {
        if (found) pick(found)
      },
    )
  }
  return (
    <Dialog
      title={t('lrChooseBusiness')}
      closeLabel={t('close')}
      close={close}
      dismissible={!command.busy}
      settled={!choice}
    >
      <div className="lr-business-window">
        <BusinessPane
          {...{ market, language, listings, choice, choose }}
          removed={(id) => {
            choose(undefined)
            removed(id)
          }}
        />
        {command.error !== undefined && (
          <p role="alert">
            <Refusal error={command.error} />
          </p>
        )}
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={command.busy ? 'loading' : undefined}
            disabled={!choice?.details.name.trim() || command.busy}
            onClick={take}
          >
            {t('lrAdopt')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

const looksLinked = (text: string) =>
  /^(?:https?:|www\.|0x|place_id:|maps\.|share\.google|goo\.gl|ChIJ)/i.test(text.trim()) ||
  /^\d{6,}$/.test(text.trim())

type Linked =
  | { kind: 'found'; choice: BusinessChoice }
  // A shared link that only carries a name.
  | { kind: 'name'; name: string }
// What a link means. The long form is read right here, a short one by the server.
function useLink(text: string) {
  const { client, site, generation } = usePage()
  const link = looksLinked(text) ? text.trim() : ''
  const known = link ? readMapsReference(link) : null
  const [settled, settle] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => settle(link), 300)
    return () => window.clearTimeout(timer)
  }, [link])
  const query = useQuery({
    queryKey: ['maps-link', generation, site.workspaceId, site.accessRevision, link],
    queryFn: ({ signal }) => client.resolveBusinessReference(link, signal),
    enabled: !!link && !known && settled === link,
    ...{ retry: false, staleTime: Infinity, refetchOnWindowFocus: false },
  })
  const choiceOf = (details: BusinessChoice['details']): Linked => ({
    kind: 'found',
    choice: { key: 'link:' + (listingKey(details) ?? ''), details },
  })
  if (!link) return { state: 'none' as const }
  if (known)
    return {
      state: 'ready' as const,
      result: choiceOf({ ...known, ...readMapsDetails(link), address: null }),
    }
  if (query.isError)
    return query.error instanceof RequestError && query.error.code === 'invalid_request'
      ? { state: 'bad' as const }
      : { state: 'error' as const, error: query.error }
  if (!query.data) return { state: 'pending' as const }
  const { data } = query
  return {
    state: 'ready' as const,
    result:
      data.kind === 'identity'
        ? choiceOf({
            ...{ cid: data.cid, placeId: data.placeId, name: data.name },
            ...{ position: data.position, address: null },
          })
        : ({ kind: 'name', name: [data.name, data.place].filter(Boolean).join(', ') } as Linked),
  }
}

type SearchTown = { market: string; place: Place | null }
function searchAt(
  searches: readonly BusinessSearch[],
  market: Market['market'],
  language: Market['language'],
  name: string,
  town?: SearchTown,
) {
  const local = searches.filter((row) => row.market === market && row.language === language)
  const matches = (row: BusinessSearch) => !name || normalize(row.phrase) === normalize(name)
  const previous = local.find(matches) ?? local[0]
  const place =
    town?.market === market
      ? town.place
      : previous
        ? {
            code: previous.placeCode,
            name: previous.place,
            town: previous.place,
            labelDe: null,
            region: null,
            kind: 'City' as const,
          }
        : null
  const nearby = local.filter((row) => row.placeCode === place?.code && matches(row))
  const latest = nearby[0]
  const ready = nearby.find((row) => row.run.state === 'ready')
  return { place, latest, ready }
}

const perPage = 3
const letters = 'ABC'
export function BusinessPane({
  market,
  language,
  listings,
  choice,
  choose,
  removed,
}: {
  market: Market['market']
  language: Market['language']
  listings: readonly MapsPlace[]
  choice: BusinessChoice | undefined
  choose: (choice: BusinessChoice | undefined) => void
  removed?: ((id: LocalBusiness['id']) => void) | undefined
}) {
  const { t, locale } = usePage()
  const query = useBusinesses()
  const [town, setTown] = useState<SearchTown>()
  const [text, type] = useState('')
  const [page, turn] = useState(1)
  const link = useLink(text)
  const linked = link.state === 'ready' ? link.result : undefined
  // A link that stands for a name goes on as if that name was typed.
  const name = linked?.kind === 'name' ? linked.name : looksLinked(text) ? '' : text.trim()
  const found = linked?.kind === 'found' ? linked.choice : undefined
  const chooser = useRef(choose)
  chooser.current = choose
  const foundKey = found?.key
  useEffect(() => {
    if (found) chooser.current(found)
    // The link decides once. A name typed for it stays.
  }, [foundKey])
  return (
    <ResultPanel query={query}>
      {({ items, searches }) => {
        const { place, latest, ready } = searchAt(searches, market, language, name, town)
        const running = latest && active(latest)
        const match = (value: string | null) =>
          !name || (value ?? '').toLowerCase().includes(name.toLowerCase())
        const offered = (places: readonly MapsPlace[]) =>
          places.flatMap((place): BusinessChoice[] => {
            const key = listingKey(place)
            if (!key || !place.name || findBusiness(items, place) >= 0) return []
            const { cid, placeId, address, position, category, rating, reviews } = place
            const details = { cid, placeId, name: place.name, address, position }
            return [{ key, details, category, rating, reviews }]
          })
        const results = ready ? offered(ready.places) : []
        const saved = items
          .filter((item) => match(item.name) || match(item.address))
          .map((item): BusinessChoice => ({ key: item.id, details: item, saved: item }))
        const others = offered(listings).filter(({ details }) => match(details.name))
        const seen = new Set<string>()
        const list = [...results, ...saved, ...others].filter(({ key }) => {
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
        const pages = Math.max(1, Math.ceil(list.length / perPage))
        const at = Math.min(page, pages)
        const shown = found ? [choice ?? found] : list.slice((at - 1) * perPage, at * perPage)
        const none = ready && !ready.places.length && !!name
        const date =
          ready &&
          t('lrAsOf', { date: new Intl.DateTimeFormat(locale).format(ready.run.at ?? ready.createdAt) })
        return (
          <div className="lr-business">
            <Field
              type="text"
              label={t('lrBusinessField')}
              placeholder={t('lrBusinessExample')}
              maxLength={2000}
              value={text}
              change={(next) => {
                type(next)
                turn(1)
                choose(undefined)
              }}
            />
            {name.length > 1 && !running && (
              <NameSearch
                key={market}
                {...{ name, market, language, searches, place }}
                setPlace={(place) => {
                  setTown({ market, place })
                  turn(1)
                  choose(undefined)
                }}
                again={!!ready}
              />
            )}
            {link.state === 'bad' ? (
              <div className="lr-none" role="status">
                <Icon name="link" />
                <h3>{t('lrBadLink')}</h3>
                <p>{t('lrBadLinkHelp')}</p>
                <Button icon="search" onClick={() => type('')}>
                  {t('lrByName')}
                </Button>
              </div>
            ) : link.state === 'error' ? (
              <p role="alert">
                <Refusal error={link.error} />
              </p>
            ) : (
              <div className="lr-shops">
                <div className="lr-shop-list">
                  {running && (
                    <div className="lr-searching">
                      <Loading
                        label={t('amSearching', { phrase: latest.phrase, place: latest.place })}
                      />
                      <small>{t('lrSearchWait')}</small>
                    </div>
                  )}
                  {latest && !active(latest) && latest.run.state !== 'ready' && !text && (
                    <RunFailure run={latest.run} />
                  )}
                  {link.state === 'pending' ? (
                    <Loading label={t('lrReadingLink')} />
                  ) : shown.length ? (
                    <>
                      <div className="lr-shop-head">
                        <b>
                          <span>
                            {t(
                              found ? 'lrLinkRead' : results.length ? 'lrWhichOne' : 'lrYourBusinesses',
                            )}
                          </span>
                          {!found && date && ' · ' + date}
                        </b>
                        {!found && pages > 1 && (
                          <span className="lr-pager">
                            <Button
                              variant="ghost"
                              icon="left"
                              className="icon-only"
                              aria-label={t('pagerPrevious')}
                              disabled={at < 2}
                              onClick={() => turn(at - 1)}
                            />
                            {t('lrPageOf', { page: at, pages })}
                            <Button
                              variant="ghost"
                              icon="right"
                              className="icon-only"
                              aria-label={t('pagerNext')}
                              disabled={at >= pages}
                              onClick={() => turn(at + 1)}
                            />
                          </span>
                        )}
                      </div>
                      <div role="radiogroup" aria-label={t('lrBusiness')} className="lr-cards">
                        {shown.map((row, i) => (
                          <BusinessCard
                            key={row.key}
                            row={row}
                            letter={shown.length > 1 ? letters[i] : undefined}
                            on={choice?.key === row.key}
                            pick={() => choose(row)}
                          />
                        ))}
                      </div>
                      {found && (
                        <Field
                          type="text"
                          label={t('lrBusinessName')}
                          maxLength={120}
                          value={choice?.details.name ?? found.details.name}
                          change={(value) =>
                            choose({ ...found, details: { ...found.details, name: value } })
                          }
                        />
                      )}
                      {removed && choice?.saved && !found && (
                        <RemoveSaved
                          business={items.find(({ id }) => id === choice.saved?.id)}
                          removed={removed}
                        />
                      )}
                    </>
                  ) : none ? (
                    <div className="lr-none" role="status">
                      <Icon name="search" />
                      <h3>{t('lrNothingFor', { name: ready.phrase })}</h3>
                      <p>
                        {t('lrNothingForHelp', { place: ready.place })} · {date}
                      </p>
                    </div>
                  ) : (
                    !running && <Ways />
                  )}
                  {items.length >= localBusinessLimit && (
                    <p className="lr-say">
                      <Icon name="warning" /> {t('amLimit', { n: localBusinessLimit })}
                    </p>
                  )}
                </div>
                <BusinessMap rows={shown} choice={choice} choose={choose} />
              </div>
            )}
          </div>
        )
      }}
    </ResultPanel>
  )
}

function Ways() {
  const { t } = usePage()
  const ways = [
    ['search', 'lrWayName', 'lrWayNameText'],
    ['link', 'lrWayLink', 'lrWayLinkText'],
    ['place', 'lrWayAddress', 'lrWayAddressText'],
  ] as const
  return (
    <div className="lr-ways">
      <b>{t('lrWays')}</b>
      <ul>
        {ways.map(([icon, title, text]) => (
          <li key={title}>
            <Icon name={icon} />
            <span>
              <b>{t(title)}</b>
              <small>{t(text)}</small>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function BusinessCard({
  row,
  letter,
  on,
  pick,
}: {
  row: BusinessChoice
  letter: string | undefined
  on: boolean
  pick: () => void
}) {
  const { t, locale } = usePage()
  const { details, category, rating, reviews } = row
  return (
    <Button variant="ghost" className="lr-shop" role="radio" aria-checked={on} onClick={pick}>
      {letter && <i>{letter}</i>}
      <span>
        <b>{details.name || t('lrUnnamed')}</b>
        {category && <small>{category}</small>}
        {details.address && <small>{details.address}</small>}
        {row.saved && !details.address && <small>{t('lrSaved')}</small>}
      </span>
      {rating != null ? (
        <span className="lr-stars">
          <Icon name="star" />
          <b>{rating.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</b>
          {reviews != null && <span className="sub">({reviews.toLocaleString(locale)})</span>}
        </span>
      ) : (
        !row.saved && (
          <span className="lr-stars sub" title={t('lrNoRating')}>
            ★ –
          </span>
        )
      )}
    </Button>
  )
}

// The proposals on a map, with the same letters as the cards.
function BusinessMap({
  rows,
  choice,
  choose,
}: {
  rows: readonly BusinessChoice[]
  choice: BusinessChoice | undefined
  choose: (choice: BusinessChoice) => void
}) {
  const { t } = usePage()
  const located = rows.flatMap((row, i) =>
    row.details.position ? [{ row, at: row.details.position, letter: letters[i] ?? '' }] : [],
  )
  const near = located.filter(({ row }) => row.key === choice?.key)
  const shown = near.length ? near : located
  if (!shown.length) return <GhostRing />
  const center: Coordinate = {
    lat: shown.reduce((sum, { at }) => sum + at.lat, 0) / shown.length,
    lon: shown.reduce((sum, { at }) => sum + at.lon, 0) / shown.length,
  }
  const reach = Math.max(900, ...shown.map(({ at }) => projectPoint(center, at).metres))
  return (
    <GridMap
      label={t('lrMap')}
      center={center}
      radiusM={reach}
      ring={false}
      chosen={choice?.key}
      pick={(key) => {
        const row = rows.find((entry) => entry.key === key)
        if (row) choose(row)
      }}
      pins={(near.length
        ? located.filter(({ at }) => projectPoint(center, at).metres < reach * 2)
        : shown
      ).map(({ row, at, letter }) => ({
        ...{ key: row.key, at, tone: 'letter' as const },
        text: rows.length > 1 ? letter : <Icon name="place" />,
        label: row.details.name,
      }))}
    />
  )
}

// Beside the chosen business only the icon stands, and its reason in the tooltip.
export function RemoveSaved({
  business,
  removed,
  brief = false,
}: {
  business: LocalBusiness | undefined
  removed: (id: LocalBusiness['id']) => void
  brief?: boolean
}) {
  const { t, client } = usePage()
  const cache = useQueryClient()
  const binned = useBinned()
  const command = useCommand(business?.id)
  if (!business) return null
  const { id, version, name, tracked } = business
  const note = t(tracked ? 'amRemoveLocked' : 'amRemoveNote')
  const remove = () =>
    command.run(
      () => client.changeBusiness({ action: 'remove', id, version }),
      () => {
        cache
          .invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes('maps-businesses') })
          .catch(() => undefined)
        binned({ kind: 'local.business', items: [id], name })
        removed(id)
      },
    )
  const button = { icon: 'trash', disabled: tracked || command.busy, onClick: remove } as const
  if (brief && command.error === undefined)
    return (
      <Button
        {...button}
        variant="ghost"
        className="icon-only"
        aria-label={t('lrDrop', { phrase: name })}
        title={note}
      />
    )
  return (
    <div className="lr-remove">
      <small>{command.error === undefined ? note : <Refusal error={command.error} />}</small>
      <Button {...button} variant="ghost">
        {t('lrRemove')}
      </Button>
    </div>
  )
}

// One paid lookup by name in one town. The town comes from the shared list, its code decides,
// because names of towns repeat. The button carries the highest price, one click buys it.
function NameSearch({
  name,
  market,
  language,
  searches,
  place,
  setPlace,
  again,
}: {
  name: string
  market: Market['market']
  language: Market['language']
  searches: readonly BusinessSearch[]
  place: Place | null
  setPlace: (place: Place | null) => void
  again: boolean
}) {
  const { t, locale, client } = usePage()
  const cache = useQueryClient()
  const command = useCommand()
  const config = BusinessSearchConfig.safeParse({
    ...{ surface: 'maps', grid: 'point', market, language, engine: 'google' },
    place: place && { code: place.code, name: placeName(place, locale) },
    ...{ keywords: [name.normalize('NFC')], devices: ['mobile'], depth: mapsDepth },
  }).data
  const operator = hasOperator(normalize(name))
  const running = !!config && searches.some((row) => active(row) && sameSearch(row, config))
  const plan = {
    ...({ cadence: 'weekly', maximumRuns: 1, firstAt: null } as const),
    ...{ capPerRunCents: null, capTotalCents: null },
  }
  const offer = usePlanOffer(config && !operator && !running ? { config, ...plan } : null)
  // The draft is saved once. A repeated confirmation names the same search, so an unclear answer
  // never buys a second one.
  const saved = useRef<{ key: string; id: AreaSchedule['id']; version: number }>(undefined)
  const consent = consentOf(offer)
  const buy = () => {
    if (!config || !consent) return
    const key = JSON.stringify(config)
    command.run(async () => {
      if (saved.current?.key !== key) {
        const { item } = await client.changeAreaSchedule({ action: 'save', config, ...plan })
        if (!item) throw new RequestError('conflict')
        saved.current = { key, id: item.id, version: item.version }
      }
      const { id, version } = saved.current
      await client.changeAreaSchedule({ action: 'activate', id, version, firstAt: null, ...consent })
      await cache.invalidateQueries({ queryKey: ['feature'] })
    })
  }
  return (
    <div className="lr-name-search">
      <PlaceField market={market} service="results" value={place} change={setPlace} />
      <span className="lr-priced">
        {offer.quote && offer.state !== 'short' ? (
          <Popover
            label={t('lrPriceDetails')}
            look="lr-price"
            face={
              <>
                {offer.run ? t('lrAtMost', { price: offer.run }) : t('lrUnpriced')}
                <Icon name="info" />
              </>
            }
          >
            <div className="lr-price-details">
              <AreaQuoteView
                quote={offer.quote}
                icon="search"
                title={name}
                detail={place ? placeName(place, locale) : ''}
              />
            </div>
          </Popover>
        ) : (
          <span className="lr-price sub">{t(place ? 'lrPricing' : 'lrTownFirst')}</span>
        )}
        {offer.state === 'expired' ? (
          <Button icon="refresh" onClick={offer.renew}>
            {t('lrRenew')}
          </Button>
        ) : (
          <Button
            icon={command.busy ? 'loading' : 'search'}
            disabled={!consent || command.busy}
            onClick={buy}
          >
            {t(again ? 'lrSearchAgain' : 'lrSearch')}
          </Button>
        )}
      </span>
      {operator && (
        <p className="lr-say" role="alert">
          <Icon name="warning" /> {t('arOperator', { phrase: name })}
        </p>
      )}
      {(command.error !== undefined || offer.state === 'error') && (
        <p role="alert">
          <Refusal priced error={command.error ?? offer.error} />
        </p>
      )}
      {offer.state === 'short' && offer.quote && <ShortLine quote={offer.quote} />}
    </div>
  )
}
