import { ProviderResponse, type ProviderRequest, type Transport } from '@crawlfoundry/core/providers'

// The history of the Chrome UX Report as documented, in memory.
// https://developer.chrome.com/docs/crux/history-api
export const chromeKey = 'chrome-key-for-tests-0001'
const day = (date: Date) => ({
  year: date.getUTCFullYear(),
  month: date.getUTCMonth() + 1,
  day: date.getUTCDate(),
})
type Series = readonly (number | null)[]
// shares: good, medium and poor visits.
type Known = { lcp: Series; inp?: Series; cls?: Series; shares?: readonly [number, number, number] }
export type ChromeSite = Partial<Record<'ALL' | 'PHONE' | 'DESKTOP', Known>>

export function chromeAnswer(key: object, known: Known, newest: string) {
  const { lcp, inp, cls, shares = [0.8, 0.15, 0.05] } = known
  const parts = (value: number | null) => shares.map((share) => (value === null ? 'NaN' : share))
  const metric = (values: Series, text = false) => ({
    histogramTimeseries: [0, 1, 2].map((i) => ({
      start: i,
      ...(i < 2 && { end: i + 1 }),
      densities: values.map((value) => parts(value)[i]),
    })),
    percentilesTimeseries: {
      p75s: values.map((value) => (value === null || !text ? value : value.toFixed(2))),
    },
  })
  return {
    record: {
      key,
      metrics: {
        largest_contentful_paint: metric(lcp),
        ...(inp && { interaction_to_next_paint: metric(inp) }),
        ...(cls && { cumulative_layout_shift: metric(cls, true) }),
        form_factors: { fractionTimeseries: { phone: { fractions: lcp.map(() => 0.6) } } },
      },
      collectionPeriods: lcp.map((_, i) => {
        const last = new Date(Date.parse(newest) - (lcp.length - 1 - i) * 7 * 86400000)
        const first = new Date(last.getTime() - 27 * 86400000)
        return { firstDate: day(first), lastDate: day(last) }
      }),
    },
  }
}
export const refusal = (code: number, status: string, message: string) =>
  new ProviderResponse(code, JSON.stringify({ error: { code, message, status } }))

// `sites` maps an origin or an address to what Chrome knows. Everything else is not found.
export function chromeReport(sites: Record<string, ChromeSite>, newest: string) {
  const calls: { target: string; device: string; request: ProviderRequest }[] = []
  let failing: ProviderResponse | undefined
  const answer = (request: ProviderRequest) => {
    const asked = JSON.parse(request.body ?? '{}') as {
      origin?: string
      url?: string
      formFactor?: 'PHONE' | 'DESKTOP'
      collectionPeriodCount: number
    }
    const target = asked.origin ?? asked.url ?? ''
    const device = asked.formFactor ?? 'ALL'
    calls.push({ target, device, request })
    if (failing) throw failing
    if (new Headers(request.headers).get('x-goog-api-key') !== chromeKey)
      throw refusal(400, 'INVALID_ARGUMENT', 'API key not valid.')
    const known = sites[target]?.[device]
    if (!known) throw refusal(404, 'NOT_FOUND', 'chrome ux report data not found')
    const key = {
      ...(asked.origin ? { origin: target } : { url: target }),
      ...(asked.formFactor && { formFactor: asked.formFactor }),
    }
    return JSON.stringify(chromeAnswer(key, known, newest))
  }
  const send: Transport = (request) => Promise.resolve(request).then(answer)
  return {
    send,
    calls,
    fail: (error?: ProviderResponse) => {
      failing = error
    },
  }
}
