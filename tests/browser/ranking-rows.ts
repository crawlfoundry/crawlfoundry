import type { RankingRow } from '@crawlfoundry/contracts/rankings'

export const domain = 'garten.example'
export const rivals = ['rosenhof.example', 'pflanzenwelt.example', 'gartenzeit.example', 'beet.example']
export const words = [
  'schneiden',
  'düngen',
  'pflanzen',
  'kaufen',
  'sorten',
  'krankheiten',
  'überwintern',
  'umtopfen',
]
export const day = 86400000
export const cents = 3
// Own provider access: USD per keyword at Top 100 and the operator's rate.
export const usdEach = 0.002
export const eurPerUsd = 0.9
export const now = Date.now()
export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const uuid = (i: number) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
export const empty = { up: 0, down: 0, unchanged: 0, new: 0, lost: 0, first: 0, unknown: 0 }
type Range = { min?: number; max?: number }
export type Body = {
  period?: { from: string; to: string }
  filter?: { device?: string; search?: string; list?: string; ids?: string[] }
  status?: string | undefined
  by?: string
  columns?: number
  type?: string
  changed?: boolean
  relation?: string
  gap?: string
  conflicted?: boolean
  measurement?: string | undefined
  count?: number
  depth?: number
  band?: string
  url?: string
  flag?: string | undefined
  position?: Range
  volume?: Range
  change?: Range
  excludePhrase?: string
  excludeUrl?: string
  lists?: string[] | undefined
  locations?: (string | null)[] | undefined
  topics?: (string | null)[] | undefined
  facets?: boolean
  sort?: string
  desc?: boolean
  page?: number
  pageSize?: number
  baseline?: string
  limit?: number
  selection?: { ids?: string[]; query?: Body }
  orderId?: string
  name?: string
  id?: string
  version?: number
  state?: Record<string, unknown>
  domain?: string
  label?: string | null
}
export const inRange = (value: number | null, range: Range | undefined) =>
  !range ||
  (value !== null &&
    (range.min === undefined || value >= range.min) &&
    (range.max === undefined || value <= range.max))

// Observed keywords without a measurement: never measured or in an open order.
const unmeasured = (i: number) => (i % 97 === 5 ? 'never' : i % 97 === 6 ? 'measuring' : undefined)
export function row(i: number, device: 'desktop' | 'mobile'): RankingRow {
  const open = unmeasured(i)
  if (open) return { ...measuredRow(i, device), ...openRow, measurement: open }
  return measuredRow(i, device)
}
export const measuredOn = Date.UTC(2026, 10, 3, 12)
const openRow = {
  measuredAt: null,
  position: null,
  depth: null,
  url: null,
  baseline: null,
  status: null,
  change: null,
  flags: [] as RankingRow['flags'],
  sparkline: [] as RankingRow['sparkline'],
}
function measuredRow(i: number, device: 'desktop' | 'mobile'): RankingRow {
  const lost = i % 11 === 0
  const fresh = !lost && i % 17 === 0
  // A first measurement without a position.
  const first = !lost && !fresh && i % 89 === 3
  const position = lost || first ? null : 1 + ((i * 7) % 60)
  const shift = i % 5 === 0 ? 3 : i % 5 === 1 ? -6 : 0
  const before = fresh || first ? null : lost ? 8 : Math.min(100, Math.max(1, (position ?? 1) + shift))
  const status = first
    ? 'first'
    : lost
      ? 'lost'
      : fresh
        ? 'new'
        : shift > 0 && before! > position!
          ? 'up'
          : shift < 0 && before! < position!
            ? 'down'
            : 'unchanged'
  const url = position ? `https://${domain}/rosen/${i % 20}/` : null
  return {
    id: uuid(i) as RankingRow['id'],
    version: 1,
    phrase: `rosen ${words[i % 8]} ${i}`,
    market: 'DE',
    language: 'de',
    device,
    location: i % 9 === 0 ? 'Berlin' : null,
    topic: i % 7 === 0 ? 'Pflege' : null,
    lists: i % 4 === 0 ? ['Kern'] : [],
    tracked: true,
    measuredAt: now - ((i % 3) + 1) * day,
    position,
    depth: 100,
    measurement: 'measured',
    url,
    targetPage: null,
    targetMismatch: false,
    baseline: {
      measuredAt: now - 30 * day,
      position: before,
      depth: 100,
      url: i % 13 === 0 && url ? `https://${domain}/rosen/alt/` : url,
    },
    status,
    change: position && before ? before - position : null,
    flags: [
      ...(status === 'lost' ? (['leftTop100'] as const) : []),
      ...(i % 13 === 0 && url ? (['urlChanged'] as const) : []),
    ],
    features: {
      ai: i % 6 === 0 ? 'own' : 'absent',
      snippet: i % 10 === 0 ? 'other' : 'absent',
      local: 'unknown',
    },
    volume: Math.round(9000 / (1 + i / 5)),
    // The third one has no source, as from a time before anybody noted it.
    ...(i % 3 !== 2 && {
      volumeSource: {
        source: 'provider' as const,
        observedAt: measuredOn,
        ...(i % 3 === 1 && { supplier: 'seranking' as const }),
      },
    }),
    cpc: i % 4 === 0 ? null : { minor: 40 + i, currency: 'EUR' },
    ...(i % 4 !== 0 &&
      i % 3 !== 2 && { cpcSource: { source: 'research' as const, observedAt: measuredOn } }),
    // Where the hit stands on its result page. Every fourth one was read before that was stored,
    // and beyond the first page nothing above the hit is known.
    ...(position &&
      i % 4 !== 0 && {
        absolute: position + (i % 4 === 1 ? 5 : 1),
        above:
          position > 10
            ? null
            : [
                ...(i % 4 === 1
                  ? ['ai_overview', 'paid', 'paid', 'images', 'people_also_ask']
                  : ['map']),
                ...Array.from({ length: position - 1 }, () => 'organic'),
              ],
      }),
    traffic: position && position <= 10 ? Math.round(9000 / (1 + i / 5)) / 10 : 0,
    serp: i % 5 === 0 ? null : ['people_also_ask', 'images'],
    searchConsole: null,
    sparkline: Array.from({ length: 8 }, (_, k) => ({
      day: iso(now - (8 - k) * 3 * day),
      position: position ? Math.min(100, position + ((k * i) % 5)) : null,
      depth: 100,
    })),
  }
}

// Phrase and volume of a row in the other lists, with the source of the volume.
export const volumeOf = ({ id, phrase, volume, volumeSource }: RankingRow) => ({
  ...{ id, phrase, volume },
  ...(volumeSource && { volumeSource }),
})

export function days({ from, to }: { from: string; to: string }) {
  const out: string[] = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += day) out.push(iso(t))
  return out
}
function groups(n: number, lift: number) {
  // Shares add up to 80 %, so lifts up to 0.45 stay below every measured keyword.
  const scale = (share: number) => Math.round(n * share * (1 + lift / 2))
  return {
    pos1: scale(0.02),
    pos2_3: scale(0.05),
    pos4_10: scale(0.15),
    pos11_20: scale(0.18),
    pos21_30: scale(0.12),
    pos31_40: scale(0.08),
    pos41_50: scale(0.06),
    pos51_100: scale(0.14),
  }
}
export function state(n: number, lift: number) {
  const g = groups(n, lift)
  const ranked = Object.values(g).reduce((a, b) => a + b, 0)
  const top3 = g.pos1 + g.pos2_3
  const top10 = top3 + g.pos4_10
  return {
    measured: n,
    ranked,
    notFound: n - ranked,
    beyond: 0,
    visibility: Math.min(100, 18 + lift * 20),
    visibilityVolume: n ? Math.min(100, 26 + lift * 20) : null,
    volumeKnown: Math.max(0, n - 40),
    averagePosition: n ? 24 - lift * 6 : null,
    groups: g,
    top3,
    top10,
    top20: top10 + g.pos11_20,
    top50: top10 + g.pos11_20 + g.pos21_30 + g.pos31_40 + g.pos41_50,
    top100: ranked,
    nearTop10: g.pos11_20,
    estimatedClicks: n ? 1200 + lift * 300 : null,
    demand: n
      ? { pos1_3: 9000, pos4_10: 5400, pos11_20: 2100, pos21_100: 800, notFound: 300, unknownVolume: 40 }
      : null,
  }
}

// Result features of a fake row: the stored types plus the owned AI overview.
export const serpOf = (r: RankingRow) =>
  r.serp === null ? [] : [...r.serp, ...(r.features.ai !== 'absent' ? ['ai_overview'] : [])]
export const serpChanges = (r: RankingRow) =>
  r.serp !== null && parseInt(r.id.slice(-4), 16) % 7 === 0 ? ['images'] : []
