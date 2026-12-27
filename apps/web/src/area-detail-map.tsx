import { Button, Segments, Select } from '@crawlfoundry/ui'
import type { LocalSurface } from '@crawlfoundry/contracts/documents'
import { noReading, type Entry } from './area-detail-data.ts'
import { rankText, type SidePoint } from './area-detail-side.tsx'
import { distance } from './area-distance.ts'
import { Cross, type Pin } from './area-grid-map.tsx'
import { shortDay } from './area-places.tsx'
import { toneOf, type gridPoint, type Reading } from './area-view.ts'
import { usePage } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'

const directions = {
  ...{ Middle: 'lrMiddle', N: 'lrN', NNE: 'lrNNE', NE: 'lrNE', ENE: 'lrENE', E: 'lrE', ESE: 'lrESE' },
  ...{ SE: 'lrSE', SSE: 'lrSSE', S: 'lrS', SSW: 'lrSSW', SW: 'lrSW', WSW: 'lrWSW', W: 'lrW' },
  ...{ WNW: 'lrWNW', NW: 'lrNW', NNW: 'lrNNW' },
} as const satisfies Record<ReturnType<typeof gridPoint>['direction'], Label>
// Where a point lies. A square grid adds its distance, because several share a direction.
export function pointName(
  spot: ReturnType<typeof gridPoint>,
  square: boolean,
  t: Translate,
  locale: Locale,
) {
  const name = t(directions[spot.direction])
  if (!square || spot.direction === 'Middle') return name
  return name + ', ' + distance(spot.metres, locale)
}
function moveLook(
  move: NonNullable<SidePoint['move']>,
  t: Translate,
): Pick<Pin, 'tone' | 'text' | 'word'> {
  switch (move.kind) {
    case 'gap':
      return { tone: 'gap', text: '–' }
    case 'out':
      return { tone: 'out', text: <Cross /> }
    case 'new':
      return { tone: 'up', text: t('lrNew'), word: true }
    case 'lost':
      return { tone: 'down', text: t('lrLost'), word: true }
    case 'same':
      return { tone: 'flat', text: '0' }
    case 'up':
    case 'down':
      return {
        tone: move.kind,
        text: (move.kind === 'up' ? '+' : '−') + Math.abs(move.by),
      }
  }
}

export type Versus = 'who' | 'they'
type Look = {
  // What stands on the map: the own places, their changes, or a rival beside them.
  own: string
  rival: { name: string; spots: readonly Reading[]; versus: Versus } | undefined
  base: { at: number; spots: readonly Reading[] } | undefined
  quiet: boolean
}
export function pinOf(
  entry: SidePoint,
  { own, rival, base, quiet }: Look,
  t: Translate,
  locale: Locale,
): Pin {
  const said = (reading: Reading) => {
    const text = rankText(reading)
    return text ? t(text) : t('lrRankN', { rank: reading.rank ?? 0 })
  }
  const plain = ({ checked, rank }: Reading) => (checked === null ? '–' : (rank ?? <Cross />))
  const rank = said(entry)
  const label = entry.name + ': ' + rank
  const pin = { key: String(entry.index), at: entry, quiet, label }
  if (entry.waiting) return { ...pin, tone: 'wait' }
  if (rival) {
    const their = rival.spots[entry.index] ?? noReading
    const both = [own + ': ' + rank, rival.name + ': ' + said(their)]
    if (rival.versus === 'they')
      return {
        ...{ ...pin, tone: toneOf(their), text: plain(their) },
        label: [entry.name, ...both].join(' · '),
      }
    const lead = (their.rank ?? 1000) - (entry.rank ?? 1000)
    const text = (entry.rank ?? '–') + ':' + (their.rank ?? '–')
    return {
      ...{ ...pin, text, word: true, label: [entry.name + ': ' + text, ...both].join(' · ') },
      tone: lead > 0 ? 'up' : lead < 0 ? 'down' : 'flat',
    }
  }
  if (base && entry.move) {
    const was = t('lrOn', { date: shortDay(base.at, locale) })
    const look = moveLook(entry.move, t)
    const old = was + ': ' + said(base.spots[entry.index] ?? noReading)
    const change = typeof look.text === 'string' && look.tone !== 'gap' ? look.text : undefined
    return { ...pin, ...look, label: [label, change, old].filter(Boolean).join(' · ') }
  }
  return { ...pin, tone: toneOf(entry), text: plain(entry) }
}

// What the map shows, on the map itself.
export function MapTop({
  rival,
  versus,
  setVersus,
  end,
  bases,
  base,
  setBase,
  changes,
  showChanges,
}: {
  rival: string | undefined
  versus: Versus
  setVersus: (versus: Versus) => void
  end: () => void
  bases: readonly Entry[]
  base: Entry | undefined
  setBase: (id: string) => void
  changes: boolean
  showChanges: (on: boolean) => void
}) {
  const { t, locale } = usePage()
  if (rival)
    return (
      <div className="lr-map-top lr-on-map">
        <Segments<Versus>
          label={t('lrComparison')}
          value={versus}
          change={setVersus}
          options={[
            { value: 'who', label: t('lrWho') },
            { value: 'they', label: rival },
          ]}
        />
        <Button
          icon="close"
          className="icon-only"
          aria-label={t('lrEndComparison')}
          title={t('lrEndComparison')}
          onClick={end}
        />
      </div>
    )
  if (!base) return null
  return (
    <div className="lr-map-top lr-on-map">
      <Segments<'rank' | 'change'>
        label={t('lrShow')}
        value={changes ? 'change' : 'rank'}
        change={(next) => showChanges(next === 'change')}
        options={[
          { value: 'rank', label: t('lrRank') },
          { value: 'change', label: t('lrChange') },
        ]}
      />
      {changes && bases.length > 1 && (
        <Select
          label={t('lrCompareTo')}
          value={base.id}
          change={setBase}
          options={bases.map((entry) => ({
            value: entry.id,
            label: t('lrSinceLong', { date: shortDay(entry.at, locale) }),
          }))}
        />
      )}
    </div>
  )
}

export function Legend({
  surface,
  depth,
  gaps,
  look,
  changes,
}: {
  surface: LocalSurface
  depth: number
  gaps: boolean
  // The rival both are compared with.
  look: string | undefined
  changes: boolean
}) {
  const { t } = usePage()
  const items: [string, string][] = look
    ? [
        ['first', t('lrYouAhead')],
        ['out', t('lrTheyAhead', { name: look })],
        ['flat', t('lrNobodyAhead')],
      ]
    : changes
      ? [
          ['first', t('lrBetterLow')],
          ['flat', t('lrSame')],
          ['out', t('lrWorseLow')],
        ]
      : [
          ['first', t('lrRanks', { from: 1, to: 3 })],
          ['ten', t('lrRanks', { from: 4, to: 10 })],
          ...(depth > 10 ? [['low', t('lrRanks', { from: 11, to: depth })] as [string, string]] : []),
          [
            'out',
            surface === 'maps'
              ? t('lrNotInMaps')
              : depth <= 10
                ? t('lrNotOnPage')
                : t('lrNotUntil', { depth }),
          ],
        ]
  if (gaps && !look) items.push(['gap', t('lrWithoutResult')])
  return (
    <div className="lr-legend lr-on-map">
      {items.map(([tone, label]) => (
        <span key={label} className={tone}>
          <i />
          {label}
        </span>
      ))}
    </div>
  )
}
