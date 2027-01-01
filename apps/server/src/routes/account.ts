import { hashPassword, verifyPassword } from 'better-auth/crypto'
import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  AccountChange,
  AccountResult,
  AccountSessions,
  AccountState,
  PersonalExtract,
  EmailConfirmation,
  EmailConfirmed,
} from '@crawlfoundry/contracts/account'
import {
  changeAccount,
  confirmEmail,
  Fault,
  personalAccount,
  personalExtract,
  personalSessions,
} from '@crawlfoundry/core'
import { requestLanguage } from '../language.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function accountRoutes(
  { actor, db }: Services,
  demo: boolean,
  key: Buffer,
  visitor: (c: Context) => string,
  named = false,
) {
  const session = sessionOnly(actor)
  return (
    new Hono()
      .basePath('/api/v1')
      .get('/account', async (c) =>
        respond(c, AccountState, await personalAccount(db, await session(c.req.raw), demo), 200),
      )
      .get('/account/extract', async (c) => {
        const data = await personalExtract(db, await session(c.req.raw))
        c.header('Cache-Control', 'private, no-store')
        c.header('Content-Disposition', 'attachment; filename="crawl-foundry.json"')
        return respond(c, PersonalExtract, data, 200)
      })
      .get('/account/sessions', async (c) =>
        respond(c, AccountSessions, await personalSessions(db, await session(c.req.raw)), 200),
      )
      .post(
        '/account',
        validator('json', (raw) => input(AccountChange, raw)),
        async (c) =>
          respond(
            c,
            AccountResult,
            await changeAccount(
              db,
              await session(c.req.raw),
              c.req.valid('json'),
              demo,
              { hashPassword, verifyPassword },
              key,
              requestLanguage(c.req.raw),
              visitor(c),
              named,
            ),
            200,
          ),
      )
      // The mailed link works without a session, also on another device.
      .post(
        '/email-change',
        validator('json', (raw) => input(EmailConfirmation, raw)),
        async (c) => {
          if (new URL(c.req.url).search || c.req.raw.headers.has('Authorization'))
            throw new Fault('invalid_request')
          return respond(
            c,
            EmailConfirmed,
            await confirmEmail(db, c.req.valid('json'), requestLanguage(c.req.raw)),
            200,
          )
        },
      )
  )
}
export type AccountApi = ApplyGlobalResponse<
  ReturnType<typeof accountRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
