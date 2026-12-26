import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import {
  type Printer,
  type PrintResult,
  type Renderer,
  type RenderResult,
  RenderResult as Result,
  RenderInput,
  RenderMissing,
  outputBytes,
  inputBytes,
  pdfBytes,
  RenderFailure,
  renderQueueWaitMs,
  renderTimeoutMs,
  renderSockets,
} from '@crawlfoundry/contracts/render'
import { boundedText } from './gateway/http.ts'

type Reply =
  | { status: 200; result: RenderResult }
  | { status: 409; missing: string[] }
  | { status: 'busy'; retryAfter: number }
  | { status: 'failed' }

// A page waits at most this long for a free renderer before the run uses its HTML.
export const renderBusyMs = 120_000

function post(socket: string, body: string, signal: AbortSignal): Promise<Reply> {
  const size = Buffer.byteLength(body)
  return new Promise<Reply>((resolve) => {
    const req = request(
      {
        socketPath: socket,
        agent: false,
        path: '/render',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': size },
        signal,
      },
      (res) => {
        const json = res.headers['content-type'] === 'application/json'
        if ((res.statusCode === 200 || res.statusCode === 409) && json) {
          const status = res.statusCode
          boundedText(res, outputBytes)
            .then((text) => {
              const value: unknown = JSON.parse(text)
              resolve(
                status === 200
                  ? { status, result: Result.parse(value) }
                  : { status, missing: RenderMissing.parse(value).missing },
              )
            })
            .catch(() => resolve({ status: 'failed' }))
          return
        }
        res.destroy()
        if (res.statusCode === 429 || res.statusCode === 503) {
          const after = Number(res.headers['retry-after'])
          resolve({
            status: 'busy',
            retryAfter: Number.isFinite(after) && after > 0 ? Math.min(after, 60) : 2,
          })
        } else resolve({ status: 'failed' })
      },
    )
    // A refused or full socket counts as busy, the next instance may answer.
    req.once('error', () =>
      resolve(signal.aborted ? { status: 'failed' } : { status: 'busy', retryAfter: 1 }),
    )
    req.end(body)
  })
}

type Printed = PrintResult | { ok: 'busy' }
function postPage(socket: string, page: Uint8Array, signal: AbortSignal) {
  return new Promise<Printed>((resolve) => {
    const req = request(
      {
        socketPath: socket,
        agent: false,
        path: '/pdf',
        method: 'POST',
        headers: { 'content-type': 'text/html', 'content-length': page.length },
        signal,
      },
      (res) => {
        if (res.statusCode === 200 && res.headers['content-type'] === 'application/pdf') {
          const parts: Buffer[] = []
          let size = 0
          res.on('data', (part: Buffer) => {
            parts.push(part)
            if ((size += part.length) > pdfBytes) res.destroy(new Error('Too large'))
          })
          res.once('end', () => resolve({ ok: true, pdf: Buffer.concat(parts) }))
          res.once('error', () => resolve({ ok: false, reason: 'unavailable' }))
          return
        }
        res.resume()
        if (res.statusCode === 429 || res.statusCode === 503) return resolve({ ok: 'busy' })
        const reason = RenderFailure.safeParse(res.headers['x-reason'])
        resolve({ ok: false, reason: reason.success ? reason.data : 'unavailable' })
      },
    )
    req.once('error', () => resolve(signal.aborted ? { ok: false, reason: 'timeout' } : { ok: 'busy' }))
    req.end(page)
  })
}

const sha256 = (source: string) => createHash('sha256').update(source).digest('hex')

// The client of one or more local renderer instances (CF_RENDER_SOCKETS). A run stays on
// its preferred instance so its scripts stay cached there. A busy instance hands the page
// to the next one, and when all are busy the client waits for the shortest Retry-After.
// Scripts already sent in the run's scope travel as hashes only.
export function localRenderer(
  sockets: string | readonly string[] = renderSockets(process.env.CF_RENDER_SOCKETS),
): Renderer & Printer {
  const list = typeof sockets === 'string' ? [sockets] : [...sockets]
  const sent = new Map<string, Set<string>>(list.map((s) => [s, new Set()]))
  const remember = (socket: string, key: string) => {
    const known = sent.get(socket)
    if (!known) return
    if (known.size > 20_000) known.clear()
    known.add(key)
  }
  return {
    async ready(signal) {
      const checks = list.map(
        (socket) =>
          new Promise<boolean>((resolve) => {
            const req = request(
              {
                socketPath: socket,
                agent: false,
                path: '/health',
                method: 'GET',
                signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
              },
              (res) => {
                res.resume()
                resolve(res.statusCode === 204)
              },
            )
            req.once('error', () => resolve(false))
            req.end()
          }),
      )
      return (await Promise.all(checks)).some(Boolean)
    },
    // Somebody waits for the file, so the first free instance takes it and a full one gets a
    // second chance until the caller's signal ends.
    async print(page, signal) {
      for (;;) {
        for (const socket of list) {
          const reply = await postPage(socket, page, signal)
          if (reply.ok !== 'busy') return reply
        }
        await delay(500, undefined, { signal }).catch(() => undefined)
        if (signal.aborted) return { ok: false, reason: 'unavailable' }
      }
    },
    render: (async (input: RenderInput, signal: AbortSignal, patience?: number) => {
      const page = RenderInput.parse(input)
      const scope = page.scope
      const scripts = page.scripts.map((s) => ({
        path: s.path,
        source: s.source,
        sha256: scope && s.source !== undefined ? sha256(s.source) : s.sha256,
      }))
      const wire = (socket: string, full: boolean) =>
        JSON.stringify({
          ...page,
          scripts: scripts.map((s) =>
            !scope || s.sha256 === undefined
              ? { path: s.path, source: s.source }
              : full || !sent.get(socket)?.has(scope + s.sha256)
                ? s
                : { path: s.path, sha256: s.sha256 },
          ),
        })
      if (Buffer.byteLength(wire('', true)) > inputBytes) return { ok: false, reason: 'oversize' }
      const patienceEnd = Date.now() + (patience ?? renderBusyMs)
      const first = scope ? parseInt(sha256(scope).slice(0, 8), 16) % list.length : 0
      const order = list.map((_, i) => list[(first + i) % list.length] ?? '')
      const patient = AbortSignal.timeout(patience ?? renderBusyMs)
      const until = AbortSignal.any([signal, patient])
      let retryAfter = 1
      const fail = (): RenderResult => ({
        ok: false,
        reason: signal.aborted ? 'timeout' : 'unavailable',
      })
      for (;;) {
        let wait = 60
        for (const socket of order) {
          if (until.aborted) return fail()
          const deadline = AbortSignal.any([
            signal,
            AbortSignal.timeout(renderQueueWaitMs + renderTimeoutMs + 1500),
          ])
          let reply = await post(socket, wire(socket, false), deadline)
          // The instance lost cached scripts (restart, eviction or another instance): send them again.
          if (reply.status === 409) reply = await post(socket, wire(socket, true), deadline)
          if (reply.status === 200) {
            if (scope) for (const s of scripts) if (s.sha256) remember(socket, scope + s.sha256)
            return reply.result
          }
          if (reply.status === 'failed' || reply.status === 409)
            return deadline.aborted ? { ok: false, reason: 'timeout' } : fail()
          wait = Math.min(wait, reply.retryAfter)
          retryAfter = wait
        }
        // The caller takes back its parallel pages instead of waiting here.
        if (patience !== undefined && Date.now() + wait * 1000 > patienceEnd)
          return { ok: false, reason: 'busy', retryAfter }
        await delay(wait * 1000, undefined, { signal: until }).catch(() => undefined)
        if (until.aborted)
          return patience !== undefined && patient.aborted && !signal.aborted
            ? { ok: false, reason: 'busy', retryAfter }
            : fail()
      }
    }) as Renderer['render'],
  }
}
