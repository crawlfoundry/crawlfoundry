import {
  AreaCenter,
  coordinateKey,
  googleMapsUrl,
  MapsResolution,
  placeAttribution,
  readMapsDetails,
  readMapsReference,
  type AreaLocation,
  type AreaLocations,
  type LocalBusinessPage,
} from '@crawlfoundry/contracts/documents'
import { Fault } from './fault.ts'
import { placeKey } from './place-key.ts'
import { places } from './places.ts'
import { providerHttp, type Transport } from './providers/provider-http.ts'

export async function areaLocations(
  q: string,
  page: Pick<LocalBusinessPage, 'items' | 'searches'>,
  market: string,
  list = places,
): Promise<AreaLocations> {
  const result = (items: AreaLocation[], unavailable = false): AreaLocations => ({
    items,
    reason: unavailable ? 'unavailable' : items.length ? null : 'nothing_found',
    attribution: placeAttribution,
  })
  const pair = /^([+-]?\d{1,2}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)$/.exec(q)
  if (pair) {
    const center = AreaCenter.safeParse({ lat: Number(pair[1]), lon: Number(pair[2]) }).data
    if (!center) return result([])
    return result([
      {
        center,
        source: 'coordinates',
        suggestion: false,
        name: q,
        address: null,
        postalCode: null,
        region: null,
        district: null,
        country: null,
      },
    ])
  }

  // A market place code alone has no coordinates. Keep the actual listing address visible.
  const hits = new Map<string, AreaLocation>()
  const words = placeKey(q).split(' ').filter(Boolean)
  if (!words.length) return result([])
  function add(
    { name, address, position }: { name: string | null; address: string | null; position: unknown },
    place?: string,
    market?: string,
  ) {
    const center = AreaCenter.safeParse(position).data
    if (!center || (!name && !address)) return
    const text = placeKey([name, address].join(' '))
    if (!words.every((word) => text.includes(word))) return
    const parts = place?.split(',').map((part) => part.trim())
    const matches = parts?.[0] && address && placeKey(address).includes(placeKey(parts[0]))
    const key = coordinateKey(center)
    const previous = hits.get(key)
    const postalCode = address?.match(/(?:^|,\s*|\s)(\d{4,6})(?=\s+\p{L}|,|$)/u)?.[1] ?? null
    hits.set(key, {
      center,
      source: previous?.source ?? (place ? 'measurement' : 'profile'),
      suggestion: false,
      district: null,
      name: previous?.name ?? name ?? address ?? q,
      address: previous?.address ?? address,
      postalCode: previous?.postalCode ?? postalCode,
      region: previous?.region ?? (matches && parts && parts.length > 2 ? parts.at(-2) : null) ?? null,
      country: previous?.country ?? (matches ? market : null) ?? null,
    })
  }
  for (const item of page.items) add(item)
  for (const search of page.searches)
    for (const item of search.places) add(item, search.place, search.market)
  const saved = [...hits.values()].slice(0, 20)
  if (saved.length === 20) return result(saved)
  const index = await list()
  if (!index) return result(saved, true)
  const found = await index.search(q, market, !saved.length)
  return result([...saved, ...found.filter((row) => !hits.has(coordinateKey(row.center)))].slice(0, 20))
}

function shortLink(url: URL) {
  return (
    url.hostname === 'share.google' ||
    url.hostname === 'maps.app.goo.gl' ||
    (url.hostname === 'goo.gl' && /^\/maps(?:\/|$)/.test(url.pathname)) ||
    url.hostname === 'g.page'
  )
}

function suggestion(label: string, url: URL) {
  const [name, ...rest] = label.split(',').map((part) => part.trim())
  const hint = MapsResolution.safeParse({
    kind: 'search',
    name,
    place: rest.join(', ') || url.searchParams.get('near') || null,
    position: readMapsDetails(url.href).position,
  })
  return hint.data ?? null
}

// Resolve only a redirect or a search hint. A knowledge graph ID is not a listing ID.
export async function resolveMapsLink(
  reference: string,
  send?: Transport,
): Promise<MapsResolution | null> {
  const deadline = Date.now() + 5000
  let url = URL.parse(reference)
  if (!url || reference.startsWith('place_id:')) {
    const id = readMapsReference(reference)
    return id ? { kind: 'identity', ...id, name: '', position: null } : null
  }
  for (let hops = 0; url && hops <= 5; hops++) {
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 8192)
      return null
    if (url.hostname === 'consent.google.com') {
      const targets = url.searchParams.getAll('continue')
      url = targets.length === 1 ? URL.parse(targets[0] ?? '') : null
      continue
    }
    if (googleMapsUrl(url)) {
      const id = readMapsReference(url.href)
      const details = readMapsDetails(url.href)
      if (id) return { kind: 'identity', ...id, ...details }
      const query = url.searchParams
      const label = details.name || query.get('q') || query.get('query')
      if (label) return suggestion(label, url)
      if (!/^\/[gm]\/[\w-]+$/.test(query.get('kgmid') ?? '')) return null
    } else if (!shortLink(url)) return null

    const remaining = deadline - Date.now()
    if (hops === 5 || remaining <= 0) return null
    url.hash = ''
    let target: string | undefined
    const request = send ?? providerHttp(undefined, remaining, true, undefined, 1024 * 1024)
    const html = await request({
      url: url.href,
      headers: { accept: 'text/html' },
      html: true,
      onRedirect: (value) => {
        target = value
      },
    }).catch(() => {
      throw new Fault('unavailable')
    })
    if (!target) {
      const title = /<title[^<>]*>([^<]{1,280}?)\s+[-–]\s+Google (?:Maps|Search|Suche)<\/title>/i.exec(
        html,
      )
      return title?.[1] ? suggestion(title[1].replaceAll('&amp;', '&'), url) : null
    }
    url = URL.parse(target, url.href)
  }
  return null
}
