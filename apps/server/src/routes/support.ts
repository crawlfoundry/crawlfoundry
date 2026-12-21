import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import { SupportReport, SupportResult, SupportStatus } from '@crawlfoundry/contracts/support'
import { reportProblem, supportStatus } from '@crawlfoundry/core/support'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// Signed-in people report a problem to the operator of the installation. The
// recipient is the configured support address or the operator, never from the browser.
export function supportRoutes(
  { actor, db }: Services,
  origin: string,
  recipient?: string,
  version?: string,
) {
  const session = sessionOnly(actor)
  return new Hono()
    .basePath('/api/v1')
    .get('/support', async (c) =>
      respond(c, SupportStatus, await supportStatus(db, await session(c.req.raw), recipient), 200),
    )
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
            ...(version ? { version } : {}),
          }),
          200,
        ),
    )
}
export type SupportApi = ApplyGlobalResponse<
  ReturnType<typeof supportRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
