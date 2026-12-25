import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import { checkServerIdentity, rootCertificates } from 'node:tls'
import type { Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import {
  ImageType,
  imagePreviewBytes,
  pageHtmlBytes,
  responseHeaders,
  sitemapBytes,
  responseValueLimit,
  sniffImage,
  transferLimit,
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
  // A link status check asks with HEAD first. False repeats it as GET.
  head?: boolean,
  // Rule set 13. The desktop version of a page. Every other request is mobile.
  device?: 'desktop',
) => Promise<Reply>
// Rule set 13. The crawler asks like a smartphone, as Google indexes pages mobile
// first, and names itself and the operator's contact. It never claims to be Googlebot,
// so robots.txt groups for Googlebot and bot checks for Google's addresses stay apart.
const chrome = 'Chrome/131.0.0.0'
export function crawlerAgent(contact?: string, device?: 'desktop') {
  const self =
    '(compatible; CrawlFoundry/0.1; ' +
    (contact ? '+mailto:' + contact : 'owner-initiated site audit') +
    ')'
  return device === 'desktop'
    ? 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
        chrome +
        ' Safari/537.36 ' +
        self
    : 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) ' +
        chrome +
        ' Mobile Safari/537.36 ' +
        self
}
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
// A gzip, deflate or brotli body the server sent although the request asked for
// identity. The decompressed size counts against the same bound, so a small
// compressed bomb never grows past it. Returns the bytes and the wire size.
async function decodedBytes(message: IncomingMessage, max: number, truncate = false) {
  const encoding = (message.headers['content-encoding'] ?? 'identity').trim().toLowerCase()
  let decoder: Transform | undefined
  if (encoding === 'gzip' || encoding === 'x-gzip') decoder = createGunzip()
  else if (encoding === 'deflate') decoder = createInflate()
  else if (encoding === 'br') decoder = createBrotliDecompress()
  else if (encoding !== 'identity') throw new Refused('unsupported')
  let wire = 0
  message.on('data', (part: Buffer) => {
    wire += part.byteLength
    // The compressed input never exceeds the decompressed bound either.
    if (wire > max && !truncate) message.destroy(new Refused('oversize'))
  })
  const source: AsyncIterable<unknown> = decoder ? message.pipe(decoder) : message
  if (decoder) message.once('error', (error) => decoder.destroy(error))
  const buffers: Buffer[] = []
  let size = 0
  try {
    for await (const part of source) {
      if (!Buffer.isBuffer(part)) throw new Refused('unsupported')
      if (size + part.byteLength > max) {
        if (!truncate) throw new Refused('oversize')
        buffers.push(part.subarray(0, max - size))
        size = max
        break
      }
      size += part.byteLength
      buffers.push(part)
    }
  } catch (error) {
    if (error instanceof Refused) throw error
    throw new Refused(
      decoder && !(error as { code?: string }).code?.startsWith('ECONN') ? 'unsupported' : 'unreachable',
    )
  } finally {
    decoder?.destroy()
  }
  if (size < max && !message.complete) throw new Refused('unreachable')
  return { bytes: Buffer.concat(buffers), wire }
}
// The character set from the Content-Type header, a byte order mark or an early
// <meta charset> or http-equiv declaration. Unknown labels fall back to UTF-8.
// Invalid bytes become U+FFFD instead of refusing the page.
export function decodeText(bytes: Buffer, type: string, html: boolean) {
  let label = /;\s*charset\s*=\s*"?([\w.:-]+)/i.exec(type)?.[1]
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) label = 'utf-8'
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = 'utf-16be'
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) label = 'utf-16le'
  if (!label && html) {
    const head = bytes.subarray(0, 4096).toString('latin1')
    label = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1] ?? undefined
  }
  try {
    return new TextDecoder(label ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}
// Only the <loc> entries of a sitemap cross the bridge: the root element with its
// namespace and each url or sitemap entry with its direct loc elements. Images and
// alternates are dropped, so a 50 MiB file fits the page bound. Each url keeps the
// date of its last change unless the dates would cut the list. A cut list carries
// cf-cut="1". A DOCTYPE is refused (no entities).
export function compactSitemap(text: string, dates = true): string {
  if (/<!DOCTYPE/i.test(text)) throw new Refused('unsupported')
  const root = /<(urlset|sitemapindex)\b([^>]*)>/.exec(text)
  if (!root) throw new Refused('unsupported')
  const xmlns = /\bxmlns\s*=\s*"([^"]*)"/.exec(root[2] ?? '')?.[1]
  const name = root[1]!
  const entry = name === 'urlset' ? 'url' : 'sitemap'
  const pattern = new RegExp('<' + entry + '\\b[^>]*>([\\s\\S]*?)</' + entry + '>', 'g')
  const parts: string[] = []
  let size = 0
  let cut = false
  pattern.lastIndex = root.index + root[0].length
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const locs = (match[1] ?? '').match(/<loc>[\s\S]*?<\/loc>/g) ?? []
    const date =
      dates && name === 'urlset'
        ? /<lastmod>\s*(\d{4}-\d{2}-\d{2}[\dT:.+Z-]{0,24})\s*<\/lastmod>/.exec(match[1] ?? '')?.[1]
        : undefined
    const changed = date ? '<lastmod>' + date + '</lastmod>' : ''
    const item = '<' + entry + '>' + locs.join('') + changed + '</' + entry + '>'
    if (size + item.length > pageHtmlBytes - 512 || parts.length >= 50_000) {
      if (dates && parts.length < 50_000) return compactSitemap(text, false)
      cut = true
      break
    }
    size += item.length
    parts.push(item)
  }
  const attributes =
    (xmlns === undefined ? '' : ' xmlns="' + xmlns.replace(/[<>"&]/g, '') + '"') +
    (cut ? ' cf-cut="1"' : '')
  return '<' + name + attributes + '>' + parts.join('') + '</' + name + '>'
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
  response.transferred = Math.min(transferLimit, head + bodyBytes)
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

function retryDelay(message: IncomingMessage, status: number) {
  return status === 429 || status === 503
    ? retryAfter(message.headersDistinct['retry-after']?.[0])
    : undefined
}

function headerReply(
  message: IncomingMessage,
  status: number,
  resource: FetchJob['resource'],
): Reply | undefined {
  // Rule set 10. Status and a single Location only. Close after the headers.
  // Rule set 12. A plain http probe of a crawled host reads the same, with GET.
  if (resource === 'link' || resource === 'probe') {
    if (status < 100 || status > 599) throw new Refused('unsupported')
    const location =
      redirectCodes.has(status) && message.headersDistinct.location?.length === 1
        ? message.headers.location
        : undefined
    const wait = retryDelay(message, status)
    return {
      status,
      body: '',
      ...(location && { location }),
      ...(wait !== undefined && { retryAfter: wait }),
    }
  }
  // Status only. Close after the headers. Never read the body or a Location.
  if (resource === 'asset') {
    if (status < 200 || status > 599) throw new Refused('unsupported')
    return { status, body: '' }
  }
  if (redirectCodes.has(status)) {
    const location = message.headers.location
    // A redirect without one clear target is a broken redirect of this page.
    if (!location || message.headersDistinct.location?.length !== 1) throw new Refused('redirect')
    return { status, location, body: '' }
  }
  if (status >= 400 && status <= 599) {
    const wait = retryDelay(message, status)
    return { status, body: '', ...(wait !== undefined && { retryAfter: wait }) }
  }
  if (status !== 200) throw new Refused('unsupported')
  return undefined
}

// Scripts run in the render sandbox and stay strict: one JavaScript type,
// UTF-8 only, no compression, valid UTF-8.
async function readScript(message: IncomingMessage, maximum: number): Promise<Reply> {
  const declared = message.headers['content-type']?.toLowerCase() ?? ''
  const kind = declared.split(';')[0]?.trim()
  if (
    message.headersDistinct['content-type']?.length !== 1 ||
    (kind !== 'text/javascript' && kind !== 'application/javascript') ||
    (declared.includes(';') &&
      !/^\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*$/.test(declared.slice(declared.indexOf(';') + 1))) ||
    (message.headers['content-encoding'] ?? 'identity') !== 'identity'
  )
    throw new Refused('unsupported')
  if (Number(message.headers['content-length'] ?? 0) > maximum) throw new Refused('oversize')
  return { status: 200, body: await boundedText(message, maximum) }
}

function documentType(
  message: IncomingMessage,
  policy: boolean,
  resource: FetchJob['resource'],
  verification: boolean,
  maximum: number,
) {
  const type = message.headersDistinct['content-type']?.[0]?.toLowerCase() ?? ''
  const mime = type.split(';')[0]?.trim() ?? ''
  // robots.txt and sitemaps are judged by their content, never by the declared type.
  if (
    verification
      ? mime !== 'text/plain'
      : !policy && !resource && mime !== '' && mime !== 'text/html' && mime !== 'application/xhtml+xml'
  )
    throw new Refused('unsupported')
  if (
    (message.headers['content-encoding'] ?? 'identity') === 'identity' &&
    Number(message.headers['content-length'] ?? 0) > maximum &&
    !policy
  )
    throw new Refused('oversize')
  return { type, mime }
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
  // A page may hold up to pageHtmlBytes, a sitemap up to the protocol's 50 MiB,
  // robots.txt is read up to 512 KiB like Google and the rest ignored.
  const maximum = verification
    ? 66
    : resource === 'sitemap'
      ? sitemapBytes
      : resource || policy
        ? 524288
        : pageHtmlBytes
  try {
    const headers = headerReply(message, status, resource)
    if (headers) return headers
    if (resource === 'image') return await readImage(message)
    if (resource === 'script') return await readScript(message, maximum)
    const { type, mime } = documentType(message, policy, resource, verification, maximum)
    const { bytes, wire } = await decodedBytes(message, maximum, policy && !verification)
    const page = !policy && !resource && !verification
    let body: string
    if (resource === 'sitemap') {
      // A gzip file (.xml.gz) arrives as gzip bytes without a Content-Encoding.
      const plain =
        bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzipBounded(bytes, sitemapBytes) : bytes
      body = compactSitemap(new TextDecoder('utf-8').decode(plain))
    } else {
      body = decodeText(bytes, type, page)
      // Without a declared type only markup that starts like HTML counts as a page.
      if (
        page &&
        mime === '' &&
        !/^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html)\b/i.test(body.slice(0, 4096))
      )
        throw new Refused('unsupported')
      if (page && Buffer.byteLength(body) > pageHtmlBytes) throw new Refused('oversize')
    }
    return {
      status,
      body,
      ...(page && pageHeaders(message.headersDistinct)),
      ...(page && security(message.headersDistinct)),
      ...(page && ttfb !== undefined && { response: pageResponse(message, wire, ttfb) }),
    }
  } finally {
    message.destroy()
  }
}
async function gunzipBounded(bytes: Buffer, max: number) {
  const decoder = createGunzip()
  const buffers: Buffer[] = []
  let size = 0
  decoder.end(bytes)
  try {
    for await (const part of decoder) {
      const chunk = part as Buffer
      if ((size += chunk.byteLength) > max) throw new Refused('oversize')
      buffers.push(chunk)
    }
  } catch (error) {
    throw error instanceof Refused ? error : new Refused('unsupported')
  } finally {
    decoder.destroy()
  }
  return Buffer.concat(buffers)
}

// Use the validated literal directly for the connection. Preserve the approved
// HTTP Host and TLS name. No cookies, proxy environment or inherited credentials.
export const pinnedRequest: Send = (target, address, policy, signal, contact, resource, head, device) =>
  new Promise((resolve, reject) => {
    const sent = performance.now()
    const secure = target.protocol === 'https:'
    const send = secure ? https : http
    const request = send(
      {
        method: resource === 'link' && head !== false ? 'HEAD' : 'GET',
        hostname: address,
        port: secure ? 443 : 80,
        family: isIP(address),
        agent: false,
        // A page may carry its normalized query (pageLink). Resources never do.
        path: target.pathname + target.search,
        signal,
        maxHeaderSize: 65536,
        headers: {
          Host: target.hostname,
          Accept:
            resource === 'asset'
              ? '*/*'
              : resource === 'link'
                ? 'text/html, application/xhtml+xml, */*;q=0.8'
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
          'User-Agent': crawlerAgent(contact, device),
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
    // Keep the 64 KiB byte cap but never silently truncate a later CSP field.
    request.maxHeadersCount = 0
    request.once('error', reject)
    request.end()
  })
