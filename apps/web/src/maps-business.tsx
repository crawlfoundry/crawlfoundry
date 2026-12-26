import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Check, ChoiceCard, Dialog, Field, Loading, Notice, Select } from '@crawlfoundry/ui'
import {
  BusinessSearchConfig,
  findBusiness,
  hasOperator,
  localBusinessLimit,
  mapsDepth,
  readMapsReference,
  type AreaQuote,
  type AreaScheduleId,
  type BusinessSearch,
  type LocalBusiness,
  type LocalBusinessCommand,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import { Market, normalize } from '@crawlfoundry/contracts/keywords'
import type { Place } from '@crawlfoundry/contracts/market-places'
import { areaAmounts } from './area-quote-data.ts'
import { AreaQuoteView, useAreaConsent } from './area-quote.tsx'
import { RunProblem } from './area-run.tsx'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { placeKey, readMapsDetails } from './maps-data.ts'
import { PlaceField } from './place-field.tsx'
import { placeName } from './place-names.ts'
import { useBinned } from './trash-api.ts'

type Save = Extract<LocalBusinessCommand, { action: 'save' }>
type Picked = Omit<Save, 'action'>
type Choice = { key: string; details: Picked; note: string; saved?: LocalBusiness }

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

// Polls only while a search is under way.
export function useBusinesses(enabled = true) {
  const { client, site } = usePage()
  const [busy, setBusy] = useState(false)
  const query = useSiteQuery(
    ['maps-businesses'],
    async (signal) => {
      const page = await client.businesses(signal)
      if (page.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      setBusy(page.searches.some(active))
      return page
    },
    enabled,
  )
  useInterval(
    () => {
      query.refetch().catch(() => undefined)
    },
    busy ? 10_000 : null,
  )
  return query
}

function useInterval(run: () => void, every: number | null) {
  const latest = useRef(run)
  useEffect(() => {
    latest.current = run
  })
  useEffect(() => {
    if (every === null) return
    const timer = setInterval(() => latest.current(), every)
    return () => clearInterval(timer)
  }, [every])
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
  const [searching, search] = useState<string>()
  if (searching !== undefined)
    return (
      <SearchDialog
        text={searching}
        market={market}
        language={language}
        searches={query.data?.searches ?? []}
        back={() => search(undefined)}
        started={() => {
          search(undefined)
          query.refetch().catch(() => undefined)
        }}
      />
    )
  return (
    <Dialog title={t('amChoose')} closeLabel={t('close')} close={close}>
      <ResultPanel query={query}>
        {({ items, searches }) => (
          <Choices
            items={items}
            searches={searches}
            listings={listings}
            close={close}
            pick={pick}
            search={search}
            removed={(id) => {
              removed(id)
              query.refetch().catch(() => undefined)
            }}
          />
        )}
      </ResultPanel>
    </Dialog>
  )
}

function Choices({
  items,
  searches,
  listings,
  close,
  pick,
  search,
  removed,
}: {
  items: LocalBusiness[]
  searches: BusinessSearch[]
  listings: readonly MapsPlace[]
  close: () => void
  pick: (business: LocalBusiness) => void
  search: (text: string) => void
  removed: (id: LocalBusiness['id']) => void
}) {
  const { t, locale, client, site } = usePage()
  const { pending, run, problem } = useCommand()
  const binned = useBinned()
  const [text, setText] = useState('')
  const [name, setName] = useState('')
  const [selected, select] = useState(items.length === 1 ? 's' + items[0]?.id : '')
  const [latest] = searches
  const reference = readMapsReference(text)
  const linked = reference && readMapsDetails(text)
  // A link that names no single place must not be bought as a search for a name.
  const badLink = !reference && /^(?:https?:|www\.|0x)/i.test(text.trim())

  const facts = (place: MapsPlace) =>
    [
      place.address,
      place.category,
      place.rating?.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      place.reviews !== null && t('amReviews', { n: place.reviews }),
    ]
      .filter(Boolean)
      .join(' · ')
  const offered = (places: readonly MapsPlace[], prefix: string): Choice[] =>
    places.flatMap((place, index) => {
      const key = placeKey(place)
      if (!key || !place.name || findBusiness(items, place) >= 0) return []
      if (places.findIndex((other) => placeKey(other) === key) !== index) return []
      const { cid, placeId, address, position } = place
      return [
        {
          key: prefix + key,
          details: { cid, placeId, name: place.name, address, position },
          note: facts(place),
        },
      ]
    })
  const groups: { title: string; choices: Choice[] }[] = [
    {
      title: t('amSaved'),
      choices: items.map((item) => ({
        key: 's' + item.id,
        details: item,
        note: item.address ?? '',
        saved: item,
      })),
    },
    {
      title: latest ? t('amFoundFor', { phrase: latest.phrase, place: latest.place }) : '',
      choices: offered(latest?.places ?? [], 'f'),
    },
    { title: t('amFromMeasurement'), choices: offered(listings, 'm').slice(0, 20) },
  ].filter((group) => group.choices.length)
  const choice = groups.flatMap((group) => group.choices).find((row) => row.key === selected)

  function adopt(details: Picked) {
    let found: LocalBusiness | undefined
    run(
      async () => {
        const page = await client.changeBusiness({
          action: 'save',
          cid: details.cid,
          placeId: details.placeId,
          name: details.name,
          address: details.address,
          position: details.position,
        })
        if (page.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        found = page.items[findBusiness(page.items, details)]
        if (!found) throw new RequestError('conflict')
        return found.id
      },
      () => {
        if (found) pick(found)
      },
    )
  }
  function remove({ id, version, name }: LocalBusiness) {
    run(
      async () => {
        await client.changeBusiness({ action: 'remove', id, version })
        return id
      },
      () => {
        select('')
        binned({ kind: 'local.business', items: [id], name })
        removed(id)
      },
    )
  }
  const title = (name || linked?.name) ?? ''
  const ready = reference ? title.trim().length > 0 : choice !== undefined
  return (
    <div className="stack compact">
      <Field
        type="text"
        label={t('amLinkOrName')}
        placeholder={t('amLinkExample')}
        maxLength={2000}
        value={text}
        change={(value) => {
          setText(value)
          setName('')
        }}
      />
      {reference ? (
        <>
          <Field type="text" label={t('amName')} maxLength={120} value={title} change={setName} />
          <p className="sub">{t(linked?.position ? 'amLinkRead' : 'amLinkNoPosition')}</p>
        </>
      ) : badLink ? (
        <Notice tone="amber" title={t('amLinkUnclear')} description={t('amLinkHelp')} />
      ) : (
        text.trim().length > 1 && (
          <Button icon="search" disabled={pending} onClick={() => search(text)}>
            {t('amSearchPaid')}
          </Button>
        )
      )}
      {!reference && latest && active(latest) && (
        <div className="stack compact">
          <Loading label={t('amSearching', { phrase: latest.phrase, place: latest.place })} />
          <p className="sub">{t('amSearchWait')}</p>
        </div>
      )}
      {!reference && latest && !active(latest) && latest.run.state !== 'ready' && (
        <RunProblem report={latest.run} />
      )}
      {!reference && latest?.run.state === 'ready' && !latest.places.length && (
        <Notice title={t('amNothingFound', { phrase: latest.phrase, place: latest.place })} />
      )}
      {!reference &&
        groups.map((group) => (
          <fieldset key={group.title} className="stack compact am-choices" disabled={pending}>
            <legend>{group.title}</legend>
            {group.choices.map((row) => (
              <ChoiceCard
                key={row.key}
                name="maps-business"
                title={row.details.name}
                description={row.note}
                checked={selected === row.key}
                change={() => select(row.key)}
              />
            ))}
          </fieldset>
        ))}
      {!reference && choice?.saved && (
        <RemoveRow business={choice.saved} pending={pending} remove={remove} />
      )}
      {!reference && !groups.length && !text && !(latest && active(latest)) && (
        <p className="sub">{t('amNoneYet')}</p>
      )}
      {items.length >= localBusinessLimit && (
        <Notice tone="amber" title={t('amLimit', { n: localBusinessLimit })} />
      )}
      {problem}
      <div className="actions end">
        <Button variant="ghost" disabled={pending} onClick={close}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          disabled={pending || !ready}
          onClick={() => {
            if (reference)
              adopt({
                ...reference,
                name: title.trim(),
                address: null,
                position: linked?.position ?? null,
              })
            else if (choice?.saved) pick(choice.saved)
            else if (choice) adopt(choice.details)
          }}
        >
          {t('amAdopt')}
        </Button>
      </div>
    </div>
  )
}

function RemoveRow({
  business,
  pending,
  remove,
}: {
  business: LocalBusiness
  pending: boolean
  remove: (business: LocalBusiness) => void
}) {
  const { t } = usePage()
  return (
    <div className="feature-row split">
      <p className="sub">{t(business.tracked ? 'amRemoveLocked' : 'amRemoveNote')}</p>
      <Button variant="ghost" disabled={pending || business.tracked} onClick={() => remove(business)}>
        {t('amRemoveBusiness')}
      </Button>
    </div>
  )
}

// One paid lookup by name in one town. The town comes from the shared list, its
// code decides, because names of towns repeat.
function SearchDialog({
  text,
  market,
  language,
  searches,
  back,
  started,
}: {
  text: string
  market: Market['market']
  language: Market['language']
  searches: readonly BusinessSearch[]
  back: () => void
  started: () => void
}) {
  const { t, locale, client, linked } = usePage()
  const queries = useQueryClient()
  const { pending, run, problem, clear, retryable } = useCommand()
  const [phrase, setPhrase] = useState(text.trim())
  const [country, setCountry] = useState(market)
  const [place, setPlace] = useState<Place | null>(null)
  const [quote, setQuote] = useState<AreaQuote>()
  const { confirmed, setConfirmed, expired } = useAreaConsent(quote)
  const config = BusinessSearchConfig.safeParse({
    surface: 'maps',
    grid: 'point',
    place: place && { code: place.code, name: placeName(place, locale) },
    market: country,
    language,
    engine: 'google',
    keywords: [phrase.normalize('NFC')],
    devices: ['mobile'],
    depth: mapsDepth,
  })
  const operator = hasOperator(normalize(phrase))
  const running = config.success && searches.some((row) => active(row) && sameSearch(row, config.data))
  const plan = {
    cadence: 'weekly',
    maximumRuns: 1,
    firstAt: null,
    capPerRunCents: null,
    capTotalCents: null,
  } as const
  function edit(change: () => void) {
    change()
    setQuote(undefined)
    setConfirmed(false)
    clear()
  }
  function preview() {
    if (!config.success || operator || running) return
    const request = { config: config.data, ...plan }
    setConfirmed(false)
    run(
      async () => {
        setQuote(await client.previewAreaSchedule(request))
        return 'quote'
      },
      () => undefined,
    )
  }
  function buy() {
    if (
      !config.success ||
      !quote?.offerId ||
      quote.priceVersion === null ||
      quote.maximumCents === null ||
      quote.totalCents === null ||
      !confirmed
    )
      return
    const terms = {
      offerId: quote.offerId,
      priceVersion: quote.priceVersion,
      maximumCents: quote.maximumCents,
      totalCents: quote.totalCents,
      externalUsd: quote.externalUsd,
      totalExternalUsd: quote.totalExternalUsd,
      confirmed: true,
    } as const
    // The draft is saved once. A repeated confirmation names the same search, so an
    // unclear answer never buys a second one.
    let saved: { id: AreaScheduleId; version: number } | undefined
    run(
      async () => {
        saved ??=
          (await client.changeAreaSchedule({ action: 'save', config: config.data, ...plan })).item ??
          undefined
        if (!saved) throw new RequestError('conflict')
        await client.changeAreaSchedule({
          action: 'activate',
          id: saved.id,
          version: saved.version,
          maximumRuns: 1,
          firstAt: null,
          ...terms,
        })
        return saved.id
      },
      () => {
        queries.invalidateQueries({ queryKey: ['feature'] }).catch(() => undefined)
        started()
      },
    )
  }
  const price = quote && areaAmounts(quote, linked, locale).run
  const buyable = quote?.priced && quote.reason === null && price && !expired && !running
  return (
    <Dialog
      title={t('amSearchTitle')}
      closeLabel={t('close')}
      close={() => {
        if (!pending) back()
      }}
    >
      <div className="stack compact">
        <fieldset className="stack compact am-search" disabled={pending || retryable}>
          <legend className="sr">{t('amSearchTitle')}</legend>
          <Field
            type="text"
            label={t('amName')}
            maxLength={200}
            value={phrase}
            change={(value) => edit(() => setPhrase(value))}
          />
          <Select<Market['market']>
            label={t('kwMarket')}
            value={country}
            options={Market.shape.market.options.map((value) => ({ value, label: value }))}
            change={(value) =>
              edit(() => {
                setCountry(value)
                setPlace(null)
              })
            }
          />
          <PlaceField
            key={country}
            market={country}
            service="results"
            value={place}
            change={(value) => edit(() => setPlace(value))}
          />
        </fieldset>
        {operator && <Notice tone="amber" title={t('arOperator', { phrase: phrase.trim() })} />}
        {running && (
          <div className="stack compact">
            <Loading
              label={t('amSearching', {
                phrase: phrase.trim(),
                place: place ? placeName(place, locale) : '',
              })}
            />
            <p className="sub">{t('amSearchWait')}</p>
          </div>
        )}
        {quote && !running && (
          <AreaQuoteView
            quote={quote}
            icon="search"
            title={phrase}
            detail={place ? placeName(place, locale) : ''}
          />
        )}
        {buyable && <Check label={t('amConfirmOnce')} checked={confirmed} change={setConfirmed} />}
        {problem}
        <div className="actions end">
          <Button variant="ghost" disabled={pending} onClick={back}>
            {t('back')}
          </Button>
          {!retryable &&
            (buyable ? (
              <Button variant="primary" icon="search" disabled={pending || !confirmed} onClick={buy}>
                {t('amSearchFor', { price })}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={pending || !config.success || operator || running}
                onClick={preview}
              >
                {t(quote ? 'ppRenew' : 'arPricePreview')}
              </Button>
            ))}
        </div>
      </div>
    </Dialog>
  )
}
