import { isIP } from 'node:net'
import type { Context } from 'hono'

// The address only feeds the attempt limits and is hashed before it is stored.
// Our proxy overwrites the header with the address it sees. Without that proxy
// (CF_PROXY_ADDRESS unset) the header is ignored and the connection counts.
export function visitorAddress(trusted: boolean) {
  return (c: Context) => {
    const given = trusted ? c.req.header('X-Crawl-Address') : undefined
    if (given && isIP(given)) return given
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
    return env?.incoming?.socket?.remoteAddress ?? 'local'
  }
}
