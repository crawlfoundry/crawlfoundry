import { request } from 'node:http'
import {
  type Renderer,
  type RenderResult,
  RenderResult as Result,
  RenderInput,
  outputBytes,
  inputBytes,
  renderTimeoutMs,
  renderSocket,
} from '@crawlfoundry/contracts/render'
import { boundedText } from './gateway/http.ts'

export function localRenderer(socket = renderSocket): Renderer {
  return {
    ready(signal) {
      return new Promise((resolve) => {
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
      })
    },
    render(input, signal) {
      const body = JSON.stringify(RenderInput.parse(input))
      const size = Buffer.byteLength(body)
      if (size > inputBytes) return Promise.resolve({ ok: false, reason: 'oversize' })
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(renderTimeoutMs + 1500)])
      return new Promise<RenderResult>((resolve) => {
        const fail = () => resolve({ ok: false, reason: deadline.aborted ? 'timeout' : 'unavailable' })
        const req = request(
          {
            socketPath: socket,
            agent: false,
            path: '/render',
            method: 'POST',
            headers: { 'content-type': 'application/json', 'content-length': size },
            signal: deadline,
          },
          (res) => {
            if (res.statusCode !== 200 || res.headers['content-type'] !== 'application/json') {
              res.destroy()
              return fail()
            }
            boundedText(res, outputBytes)
              .then((text) => resolve(Result.parse(JSON.parse(text))))
              .catch(fail)
          },
        )
        req.once('error', fail)
        req.end(body)
      })
    },
  }
}
