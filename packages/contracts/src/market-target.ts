import { z } from 'zod'
import { PagePath } from './fetch.ts'
import { WebsiteDomain } from './settings.ts'
import { marketDomain, marketNames } from './market-domain.ts'

// A part of one domain: its bare host name without other subdomains, one folder or one
// page. Without a target every reader means the whole domain with all its subdomains.
// Paths are kept as an address writes them, percent-encoded, without parameters and
// without a slash at the end. Upper and lower case count.
export const TargetScope = z.enum(['host', 'folder', 'page'])
export type TargetScope = z.infer<typeof TargetScope>
export const MarketTarget = z
  .strictObject({ scope: TargetScope, path: z.string().max(600) })
  .refine(({ scope, path }) =>
    scope === 'host' ? path === '' : samePath(path) === path && (scope === 'page' || path !== '/'),
  )
  .refine(({ path }) => !path || PagePath.safeParse(path).success)
export type MarketTarget = z.infer<typeof MarketTarget>

// The longest path a fetch of its own may name. Longer ones only filter saved lists.
export const targetPathLimit = 255
export const fetchable = (target: MarketTarget) => target.path.length <= targetPathLimit

// One spelling for every way to write the same path.
function samePath(raw: string) {
  const url = URL.parse(raw.startsWith('/') ? 'https://origin.example' + raw : raw)
  if (!url) return undefined
  const path = url.pathname.replace(/%[0-9a-f]{2}/gi, (hex) => hex.toUpperCase())
  return path.replace(/\/+$/, '') || '/'
}

// The target of a scope and a path, such as the two parts of a bookmark. A folder
// without a path is the host. Undefined when no list can ever hold the path.
export function marketTarget(scope: TargetScope, raw = ''): MarketTarget | undefined {
  const path = scope === 'host' ? '' : samePath(raw || '/')
  return MarketTarget.safeParse(
    scope === 'folder' && path === '/' ? { scope: 'host', path: '' } : { scope, path },
  ).data
}

export type ReadTarget = {
  domain: string
  // The path that was typed, '/' without one.
  path: string
  scope: TargetScope | 'domain'
  target?: MarketTarget
  // Parameters or an anchor were typed. They never count.
  dropped: boolean
  // The path is one no saved list and no fetch can hold, such as a login page.
  refused: boolean
}
// An address as a domain and a part of it. Without a chosen scope a path means its
// folder, a file name such as .html the page itself.
export function readTarget(input: string, scope?: TargetScope | 'domain'): ReadTarget | undefined {
  const text = input.trim()
  const url = URL.parse(/^https?:\/\//i.test(text) ? text : 'https://' + text)
  const host = WebsiteDomain.safeParse(url?.hostname.replace(/\.$/, '')).data
  if (!url || !host) return undefined
  const path = samePath(url.pathname) ?? '/'
  const chosen =
    scope ?? (path === '/' ? 'domain' : /\.[a-z][a-z0-9]{1,4}$/i.test(path) ? 'page' : 'folder')
  const target = chosen === 'domain' ? undefined : marketTarget(chosen, path)
  return {
    domain: marketDomain(host),
    path,
    scope: chosen,
    ...(target && { target }),
    dropped: !!url.search || !!url.hash,
    refused: chosen !== 'domain' && !target,
  }
}

// Whether an address belongs to the target. Without one: to the domain or a subdomain.
export function inTarget(address: string, domain: string, target?: MarketTarget): boolean {
  const url = URL.parse(address)
  if (!url) return false
  const host = url.hostname
  if (!target) return host === domain || host.endsWith('.' + domain)
  if (!marketNames(domain).includes(host)) return false
  if (target.scope === 'host') return true
  const path = samePath(url.pathname) ?? '/'
  return path === target.path || (target.scope === 'folder' && path.startsWith(target.path + '/'))
}

// One key per target, equal for every spelling of it.
export const targetKey = ({ scope, path }: MarketTarget) => scope + ':' + path

// The path as a person reads it, /küche instead of /k%C3%BCche.
export function targetPathText(path: string) {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
export const targetText = (domain: string, target?: MarketTarget) =>
  domain + (target ? targetPathText(target.path) : '')
