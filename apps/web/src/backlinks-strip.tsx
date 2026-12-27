import type { ReactNode } from 'react'
import { Share, Tap } from '@crawlfoundry/ui'
import type {
  BacklinkOrigin,
  BacklinkTable,
  BacklinkTableName,
  LinkKind,
  LinkPlace,
} from '@crawlfoundry/contracts/backlinks'
import { usePage, type Search } from './context.ts'
import { anchorLabels, kindTints, kindLabels, placeLabels } from './backlinks-rows.tsx'
import { authorityTone, number, percent } from './backlinks-state.ts'

// What the links have in common, above their list. Every bar filters it.

// tint names a colour of the area (backlinks-area.css).
export type Bar = { id: string; label: string; count: number; tint: string; hint?: string }

export function Bars({
  bars,
  chosen,
  pick,
  waiting = false,
}: {
  bars: Bar[]
  waiting?: boolean
  chosen: string | undefined
  pick: (id: string | undefined) => void
}) {
  const { t, locale } = usePage()
  const most = Math.max(...bars.map(({ count }) => count), 1)
  return (
    <div className="ln-bars">
      {bars.map(({ id, label, count, tint, hint }) => (
        <Tap
          key={id}
          on={chosen === id}
          disabled={waiting || (!count && chosen !== id)}
          title={[label, hint, t('lnClickFilters')].filter(Boolean).join('. ')}
          onClick={() => pick(chosen === id ? undefined : id)}
        >
          <span className="ln-clip">{label}</span>
          <span className="ln-bar" aria-hidden="true">
            <Share value={count ? Math.max(2, (100 * count) / most) : 0} className={'ln-t-' + tint} />
          </span>
          <b>{waiting ? '–' : number(count, locale)}</b>
        </Tap>
      ))}
    </div>
  )
}

export function Bands({
  bands,
  chosen,
  strong,
  pick,
}: {
  bands: number[]
  chosen: string | undefined
  strong: boolean
  pick: (band: string | undefined) => void
}) {
  const { t } = usePage()
  const most = Math.max(...bands, 1)
  return (
    <div className="ln-hist" role="group" aria-label={t('lnByAuthority')}>
      {bands.map((count, i) => {
        const id = String(i * 10)
        const label = t('lnBand', { from: i * 10, to: i === 9 ? 100 : i * 10 + 9, count })
        return (
          <Tap
            key={id}
            className={strong && i >= 6 ? 'lit' : ''}
            on={chosen === id}
            aria-label={label}
            title={label + '. ' + t('lnClickFilters')}
            onClick={() => pick(chosen === id ? undefined : id)}
          >
            <Share
              value={Math.max(count ? 4 : 0, (100 * count) / most)}
              size="height"
              className={'ln-t-' + authorityTone(i * 10)}
            />
            <small aria-hidden="true">{i % 2 ? '' : id}</small>
          </Tap>
        )
      })}
    </div>
  )
}

type StripChange = (patch: Partial<Search>) => void
export const sourceTints: Record<BacklinkOrigin, string> = {
  links: 'links',
  search: 'search',
  visits: 'visits',
}
export const linkKinds: LinkKind[] = ['follow', 'nofollow', 'ugc', 'sponsored']
export const linkPlaces: LinkPlace[] = ['content', 'footer', 'sidebar', 'navigation', 'header']
export const linkSources: BacklinkOrigin[] = ['links', 'search', 'visits']
export const sourceLabels = {
  links: 'b3SrcLinks',
  search: 'b3SrcSearch',
  visits: 'b3SrcVisits',
} as const
const anchorTints = {
  brand: 'info',
  topic: 'd2',
  url: 'd1',
  generic: 'none',
  empty: 'none',
} as const

// The quick filters of each list with their counts.
export function useLook(table: BacklinkTableName, data: BacklinkTable | undefined): Bar[] {
  const { t } = usePage()
  const count = (id: string) => data?.counts[id] ?? 0
  if (table === 'anchors')
    return (['brand', 'topic', 'url', 'generic', 'empty'] as const).map((id) => ({
      ...{ id, label: t(anchorLabels[id]), count: count(id), tint: anchorTints[id] },
    }))
  if (table === 'pages')
    return [
      {
        ...{ id: 'redirect', label: t('lnPageMoved'), tint: 'warn' },
        ...{ count: count('redirect'), hint: t('lnPageMovedHint') },
      },
      {
        ...{ id: 'broken', label: t('lnWithError'), tint: 'bad' },
        ...{ count: count('broken'), hint: t('lnWithErrorHint') },
      },
    ]
  const bars: Bar[] = [
    { id: 'new', label: t('b2New'), count: count('new'), tint: 'up' },
    { id: 'lost', label: t('b2Lost'), count: count('lost'), tint: 'bad' },
    // Not every list of domains knows where the links lead, so none found stays unsaid.
    ...(table === 'links' || count('broken')
      ? [
          {
            ...{ id: 'broken', label: t('lnIntoVoid'), tint: 'warn' },
            ...{ count: count('broken'), hint: t('lnWithErrorHint') },
          },
        ]
      : []),
    ...(table === 'domains'
      ? [
          {
            ...{ id: 'spam', label: t('lnSuspicious'), tint: 'warn' },
            ...{ count: count('spam'), hint: t('lnSpamHint') },
          },
        ]
      : []),
  ]
  // A list fetched for one part of the domain names no lost link and no spam value.
  return data ? bars.filter(({ id }) => data.counts[id] !== undefined) : bars
}

function Part({ title, side, children }: { title: string; side?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="ln-strip-head">
        <b>{title}</b>
        {side && <small className="sub">{side}</small>}
      </div>
      {children}
    </div>
  )
}

export function Strip({
  table,
  data,
  filter,
  change,
}: {
  table: BacklinkTableName
  data: BacklinkTable | undefined
  filter: string
  change: StripChange
}) {
  const { t, locale, search } = usePage()
  const look = useLook(table, data)
  const groups = data?.groups
  const pick = (id: string | undefined) => change({ filter: id })
  const frame = {
    'aria-label': t('lnInCommon'),
    'aria-busy': !data || undefined,
  }
  if (table === 'anchors' || table === 'pages') {
    const all = data?.counts.all ?? 0
    if (data && !all) return null
    const tiles = [{ id: 'all', label: t('b2All'), count: all, tint: 'd1' } as Bar, ...look]
    return (
      <section className="panel ln-look" {...frame}>
        {tiles.map(({ id, label, count, tint, hint }) => (
          <Tap
            key={id}
            on={filter === id}
            disabled={!count && filter !== id}
            title={[label, hint, id !== 'all' && t('lnClickFilters')].filter(Boolean).join('. ')}
            onClick={() => pick(id === 'all' || filter === id ? undefined : id)}
          >
            <span>{label}</span>
            <strong>{data ? number(count, locale) : '–'}</strong>
            <span className="ln-bar" aria-hidden="true">
              <Share value={all ? (100 * count) / all : 0} className={'ln-t-' + tint} />
            </span>
          </Tap>
        ))}
      </section>
    )
  }
  if (data && !groups) return null
  const kinds = groups?.kinds ?? {}
  const all = Object.values(kinds).reduce((sum, count) => sum + count, 0)
  const strong = data?.counts.strong
  const by = (key: 'blKind' | 'blPlace' | 'blOrigin') => (id: string | undefined) =>
    change({ [key]: id })
  const { origins } = groups ?? {}
  const waiting = !data
  return (
    <section className="panel ln-strip" {...frame}>
      <Part
        title={t('b2Authority')}
        side={
          strong !== undefined && (
            <Tap
              className="ln-strong"
              on={filter === 'strong'}
              disabled={!strong && filter !== 'strong'}
              title={t('lnStrongHint')}
              onClick={() => pick(filter === 'strong' ? undefined : 'strong')}
            >
              {t('lnStrongCount', { count: strong })}
            </Tap>
          )
        }
      >
        <Bands
          bands={groups?.bands ?? Array<number>(10).fill(0)}
          chosen={search.blBand}
          strong={filter === 'strong'}
          pick={(band) => change({ blBand: band as Search['blBand'] })}
        />
      </Part>
      <Part
        title={t('lnKind')}
        side={
          table === 'links' &&
          all > 0 &&
          t('lnNormalShare', { share: percent(kinds.follow ?? 0, all, locale) })
        }
      >
        <Bars
          waiting={waiting}
          bars={linkKinds.map((id) => ({
            ...{ id, label: t(kindLabels[id]), count: kinds[id] ?? 0, tint: kindTints[id] },
          }))}
          chosen={search.blKind}
          pick={by('blKind')}
        />
      </Part>
      <Part title={t('lnPlaceOnPage')}>
        <Bars
          waiting={waiting}
          bars={linkPlaces.map((id) => ({
            ...{ id, count: groups?.places[id] ?? 0 },
            ...{ label: t(placeLabels[id]), tint: 'd1' },
          }))}
          chosen={search.blPlace}
          pick={by('blPlace')}
        />
      </Part>
      {origins && (
        <Part title={t('lnKnownFrom')}>
          <Bars
            bars={linkSources.map((id) => ({
              ...{ id, label: t(sourceLabels[id]), count: origins[id] ?? 0, tint: sourceTints[id] },
            }))}
            chosen={search.blOrigin}
            pick={by('blOrigin')}
          />
        </Part>
      )}
      <Part title={t('lnLookFirst')}>
        <Bars waiting={waiting} bars={look} chosen={filter} pick={pick} />
      </Part>
    </section>
  )
}
