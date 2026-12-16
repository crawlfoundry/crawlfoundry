import { hashPassword, verifyPassword } from 'better-auth/crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import { AccountChange, AccountResult, AccountState } from '@crawlfoundry/contracts/account'
import { Fault, changeAccount, personalAccount } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

export function accountRoutes({ actor, db }: Services, demo: boolean) {
  function session(request: Request) {
    if (new URL(request.url).search) throw new Fault('invalid_request')
    if (!request.headers.get('X-Crawl-Session') || request.headers.has('Authorization'))
      throw new Fault('forbidden')
    return actor(request)
  }
  return new Hono()
    .basePath('/api/v1')
    .get('/account', async (c) =>
      respond(c, AccountState, await personalAccount(db, await session(c.req.raw), demo), 200),
    )
    .post(
      '/account',
      validator('json', (raw) => input(AccountChange, raw)),
      async (c) =>
        respond(
          c,
          AccountResult,
          await changeAccount(db, await session(c.req.raw), c.req.valid('json'), demo, {
            hashPassword,
            verifyPassword,
          }),
          200,
        ),
    )
}
export type AccountApi = ApplyGlobalResponse<
  ReturnType<typeof accountRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
