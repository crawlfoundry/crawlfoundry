import { request } from 'node:http'
import {
  Fetched,
  FetchJob,
  Challenge,
  HttpsProfile,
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
        resolve(mode === 'isolated' ? 'http' : mode === 'off' ? 'socket' : 'offline')
      },
    )
    req.on('error', () => resolve('offline'))
    req.end()
  })
}
function exchange(socket: string, path: string, body: unknown, signal: AbortSignal, mode: string) {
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
          res.headers['x-crawl-http'] !== mode
        ) {
          res.resume()
          return failed()
        }
        boundedText(res, status === 202 ? 128 : 4 * 1024 * 1024)
          .then((text) => resolve({ status, data: JSON.parse(text) as unknown }))
          .catch(failed)
      },
    )
    req.once('error', failed)
    req.end(JSON.stringify(body))
  })
}
export function localFetch(socket = bridge): FetchPage {
  return async (job, signal, authorize) => {
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(17000)])
      const input = FetchJob.parse(job)
      const { binding } = input
      const mode = !binding ? 'isolated' : 'kind' in binding ? 'public-https' : 'isolated-https'
      let reply = await exchange(socket, '/fetch', input, deadline, mode)
      // Six robots and six document requests. Public DNS and one pre-GET failover need permits too.
      const checks = mode === 'public-https' ? 25 : 12
      for (let hop = 0; reply.status === 202 && hop < checks; hop++) {
        const { ticket } = Challenge.parse(reply.data)
        deadline.throwIfAborted()
        const allowed = (await authorize?.().catch(() => false)) ?? false
        reply = await exchange(socket, '/continue', { ticket, allowed }, deadline, mode)
      }
      return Fetched.parse(reply.data)
    } catch {
      return { ok: false, reason: 'unreachable' }
    }
  }
}
