import { hashPassword, verifyPassword } from 'better-auth/crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import { AccountChange, AccountResult, AccountState } from '@crawlfoundry/contracts/account'
import { changeAccount, personalAccount } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function accountRoutes({ actor, db }: Services, demo: boolean) {
  const session = sessionOnly(actor)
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
