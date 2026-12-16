import { z } from 'zod'
import { OrganizationId, WorkspaceId } from './access.ts'

// A crawl of the public website stored in a workspace accepts up to auditPageLimit
// pages, with or without the optional owner proof. Local samples, previews and lab
// approvals stay at unverifiedPageLimit.
export const auditPageLimit = 5000
export const unverifiedPageLimit = 100
// A new crawl covers the whole website up to the instance limit.
export const defaultPageLimit = auditPageLimit
// The largest HTML document a crawl reads, in UTF-8 bytes. Larger answers are
// skipped as oversize. Sitemaps, scripts and uploads keep their own 512 KiB bound.
export const pageHtmlBytes = 2_097_152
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
export const PublicHttpsOrigin = siteOrigin(
  'https:',
  (host) =>
    /\.[a-z][a-z0-9-]+$/.test(host) &&
    !lab(host) &&
    !/\.(?:localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$/.test(host) &&
    !/(^|\.)example\.(?:com|net|org)$/.test(host),
)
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
// (- / . _ ~) or a dotted JWT. Long slugs of hyphenated words stay valid. Digit,
// hex and UUID segments below remain blocked. apps/server/src/tracker.ts mirrors this.
const opaquePiece = /[a-zA-Z0-9]{40}|eyJ[\w-]+\.[\w-]+\./
export const PagePath = z
  .string()
  .max(600)
  .refine((value) => {
    if (!/^\/(?!\/)/.test(value) || /[?#\\]/.test(value) || /%(?:2f|5c|25|3f|23)/i.test(value))
      return false
    try {
      const path = decodeURIComponent(value)
      if (!/^\/[\p{L}\p{M}\p{N}._~/-]*$/u.test(path) || opaquePiece.test(path)) return false
      if (
        path
          .split('/')
          .some(
            (s) =>
              /^(?:admin|wp-admin|wp-login\.php|login|logout|password|reset|reset[-_]password|invite|token|key|verify|auth|oauth|confirm|recover|unsubscribe|session|account|private|api|access[-_]token)$/i.test(
                s,
              ) || /\d{12}|[a-f0-9]{20}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i.test(s),
          )
      )
        return false
      return new URL(value, 'https://origin.example').pathname === value
    } catch {
      return false
    }
  })
// Evidence contains only short local paths. Never truncate a URL into a different URL.
export const ProofPath = PagePath.max(160).refine((path) => !/\/(?:\.|%2e|\/)/i.test(path))
// New asset evidence also omits paths with a private, token, session or key word in
// any decoded part between separators or path segments. Such a file is still counted.
const sensitivePart =
  /^(?:private|(?:access|auth|api|csrf|xsrf|refresh|bearer)?tokens?|sessions?(?:id)?|sessid|(?:api|access|private|secret)?keys?|secrets?|passw(?:or)?ds?|credentials?|auth|signatures?|jwt)$/i
export const AssetPath = ProofPath.refine((path) => {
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
// One file under every escape spelling or Unicode composition. Only for a validated path.
export function assetKey(path: string) {
  return decodeURIComponent(path).normalize('NFC')
}
// At most this many distinct files per run, all within one bounded window.
export const assetRequestLimit = 8
export const assetRequestWindow = 12_000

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

// The homepage is the only seed. Include rules select HTML paths, exclusions
// also cover optional resources. Never treat /shopper as a child of /shop.
export function withinCrawl(scope: CrawlScope | undefined, path: string, resource = false) {
  if (!scope || path === '/') return true
  const local = decodeURIComponent(path).normalize('NFC')
  if (local.includes('//')) return false
  const matches = (entry: string) => {
    const wanted = entry.normalize('NFC')
    return local === wanted || local.startsWith(wanted + '/')
  }
  return !scope.exclude?.some(matches) && (resource || !scope.include || scope.include.some(matches))
}
const Resource = z.enum(['script', 'sitemap', 'asset', 'image']).optional()
// Only renderer scripts and sitemaps may lie outside the include rules. Pages and
// asset status requests stay within them. Exclusions always apply.
export function includeExempt(resource: z.infer<typeof Resource>) {
  return resource === 'script' || resource === 'sitemap'
}

export const FetchJob = z
  .strictObject({
    run: z.uuid(),
    origin: z.string().min(1).max(280),
    path: PagePath,
    binding: z.union([HttpsBinding, PublicHttpsBinding]).optional(),
    verification: verificationDigest.optional(),
    // 'asset' reads only the HTTP status of one stored static file. 'image' reads the
    // bytes of one stored raster image for a preview. Public routes only.
    resource: Resource,
    scope: CrawlScope.optional(),
  })
  .refine(
    ({ resource, scope, binding, verification, origin, path }) =>
      (!resource && !scope) ||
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
                ? /\.m?js$/i.test(path)
                : /\.xml$/i.test(path))) &&
        localLink(path, origin, '/') === path &&
        withinCrawl(scope, path, includeExempt(resource))),
  )
export type FetchJob = z.infer<typeof FetchJob>
export const FetchFailure = z.enum([
  'denied',
  'robots',
  'unreachable',
  'oversize',
  'interrupted',
  'unsupported',
  'busy',
  // Site crawls only: the name has no public address, or a redirect leaves the origin.
  'dns',
  'redirect',
])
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
// Polite parallel requests to one approved public host. The gateway enforces the
// pool and a token bucket of the same number of requests per second. Operators
// choose 2 to 4 with CF_CRAWL_CONNECTIONS. Rate limits halve it at runtime.
export const crawlConnections = { minimum: 2, standard: 3, maximum: 4 } as const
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
// ttfb: milliseconds from sending the request to the response headers, the
// connection included. transferred: bytes of the status line, header block and
// body as received. The gateway asks for identity encoding, so the body counts
// as many bytes as the stored HTML size.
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
} as const
export const PageResponse = z.strictObject({
  ttfb: z.int().min(0).max(86_400_000),
  transferred: z.int().min(0).max(2_097_152),
  type: headerValue.optional(),
  cache: headerValue.optional(),
  etag: headerValue.optional(),
  modified: headerValue.optional(),
  hsts: headerValue.optional(),
  csp: headerValue.optional(),
  frame: headerValue.optional(),
  nosniff: headerValue.optional(),
  referrer: headerValue.optional(),
})
export type PageResponse = z.infer<typeof PageResponse>
export const Fetched = z.discriminatedUnion('ok', [
  z
    .strictObject({
      ok: z.literal(true),
      path: PagePath,
      status: z.int().min(200).max(599),
      redirects: z.int().min(0).max(5),
      html: z.string().max(pageHtmlBytes),
      csp: ContentSecurityPolicies.optional(),
      robots: z.strictObject({ noindex: z.boolean(), nofollow: z.boolean() }).optional(),
      // Only the received status of an asset GET. No body, headers or redirect target.
      asset: z.literal(true).optional(),
      // Milliseconds of the final request. Security headers of a page as a bit mask:
      // 1 HSTS, 2 CSP, 4 nosniff, 8 X-Frame-Options, 16 Referrer-Policy.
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
        (!v.image ||
          (v.status === 200 &&
            v.html === '' &&
            !v.asset &&
            !v.csp &&
            !v.robots &&
            v.headers === undefined)) &&
        (v.headers === undefined || (v.status === 200 && !v.asset)) &&
        (v.response === undefined || (v.headers !== undefined && !v.image)) &&
        (v.asset
          ? v.html === '' && v.redirects === 0 && !v.csp && !v.robots
          : v.status === 200
            ? new TextEncoder().encode(v.html).byteLength <= pageHtmlBytes
            : v.status >= 400 && v.html === '' && !v.csp && !v.robots),
    ),
  // 'throttled' carries the pause the gateway keeps for the host after a 429 or
  // 503, or the wait for a free slot or token under a strict crawl delay. The
  // crawl waits and asks again, or switches to its next fallback.
  z
    .strictObject({
      ok: z.literal(false),
      reason: z.union([FetchFailure, z.literal('throttled')]),
      retryAfter: z.int().min(0).max(throttlePauseLimit).optional(),
      // The wait comes from the host's pace, not from a rate limit answer.
      paced: z.literal(true).optional(),
    })
    .refine(
      (v) => (v.reason === 'throttled') === (v.retryAfter !== undefined) && (!v.paced || !!v.retryAfter),
    ),
])
export type Fetched = z.infer<typeof Fetched>
export type Permit = () => Promise<boolean>
export type FetchPage = (job: FetchJob, signal: AbortSignal, authorize?: Permit) => Promise<Fetched>
export const Challenge = z.strictObject({ ticket: z.uuid() })
export const Approval = Challenge.extend({ allowed: z.boolean() })

export function localLink(value: string, origin: string, base: string) {
  if (!value || value.length > 900 || /\p{Cc}|\\/u.test(value) || value.includes('?')) return undefined
  const parsed = URL.parse(value, origin + base)
  if (!parsed || parsed.origin !== origin || parsed.username || parsed.password || parsed.search)
    return undefined
  const path = PagePath.safeParse(parsed.pathname).data
  return path && decodeURIComponent(path).toLowerCase() !== verificationPath ? path : undefined
}
