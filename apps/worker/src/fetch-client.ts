import { request } from 'node:http'
import {
  Fetched,
  FetchJob,
  Challenge,
  HttpsProfile,
  pageHtmlBytes,
  PublicHttpsProfile,
  type BrowserStatus,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { boundedText } from './gateway/http.ts'
export const bridge = process.env.CF_FETCH_SOCKET ?? '/srv/crawl/bridge/fetch.sock'
export function checkBrowser(socket = bridge) {
  return new Promise<BrowserStatus>((resolve) => {
    const req = request(
      { socketPath: socket, method: 'GET', path: '/health', signal: AbortSignal.timeout(3000) },
      (res) => {
        const mode = res.headers['x-crawl-http']
        const safe = res.headers['x-crawl-rendering'] === 'off'
        if (
          safe &&
          res.statusCode === 200 &&
          (mode === 'isolated-https' || mode === 'public-https') &&
          res.headers['content-type'] === 'application/json'
        ) {
          const schema = mode === 'public-https' ? PublicHttpsProfile : HttpsProfile
          boundedText(res, 1024)
            .then((text) => schema.parse(JSON.parse(text)))
            .then((profile) => resolve(profile.expiresAt > Date.now() ? profile : 'offline'))
            .catch(() => resolve('offline'))
          return
        }
        res.resume()
        if (!safe || res.statusCode !== 204) return resolve('offline')
        resolve(
          mode === 'isolated'
            ? 'http'
            : mode === 'public'
              ? 'public'
              : mode === 'off'
                ? 'socket'
                : 'offline',
        )
      },
    )
    req.on('error', () => resolve('offline'))
    req.end()
  })
}
function exchange(
  socket: string,
  path: string,
  body: unknown,
  signal: AbortSignal,
  modes: readonly string[],
) {
  return new Promise<{ status: number; data: unknown }>((resolve, reject) => {
    const failed = () => reject(new Error('Fetch service unavailable'))
    const req = request(
      {
        socketPath: socket,
        agent: false,
        method: 'POST',
        path,
        headers: { 'Content-Type': 'application/json' },
        signal,
      },
      (res) => {
        const status = res.statusCode
        if (
          (status !== 200 && status !== 202) ||
          res.headers['x-crawl-rendering'] !== 'off' ||
          !modes.includes(String(res.headers['x-crawl-http']))
        ) {
          res.resume()
          return failed()
        }
        // JSON escaping may grow the largest page several times over.
        boundedText(res, status === 202 ? 512 : 6 * pageHtmlBytes)
          .then((text) => resolve({ status, data: JSON.parse(text) as unknown }))
          .catch(failed)
      },
    )
    req.once('error', failed)
    req.end(JSON.stringify(body))
  })
}
// One fetch through the bridge: robots.txt and a page with redirects, each request
// up to 30 seconds (gateway requestTimeout), above the gateway's own deadline.
export const bridgeDeadline = 75_000
export function localFetch(socket = bridge): FetchPage {
  return async (job, signal, authorize) => {
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(bridgeDeadline)])
      const input = FetchJob.parse(job)
      const { binding } = input
      // A public binding is served by an operator profile or by the site crawl service.
      const modes = !binding
        ? ['isolated']
        : 'kind' in binding
          ? ['public-https', 'public']
          : ['isolated-https']
      let reply = await exchange(socket, '/fetch', input, deadline, modes)
      // Six robots and six document requests. Public DNS and one pre-GET failover need permits too.
      const checks = binding && 'kind' in binding ? 25 : 12
      for (let hop = 0; reply.status === 202 && hop < checks; hop++) {
        const { ticket, request } = Challenge.parse(reply.data)
        deadline.throwIfAborted()
        const allowed = input.study
          ? !!request &&
            request.host === new URL(input.origin).hostname &&
            !!(await authorize?.(request).catch(() => false))
          : !request && !!(await authorize?.().catch(() => false))
        reply = await exchange(socket, '/continue', { ticket, allowed }, deadline, modes)
      }
      return Fetched.parse(reply.data)
    } catch {
      return { ok: false, reason: 'unreachable' }
    }
  }
}
