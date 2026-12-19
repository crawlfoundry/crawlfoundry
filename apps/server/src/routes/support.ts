import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import { SupportReport, SupportResult, SupportStatus } from '@crawlfoundry/contracts/support'
import { Fault } from '@crawlfoundry/core'
import { reportProblem } from '@crawlfoundry/core/support'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Signed-in people report a problem to the operator of the installation. The
// recipient comes from the operator configuration, never from the browser.
export function supportRoutes({ actor, db }: Services, origin: string, recipient?: string) {
  function session(request: Request) {
    if (new URL(request.url).search) throw new Fault('invalid_request')
    if (!request.headers.get('X-Crawl-Session') || request.headers.has('Authorization'))
      throw new Fault('forbidden')
    return actor(request)
  }
  return new Hono()
    .basePath('/api/v1')
    .get('/support', async (c) => {
      if ((await session(c.req.raw)).kind !== 'session') throw new Fault('forbidden')
      return respond(c, SupportStatus, { available: recipient !== undefined }, 200)
    })
    .post(
      '/support',
      validator('json', (raw) => input(SupportReport, raw)),
      async (c) =>
        respond(
          c,
          SupportResult,
          await reportProblem(db, await session(c.req.raw), c.req.valid('json'), {
            recipient,
            origin,
          }),
          200,
        ),
    )
}
export type SupportApi = ApplyGlobalResponse<
  ReturnType<typeof supportRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
