import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Loading, Notice, SuggestField } from '@crawlfoundry/ui'
import type { Place, PlaceQuery, PlaceService } from '@crawlfoundry/contracts/market-places'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { placeName, placeSuggestion } from './place-names.ts'
import { SupplierLink } from './provider-link.tsx'

const failures = {
  unavailable: 'plNoAnswer',
  incomplete: 'plIncomplete',
  account: 'plAccount',
} as const

// Why nobody can load the list here.
const blocks = {
  connect: 'plBlockedConnect',
  account: 'plBlockedAccount',
  permission: 'plMissingHint',
} as const

// One field for the choice of a town or region. It loads the list of a country the
// first time someone needs it and names the reason whenever nothing can be chosen.
// An older list stays usable meanwhile.
export function PlaceField({
  market,
  service,
  value,
  change,
}: {
  market: PlaceQuery['market']
  // volume: local search volume. results: rankings and Maps.
  service: PlaceService
  value: Place | null
  change: (place: Place | null) => void
}) {
  const { t, locale, client, site, generation } = usePage()
  const cache = useQueryClient()
  const [text, setText] = useState(value ? placeName(value, locale) : '')
  const [phrase, setPhrase] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setPhrase(value ? '' : text.trim().slice(0, 100)), 200)
    return () => clearTimeout(timer)
  }, [text, value])

  const scope = ['places', generation, site.workspaceId, site.accessRevision, market, service]
  const state = useQuery({
    queryKey: [...scope, 'state'],
    queryFn: ({ signal }) => client.places({ market, for: service }, signal),
    refetchInterval: (query) => (query.state.data?.lists[service].state === 'requested' ? 4000 : false),
    retry: false,
  })
  const list = state.data?.lists[service]
  const found = useQuery({
    queryKey: [...scope, 'search', phrase],
    queryFn: ({ signal }) => client.places({ market, for: service, q: phrase }, signal),
    enabled: !!phrase && !!list?.usable,
    retry: false,
  })
  const request = useMutation({
    mutationFn: () => client.requestPlaces(market),
    onSuccess: (page) => cache.setQueryData([...scope, 'state'], page),
  })

  // Opening the choice marks the country. The server keeps the intervals and does
  // nothing while a list is current, so a missing or old one is asked for once. After a
  // failure without any list the person decides.
  const stopped = state.data?.service === 'stopped' || state.data?.service === 'missing'
  const due =
    !!state.data?.canLoad && !stopped && list?.retryAt === null && (list.state === 'none' || list.usable)
  const asked = useRef<string>(undefined)
  const { mutate } = request
  useEffect(() => {
    if (!due || asked.current === market) return
    asked.current = market
    mutate()
  }, [due, market, mutate])

  if (state.isError) return <Notice tone="red" title={t(errorLabel(state.error))} />
  if (!state.data || !list) return <Loading label={t('loading')} />
  if (!list.usable) {
    if (stopped) return <Notice tone="amber" title={t('plStopped')} description={t('plStoppedHint')} />
    if (request.isError) return <Notice tone="red" title={t(errorLabel(request.error))} />
    if (list.state === 'failed') {
      const later = list.retryAt !== null && list.retryAt > Date.now() ? list.retryAt : null
      return (
        <Notice
          tone="amber"
          title={t('plFailed')}
          description={
            <>
              {t(failures[list.reason ?? 'unavailable'])}
              {later && (
                <>
                  {' '}
                  {t('plRetryAt', {
                    time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(later),
                  })}
                </>
              )}
            </>
          }
          action={
            <>
              {list.reason === 'account' && <SupplierLink supplier="dataforseo" need="access" />}
              {state.data.canLoad && (
                <Button disabled={!!later || request.isPending} onClick={() => mutate()}>
                  {t('retry')}
                </Button>
              )}
            </>
          }
        />
      )
    }
    return list.state === 'requested' || due || request.isPending ? (
      <Notice icon="clock" title={t('plLoading')} description={t('plLoadingHint')} />
    ) : (
      <Notice
        tone="amber"
        title={t('plMissing')}
        description={t(blocks[state.data.blocked ?? 'permission'])}
      />
    )
  }
  const places = phrase ? (found.data?.places ?? []) : []
  const nothing = !!phrase && found.isSuccess && places.length === 0
  return (
    <>
      <div className="kd-query">
        <SuggestField
          inline
          icon="place"
          label={t('plField')}
          value={text}
          change={(next) => {
            setText(next)
            if (value) change(null)
          }}
          suggestions={places.map((place) => placeSuggestion(place, locale, t))}
          pick={(code) => {
            const place = places.find((item) => String(item.code) === code)
            if (!place) return
            setText(placeName(place, locale))
            change(place)
          }}
        />
      </div>
      {nothing && <p className="sub">{t('plNotFound')}</p>}
      {found.isError && <Notice tone="red" title={t(errorLabel(found.error))} />}
    </>
  )
}
