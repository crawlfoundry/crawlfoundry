import { once } from 'node:events'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'

export class Denied extends Error {
  readonly status: number
  constructor(status: number) {
    super('Request was denied')
    this.status = status
  }
}
const local = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host)
// Only https, or plain http to an installation on this very computer.
export function originOf(raw: string) {
  const url = new URL(raw)
  const plain = local(url.hostname) || url.hostname === process.env.CF_COMPUTER_TEST_HOST
  if (
    url.username ||
    url.password ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && plain))
  )
    throw new Denied(400)
  return url.origin
}
export async function read(stream: IncomingMessage, max: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > max) throw new Denied(413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
// Plain request without redirects. An installation on this very computer is
// reached through the host gateway while it still sees its own address.
export async function send(origin: string, path: string, body: object, key?: string): Promise<unknown> {
  const url = new URL('/api/v1/computer' + path, origin)
  const host = url.host
  if (local(url.hostname)) url.hostname = 'host.docker.internal'
  const text = JSON.stringify(body)
  const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
    method: 'POST',
    headers: {
      host,
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(text),
      ...(key && { authorization: 'Bearer ' + key }),
    },
    signal: AbortSignal.timeout(15_000),
  })
  request.end(text)
  const [response] = (await once(request, 'response')) as [IncomingMessage]
  const reply = await read(response, 1_000_000)
  if (response.statusCode !== 200) throw new Denied(response.statusCode ?? 500)
  return JSON.parse(reply)
}
