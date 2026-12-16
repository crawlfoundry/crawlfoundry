import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import { checkServerIdentity, rootCertificates } from 'node:tls'
import { verificationPath, type Fetched, type FetchJob } from '@crawlfoundry/contracts/fetch'

type PageHeaders = Pick<Extract<Fetched, { ok: true }>, 'csp' | 'robots'>
export type Reply = { status: number; location?: string; body: string } & PageHeaders
export type Send = (
  target: URL,
  address: string,
  policy: boolean,
  signal: AbortSignal,
  contact?: string,
  resource?: FetchJob['resource'],
) => Promise<Reply>
export class Refused extends Error {
  readonly reason: 'denied' | 'oversize' | 'unsupported' | 'robots' | 'unreachable'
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
): Promise<Reply> {
  const status = message.statusCode ?? 0
  const maximum = verification ? 66 : 524288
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
    if (status >= 400 && status <= 599) return { status, body: '' }
    if (status !== 200) throw new Refused('unsupported')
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
    return {
      status,
      body: await boundedText(message, maximum),
      ...(!policy && !resource && !verification && pageHeaders(message.headersDistinct)),
    }
  } finally {
    message.destroy()
  }
}

// Use the validated literal directly for the connection. Preserve the approved
// HTTP Host and TLS name. No cookies, proxy environment or inherited credentials.
export const pinnedRequest: Send = (target, address, policy, signal, contact, resource) =>
  new Promise((resolve, reject) => {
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
        readResponse(message, policy, resource, target.pathname === verificationPath).then(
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
