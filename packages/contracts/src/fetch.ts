import { z } from 'zod'
import { reasonEnum } from './errors.ts'
import { OrganizationId, WorkspaceId } from './access.ts'

// A crawl of the public website stored in a workspace accepts up to auditPageLimit
// pages, with or without the optional owner proof. Local samples, previews and lab
// approvals stay at unverifiedPageLimit.
export const auditPageLimit = 5000
// Only a separately granted, free file-verified self-hosted run can exceed the
// ordinary cap. Readers must accept its actual page count on every installation.
export const ownedPageLimit = 10_000
export const unverifiedPageLimit = 100
// A new crawl covers the whole website up to the instance limit.
export const defaultPageLimit = auditPageLimit
// The largest HTML document a crawl reads, in UTF-8 bytes after decompression.
// Larger answers are skipped as oversize. Scripts and uploads keep 512 KiB.
export const pageHtmlBytes = 8_388_608
// A sitemap file may hold the protocol's 50 MiB uncompressed. The gateway passes
// only its <loc> entries on, within pageHtmlBytes.
export const sitemapBytes = 52_428_800
// Bytes of status line, headers and body as received for one page.
export const transferLimit = pageHtmlBytes + 65_536
export const pageLimitChoices = [25, 50, 100, 250, 500, 1000, 2500, 5000] as const

function siteOrigin(protocol: 'http:' | 'https:', hostAllowed: (host: string) => boolean) {
  return z
    .string()
    .max(253 + protocol.length + 2)
    .refine((raw) => {
      const u = URL.parse(raw)
      return (
        !!u &&
        u.origin === raw &&
        u.protocol === protocol &&
        !u.port &&
        u.hostname.length <= 253 &&
        hostAllowed(u.hostname) &&
        u.hostname.split('.').every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
      )
    })
}
// Reserved hostnames identify operator-supplied static exports. The addresses below
// exist only inside an isolated, gatewayless Docker network. Never use public DNS.
const lab = (host: string) => /\.(?:example|test)$/.test(host)
export const PreviewOrigin = siteOrigin('http:', lab)
export const HttpsOrigin = siteOrigin('https:', lab)
const publicHost = (host: string) =>
  /\.[a-z][a-z0-9-]+$/.test(host) &&
  !lab(host) &&
  !/\.(?:localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$/.test(host) &&
  !/(^|\.)example\.(?:com|net|org)$/.test(host)
export const PublicHttpsOrigin = siteOrigin('https:', publicHost)
// Rule set 10. The origin of an external link target a status check may request:
// a public name over HTTPS or HTTP on the default port. Never an IP literal.
export const PlainHttpOrigin = siteOrigin('http:', publicHost)
export const LinkOrigin = z.union([PublicHttpsOrigin, PlainHttpOrigin])
export const Slot = z.int().min(0).max(31)
export function previewNetwork(slot: number) {
  const ip = (n: number) => '93.184.216.' + (Slot.parse(slot) * 8 + n)
  return { subnet: ip(0) + '/29', site: ip(2), dns: ip(3), browser: ip(4) }
}

// The operator chooses an isolated network slot, never a proxy, resolver
// address, upstream port or trust override.
export const HttpsBinding = z.strictObject({
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  approvalId: z.uuid().toLowerCase(),
})
export type HttpsBinding = z.infer<typeof HttpsBinding>
export const HttpsProfile = HttpsBinding.extend({
  origin: HttpsOrigin,
  expiresAt: z.int().positive(),
  slot: Slot,
})
export type HttpsProfile = z.infer<typeof HttpsProfile>
// Public approvals cannot be substituted for laboratory grants. Only the
// operator supplies the network policy. It never crosses the worker socket.
export const PublicHttpsBinding = HttpsBinding.extend({ kind: z.literal('public') })
export type PublicHttpsBinding = z.infer<typeof PublicHttpsBinding>
export const PublicCadence = z.enum(['hourly', 'daily', 'weekly'])
export type PublicCadence = z.infer<typeof PublicCadence>
export const publicInterval = { hourly: 3_600_000, daily: 86_400_000, weekly: 604_800_000 }
export function publicLifetime(cadence?: PublicCadence) {
  return (cadence === 'weekly' ? 28 : cadence === 'daily' ? 7 : 1) * 86_400_000
}
export const PublicHttpsProfile = PublicHttpsBinding.extend({
  origin: PublicHttpsOrigin,
  expiresAt: z.int().positive(),
  cadence: PublicCadence.optional(),
})
export type PublicHttpsProfile = z.infer<typeof PublicHttpsProfile>
// 'public' is a fetch service that takes the origin of each site crawl from its job.
export type BrowserStatus = 'offline' | 'socket' | 'http' | 'public' | HttpsProfile | PublicHttpsProfile
// This exact operator-placed resource is never part of an audit or a report.
export const verificationPath = '/crawl-foundry-verification.txt'
export const verificationDigest = z.string().regex(/^[0-9a-f]{64}$/)

// Scope one audit to clean public paths. Exclude query strings, encoded separators,
// credentials and long opaque path segments from stored and displayed evidence.
// A token is one piece of 40 or more ASCII letters and digits between separators
// (- / . _ ~ and the allowed punctuation) or a dotted JWT. Long slugs of hyphenated
// words, digit runs (EAN, GTIN, dates), hex below 40 characters and UUIDs are normal
// product and article ids and stay valid (rule set 7). Readable punctuation
// + , : @ ( ) [ ] is allowed. apps/server/src/tracker.ts keeps the stricter
// visitor rule on purpose, see there.
export const opaquePiece = /[a-zA-Z0-9]{40}|eyJ[\w-]+\.[\w-]+\./
const emailPiece = /[^/@]@[^/@]+\.[^/@]/u
export const PagePath = z
  .string()
  .max(600)
  .refine((value) => {
    if (!/^\/(?!\/)/.test(value) || /[?#\\]/.test(value) || /%(?:2f|5c|25|3f|23)/i.test(value))
      return false
    try {
      const path = decodeURIComponent(value)
      if (!/^\/[\p{L}\p{M}\p{N}._~/+,:@()[\]-]*$/u.test(path) || opaquePiece.test(path)) return false
      // @ is allowed for handles like /@team, never for an e-mail address.
      if (emailPiece.test(path)) return false
      if (
        path
          .split('/')
          .some((s) =>
            /^(?:admin|wp-admin|wp-login\.php|login|logout|password|reset|reset[-_]password|invite|token|key|verify|auth|oauth|confirm|recover|unsubscribe|session|account|private|api|access[-_]token)$/i.test(
              s,
            ),
          )
      )
        return false
      return new URL(value, 'https://origin.example').pathname === value
    } catch {
      return false
    }
  })
// Page URLs keep their query from rule set 8 on. The query is normalized: tracking
// parameters (utm_*, gclid, fbclid, msclkid, mc_cid, mc_eid, _ga, ref) and session
// ids (sid, session, sessionid, PHPSESSID, JSESSIONID) are
// removed. Parameters that carry credentials (token, key, auth and similar names)
// and values that look like a token, JWT, e-mail address or URL refuse the whole
// URL, so it is never requested or stored. The rest is sorted by name and value
// and percent-encoded, a fragment is dropped.
export const queryVariantLimit = 50
const trackingParameter = /^(?:utm_.*|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|ref)$/i
const sessionParameter = /^(?:sid|session|sessionid|phpsessid|jsessionid)$/i
const secretParameter =
  /^(?:token|key|auth|(?:access|auth|api|csrf|xsrf|refresh|bearer|id)[-_]?tokens?|tokens|sessid|(?:api|access|private|secret)[-_]?keys?|secrets?|passw(?:or)?ds?|pwd|credentials?|signatures?|sig|jwt|code|state|nonce|email|e-mail|mail)$/i
const queryBytes = 300
const queryParameters = 20
// '' without parameters, undefined when the URL must not be used.
export function pageQuery(search: string): string | undefined {
  return normalizedQuery(search, false)
}

// Comparison only. A request still needs the exact form accepted by CrawlPath.
function normalizedQuery(search: string, stable: boolean): string | undefined {
  const raw = search.startsWith('?') ? search.slice(1) : search
  if (!raw) return ''
  if (raw.length > 2048 || /\p{Cc}|#/u.test(raw)) return undefined
  try {
    const kept: [string, string][] = []
    for (const [name, value] of new URLSearchParams(raw)) {
      if (!name || trackingParameter.test(name) || sessionParameter.test(name)) continue
      if (
        secretParameter.test(name) ||
        !name.isWellFormed() ||
        !value.isWellFormed() ||
        /\p{Cc}/u.test(name + value) ||
        opaquePiece.test(name + ' ' + value) ||
        emailPiece.test(value) ||
        /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
      )
        return undefined
      kept.push([name, value])
    }
    if (kept.length > queryParameters) return undefined
    kept.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : stable ? 0 : x < y ? -1 : x > y ? 1 : 0))
    const query = kept
      .map(([name, value]) => encodeURIComponent(name) + '=' + encodeURIComponent(value))
      .join('&')
    return query.length > queryBytes ? undefined : query
  } catch {
    return undefined
  }
}
// A page of a crawl: a PagePath with an optional normalized query.
// 600 characters in all, like a plain path, so every stored path keeps its bound.
export const CrawlPath = z
  .string()
  .max(600)
  .refine((value) => {
    const at = value.indexOf('?')
    if (at < 0) return PagePath.safeParse(value).success
    const query = value.slice(at + 1)
    return PagePath.safeParse(value.slice(0, at)).success && query !== '' && pageQuery(query) === query
  })
export type CrawlPath = z.infer<typeof CrawlPath>
// The path part of a crawl path, for scope rules, folders and templates.
export function pathOnly(path: string) {
  const at = path.indexOf('?')
  return at < 0 ? path : path.slice(0, at)
}
// Evidence contains only short local paths. Never truncate a URL into a different URL.
export const ProofPath = CrawlPath.refine(
  (path) => path.length <= 160 && !/\/(?:\.|%2e|\/)/i.test(pathOnly(path)),
)
// New asset evidence also omits paths with a private, token, session or key word in
// any decoded part between separators or path segments. Such a file is still counted.
const sensitivePart =
  /^(?:private|(?:access|auth|api|csrf|xsrf|refresh|bearer)?tokens?|sessions?(?:id)?|sessid|(?:api|access|private|secret)?keys?|secrets?|passw(?:or)?ds?|credentials?|auth|signatures?|jwt)$/i
export const AssetPath = ProofPath.refine((path) => {
  if (path.includes('?')) return false
  try {
    return !decodeURIComponent(path)
      .split(/[/._~-]+/)
      .some((part) => sensitivePart.test(part))
  } catch {
    return false
  }
})
// An opted-in resource status check requests only stored, safe static image,
// script or stylesheet files. Never documents, data files, queries or anything else.
export const AssetRequestPath = AssetPath.refine((path) =>
  /\.(?:png|jpe?g|webp|avif|svg|gif|ico|css|m?js)$/i.test(path),
)
export type AssetRequestPath = z.infer<typeof AssetRequestPath>
export function assetEncoding(path: string) {
  return /\.(?:css|m?js)$/i.test(path) ? 'gzip, deflate, br' : 'identity'
}
// One file under every escape spelling or Unicode composition. Only for a validated path.
export function assetKey(path: string) {
  return decodeURIComponent(path).normalize('NFC')
}
// At most this many distinct files per run, all within one bounded window. The
// requests share the host pool and its pace, so the window allows one per second
// at the slowest polite rate plus a margin.
export const assetRequestLimit = 500
export const assetRequestWindow = 600_000

// Rule set 10. Status checks of external link targets. Each distinct target is
// requested at most once per run (HEAD, then a GET closed after the headers),
// within robots.txt, one request at a time per host, sixteen hosts at a time and
// the hosts with the most targets first. The checks run as their own phase after the
// page crawl and before publication. A typical site links a few hundred distinct
// external targets on many hosts, often a few hundred on one documentation host.
// Each host starts at one request per second and rises like the crawl rate up to
// externalLinkRate while it answers within a second and without server errors. A
// slow answer, a timeout or a 5xx returns it to one, a 429 or 503 pauses it. A
// target first gets externalLinkTimeout per hop, targets without an answer are asked
// once more at the end with externalLinkRetryTimeout. The phase ends after
// externalLinkWindow, further targets stay unchecked and are counted.
export const externalLinkLimit = 2000
export const externalLinkWindow = 240_000
export const externalLinkHosts = 16
export const externalLinkRate = 3
export const externalLinkTimeout = 5_000
export const externalLinkRetryTimeout = 15_000
// Successful answers can be reused within the same workspace and approval.
export const externalLinkReuse = 86_400_000
// Redirects followed per target. Every hop is a new, separately validated request.
export const externalLinkHops = 3
// Distinct external targets the parser keeps per page for the check. Addresses
// longer than externalUrlBytes are counted but never kept or requested.
export const externalPageLimit = 100
export const externalUrlBytes = 400
// Stored proof of an external target: scheme, host and a safe path. Never a query,
// fragment, port or credentials. Longer or unsafe paths keep the origin only.
export const ExternalUrl = z
  .string()
  .max(200)
  .refine((value) => {
    const url = URL.parse(value)
    return (
      !!url &&
      url.href === value &&
      /^https?:$/.test(url.protocol) &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      PagePath.safeParse(url.pathname).success
    )
  })
export type ExternalUrl = z.infer<typeof ExternalUrl>
// Hosts that only exist in a development or private network: localhost, reserved
// names, private and loopback IP literals, and staging-like subdomains of the site.
export function environmentHost(host: string, site: string) {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    name === 'localhost' ||
    /\.(?:localhost|local|internal|test|invalid|lan|home|corp|intranet)$/.test(name) ||
    /^(?:10|127|0)\.\d+\.\d+\.\d+$/.test(name) ||
    /^(?:192\.168|169\.254)\.\d+\.\d+$/.test(name) ||
    /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(name) ||
    /^(?:::1?|f[cd][0-9a-f]{0,2}:.*|fe80:.*)$/.test(name)
  )
    return true
  const base = site
    .toLowerCase()
    .replace(/^www\./, '')
    .split('.')
    .slice(-2)
    .join('.')
  const labels = name.split('.')
  return (
    name.endsWith('.' + base) &&
    labels.length > base.split('.').length &&
    labels
      .slice(0, -base.split('.').length)
      .some((label) =>
        /^(?:staging|stage|stg|dev|develop|development|test|testing|qa|uat|preview|sandbox)(?:\d+)?$/.test(
          label,
        ),
      )
  )
}
// The bare and www name of a host, for links that point to the site itself.
function siteName(host: string) {
  return host.toLowerCase().replace(/^www\./, '')
}
// The request path of an external link target: a safe path and the query as the
// link wrote it, without fragment and without tracking or session parameters, so
// ?utm_source=… and the plain link stay one target. Only the target's own host
// receives the query and no evidence keeps it (ExternalUrl). Credentials and other
// origins never pass.
export function linkPath(value: string, origin: string) {
  if (!value || value.length > 2048 || /\p{Cc}|\\/u.test(value)) return undefined
  const parsed = URL.parse(value, origin + '/')
  if (!parsed || parsed.origin !== origin || parsed.username || parsed.password) return undefined
  const path = PagePath.safeParse(parsed.pathname).data
  if (!path || !parsed.search.isWellFormed()) return undefined
  const params = parsed.searchParams
  const noise = [...params.keys()].filter(
    (name) => trackingParameter.test(name) || sessionParameter.test(name),
  )
  if (!noise.length) return path + parsed.search
  for (const name of noise) params.delete(name)
  const query = params.toString()
  return query ? path + '?' + query : path
}
// A link of a page to another origin. `url` is the address a status check may
// request (a public name, the default port, a safe path and the link's query),
// absent for addresses that are never requested: the site under another scheme or
// name, development hosts, IP literals, ports and unsafe paths. `proof` is the
// stored evidence, the origin and a safe path or null. Undefined for links of the
// same origin, other schemes, credentials and malformed values.
export function externalLink(value: string, origin: string, base: string) {
  if (!value || value.length > 2048 || /\p{Cc}|\\/u.test(value)) return undefined
  const parsed = URL.parse(value, origin + base)
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.origin === origin) return undefined
  if (parsed.username || parsed.password) return undefined
  const site = new URL(origin).hostname
  const environment = environmentHost(parsed.hostname, site)
  const own = siteName(parsed.hostname) === siteName(site)
  const insecure = origin.startsWith('https:') && parsed.protocol === 'http:'
  const safe = !parsed.port && PagePath.safeParse(parsed.pathname).success
  const proofValue = parsed.port ? null : parsed.origin + (safe ? parsed.pathname : '/')
  const proof = proofValue && ExternalUrl.safeParse(proofValue).success ? proofValue : null
  const requestable = !environment && !own && !parsed.port && LinkOrigin.safeParse(parsed.origin).success
  const path = requestable ? linkPath(parsed.href, parsed.origin) : undefined
  return {
    ...(path && parsed.origin.length + path.length <= externalUrlBytes && { url: parsed.origin + path }),
    // Identifies the target within one page. Never stored.
    key: parsed.origin + parsed.pathname,
    proof,
    environment,
    own,
    insecure,
  }
}
export type ExternalLink = NonNullable<ReturnType<typeof externalLink>>

// An image preview requests one stored raster image of a run. SVG is refused because
// it can carry script and external references. The bytes pass through memory only.
export const ImageRequestPath = AssetPath.refine((path) => /\.(?:png|jpe?g|webp|avif|gif)$/i.test(path))
export const ImageType = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/gif'])
export type ImageType = z.infer<typeof ImageType>
export const imagePreviewBytes = 1_572_864
// The type a file's leading bytes prove. The declared type alone never counts.
export function sniffImage(bytes: Uint8Array): ImageType | undefined {
  const at = (offset: number, text: string) =>
    [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0))
  if (bytes[0] === 0x89 && at(1, 'PNG\r\n\x1a\n')) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return 'image/gif'
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp'
  if (at(4, 'ftypavif') || at(4, 'ftypavis')) return 'image/avif'
  return undefined
}

// Paths are readable literal prefixes of at most 128 encoded characters. The
// bridge bounds a fetch request by fetchRequestBytes, which fits the largest scope.
export const includeLimit = 50
export const excludeLimit = 100
export const depthLimit = 24
export const fetchRequestBytes = 128 * 1024
const prefix = z
  .string()
  .max(128)
  .refine((value) => {
    if (
      !value.isWellFormed() ||
      value.includes('//') ||
      value.endsWith('/') ||
      value.toLowerCase() === verificationPath ||
      value.toLowerCase() === '/robots.txt'
    )
      return false
    const path = encodeURI(value)
    return path.length <= 128 && PagePath.safeParse(path).success
  })
export const CrawlScope = z
  .strictObject({
    maxDepth: z.int().min(1).max(depthLimit).optional(),
    include: z.array(prefix).min(1).max(includeLimit).optional(),
    exclude: z.array(prefix).min(1).max(excludeLimit).optional(),
  })
  .refine(({ maxDepth, include, exclude }) => !!(maxDepth || include || exclude))
export type CrawlScope = z.infer<typeof CrawlScope>

// Website settings of a new crawl beside its page limit. Null: every click depth.
export const CrawlDefaults = z.strictObject({
  rendering: z.enum(['auto', 'all', 'off']),
  maxDepth: z.int().min(1).max(depthLimit).nullable(),
  exclude: z.array(prefix.min(2)).max(excludeLimit),
})
export type CrawlDefaults = z.infer<typeof CrawlDefaults>

// The homepage is the only seed. Include rules select HTML paths, exclusions
// also cover optional resources. Never treat /shopper as a child of /shop.
export function withinCrawl(scope: CrawlScope | undefined, path: string, resource = false) {
  if (!scope || pathOnly(path) === '/') return true
  const local = decodeURIComponent(pathOnly(path)).normalize('NFC')
  if (local.includes('//')) return false
  const matches = (entry: string) => {
    const wanted = entry.normalize('NFC')
    return local === wanted || local.startsWith(wanted + '/')
  }
  return !scope.exclude?.some(matches) && (resource || !scope.include || scope.include.some(matches))
}
// 'robots' returns the Sitemap lines of the robots.txt the gateway already read.
// 'link' (rule set 10) reads only the status of one external link target, see
// externalLinkLimit. Its origin is the target's, never the audited site.
// 'probe' (rule set 12) reads the status and Location of one page of a crawled host
// over plain http, within that origin's robots.txt, never followed (http-probe.ts).
const Resource = z.enum(['script', 'sitemap', 'asset', 'image', 'robots', 'link', 'probe']).optional()
// Only renderer scripts, sitemaps and the robots.txt sitemap list may lie outside
// the include rules. Pages and asset status requests stay within them.
export function includeExempt(resource: z.infer<typeof Resource>) {
  return resource === 'script' || resource === 'sitemap' || resource === 'robots'
}

export const FetchJob = z
  .strictObject({
    study: z.literal(true).optional(),
    run: z.uuid(),
    origin: z.string().min(1).max(280),
    // Pages and renderer scripts may carry a normalized query. Other resources never do.
    // An external link target keeps the query of its link (linkPath).
    path: z.string().min(1).max(600),
    binding: z.union([HttpsBinding, PublicHttpsBinding]).optional(),
    verification: verificationDigest.optional(),
    // 'asset' reads the response headers of one stored static file. 'image' reads the
    // bytes of one stored raster image for a preview. Public routes only.
    resource: Resource,
    scope: CrawlScope.optional(),
    // Rule set 13. Pages are requested with a mobile user agent. 'desktop' asks for the
    // desktop version of one page of a confirmed public crawl, never a resource.
    device: z.literal('desktop').optional(),
  })
  .refine(
    ({ study, resource, origin, path, verification, binding }) =>
      !study ||
      (!!binding &&
        'kind' in binding &&
        !verification &&
        PublicHttpsOrigin.safeParse(origin).success &&
        (!resource || resource === 'robots' || resource === 'sitemap') &&
        localLink(path, origin, '/') === path &&
        !/[?#]/.test(path)),
  )
  .refine(({ device, resource, binding }) => !device || (!resource && !!binding && 'kind' in binding))
  .refine(({ resource, scope, binding, verification, origin, path }) =>
    resource === 'link'
      ? !!binding &&
        'kind' in binding &&
        !verification &&
        !scope &&
        LinkOrigin.safeParse(origin).success &&
        origin.length + path.length <= externalUrlBytes &&
        linkPath(path, origin) === path
      : !CrawlPath.safeParse(path).success
        ? false
        : resource === 'probe'
          ? !!binding &&
            'kind' in binding &&
            !verification &&
            !scope &&
            PlainHttpOrigin.safeParse(origin).success &&
            pageLink(path, origin, '/') === path
          : (!resource && !scope) ||
            (!!binding &&
              'kind' in binding &&
              !verification &&
              PublicHttpsOrigin.safeParse(origin).success &&
              (!resource ||
                (resource === 'asset'
                  ? AssetRequestPath.safeParse(path).success
                  : resource === 'image'
                    ? ImageRequestPath.safeParse(path).success && !scope
                    : resource === 'script'
                      ? /\.m?js$/i.test(pathOnly(path))
                      : resource === 'robots'
                        ? path === '/robots.txt'
                        : // A sitemap may have any local path robots.txt names.
                          path !== '/robots.txt')) &&
              // Pages and renderer scripts may carry a normalized query (pageQuery).
              (resource && resource !== 'script'
                ? localLink(path, origin, '/')
                : pageLink(path, origin, '/')) === path &&
              withinCrawl(scope, path, includeExempt(resource))),
  )
export type FetchJob = z.infer<typeof FetchJob>
export const fetchFailureFamily = {
  denied: 'site',
  robots: 'site',
  unreachable: 'site',
  oversize: 'site',
  interrupted: 'transient',
  unsupported: 'site',
  busy: 'transient',
  // Site crawls only: the name has no public address, or a redirect leaves the origin.
  dns: 'site',
  redirect: 'site',
} as const
export const FetchFailure = reasonEnum(fetchFailureFamily)
export const ContentSecurityPolicies = z
  .array(
    z
      .string()
      .max(16384)
      .regex(/^[\t\x20-\x7e\x80-\xff]*$/),
  )
  .min(1)
  .max(1024)
  .refine((fields) => fields.join('').length <= 16384)
// Polite parallel requests to one approved public host. Operators choose 2 to 6
// with CF_CRAWL_CONNECTIONS. Rate limits halve it at runtime.
export const crawlConnections = { minimum: 2, standard: 3, maximum: 6 } as const
// Requests per second to one approved public host. A run starts at
// CF_CRAWL_RATE (standard 3) and rises by one after a series of fast, error-free
// answers up to CF_CRAWL_RATE_MAX (standard 5 for a self-hosted installation,
// the hosted service sets 8). A 429 or 503 halves it, a slow answer returns it to
// the start rate, and a Crawl-delay or Request-rate in robots.txt always binds.
export const crawlRate = { minimum: 1, standard: 3, ceiling: 5, maximum: 10 } as const
export function hostRate(start?: string, ceiling?: string) {
  const pick = (value: string | undefined, fallback: number) => {
    const chosen = Number(value)
    return value &&
      Number.isInteger(chosen) &&
      chosen >= crawlRate.minimum &&
      chosen <= crawlRate.maximum
      ? chosen
      : fallback
  }
  const first = pick(start, crawlRate.standard)
  return { start: first, ceiling: Math.max(first, pick(ceiling, crawlRate.ceiling)) }
}
export function hostConnections(value?: string) {
  const chosen = Number(value)
  return Number.isInteger(chosen) &&
    chosen >= crawlConnections.minimum &&
    chosen <= crawlConnections.maximum
    ? chosen
    : crawlConnections.standard
}
// A rate-limited public host asks the crawl to wait at least this long before
// the same request. Never a final failure of a run.
export const throttlePauseLimit = 120_000
// A fixed, short selection of the final page answer of a public crawl. Values
// are trimmed printable ASCII of at most responseValueLimit characters, longer
// ones are cut there. Never cookies, Set-Cookie, Location or any other header.
// ttfb: milliseconds from sending the request to the first response byte, the
// connection included. transferred: bytes of the status line, header block and
// body as received. The gateway asks for identity encoding, so the body counts
// as many bytes as the stored HTML size unless the server compressed it anyway.
export const responseValueLimit = 200
const headerValue = z
  .string()
  .min(1)
  .max(responseValueLimit)
  .regex(/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/)
export const responseHeaders = {
  type: 'content-type',
  cache: 'cache-control',
  etag: 'etag',
  modified: 'last-modified',
  hsts: 'strict-transport-security',
  csp: 'content-security-policy',
  frame: 'x-frame-options',
  nosniff: 'x-content-type-options',
  referrer: 'referrer-policy',
  // Rule set 13. Vary: User-Agent says the page may differ between mobile and desktop.
  vary: 'vary',
} as const
export const PageResponse = z.strictObject({
  decodedBytes: z.int().min(0).max(pageHtmlBytes).optional(),
  ttfb: z.int().min(0).max(86_400_000),
  transferred: z.int().min(0).max(transferLimit),
  type: headerValue.optional(),
  cache: headerValue.optional(),
  etag: headerValue.optional(),
  modified: headerValue.optional(),
  hsts: headerValue.optional(),
  csp: headerValue.optional(),
  frameAncestors: z.boolean().optional(),
  frame: headerValue.optional(),
  nosniff: headerValue.optional(),
  referrer: headerValue.optional(),
  vary: headerValue.optional(),
})
export type PageResponse = z.infer<typeof PageResponse>
// Rule set 13. Whether a page answer may change with the user agent.
export const variesByAgent = (response: PageResponse | undefined) =>
  !!response?.vary && /(?:^|,)\s*(?:user-agent|\*)\s*(?=,|$)/i.test(response.vary)
// Store only recognized type families and the presence of cache instructions.
export const AssetDelivery = z.strictObject({
  type: z.enum(['image', 'script', 'style', 'html', 'text', 'json', 'pdf']).optional(),
  cache: z.boolean(),
  ttfb: PageResponse.shape.ttfb.optional(),
})
export type AssetDelivery = z.infer<typeof AssetDelivery>
// Selected link relations for analysis only. Never persist raw header values.
const HeadLink = z.strictObject({
  href: z.string().max(2048),
  lang: z.string().max(64).optional(),
})
export type HeadLink = z.infer<typeof HeadLink>
const Restrictions = z.strictObject({ noindex: z.boolean(), nofollow: z.boolean() })
export const RobotDirectives = Restrictions.extend({
  googlebot: Restrictions.optional(),
  bingbot: Restrictions.optional(),
})
export type RobotDirectives = z.infer<typeof RobotDirectives>

// A restriction accumulates across fields. A parameter such as
// max-image-preview: none is not a robots restriction.
export function restrictRobots(rules: RobotDirectives, agent: string, value: string) {
  if (agent !== 'robots' && agent !== '*' && agent !== 'googlebot' && agent !== 'bingbot') return
  const words = value.toLowerCase().replace(/\s+/g, ' ')
  const directive = /(?:^|,|(?<!:) )(noindex|nofollow|none)(?=$|,| (?!:))/g
  for (const [, word] of words.matchAll(directive)) {
    const target =
      agent === 'googlebot' || agent === 'bingbot'
        ? (rules[agent] ??= { noindex: false, nofollow: false })
        : rules
    target.noindex ||= word !== 'nofollow'
    target.nofollow ||= word !== 'noindex'
  }
}

const RedirectCause = z.enum(['loop', 'missing', 'limit', 'away', 'twin', 'unsafe'])
export type RedirectCause = z.infer<typeof RedirectCause>
export const Fetched = z.discriminatedUnion('ok', [
  z
    .strictObject({
      ok: z.literal(true),
      // A page path, or the path and query of an external link target (linkPath).
      path: z.string().min(1).max(600),
      status: z.int().min(200).max(599),
      redirects: z.int().min(0).max(5),
      html: z.string().max(pageHtmlBytes),
      csp: ContentSecurityPolicies.optional(),
      headLinks: z.array(HeadLink).max(512).optional(),
      robots: RobotDirectives.optional(),
      // Asset GET. No body or redirect target.
      delivery: AssetDelivery.optional(),
      assetBytes: z.int().nonnegative().optional(),
      asset: z.literal(true).optional(),
      // Rule set 10. Only the status of an external link target and, for a redirect,
      // its Location for the next separately checked hop. Never stored.
      link: z.literal(true).optional(),
      // Rule set 12. Only the status and Location of one plain http page of a crawled
      // host (resource 'probe'). The service never follows it and reads no body.
      probe: z.literal(true).optional(),
      location: z.string().min(1).max(2048).optional(),
      unclearLocation: z.literal(true).optional(),
      // Milliseconds of the final request. Security headers of a page as a bit mask:
      // 1 active HSTS, 2 CSP, 4 nosniff, 8 frame protection, 16 Referrer-Policy.
      elapsed: z.int().min(0).max(86_400_000).optional(),
      headers: z.int().min(0).max(31).optional(),
      // Only for a page of a public site crawl, like `headers`.
      response: PageResponse.optional(),
      // The proven type and base64 bytes of an image preview. Never stored by anyone.
      image: z
        .strictObject({
          type: ImageType,
          data: z.base64().max(Math.ceil(imagePreviewBytes / 3) * 4),
        })
        .optional(),
    })
    .refine(
      (v) =>
        (!v.unclearLocation || (v.link && !v.location && v.status >= 300 && v.status < 400)) &&
        (!v.location || ((!!v.link || !!v.probe) && v.status >= 300 && v.status < 400)),
    )
    .refine((v) => (v.assetBytes === undefined && !v.delivery) || (v.asset === true && v.status === 200))
    .refine((v) => !v.headLinks || (v.status === 200 && !v.asset && !v.image && !v.link && !v.probe))
    .refine(
      (v) =>
        (!v.image ||
          (v.status === 200 &&
            v.html === '' &&
            !v.asset &&
            !v.csp &&
            !v.robots &&
            v.headers === undefined)) &&
        (v.headers === undefined || (v.status === 200 && !v.asset)) &&
        (v.response === undefined || (v.headers !== undefined && !v.image)) &&
        (!v.probe || (!v.link && !v.asset && v.headers === undefined && !v.image)) &&
        (v.link
          ? !v.asset && v.headers === undefined && !v.image
          : CrawlPath.safeParse(v.path).success) &&
        (v.asset || v.link || v.probe
          ? v.html === '' && v.redirects === 0 && !v.csp && !v.robots
          : v.status === 200
            ? new TextEncoder().encode(v.html).byteLength <= pageHtmlBytes
            : (v.status === 204 || v.status >= 400) && v.html === '' && !v.csp && !v.robots),
    ),
  // 'throttled' carries the pause the gateway keeps for the host after a 429 or
  // 503, or the wait for a free slot or token under a strict crawl delay. The
  // crawl waits and asks again, or switches to its next fallback.
  z
    .strictObject({
      ok: z.literal(false),
      reason: z.union([FetchFailure, z.literal('throttled')]),
      unreadable: z.literal(true).optional(),
      redirectCause: RedirectCause.optional(),
      targetHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      retryAfter: z.int().min(0).max(throttlePauseLimit).optional(),
      // The wait comes from the host's pace, not from a rate limit answer.
      paced: z.literal(true).optional(),
      // The rate limit answer of this path, so a path that keeps refusing can be
      // stored as an error page instead of stopping the run.
      status: z.union([z.literal(429), z.literal(503)]).optional(),
    })
    .refine(
      (v) =>
        (!v.redirectCause || v.reason === 'redirect') &&
        (!v.targetHash || v.redirectCause === 'away') &&
        (!v.unreadable || v.reason === 'robots') &&
        (v.reason === 'throttled') === (v.retryAfter !== undefined) &&
        (!v.paced || !!v.retryAfter) &&
        (!v.status || (v.reason === 'throttled' && !v.paced)),
    ),
])
export type Fetched = z.infer<typeof Fetched>
export const StudyFetch = z.strictObject({
  kind: z.enum(['dns', 'robots', 'sitemap', 'page']),
  host: z.hostname().max(253).refine(publicHost),
})
export type StudyFetch = z.infer<typeof StudyFetch>
export type Permit = (request?: StudyFetch) => Promise<boolean>
export type FetchPage = (job: FetchJob, signal: AbortSignal, authorize?: Permit) => Promise<Fetched>
export const Challenge = z.strictObject({ ticket: z.uuid(), request: StudyFetch.optional() })
export const Approval = Challenge.extend({ allowed: z.boolean() })

export function localLink(value: string, origin: string, base: string) {
  if (!value || value.length > 900 || /\p{Cc}|\\/u.test(value) || value.includes('?')) return undefined
  const parsed = URL.parse(value, origin + base)
  if (!parsed || parsed.origin !== origin || parsed.username || parsed.password || parsed.search)
    return undefined
  const path = PagePath.safeParse(parsed.pathname).data
  return path && decodeURIComponent(path).toLowerCase() !== verificationPath ? path : undefined
}
// A page of the same origin with its normalized query (pageQuery). Undefined for
// another origin, credentials, private paths and queries with a secret.
export function pageLink(value: string, origin: string, base: string) {
  if (!value || value.length > 2048 || /\p{Cc}|\\/u.test(value)) return undefined
  const parsed = URL.parse(value, origin + base)
  if (!parsed || parsed.origin !== origin || parsed.username || parsed.password) return undefined
  const path = PagePath.safeParse(parsed.pathname).data
  if (!path || decodeURIComponent(path).toLowerCase() === verificationPath) return undefined
  const query = pageQuery(parsed.search)
  if (query === undefined) return undefined
  return query ? path + '?' + query : path
}
// Comparison keys preserve priorities. They never authorize a request.
export function comparisonPath(url: URL) {
  const path = pageLink(url.href, url.origin, '/')
  if (!path || !path.includes('?')) return path
  const query = normalizedQuery(url.search, true)
  return query ? pathOnly(path) + '?' + query : undefined
}

export function exactPageLink(value: string, origin: string, base: string) {
  const path = pageLink(value, origin, base)
  if (!path || !path.includes('?')) return path
  const query = normalizedQuery(new URL(value, origin + base).search, true)
  return path.slice(path.indexOf('?') + 1) === query ? path : undefined
}

// A script, stylesheet or image of the same origin. A cache-busting query such as
// ?v=3 or ?dpl=… and a fragment are cut, the path stays. The query is never stored,
// so a token in it never reaches evidence. Pages keep the strict localLink.
export function localAsset(value: string, origin: string, base: string) {
  if (!value || value.length > 2048 || /\p{Cc}|\\/u.test(value)) return undefined
  const cut = value.search(/[?#]/)
  return localLink(cut < 0 ? value : value.slice(0, cut), origin, base)
}
