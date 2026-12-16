import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import { checkServerIdentity, rootCertificates } from 'node:tls'
import {
  ImageType,
  imagePreviewBytes,
  pageHtmlBytes,
  responseHeaders,
  responseValueLimit,
  sniffImage,
  throttlePauseLimit,
  verificationPath,
  type Fetched,
  type FetchJob,
  type PageResponse,
} from '@crawlfoundry/contracts/fetch'

type PageHeaders = Pick<Extract<Fetched, { ok: true }>, 'csp' | 'robots'>
// retryAfter: the pause a 429 or 503 response asked for, in milliseconds.
// security: the bit mask of present security headers of a page (see Fetched.headers).
export type Reply = {
  status: number
  location?: string
  body: string
  retryAfter?: number
  security?: number
  // A page answer: the fixed header selection, time to the headers and size.
  response?: PageResponse
  // An image preview: the proven type and the bytes, held in memory only.
  image?: { type: ImageType; data: Buffer }
} & PageHeaders
export type Send = (
  target: URL,
  address: string,
  policy: boolean,
  signal: AbortSignal,
  contact?: string,
  resource?: FetchJob['resource'],
) => Promise<Reply>
export class Refused extends Error {
  readonly reason: 'denied' | 'oversize' | 'unsupported' | 'robots' | 'unreachable' | 'dns' | 'redirect'
  constructor(reason: Refused['reason']) {
    super(reason)
    this.reason = reason
  }
}
export const redirectCodes = new Set([301, 302, 303, 307, 308])
export async function boundedText(stream: IncomingMessage, max: number) {
  const buffers: Buffer[] = []
  let size = 0
  for await (const part of stream) {
    if (!Buffer.isBuffer(part) || (size += part.byteLength) > max) throw new Refused('oversize')
    buffers.push(part)
  }
  if (!stream.complete) throw new Refused('unreachable')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers))
  } catch {
    throw new Refused('unsupported')
  }
}
// The raw bytes of a bounded body. Nothing is written to disk.
async function boundedBytes(stream: IncomingMessage, max: number) {
  const buffers: Buffer[] = []
  let size = 0
  for await (const part of stream) {
    if (!Buffer.isBuffer(part) || (size += part.byteLength) > max) throw new Refused('oversize')
    buffers.push(part)
  }
  if (!stream.complete) throw new Refused('unreachable')
  return Buffer.concat(buffers)
}
// One raster image whose declared type its leading bytes confirm. No SVG, no
// compression and nothing above the preview limit.
async function readImage(message: IncomingMessage): Promise<Reply> {
  const type = ImageType.safeParse(message.headers['content-type']?.trim().toLowerCase()).data
  if (
    !type ||
    message.headersDistinct['content-type']?.length !== 1 ||
    (message.headers['content-encoding'] ?? 'identity') !== 'identity'
  )
    throw new Refused('unsupported')
  if (Number(message.headers['content-length'] ?? 0) > imagePreviewBytes) throw new Refused('oversize')
  const data = await boundedBytes(message, imagePreviewBytes)
  if (sniffImage(data) !== type) throw new Refused('unsupported')
  return { status: 200, body: '', image: { type, data } }
}
// Seconds or an HTTP date, bounded by the longest single pause of a crawl.
export function retryAfter(value: string | undefined, now = Date.now()) {
  if (!value) return undefined
  const text = value.trim()
  const wait = /^\d{1,9}$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now
  return Number.isFinite(wait) ? Math.min(throttlePauseLimit, Math.max(0, Math.round(wait))) : undefined
}
// Presence only, never the values: HSTS, CSP, nosniff, X-Frame-Options, Referrer-Policy.
export function securityHeaders(fields: IncomingMessage['headersDistinct']): number | undefined {
  const present = (name: string) => !!fields[name]?.some((value) => value.trim())
  const mask =
    (present('strict-transport-security') ? 1 : 0) |
    (present('content-security-policy') ? 2 : 0) |
    (fields['x-content-type-options']?.some((value) => value.trim().toLowerCase() === 'nosniff')
      ? 4
      : 0) |
    (present('x-frame-options') ? 8 : 0) |
    (present('referrer-policy') ? 16 : 0)
  // Absent means none present, so a reply without security headers stays unchanged.
  return mask || undefined
}
function security(fields: IncomingMessage['headersDistinct']) {
  const mask = securityHeaders(fields)
  return mask ? { security: mask } : {}
}
// The fixed header selection of a page answer and its size on the wire. Values
// stay printable ASCII and are cut at responseValueLimit. Anything else is omitted.
export function pageResponse(message: IncomingMessage, bodyBytes: number, ttfb: number): PageResponse {
  const response: PageResponse = {
    ttfb: Math.min(86_400_000, Math.max(0, Math.round(ttfb))),
    transferred: 0,
  }
  for (const [key, name] of Object.entries(responseHeaders) as [
    keyof typeof responseHeaders,
    string,
  ][]) {
    const joined = message.headersDistinct[name]?.join(', ').trim()
    if (!joined || !/^[\x20-\x7e]+$/.test(joined)) continue
    const value = joined.slice(0, responseValueLimit).trimEnd()
    if (value) response[key] = value
  }
  const raw = message.rawHeaders
  let head =
    Buffer.byteLength(
      'HTTP/' + message.httpVersion + ' ' + message.statusCode + ' ' + (message.statusMessage ?? ''),
      'latin1',
    ) + 4
  for (let i = 0; i + 1 < raw.length; i += 2)
    head += Buffer.byteLength((raw[i] ?? '') + ': ' + (raw[i + 1] ?? ''), 'latin1') + 2
  response.transferred = Math.min(2_097_152, head + bodyBytes)
  return response
}
function pageHeaders(fields: IncomingMessage['headersDistinct']): PageHeaders {
  const csp = fields['content-security-policy']
  let noindex = false
  let nofollow = false
  for (const header of fields['x-robots-tag'] ?? []) {
    // A named agent applies to the remaining directives in this field, not the next field.
    let general = true
    for (const item of header.toLowerCase().split(',')) {
      const rule = item.trim()
      const prefix = /^([\w*-]+)\s*:\s*/.exec(rule)
      if (prefix) {
        if (
          ['max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after'].includes(
            prefix[1] ?? '',
          )
        )
          continue
        general = prefix[1] === '*'
      }
      if (!general) continue
      const directives = rule.slice(prefix?.[0].length ?? 0).split(/\s+/)
      noindex ||= directives.includes('noindex') || directives.includes('none')
      nofollow ||= directives.includes('nofollow') || directives.includes('none')
    }
  }
  return { ...(csp && { csp }), ...((noindex || nofollow) && { robots: { noindex, nofollow } }) }
}

export async function readResponse(
  message: IncomingMessage,
  policy: boolean,
  resource?: FetchJob['resource'],
  verification = false,
  // performance.now() when the request was sent. Only then a page records its answer.
  sent?: number,
): Promise<Reply> {
  const ttfb = sent === undefined ? undefined : performance.now() - sent
  const status = message.statusCode ?? 0
  // Only a page may exceed 512 KiB. Sitemaps, scripts and policies keep that bound.
  const maximum = verification ? 66 : resource || policy ? 524288 : pageHtmlBytes
  try {
    // Status only. Close after the headers. Never read the body or a Location.
    if (resource === 'asset') {
      if (status < 200 || status > 599) throw new Refused('unsupported')
      return { status, body: '' }
    }
    if (redirectCodes.has(status)) {
      const location = message.headers.location
      if (!location || message.headersDistinct.location?.length !== 1) throw new Refused('denied')
      return { status, location, body: '' }
    }
    if (status >= 400 && status <= 599) {
      const wait =
        status === 429 || status === 503
          ? retryAfter(message.headersDistinct['retry-after']?.[0])
          : undefined
      return { status, body: '', ...(wait !== undefined && { retryAfter: wait }) }
    }
    if (status !== 200) throw new Refused('unsupported')
    if (resource === 'image') return await readImage(message)
    const type = message.headers['content-type']?.toLowerCase() ?? ''
    const mime = type.split(';')[0]?.trim()
    if (
      message.headersDistinct['content-type']?.length !== 1 ||
      (resource === 'script'
        ? mime !== 'text/javascript' && mime !== 'application/javascript'
        : resource === 'sitemap'
          ? mime !== 'application/xml' && mime !== 'text/xml'
          : mime !== (policy ? 'text/plain' : 'text/html')) ||
      (type.includes(';') &&
        !/^\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*$/.test(type.slice(type.indexOf(';') + 1))) ||
      (message.headers['content-encoding'] ?? 'identity') !== 'identity'
    )
      throw new Refused('unsupported')
    if (Number(message.headers['content-length'] ?? 0) > maximum) throw new Refused('oversize')
    const body = await boundedText(message, maximum)
    const page = !policy && !resource && !verification
    return {
      status,
      body,
      ...(page && pageHeaders(message.headersDistinct)),
      ...(page && security(message.headersDistinct)),
      ...(page &&
        ttfb !== undefined && { response: pageResponse(message, Buffer.byteLength(body), ttfb) }),
    }
  } finally {
    message.destroy()
  }
}

// Use the validated literal directly for the connection. Preserve the approved
// HTTP Host and TLS name. No cookies, proxy environment or inherited credentials.
export const pinnedRequest: Send = (target, address, policy, signal, contact, resource) =>
  new Promise((resolve, reject) => {
    const sent = performance.now()
    const secure = target.protocol === 'https:'
    const send = secure ? https : http
    const request = send(
      {
        method: 'GET',
        hostname: address,
        port: secure ? 443 : 80,
        family: isIP(address),
        agent: false,
        path: target.pathname,
        signal,
        maxHeaderSize: 16384,
        headers: {
          Host: target.hostname,
          Accept:
            resource === 'asset'
              ? '*/*'
              : resource === 'image'
                ? ImageType.options.join(', ')
                : resource === 'script'
                  ? 'text/javascript, application/javascript'
                  : resource === 'sitemap'
                    ? 'application/xml, text/xml'
                    : policy
                      ? 'text/plain'
                      : 'text/html',
          'Accept-Encoding': 'identity',
          'User-Agent': contact
            ? 'CrawlFoundry/0.1 (+mailto:' + contact + ')'
            : 'CrawlFoundry/0.1 (owner-initiated site audit)',
          Connection: 'close',
        },
        ...(secure
          ? {
              servername: target.hostname,
              rejectUnauthorized: true,
              ...(contact ? { ca: [...rootCertificates], minVersion: 'TLSv1.2' as const } : {}),
              checkServerIdentity: (
                _host: string,
                certificate: Parameters<typeof checkServerIdentity>[1],
              ) => checkServerIdentity(target.hostname, certificate),
            }
          : {}),
      },
      (message) => {
        readResponse(message, policy, resource, target.pathname === verificationPath, sent).then(
          resolve,
          reject,
        )
      },
    )
    // Keep the 16 KiB byte cap but never silently truncate a later CSP field.
    request.maxHeadersCount = 0
    request.once('error', reject)
    request.end()
  })
