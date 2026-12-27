import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Icon, Segments, Select, SuggestField, type Suggestion } from '@crawlfoundry/ui'
import {
  areaGridSizes,
  buildAreaPoints,
  gridPointCount,
  mapsDepth,
  placeAttribution,
  projectPoint,
  type AreaGridSize,
  type AreaLocation,
  type Coordinate,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { Market } from '@crawlfoundry/contracts/keywords'
import { distance } from './area-distance.ts'
import { GhostRing, GridMap, type Pin } from './area-grid-map.tsx'
import { usualGrid, type Depth, type PlanDraft } from './area-draft.ts'
import type { Device } from './area-view.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import { useBusinesses } from './maps-business.tsx'

const unknownArea = { suggestion: false, region: null, district: null, country: null, postalCode: null }
export type Change = (next: Partial<PlanDraft>) => void

// Towns, postcodes and addresses, with a proposal for a slip of the pen. A place is always
// chosen from the list, typing alone never sets one.
export function PlaceSearch({
  value,
  profiles = false,
  change,
}: {
  value: Pick<PlanDraft, 'location' | 'home'>
  // Offers the saved businesses before anything is typed.
  profiles?: boolean
  change: (place: Pick<PlanDraft, 'location' | 'note' | 'home' | 'center'> | null) => void
}) {
  const { t, client, site, generation } = usePage()
  const [text, type] = useState(value.home ? value.location : '')
  const [phrase, look] = useState('')
  const chosen = value.home !== null
  useEffect(() => {
    const timer = window.setTimeout(() => look(chosen ? '' : text.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [text, chosen])
  const query = useQuery({
    queryKey: ['area-places', generation, site.workspaceId, site.accessRevision, phrase],
    queryFn: ({ signal }) => client.searchAreaLocations(phrase, signal),
    enabled: phrase.length > 1,
    placeholderData: (before) => before,
    retry: false,
    staleTime: 60_000,
  })
  const saved = useBusinesses(profiles)
  const own = (saved.data?.items ?? []).flatMap(({ name, address, position }) =>
    position ? [{ ...unknownArea, source: 'profile' as const, name, address, center: position }] : [],
  )
  const items: AreaLocation[] =
    phrase && !chosen ? (query.data?.items ?? []) : text || chosen ? [] : own.slice(0, 5)
  const guess = items.length > 0 && items.every(({ suggestion }) => suggestion)
  const nothing = !!phrase && !chosen && query.isSuccess && !query.isPlaceholderData && !items.length
  return (
    <div className="lr-find" data-sure={chosen}>
      <SuggestField
        label={t('lrPlaceField')}
        icon="place"
        value={text}
        change={(next) => {
          type(next)
          if (chosen) change(null)
        }}
        note={
          guess || nothing ? (
            <span className="lr-unknown">
              <Icon name="warning" />
              <span>
                <b>{t('lrUnknownPlace', { name: phrase })}</b>
                <small>
                  {guess
                    ? t('lrDidYouMean', { count: items.length })
                    : t(query.data?.reason === 'unavailable' ? 'lrPlacesMissing' : 'lrCheckSpelling')}
                </small>
              </span>
            </span>
          ) : undefined
        }
        suggestions={items.map((item, index) => placeRow(item, index, t('lrFromProfile')))}
        pick={(id) => {
          const item = items[Number(id)]
          if (!item) return
          type(item.name)
          change({
            ...{ location: item.name.slice(0, 64), note: noteOf(item), home: item.center },
            center: item.center,
          })
        }}
      />
      {chosen && <Icon name="done" />}
      {query.isError && phrase && <LoadProblem query={query} />}
    </div>
  )
}
const noteOf = ({ address, district, region, country, postalCode }: AreaLocation) =>
  [address ?? district ?? region, postalCode, !region && !address ? country : null]
    .filter(Boolean)
    .join(', ')
const placeRow = (item: AreaLocation, index: number, profile: string): Suggestion => ({
  id: String(index),
  label: item.name,
  detail: [
    item.source === 'profile' && profile,
    ...[item.address, item.district !== item.name && item.district, item.region, item.postalCode],
  ]
    .filter(Boolean)
    .join(' · '),
})

export function PlaceCredit() {
  const { locale, t } = usePage()
  return (
    <span className="lr-credit">
      <a href={placeAttribution.url} target="_blank" rel="noreferrer">
        {placeAttribution[locale]}
      </a>
      <a href={placeAttribution.license} target="_blank" rel="noreferrer">
        {t('lrLicence')}
      </a>
    </span>
  )
}

// The points that will be measured. The middle can be moved.
export function PlanMap({ draft, change }: { draft: PlanDraft; change?: Change | undefined }) {
  const { t, locale } = usePage()
  const { center, home, radiusM, grid } = draft
  if (!center) return <GhostRing>{t('lrGhost')}</GhostRing>
  const pins = buildAreaPoints(center, radiusM, grid).map((at, i): Pin => ({
    ...{ key: String(i), at, tone: 'spot' },
    label: distance(projectPoint(center, at).metres, locale),
  }))
  const off = home ? projectPoint(home, center).metres : 0
  const moved = off > 60
  const name = draft.business?.details.name ?? draft.location
  return (
    <GridMap
      label={t('lrMap')}
      center={center}
      radiusM={radiusM}
      pins={pins}
      inset={() => (change ? { top: 4, bottom: 70 } : { top: 4, bottom: 16 })}
      move={change && ((next: Coordinate) => change({ center: next }))}
    >
      {change && (
        <div className="lr-map-card lr-on-map" role="status">
          <Icon name="done" />
          <span>
            <b>{moved ? t('lrBeside', { distance: distance(off, locale), name }) : name}</b>
            {draft.note && <small>{draft.note}</small>}
          </span>
          {moved && (
            <Button variant="link" onClick={() => change({ center: home })}>
              {t('lrBackToMiddle')}
            </Button>
          )}
        </div>
      )}
    </GridMap>
  )
}

export function useGridText() {
  const { t, locale } = usePage()
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  const device = (devices: readonly Device[]) =>
    t(devices.length > 1 ? 'lrBothDevices' : devices[0] === 'desktop' ? 'kwDesktop' : 'kwMobile')
  const depth = (value: Depth, surface: LocalSurface) =>
    surface === 'maps'
      ? t('lrDepthMaps')
      : value === 10
        ? t('lrDepthOne')
        : t('lrDepthPages', { count: value / 10 })
  return {
    points: (draft: PlanDraft) =>
      t('lrPointsAround', {
        count: gridPointCount(draft.grid),
        radius: distance(draft.radiusM, locale),
      }),
    search: (draft: PlanDraft, surface: LocalSurface) =>
      [device(draft.devices), depth(draft.depth, surface), names.of(draft.market)]
        .filter(Boolean)
        .join(', '),
  }
}

// One line with everything technical. Most people never open it.
export function GridLine({
  draft,
  surface,
  open,
  show,
  change,
}: {
  draft: PlanDraft
  surface: LocalSurface
  open: boolean
  show: (open: boolean) => void
  change: Change
}) {
  const { t } = usePage()
  const text = useGridText()
  return (
    <div className="lr-set-line">
      {open ? (
        <span>
          <Button
            variant="link"
            icon="refresh"
            onClick={() =>
              change({ ...usualGrid(surface), ...(surface === 'maps' && { depth: mapsDepth }) })
            }
          >
            {t('lrReset')}
          </Button>
        </span>
      ) : (
        <>
          <Icon name="sliders" />
          <span>{text.points(draft) + ', ' + text.search(draft, surface)}</span>
        </>
      )}
      <Button variant="link" aria-expanded={open} onClick={() => show(!open)}>
        {t(open ? 'lrDone' : 'lrAdjust')}
      </Button>
    </div>
  )
}

const usualRadii = [1000, 2000, 5000, 10_000]
const usualSizes: AreaGridSize[] = ['ring9', '5x5', '7x7', '9x9']
const usualDepths: Depth[] = [10, 20, 30]
// An unusual value of an older plan stays selectable.
const including = <T extends string | number>(usual: readonly T[], value: T) =>
  usual.includes(value) ? usual : [...usual, value]

export function GridSettings({
  draft,
  surface,
  change,
}: {
  draft: PlanDraft
  surface: LocalSurface
  change: Change
}) {
  const { t, locale } = usePage()
  const maps = surface === 'maps'
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const sizes = areaGridSizes.filter((size) => including(usualSizes, draft.grid).includes(size))
  const device = draft.devices.length > 1 ? 'both' : (draft.devices[0] ?? 'mobile')
  return (
    <div className="lr-set">
      <PlanMap draft={draft} />
      <div className="lr-set-rows">
        <div>
          <span>{t('lrRadius')}</span>
          <Segments
            label={t('lrRadius')}
            value={String(draft.radiusM)}
            change={(value) => change({ radiusM: Number(value) })}
            options={including(usualRadii, draft.radiusM)
              .toSorted((a, b) => a - b)
              .map((value) => ({ value: String(value), label: distance(value, locale) }))}
          />
        </div>
        <div>
          <span>{t('lrPoints')}</span>
          <Segments<AreaGridSize>
            label={t('lrPoints')}
            value={draft.grid}
            change={(grid) => change({ grid })}
            options={sizes.map((value) => ({
              value,
              label: String(gridPointCount(value)) + (value === '3x3' ? ' (3 × 3)' : ''),
            }))}
          />
        </div>
        <div>
          <span>{t('kwDevice')}</span>
          <Segments<Device | 'both'>
            label={t('kwDevice')}
            value={device}
            change={(value) => change({ devices: value === 'both' ? ['mobile', 'desktop'] : [value] })}
            options={[
              { value: 'mobile', label: t('kwMobile') },
              { value: 'desktop', label: t('kwDesktop') },
              { value: 'both', label: t('lrBoth') },
            ]}
          />
        </div>
        {!maps && (
          <div>
            <span>{t('lrDepth')}</span>
            <Segments
              label={t('lrDepth')}
              value={String(draft.depth)}
              change={(value) => change({ depth: Number(value) as Depth })}
              options={including(usualDepths, draft.depth).map((value) => ({
                value: String(value),
                label: value === 10 ? t('lrDepthOne') : t('lrDepthTo', { page: value / 10 }),
              }))}
            />
          </div>
        )}
        <div>
          <span>{t('lrCountryLanguage')}</span>
          <span className="lr-two">
            <Select<Market['market']>
              label={t('kwMarket')}
              value={draft.market}
              change={(market) => change({ market })}
              options={marketNames(locale)}
            />
            <Select<Market['language']>
              label={t('kwLanguage')}
              value={draft.language}
              change={(language) => change({ language })}
              options={Market.shape.language.options.map((value) => ({
                value,
                label: languages.of(value) ?? value,
              }))}
            />
          </span>
        </div>
      </div>
    </div>
  )
}
