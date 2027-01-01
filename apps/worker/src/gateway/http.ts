import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { parseXml, XmlCdata, XmlElement, XmlText } from '@rgrove/parse-xml'
import { isIP } from 'node:net'
import { htmlCharset } from '@crawlfoundry/core/html-charset'
import { checkServerIdentity, rootCertificates } from 'node:tls'
import type { Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import {
  HttpsOrigin,
  assetEncoding,
  ImageType,
  imagePreviewBytes,
  pageHtmlBytes,
  responseHeaders,
  restrictRobots,
  type RobotDirectives,
  sitemapBytes,
  responseValueLimit,
  sniffImage,
  transferLimit,
  throttlePauseLimit,
  verificationPath,
  type AssetDelivery,
  type Fetched,
  type FetchJob,
  type HeadLink,
  type PageResponse,
} from '@crawlfoundry/contracts/fetch'

type PageHeaders = Pick<Extract<Fetched, { ok: true }>, 'csp' | 'robots' | 'headLinks'>
// retryAfter: the pause a 429 or 503 response asked for, in milliseconds.
// security: the bit mask of present security headers of a page (see Fetched.headers).
export type Reply = {
  reserved?: boolean
  assetBytes?: number
  delivery?: AssetDelivery
  status: number
  location?: string
  unclearLocation?: true
  body: string
  retryAfter?: number
  security?: number
  // A page answer: the fixed header selection, time to first byte and size.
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
// Rule set 13. Identify the crawler on both device profiles, never as Googlebot.
const chrome = 'Chrome/131.0.0.0'
export function crawlerAgent(contact?: string, device?: 'desktop') {
  const self =
    '(compatible; CrawlFoundry/0.1; ' +
    (contact ? '+mailto:' + contact : 'user-requested site audit') +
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
async function decodedBytes(message: IncomingMessage, max: number) {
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
    if (wire > max) message.destroy(new Refused('oversize'))
  })
  const source: AsyncIterable<unknown> = decoder ? message.pipe(decoder) : message
  if (decoder) message.once('error', (error) => decoder.destroy(error))
  const buffers: Buffer[] = []
  let size = 0
  try {
    for await (const part of source) {
      if (!Buffer.isBuffer(part)) throw new Refused('unsupported')
      if (size + part.byteLength > max) throw new Refused('oversize')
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
  if (!message.complete) throw new Refused('unreachable')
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
  if (!label && html) label = htmlCharset(bytes.subarray(0, 4096).toString('latin1'))
  try {
    return new TextDecoder(label ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}
const sitemapNamespace = 'http://www.sitemaps.org/schemas/sitemap/0.9'
const xhtml = 'http://www.w3.org/1999/xhtml'

// Split only between root children. The final batch must contain the real closing tag.
function* sitemapBatches(text: string) {
  if (/<!DOCTYPE/i.test(text)) throw new Refused('unsupported')
  const tags = /<!--|<!\[CDATA\[|<\?|<(?:"[^"<]*"|'[^'<]*'|[^'"<>])*>/g
  let root = ''
  let close = ''
  let start = 0
  let depth = 0
  let count = 0
  for (let tag = tags.exec(text); tag; tag = tags.exec(text)) {
    const raw = tag[0]
    const end = raw === '<!--' ? '-->' : raw === '<![CDATA[' ? ']]>' : raw === '<?' ? '?>' : ''
    if (end) {
      const pos = text.indexOf(end, tags.lastIndex)
      if (pos < 0) throw new Refused('unsupported')
      tags.lastIndex = pos + end.length
    } else if (raw.startsWith('</')) depth--
    else {
      if (!depth) {
        const name = /^<(urlset|sitemapindex)(?=[\s/>])/.exec(raw)?.[1]
        if (root || !name || raw.length > 65536) throw new Refused('unsupported')
        root = raw
        close = '</' + name + '>'
      }
      if (!raw.endsWith('/>')) depth++
    }
    const size = tags.lastIndex - start
    if (depth < 0 || depth > 16 || ++count > 16_384 || size > pageHtmlBytes)
      throw new Refused('oversize')
    if (depth === 1 && (count >= 4096 || size >= 262144)) {
      yield (start ? root : '') + text.slice(start, tags.lastIndex) + close
      start = tags.lastIndex
      count = 0
    }
  }
  if (!root || depth || text.length - start > pageHtmlBytes) throw new Refused('unsupported')
  yield (start ? root : '') + text.slice(start)
}

const escapeXml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

function compactEntry(root: XmlElement, entry: XmlElement, dates: boolean) {
  const locations: string[] = []
  let changed = ''
  let links = ''
  let incomplete = false
  const xmlns = entry.attributes.xmlns ?? root.attributes.xmlns
  if (xmlns !== undefined && xmlns !== sitemapNamespace) throw new Refused('unsupported')
  for (const child of entry.children) {
    if (!(child instanceof XmlElement)) continue
    const ns = child.attributes.xmlns ?? xmlns
    if (child.name === 'loc') {
      if (ns !== undefined && ns !== sitemapNamespace) throw new Refused('unsupported')
      if (locations.length >= 3) continue
      if (child.text.length > 4096 || child.children.some((node) => !(node instanceof XmlText))) {
        locations.push('')
        continue
      }
      const value = child.children.map((node) => {
        if (node instanceof XmlCdata) return '<![CDATA[' + node.text + ']]>'
        return node instanceof XmlText ? escapeXml(node.text) : ''
      })
      locations.push('<loc>' + value.join('') + '</loc>')
    }
    if (entry.name !== 'url') continue
    const date = child.name === 'lastmod' && dates && child.text.trim()
    if (date && /^\d{4}-\d{2}-\d{2}[\dT:.+Z-]{0,24}$/.test(date))
      changed = '<lastmod>' + date + '</lastmod>'
    if (!child.name.endsWith(':link')) continue
    const key = 'xmlns:' + child.name.slice(0, -5)
    if ((child.attributes[key] ?? entry.attributes[key] ?? root.attributes[key]) !== xhtml) continue
    const { rel, hreflang, href } = child.attributes
    if (rel?.toLowerCase() !== 'alternate' || hreflang === undefined) continue
    if (links.length > 65536) incomplete = true
    else
      links +=
        '<x:link rel="alternate" hreflang="' +
        escapeXml(hreflang.length <= 64 ? hreflang : '') +
        '" href="' +
        escapeXml(href && href.length <= 900 ? href : '') +
        '"/>'
  }
  const loc = locations.length <= 2 && locations.every(Boolean) ? locations.join('') : ''
  return { loc, changed, links, incomplete }
}

// Validate every batch even when only a prefix fits the bridge.
export function compactSitemap(text: string, dates = true): string {
  let name = ''
  let xmlns = ''
  let size = 0
  let cut = false
  let hasLinks = false
  let incomplete = false
  const parts: string[] = []
  try {
    for (const batch of sitemapBatches(text)) {
      const root = parseXml(batch, { maxElementDepth: 16, preserveCdata: true }).root
      if (!root || !['urlset', 'sitemapindex'].includes(root.name)) throw new Refused('unsupported')
      name = root.name
      if (root.attributes.xmlns !== undefined) {
        if (root.attributes.xmlns !== sitemapNamespace) throw new Refused('unsupported')
        xmlns = ' xmlns="' + sitemapNamespace + '"'
      }
      const entry = name === 'urlset' ? 'url' : 'sitemap'
      for (const node of root.children) {
        if (!(node instanceof XmlElement)) {
          if (node instanceof XmlText && node.text.trim()) throw new Refused('unsupported')
          continue
        }
        if (node.name !== entry) throw new Refused('unsupported')
        if (cut) continue
        const part = compactEntry(root, node, dates)
        const item = '<' + entry + '>' + part.loc + part.changed + part.links + '</' + entry + '>'
        if (size + Buffer.byteLength(item) > pageHtmlBytes - 512 || parts.length >= 50_000) {
          if (dates && parts.length < 50_000) return compactSitemap(text, false)
          cut = true
          continue
        }
        incomplete ||= part.incomplete
        hasLinks ||= !!part.links
        size += Buffer.byteLength(item)
        parts.push(item)
      }
    }
  } catch (error) {
    if (error instanceof Refused) throw error
    throw new Refused('unsupported')
  }
  const attributes =
    xmlns +
    (hasLinks ? ' xmlns:x="' + xhtml + '"' : '') +
    (cut ? ' cf-cut="1"' : '') +
    (incomplete ? ' cf-lang-cut="1"' : '')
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
function activeHsts(value: string | undefined) {
  const age = value?.split(';').filter((part) => /^\s*max-age\b/i.test(part))
  if (age?.length !== 1) return false
  const seconds = /^\s*max-age\s*=\s*(?:"(\d+)"|(\d+))\s*$/i.exec(age[0]!)
  return Number(seconds?.[1] ?? seconds?.[2]) > 0
}

function framing(fields: IncomingMessage['headersDistinct']) {
  let restricted: boolean | undefined
  for (const field of fields['content-security-policy'] ?? []) {
    for (const policy of field.split(',')) {
      const directive = policy.split(';').find((part) => /^\s*frame-ancestors(?:\s|$)/i.test(part))
      if (!directive) continue
      const sources = directive.trim().split(/\s+/).slice(1)
      if (sources.length && !sources.includes('*')) return true
      restricted = false
    }
  }
  return restricted
}

// Evaluate complete fields before shortening the displayed values.
export function securityHeaders(fields: IncomingMessage['headersDistinct']): number | undefined {
  const present = (name: string) => !!fields[name]?.some((value) => value.trim())
  const options = fields['x-frame-options']?.flatMap((field) =>
    field
      .toLowerCase()
      .split(',')
      .map((v) => v.trim()),
  )
  const validFrame = options?.length && options.every((v) => v === 'deny' || v === 'sameorigin')
  const mask =
    (activeHsts(fields['strict-transport-security']?.[0]) ? 1 : 0) |
    (present('content-security-policy') ? 2 : 0) |
    (fields['x-content-type-options']?.some((value) => value.trim().toLowerCase() === 'nosniff')
      ? 4
      : 0) |
    ((framing(fields) ?? validFrame) ? 8 : 0) |
    (present('referrer-policy') ? 16 : 0)
  // Absent means none present, so a reply without security headers stays unchanged.
  return mask || undefined
}
function security(fields: IncomingMessage['headersDistinct']) {
  const mask = securityHeaders(fields)
  return mask ? { security: mask } : {}
}
const headerTime = (ms: number) => Math.min(86_400_000, Math.max(0, Math.round(ms)))

// The fixed header selection of a page answer and its size on the wire. Values
// stay printable ASCII and are cut at responseValueLimit. Anything else is omitted.
export function pageResponse(message: IncomingMessage, bodyBytes: number, ttfb: number): PageResponse {
  const response: PageResponse = {
    ttfb: headerTime(ttfb),
    transferred: 0,
    ...(message.headersDistinct['content-security-policy'] && {
      frameAncestors: framing(message.headersDistinct) ?? false,
    }),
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
function reservation(fields: IncomingMessage['headersDistinct']) {
  const reserved =
    fields['tdm-reservation']?.some((value) => value.trim() !== '0') ||
    !!fields['tdm-policy'] ||
    fields.link?.some((value) => /\btdm-policy\b/i.test(value)) ||
    fields['x-robots-tag']?.some((value) =>
      /\b(?:none|noai|noindex|nosnippet|noarchive|noimageai|max-snippet:\s*0)\b/i.test(value),
    ) ||
    fields['content-signal']?.some((value) => /\b(?:ai-input|ai-train|search)\s*=\s*no\b/i.test(value))
  return reserved ? { reserved: true } : {}
}
// Delimiters in a quoted parameter or URI belong to that value.
function* fieldsOf(value: string, separator: string) {
  let start = 0
  let end = ''
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (end) {
      if (char === end) end = ''
      else if (char === '\\' && end === '"') i++
    } else if (char === '<') end = '>'
    else if (char === '"') end = char
    else if (char === separator) {
      yield value.slice(start, i).trim()
      start = i + 1
    }
  }
  if (!end) yield value.slice(start).trim()
}

function selectedLinks(fields: string[]) {
  const links: HeadLink[] = []
  for (const field of fields) {
    for (const part of fieldsOf(field, ',')) {
      const [address, ...parameters] = fieldsOf(part, ';')
      if (!address?.startsWith('<') || !address.endsWith('>')) continue
      const attrs = new Map<string, string>()
      for (const parameter of parameters) {
        const at = parameter.indexOf('=')
        if (at < 1) continue
        const name = parameter.slice(0, at).trim().toLowerCase()
        const value = parameter.slice(at + 1).trim()
        if (!attrs.has(name)) attrs.set(name, value.replace(/^"(.*)"$/, '$1'))
      }
      if (attrs.has('anchor')) continue
      const rel = attrs.get('rel')?.toLowerCase().split(/\s+/)
      const href = address.length <= 2050 ? address.slice(1, -1) : ''
      if (rel?.includes('canonical')) links.push({ href })
      const lang = attrs.get('hreflang')
      if (rel?.includes('alternate') && lang !== undefined)
        links.push({ href, lang: lang.length <= 64 ? lang : '' })
      if (links.length > 512) throw new Refused('oversize')
    }
  }
  return links
}

function pageHeaders(fields: IncomingMessage['headersDistinct']): PageHeaders {
  const csp = fields['content-security-policy']
  const rules: RobotDirectives = { noindex: false, nofollow: false }
  for (const header of fields['x-robots-tag'] ?? []) {
    // Agent scope resets at the next header field.
    let agent = '*'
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
        agent = prefix[1] === 'robots' ? '' : (prefix[1] ?? '')
      }
      restrictRobots(rules, agent, rule.slice(prefix?.[0].length ?? 0))
    }
  }
  const headLinks = selectedLinks(fields.link ?? [])
  const restricted = rules.noindex || rules.nofollow || rules.googlebot || rules.bingbot
  return {
    ...(csp && { csp }),
    ...(headLinks.length && { headLinks }),
    ...(restricted && { robots: rules }),
  }
}

function retryDelay(message: IncomingMessage, status: number) {
  return status === 429 || status === 503
    ? retryAfter(message.headersDistinct['retry-after']?.[0])
    : undefined
}

// Ambiguous and generic media types cannot prove a mismatch.
function assetType(values: string[] | undefined): AssetDelivery['type'] {
  if (values?.length !== 1) return
  const type = values[0]?.split(';', 1)[0]?.trim().toLowerCase()
  if (!type) return
  if (/^image\/[a-z0-9.+-]+$/.test(type)) return 'image'
  if (/^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(type)) return 'script'
  if (type === 'text/css') return 'style'
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html'
  if (type === 'text/plain') return 'text'
  if (type === 'application/json') return 'json'
  return type === 'application/pdf' ? 'pdf' : undefined
}

function assetDelivery(fields: IncomingMessage['headersDistinct'], ttfb?: number): AssetDelivery {
  const type = assetType(fields['content-type'])
  const cache = ['cache-control', 'expires'].some((key) => fields[key]?.some((v) => v.trim()))
  return { ...(type && { type }), cache, ...(ttfb !== undefined && { ttfb: headerTime(ttfb) }) }
}

function headerReply(
  message: IncomingMessage,
  status: number,
  resource: FetchJob['resource'],
  ttfb?: number,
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
      ...(resource === 'link' &&
        redirectCodes.has(status) &&
        (message.headersDistinct.location?.length ?? 0) > 1 && { unclearLocation: true as const }),
      ...(wait !== undefined && { retryAfter: wait }),
    }
  }
  // Close after the headers. Never read the body or a Location.
  if (resource === 'asset') {
    if (status < 200 || status > 599) throw new Refused('unsupported')
    const wait = retryDelay(message, status)
    const lengths = message.headersDistinct['content-length']
    const length = lengths?.length === 1 ? lengths[0] : undefined
    const size = length && /^\d+$/.test(length) ? Number(length) : NaN
    return {
      status,
      body: '',
      ...(wait !== undefined && { retryAfter: wait }),
      ...(status === 200 && { delivery: assetDelivery(message.headersDistinct, ttfb) }),
      ...(status === 200 && Number.isSafeInteger(size) && { assetBytes: size }),
    }
  }
  if (redirectCodes.has(status)) {
    const location = message.headers.location
    if ((message.headersDistinct.location?.length ?? 0) > 1) throw new Refused('unsupported')
    if (!location) throw new Refused('redirect')
    return { status, location, body: '', ...reservation(message.headersDistinct) }
  }
  if (status >= 400 && status <= 599) {
    const wait = retryDelay(message, status)
    return {
      status,
      body: '',
      ...reservation(message.headersDistinct),
      ...(wait !== undefined && { retryAfter: wait }),
    }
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
    Number(message.headers['content-length'] ?? 0) > maximum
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
  firstByte = performance.now(),
): Promise<Reply> {
  const ttfb = sent === undefined ? undefined : firstByte - sent
  const status = message.statusCode ?? 0
  // A page may hold up to pageHtmlBytes, a sitemap up to the protocol's 50 MiB,
  // robots.txt must fit in 512 KiB.
  const maximum = verification
    ? 66
    : resource === 'sitemap'
      ? sitemapBytes
      : resource || policy
        ? 524288
        : pageHtmlBytes
  try {
    if (status === 204 && !policy && !resource && !verification) return { status, body: '' }
    const headers = headerReply(message, status, resource, ttfb)
    if (headers) return headers
    if (resource === 'image') return await readImage(message)
    if (resource === 'script') return await readScript(message, maximum)
    const { type, mime } = documentType(message, policy, resource, verification, maximum)
    const { bytes, wire } = await decodedBytes(message, maximum)
    const page = !policy && !resource && !verification
    let body: string
    if (resource === 'sitemap') {
      // A gzip file (.xml.gz) arrives as gzip bytes without a Content-Encoding.
      const plain =
        bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzipBounded(bytes, sitemapBytes) : bytes
      body = compactSitemap(new TextDecoder('utf-8').decode(plain))
    } else if (policy && !verification) {
      try {
        body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw new Refused('unsupported')
      }
      if (/^\s*</u.test(body) || /\p{Cc}/u.test(body.replace(/[\t\n\r]/g, '')))
        throw new Refused('unsupported')
    } else {
      body = decodeText(bytes, type, page)
      // Without a declared type only markup that starts like HTML counts as a page.
      if (
        page &&
        mime === '' &&
        !/^\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<(?:!doctype\s+html|html)\b/i.test(body.slice(0, 4096))
      )
        throw new Refused('unsupported')
      if (page && Buffer.byteLength(body) > pageHtmlBytes) throw new Refused('oversize')
    }
    return {
      status,
      body,
      ...reservation(message.headersDistinct),
      ...(page && pageHeaders(message.headersDistinct)),
      ...(page && security(message.headersDistinct)),
      ...(page &&
        ttfb !== undefined && {
          response: { ...pageResponse(message, wire, ttfb), decodedBytes: bytes.length },
        }),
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
    let firstByte: number | undefined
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
          'Accept-Encoding': resource === 'asset' ? assetEncoding(target.pathname) : 'identity',
          'User-Agent': crawlerAgent(contact, device),
          Connection: 'close',
        },
        ...(secure
          ? {
              servername: target.hostname,
              rejectUnauthorized: true,
              ...(!HttpsOrigin.safeParse(target.origin).success && { ca: [...rootCertificates] }),
              minVersion: 'TLSv1.2' as const,
              checkServerIdentity: (
                _host: string,
                certificate: Parameters<typeof checkServerIdentity>[1],
              ) => checkServerIdentity(target.hostname, certificate),
            }
          : {}),
      },
      (message) => {
        readResponse(
          message,
          policy,
          resource,
          target.pathname === verificationPath,
          firstByte === undefined ? undefined : sent,
          firstByte,
        ).then(resolve, reject)
      },
    )
    // Observe the first decrypted bytes before the HTTP parser waits for all headers.
    request.once('socket', (socket) => {
      socket.prependOnceListener('data', () => {
        firstByte = performance.now()
      })
    })
    // Keep the 64 KiB byte cap but never silently truncate a later CSP field.
    request.maxHeadersCount = 0
    request.once('error', reject)
    request.end()
  })
