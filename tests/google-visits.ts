import { shiftDay } from '@crawlfoundry/contracts/monitoring'

// A website in Google Analytics: every visit and every event of its days, and the questions
// Google answers about them. The figures follow from the day, so each run sees the same ones.
type Fact = {
  date: string
  channel: string
  page: string
  source: string
  event: string
  term: string
  sessions: number
  eventCount: number
  purchases: number
  revenue: number
}
type Goal = { name: string; perHundred: number; marked?: boolean; once?: boolean }
export type VisitsOptions = {
  // The last complete day, and how many days there are up to it.
  last: string
  days: number
  channels?: [name: string, visits: number][]
  pages?: string[]
  events?: Goal[]
  shop?: { perHundred: number; value: number }
  terms?: string[]
  currency?: string
  // The list of marked events is not readable.
  listRefused?: boolean
  withheld?: boolean
}
const usualChannels: [string, number][] = [
  ['Organic Search', 210],
  ['Direct', 92],
  ['Referral', 41],
  ['Paid Search', 38],
  ['Organic Social', 24],
  ['Email', 17],
  ['(not set)', 3],
]
const usualPages = [
  '/',
  '/blog/hochbeet-bauen/',
  '/shop/hochbeete/',
  '/blog/kompost-anlegen/',
  '/shop/saatgut/',
  '/beratung/',
  '/ueber-uns/',
  '/blog/tomaten-pflanzen/',
  '/shop/werkzeug/',
  '/kontakt/',
]
const usualEvents: Goal[] = [
  { name: 'newsletter_anmeldung', perHundred: 2.4, marked: true },
  { name: 'kontakt_formular', perHundred: 1.1, marked: true, once: true },
  { name: 'anruf_klick', perHundred: 0.7, marked: true },
  { name: 'view_item', perHundred: 34 },
  { name: 'add_to_cart', perHundred: 5.2 },
  { name: 'file_download', perHundred: 1.6 },
]
const services = ['chatgpt.com', 'perplexity.ai', 'copilot.microsoft.com']
const plain = ['page_view', 'scroll']

// Between 0 and 1, the same for the same words.
function chance(...words: (string | number)[]) {
  let hash = 2166136261
  for (const char of words.join('|')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507)
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296
}
function isoWeek(day: string) {
  const date = new Date(day)
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7))
  const start = Date.UTC(date.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((date.getTime() - start) / 86400000 + 1) / 7)
  return String(date.getUTCFullYear()) + String(week).padStart(2, '0')
}

type Filter = {
  andGroup?: { expressions: Filter[] }
  filter?: {
    fieldName: string
    stringFilter?: { value: string }
    inListFilter?: { values: string[]; caseSensitive?: boolean }
  }
}
export type Question = {
  dateRanges: { name?: string; startDate: string; endDate: string }[]
  dimensions?: { name: string }[]
  metrics: { name: string }[]
  dimensionFilter?: Filter
  orderBys?: { metric: { metricName: string }; desc?: boolean }[]
  limit?: string
}

export function googleVisits(options: VisitsOptions) {
  const {
    channels = usualChannels,
    pages = usualPages,
    events = usualEvents,
    currency = 'EUR',
    terms = ['hochbeet', 'versand', 'gutschein', 'saatgut bio', 'öffnungszeiten'],
    shop,
  } = options
  const facts: Fact[] = []
  for (let i = options.days - 1; i >= 0; i--) {
    const date = shiftDay(options.last, -i)
    const weekend = [0, 6].includes(new Date(date).getUTCDay()) ? 0.62 : 1
    // Slow growth and a good fortnight.
    const season = 1 + 0.3 * Math.cos(i / 41) - i / 2600 + (i > 6 && i < 14 ? 0.25 : 0)
    for (const [channel, usual] of channels)
      pages.forEach((page, place) => {
        const share = 1 / (1.6 + place) / 3
        const visits = Math.floor(
          usual * share * weekend * season * (0.7 + 0.6 * chance(date, channel, page)) +
            chance(page, date, channel),
        )
        if (!visits) return
        const assisted = channel === 'Referral' ? Math.round(visits * 0.45) : 0
        const parts: [string, number][] = [
          [channel === 'Referral' ? 'gartenforum.example' : 'google', visits - assisted],
          [services[Math.floor(chance(date, page) * services.length)] ?? '', assisted],
        ]
        for (const [source, sessions] of parts) {
          if (!sessions) continue
          const base = { date, channel, page, source, event: '', term: '' }
          const buys =
            shop && page.startsWith('/shop/') ? shop.perHundred * 2.2 : (shop?.perHundred ?? 0) * 0.4
          const purchases = Math.floor(
            (sessions * buys) / 100 + chance('kauf', date, channel, page, source),
          )
          const revenue = purchases
            ? Math.round(
                purchases * (shop?.value ?? 0) * (0.6 + 0.8 * chance('wert', date, page)) * 100,
              ) / 100
            : 0
          facts.push({ ...base, sessions, eventCount: 0, purchases: shop ? purchases : 0, revenue })
          const happened = (event: string, eventCount: number, term = '') =>
            eventCount > 0 &&
            facts.push({ ...base, event, term, eventCount, sessions: 0, purchases: 0, revenue: 0 })
          for (const event of plain) happened(event, sessions)
          for (const { name, perHundred } of events)
            happened(
              name,
              Math.floor((sessions * perHundred) / 100 + chance(name, date, channel, page, source)),
            )
          if (shop) happened('purchase', purchases)
          terms.forEach((term, at) =>
            happened(
              'view_search_results',
              Math.floor((sessions * 1.2) / 100 / (at + 1) + chance(term, date, channel, page) * 0.9),
              term,
            ),
          )
        }
      })
  }
  const marked = new Set([...events.filter((event) => event.marked).map(({ name }) => name), 'purchase'])
  const once = new Set(events.filter((event) => event.once).map(({ name }) => name))
  // In the order of days, so a period is one piece of the list.
  const dates = facts.map((fact) => fact.date)
  const at = (day: string) => {
    let [low, high] = [0, dates.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if ((dates[middle] ?? '') < day) low = middle + 1
      else high = middle
    }
    return low
  }
  const read: Record<string, (fact: Fact) => string> = {
    date: (fact) => fact.date.replaceAll('-', ''),
    isoYearIsoWeek: (fact) => isoWeek(fact.date),
    sessionDefaultChannelGroup: (fact) => fact.channel,
    landingPage: (fact) => fact.page,
    pagePath: (fact) => fact.page,
    sessionSource: (fact) => fact.source,
    eventName: (fact) => fact.event,
    searchTerm: (fact) => fact.term,
    countryId: () => 'DE',
    deviceCategory: (fact) => (chance(fact.date, fact.page) > 0.4 ? 'mobile' : 'desktop'),
    browser: () => 'Chrome',
    operatingSystem: () => 'Android',
    languageCode: () => 'de',
  }
  function allows(filter: Filter | undefined): (fact: Fact) => boolean {
    if (filter?.andGroup) {
      const parts = filter.andGroup.expressions.map(allows)
      return (fact) => parts.every((part) => part(fact))
    }
    const { fieldName = '', inListFilter } = filter?.filter ?? {}
    const field = read[fieldName]
    // Host and stream: everything here belongs to one website.
    if (!field || !inListFilter) return () => true
    const plainly = (value: string) => (inListFilter.caseSensitive ? value : value.toLowerCase())
    const values = new Set(inListFilter.values.map(plainly))
    return (fact) => values.has(plainly(field(fact)))
  }
  function answer(question: Question) {
    const names = (question.dimensions ?? []).map(({ name }) => name)
    const metrics = question.metrics.map(({ name }) => name)
    const eventful = metrics.includes('eventCount')
    const allowed = allows(question.dimensionFilter)
    const fields = names.map((name) => read[name] ?? (() => '(not set)'))
    const groups = new Map<string, { labels: string[]; sums: Record<string, number> }>()
    for (const range of question.dateRanges)
      for (const fact of facts.slice(at(range.startDate), at(shiftDay(range.endDate, 1)))) {
        // An event is no visit, and a visit is no event.
        if (eventful !== (fact.event !== '') && !metrics.includes('keyEvents')) continue
        if (names.includes('searchTerm') && !fact.term) continue
        if (names.includes('eventName') && !fact.event) continue
        if (!allowed(fact)) continue
        const labels = fields.map((field) => field(fact))
        if (range.name) labels.push(range.name)
        const key = labels.join('\n')
        const group = groups.get(key) ?? { labels, sums: {} }
        groups.set(key, group)
        const add = (name: string, value: number) => (group.sums[name] = (group.sums[name] ?? 0) + value)
        add('sessions', fact.sessions)
        add('totalUsers', Math.ceil(fact.sessions * 0.8))
        add('screenPageViews', fact.sessions * 3)
        add('eventCount', fact.eventCount)
        add('keyEvents', marked.has(fact.event) ? fact.eventCount : 0)
        add('ecommercePurchases', fact.purchases)
        add('purchaseRevenue', fact.revenue)
      }
    const [order] = question.orderBys ?? []
    const rows = [...groups.values()]
    if (order)
      rows.sort(
        (a, b) =>
          (b.sums[order.metric.metricName] ?? 0) - (a.sums[order.metric.metricName] ?? 0) ||
          a.labels.join().localeCompare(b.labels.join()),
      )
    const value = (sums: Record<string, number>, name: string) =>
      name === 'bounceRate'
        ? '0.42'
        : name === 'averageSessionDuration'
          ? '96.5'
          : String(Math.round((sums[name] ?? 0) * 100) / 100)
    return {
      dimensionHeaders: [
        ...names,
        ...(question.dateRanges.some(({ name }) => name) ? ['dateRange'] : []),
      ].map((name) => ({ name })),
      metricHeaders: metrics.map((name) => ({ name })),
      metadata: {
        currencyCode: currency,
        timeZone: 'Europe/Berlin',
        ...(options.withheld && { subjectToThresholding: true }),
      },
      rows: rows.slice(0, Number(question.limit ?? 10_000)).map(({ labels, sums }) => ({
        dimensionValues: labels.map((label) => ({ value: label })),
        metricValues: metrics.map((name) => ({ value: value(sums, name) })),
      })),
    }
  }
  const keyEvents = {
    keyEvents: [...marked].map((eventName, index) => ({
      name: 'properties/42/keyEvents/' + String(index),
      eventName,
      countingMethod: once.has(eventName) ? 'ONCE_PER_SESSION' : 'ONCE_PER_EVENT',
    })),
  }
  return { answer, facts, keyEvents, marked, refused: options.listRefused === true }
}
export type GoogleVisits = ReturnType<typeof googleVisits>
