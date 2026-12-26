import { randomUUID } from 'node:crypto'
import type { ProviderRequest } from '@crawlfoundry/core/providers'

// Figures of many domains, courses over years, listings and reviews from a simulated supplier,
// in the shape its documentation shows:
// https://docs.dataforseo.com/v3/dataforseo_labs/google/bulk_traffic_estimation/live/
// https://docs.dataforseo.com/v3/backlinks/bulk_ranks/live/
// https://docs.dataforseo.com/v3/dataforseo_labs/google/historical_search_volume/live/
// https://docs.dataforseo.com/v3/business_data/google/my_business_info/live/
// https://docs.dataforseo.com/v3/business_data/google/reviews/task_get/

type Sent = Record<string, unknown> & {
  targets?: string[]
  keywords?: string[]
  keyword?: string
  cid?: string
  depth?: number
  tag?: string
}
export const sentOf = (request: ProviderRequest) =>
  (JSON.parse(request.body ?? '[{}]') as Sent[])[0] ?? {}
export const pathOf = (request: ProviderRequest) => new URL(request.url).pathname
const rounded = (usd: number) => Number(usd.toFixed(6))

type Task = { id?: string; code?: number; cost: number; data: object; result: object[] | null }
function answer(
  request: ProviderRequest,
  { id = randomUUID(), code = 20000, cost, data, result }: Task,
) {
  return JSON.stringify({
    status_code: 20000,
    cost,
    tasks_count: 1,
    tasks_error: 0,
    tasks: [
      {
        ...{ id, status_code: code, cost, result_count: result?.length ?? 0 },
        path: pathOf(request).split('/').slice(1),
        ...{ data, result },
      },
    ],
  })
}
const place = ({ location_code, language_code }: Sent) => ({ location_code, language_code })

const columns = {
  bulk_ranks: 'rank',
  bulk_referring_domains: 'referring_main_domains',
  bulk_backlinks: 'backlinks',
  bulk_spam_score: 'spam_score',
} as const
// unknown: targets the supplier leaves out.
export function bulkFigures(
  request: ProviderRequest,
  value: (target: string, n: number) => number,
  unknown: string[] = [],
) {
  const sent = sentOf(request)
  const [, , api = '', first = '', second = ''] = pathOf(request).split('/')
  const all = sent.targets ?? []
  const known = all.filter((target) => !unknown.includes(target))
  if (api === 'dataforseo_labs') {
    const items = known.map((target) => ({
      ...{ se_type: 'google', target, ...place(sent) },
      metrics: { organic: { etv: value(target, all.indexOf(target)) + 0.4, count: 12 }, paid: null },
    }))
    return answer(request, {
      cost: rounded(0.012 + 0.00012 * items.length),
      data: { api, function: second, se_type: first, ...sent },
      result: [
        {
          se_type: 'google',
          ...place(sent),
          total_count: items.length,
          items_count: items.length,
          items,
        },
      ],
    })
  }
  const column = columns[first as keyof typeof columns]
  const items = known.map((target) => ({ target, [column]: value(target, all.indexOf(target)) }))
  return answer(request, {
    cost: rounded(0.024 + 0.000036 * items.length),
    data: { api, function: first, ...sent },
    result: [{ items_count: items.length, items }],
  })
}

type Month = { year: number; month: number; search_volume: number }
// Whole months back from the last one, newest first as the supplier sends them.
export function yearly(volume: (calendarMonth: number) => number, count = 48): Month[] {
  const now = new Date()
  return Array.from({ length: count }, (_, n) => {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1 - n, 1))
    const month = day.getUTCMonth() + 1
    return { year: day.getUTCFullYear(), month, search_volume: volume(month) }
  })
}
export function searchCourses(request: ProviderRequest, courses: (phrase: string) => Month[] | null) {
  const sent = sentOf(request)
  const items = (sent.keywords ?? []).flatMap((keyword) => {
    const monthly_searches = courses(keyword)
    if (!monthly_searches) return []
    const info = { se_type: 'google', search_volume: 100, monthly_searches }
    return [{ se_type: 'google', keyword, ...place(sent), keyword_info: info }]
  })
  return answer(request, {
    cost: rounded(0.012 + 0.00012 * items.length),
    data: { api: 'dataforseo_labs', function: 'historical_search_volume', se_type: 'google', ...sent },
    result: [
      { se_type: 'google', ...place(sent), total_count: items.length, items_count: items.length, items },
    ],
  })
}

const at = (hour: number, minute = 0) => ({ hour, minute })
export function businessListing(request: ProviderRequest, change: object | null = {}) {
  const sent = sentOf(request)
  const cid = sent.keyword?.replace(/^cid:/, '')
  const item = {
    type: 'google_business_info',
    ...{ title: 'Gärtnerei Nord', description: null, cid, place_id: 'ChIJ0000000000000001' },
    ...{ category: 'Gärtnerei', additional_categories: ['Blumenladen'] },
    ...{ address: 'Hauptstraße 1, 10115 Berlin', phone: '+4930123456', url: 'https://nord.example/' },
    ...{ total_photos: 4, is_claimed: true, price_level: null },
    attributes: { available_attributes: { accessibility: ['has_wheelchair_accessible_entrance'] } },
    place_topics: { beratung: 12, rosen: 30 },
    rating: { rating_type: 'Max5', value: 4.4, votes_count: 87, rating_max: null },
    rating_distribution: { '1': 3, '2': 2, '3': 6, '4': 20, '5': 56 },
    work_time: {
      work_hours: {
        timetable: {
          monday: [
            { open: at(9), close: at(12, 30) },
            { open: at(14), close: at(18) },
          ],
          sunday: null,
        },
        current_status: 'open',
      },
    },
    ...change,
  }
  return answer(request, {
    cost: 0.0054,
    data: { api: 'business_data', function: 'my_business_info', se: 'google', ...sent },
    result: [
      {
        ...{ keyword: sent.keyword, se_domain: 'google.de', ...place(sent), item_types: [] },
        ...(change ? { items_count: 1, items: [item] } : { items_count: 0, items: null }),
      },
    ],
  })
}

export type Written = {
  id: string
  name: string
  text: string | null
  stars: number
  // Days ago.
  age: number
  answer?: string
}
const stamp = (days: number) =>
  new Date(Date.now() - days * 86_400_000 - 60_000).toISOString().slice(0, 19).replace('T', ' ') +
  ' +00:00'
// Takes orders and answers them when they are asked for. waits: how often it is not ready yet.
export function reviewDesk(reviews: Written[], { waits = 1 } = {}) {
  const orders = new Map<string, { sent: Sent; asked: number }>()
  const reply = (request: ProviderRequest) => {
    if (request.method === 'POST') {
      const sent = sentOf(request)
      const id = randomUUID()
      orders.set(id, { sent, asked: 0 })
      return answer(request, {
        ...{ id, code: 20100, cost: rounded(0.0015 * ((sent.depth ?? 10) / 10)), result: null },
        data: { api: 'reviews', function: 'task_post', se: 'google', ...sent },
      })
    }
    const id = pathOf(request).split('/').at(-1) ?? ''
    const order = orders.get(id)
    if (!order) throw new Error('Unbekannter Auftrag')
    const { sent } = order
    const data = { api: 'business_data', function: 'reviews', se: 'google', se_type: 'reviews', ...sent }
    if (order.asked++ < waits) return answer(request, { id, code: 40602, cost: 0, data, result: null })
    const items = reviews.slice(0, sent.depth).map((review, n) => ({
      ...{ type: 'google_reviews_search', rank_group: n + 1, rank_absolute: n + 1, position: 'left' },
      ...{ xpath: '/html[1]', review_id: review.id },
      ...{ review_text: review.text, original_review_text: null, original_language: 'de' },
      ...{ time_ago: 'vor einem Tag', timestamp: stamp(review.age) },
      rating: { rating_type: 'Max5', value: review.stars, votes_count: null, rating_max: 5 },
      ...{ profile_name: review.name, profile_url: 'https://www.google.com/maps/contrib/1000200030004' },
      ...{ profile_image_url: 'https://lh3.example/a-/bild', photos_count: 3, reviews_count: 12 },
      ...{ review_url: 'https://www.google.com/maps/reviews/data=1000200030004', local_guide: true },
      images: n ? null : [{ type: 'images_element', image_url: 'https://lh3.example/foto' }],
      ...{ owner_answer: review.answer ?? null, original_owner_answer: null },
      owner_timestamp: review.answer ? stamp(review.age - 1) : null,
    }))
    return answer(request, {
      ...{ id, cost: 0, data },
      result: [
        {
          ...{ keyword: null, type: 'reviews', se_domain: 'google.de', ...place(sent), cid: sent.cid },
          ...{ check_url: 'https://www.google.de/maps', datetime: stamp(0), title: 'Gärtnerei Nord' },
          ...{ sub_title: null, reviews_count: 87, items_count: items.length, items },
          rating: { rating_type: 'Max5', value: 4.4, votes_count: 87, rating_max: 5 },
        },
      ],
    })
  }
  return { reply, orders }
}
