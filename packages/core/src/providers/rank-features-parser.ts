import { z } from 'zod'
import {
  featureKeys,
  SerpType,
  type FeatureHosts,
  type SerpFeatures,
} from '@crawlfoundry/contracts/keywords'
import { googleRedirect } from './dataforseo-products.ts'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'

const kinds = { ai: 'ai_overview', snippet: 'featured_snippet', local: 'local_pack' } as const
const inventory = z
  .array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/))
  .min(1)
  .max(250)
const source = z.object({ domain: z.unknown().optional(), url: z.unknown().optional() })
const block = z.object({ references: z.unknown().optional() })
const list = z.array(z.unknown()).max(250)

// Use only the publisher's host. Tracking parameters, text and raw citations
// must never enter a receipt or a stored observation.
function host(value: unknown) {
  const parsed = source.safeParse(value)
  if (!parsed.success) return
  const { domain, url } = parsed.data
  const name = WebsiteDomain.safeParse(domain).data
  if (domain != null && !name) return
  if (url == null) return name
  if (googleRedirect(url)) return
  if (
    typeof url !== 'string' ||
    url.length > 8192 ||
    !/^https?:\/\/[^/]/i.test(url) ||
    /[\\\s\p{Cc}]/u.test(url)
  )
    return
  const page = URL.parse(url)
  if (!page || page.username || page.password || page.port || (name && name !== page.hostname)) return
  return WebsiteDomain.safeParse(page.hostname).data
}

function entries(raw: unknown) {
  return raw == null ? [] : (list.safeParse(raw).data ?? [undefined])
}

function citations(item: { references?: unknown; items?: unknown }) {
  const refs = entries(item.references)
  for (const part of entries(item.items)) {
    const parsed = block.safeParse(part)
    if (parsed.success) refs.push(...entries(parsed.data.references))
    else refs.push(undefined)
  }
  return refs.length ? refs : [undefined]
}

type Item = { type: string; references?: unknown; items?: unknown }
export function readFeatures(items: Item[], types: unknown, domain?: string | null): SerpFeatures {
  const declared = inventory.safeParse(types).data
  const seen = new Set(items.map((item) => item.type))
  const indexed = declared && [...seen].every((type) => declared.includes(type))
  const features: SerpFeatures = {}
  for (const key of featureKeys) {
    const type = kinds[key]
    const matches = items.filter((item) => item.type === type)
    if (!matches.length) {
      if (indexed && declared.includes(type)) features[key] = 'present'
      // The standard request never loads asynchronous AI answers. A missing
      // AI block is not proof of absence, even with an explicit type index.
      else if (indexed && key !== 'ai') features[key] = 'absent'
      continue
    }
    const sources = key === 'ai' ? matches.flatMap(citations) : matches
    const hosts = sources.map(host)
    features[key] =
      domain && hosts.some((name) => name === domain || name?.endsWith('.' + domain))
        ? 'own'
        : domain && hosts.every(Boolean)
          ? 'other'
          : 'present'
  }
  return features
}

// Every known element type of the page (item_types plus the types seen) and
// sitelinks of organic results. Unknown provider types are dropped. Without
// an item_types list and without a known type the page stays unknown.
export function readTypes(items: (Item & { links?: unknown })[], types: unknown) {
  const declared = inventory.safeParse(types).data
  const seen = new Set<string>([...(declared ?? []), ...items.map((item) => item.type)])
  if (items.some((item) => item.type === 'organic' && Array.isArray(item.links) && item.links.length))
    seen.add('sitelinks')
  const known = SerpType.options.filter((type) => seen.has(type))
  return declared || known.length ? known : undefined
}

// The hosts behind AI overview sources, the featured snippet and the local pack.
export function readHosts(items: Item[]): FeatureHosts {
  const out: FeatureHosts = {}
  for (const key of featureKeys) {
    const matches = items.filter((item) => item.type === kinds[key])
    if (!matches.length) continue
    const sources = key === 'ai' ? matches.flatMap(citations) : matches
    const hosts = [...new Set(sources.map(host).filter((name): name is string => !!name))].slice(0, 20)
    if (hosts.length) out[key] = hosts
  }
  return out
}
