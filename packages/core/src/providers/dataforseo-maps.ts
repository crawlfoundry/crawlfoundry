import { z } from 'zod'
import {
  MapsCid,
  MapsPlace,
  MapsPlaceId,
  mapsDepth,
  measuredPlace,
} from '@crawlfoundry/contracts/documents'
import { PlaceCode } from '@crawlfoundry/contracts/market-places'
import { Market, Phrase, normalize } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { units } from '../amount.ts'
import { keywordTag } from './dataforseo-protocol.ts'
import { encodePhrase, hasOperator, type MapsTask, type mapsData } from './keyword-data-protocol.ts'
import { utc } from './keyword-data-values.ts'

// One Maps request: a point of a grid with the approved zoom, or a whole town.
export const mapsPoint = z.strictObject({
  phrase: Phrase.refine((value) => !hasOperator(normalize(value))),
  language: Market.shape.language,
  device: Market.shape.device,
  depth: z.literal(mapsDepth),
  tag: keywordTag,
  at: z.union([
    z
      .strictObject({
        lat: z.number().gt(-90).lt(90),
        lon: z.number().min(-180).lt(180),
        zoom: z.int().min(3).max(21),
      })
      .refine(({ lat, lon }) => [lat, lon].every((value) => Number(value.toFixed(7)) === value)),
    z.strictObject({ place: PlaceCode }),
  ]),
})
export type MapsTarget = z.infer<typeof mapsPoint>

const degree = (value: number) => value.toFixed(7).replace(/\.?0+$/u, '')
const where = ({ at }: MapsTarget) =>
  'place' in at
    ? { location_code: at.place }
    : { location_coordinate: [degree(at.lat), degree(at.lon), at.zoom + 'z'].join(',') }

// search_places would answer a name with a single listing. A grid needs the
// whole list, only the search for a business may use it.
export function mapsRequest(target: MapsTarget) {
  return {
    keyword: encodePhrase(target.phrase),
    ...where(target),
    language_code: target.language,
    device: target.device,
    depth: target.depth,
    search_places: 'place' in target.at,
    tag: target.tag,
    priority: 1,
  }
}

export function matchesMaps(
  target: MapsTarget,
  data: z.infer<typeof mapsData>,
  stage: 'task_post' | 'task_get',
) {
  const phrase = data.keyword && normalize(data.keyword)
  const at = where(target)
  return (
    data.api === 'serp' &&
    data.function === stage &&
    data.se === 'google' &&
    data.se_type === 'maps' &&
    data.tag === target.tag &&
    data.location_coordinate === at.location_coordinate &&
    data.location_code === at.location_code &&
    data.location_name === undefined &&
    data.keywords === undefined &&
    (phrase === normalize(target.phrase) || phrase === normalize(encodePhrase(target.phrase))) &&
    data.language_code === target.language &&
    data.device === target.device &&
    (!data.os || data.os === (target.device === 'desktop' ? 'windows' : 'android')) &&
    data.depth === target.depth &&
    data.search_places === 'place' in target.at
  )
}

const segments = new Intl.Segmenter('und', { granularity: 'grapheme' })
// Cuts after whole visible characters. The contract counts UTF-16 units.
export function shorten(raw: unknown, limit: number) {
  if (typeof raw !== 'string') return null
  const text = raw
    .replace(/[\p{Cc}\p{Cs}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (text.length <= limit) return text || null
  let kept = ''
  for (const { segment } of segments.segment(text)) {
    if (kept.length + segment.length > limit) break
    kept += segment
  }
  return kept.trimEnd() || null
}

const field = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> | null =>
  schema.safeParse(value).data ?? null
// Every field may be missing. That never costs the listing, let alone a paid answer.
const row = z.object({
  type: z.string().min(1),
  rank_group: z.int().positive().optional(),
  title: z.unknown().optional(),
  address: z.unknown().optional(),
  domain: z.unknown().optional(),
  category: z.unknown().optional(),
  cid: z.unknown().optional(),
  place_id: z.unknown().optional(),
  latitude: z.unknown().optional(),
  longitude: z.unknown().optional(),
  rating: z
    .object({ value: z.unknown().optional(), votes_count: z.unknown().optional() })
    .nullish()
    .catch(null),
})
// A field the contract refuses becomes unknown. The listing always keeps its rank.
// Only the host is stored, never the address the listing links to.
export function mapsPlace(item: z.infer<typeof row>): MapsPlace {
  const { shape } = MapsPlace
  return measuredPlace({
    cid: field(MapsCid, item.cid),
    placeId: field(MapsPlaceId, item.place_id),
    name: shorten(item.title, 120),
    address: shorten(item.address, 160),
    domain: field(WebsiteDomain, item.domain),
    category: field(shape.category, item.category),
    rating: field(shape.rating, item.rating?.value),
    reviews: field(shape.reviews, item.rating?.votes_count),
    position: field(shape.position, { lat: item.latitude, lon: item.longitude }),
  })
}

const result = z.object({
  type: z.literal('maps'),
  keyword: z.string(),
  language_code: z.string(),
  datetime: utc,
  items_count: z.int().nonnegative(),
  items: z.array(row).max(250).nullable(),
})
const noResults = (task: MapsTask) =>
  task.status_code === 40102 ||
  (task.status_code === 40501 && /No Search Results/i.test(task.status_message))

// The listings of a finished task in the order of the result, without paid ones.
// null is a failed point: a partial result would make the business look gone.
export function mapsListings(task: MapsTask, target: MapsTarget): MapsPlace[] | null {
  if (noResults(task)) return []
  if (task.status_code !== 20000) return null
  if (task.result_count === 0) return []
  const found = result.safeParse(task.result?.[0]).data
  const items = found?.items ?? []
  if (
    !found ||
    normalize(found.keyword) !== normalize(target.phrase) ||
    found.language_code !== target.language ||
    items.length !== found.items_count
  )
    return null
  const listed = items.filter((item) => item.type === 'maps_search')
  if (listed.some((item, index) => item.rank_group !== index + 1)) return null
  return listed.slice(0, target.depth).map(mapsPlace)
}

// An empty search is billed as well, but only a stated price proves it.
export const mapsPrice = (task: MapsTask) =>
  (task.status_code === 20000 || noResults(task)) && units(task.cost) > 0n ? task.cost : null
