export const target = 'shop.example'
export const day = '2024-03-31'
export const selection = {
  kind: 'marketLinks',
  domain: target,
  market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
  from: day,
  to: day,
  page: 1,
} as const
