import { requestLanguage } from '../language.ts'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { Identity, OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  OperatorCredit,
  OperatorCredited,
  OperatorInvite,
  OperatorInvited,
  OperatorOrganizations,
  OperatorOrganizationSearch,
  OperatorUser,
  OperatorUserCommand,
  OperatorUserResult,
  OperatorUsers,
  OperatorUserSearch,
  PasswordReset,
  PasswordResetResult,
} from '@crawlfoundry/contracts/operator-users'
import { Fault } from '@crawlfoundry/core'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { hashPassword } from '../auth.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// Only the installation operator manages people. The database checks the
// operator again and never returns passwords, session keys or mailed links.
export function operatorUserRoutes({ actor, db }: Services, origin: string, key: Buffer) {
  const people = operatorUserService(db, origin, key)
  const session = sessionOnly(actor)
  const person = (raw: string) => input(Identity.shape.subject, raw)
  const operator = new Hono()
    .basePath('/api/v1/operator')
    .post(
      '/users/search',
      validator('json', (raw) => input(OperatorUserSearch, raw)),
      async (c) =>
        respond(
          c,
          OperatorUsers,
          await people.users(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/users/invite',
      validator('json', (raw) => input(OperatorInvite, raw)),
      async (c) =>
        respond(
          c,
          OperatorInvited,
          await people.invite(await session(c.req.raw), c.req.valid('json'), requestLanguage(c.req.raw)),
          200,
        ),
    )
    .get('/users/:userId', async (c) =>
      respond(
        c,
        OperatorUser,
        await people.user(await session(c.req.raw), person(c.req.param('userId'))),
        200,
      ),
    )
    .post(
      '/users/:userId/change',
      validator('json', (raw) => input(OperatorUserCommand, raw)),
      async (c) =>
        respond(
          c,
          OperatorUserResult,
          await people.change(
            await session(c.req.raw),
            person(c.req.param('userId')),
            c.req.valid('json'),
            requestLanguage(c.req.raw),
          ),
          200,
        ),
    )
    .post(
      '/organizations/search',
      validator('json', (raw) => input(OperatorOrganizationSearch, raw)),
      async (c) =>
        respond(
          c,
          OperatorOrganizations,
          await people.organizations(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/organizations/:organizationId/credit',
      validator('json', (raw) => input(OperatorCredit, raw)),
      async (c) =>
        respond(
          c,
          OperatorCredited,
          await people.credit(
            await session(c.req.raw),
            input(OrganizationId, c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
  // The mailed link works without a session. It never signs in by itself.
  const reset = new Hono().basePath('/api/v1').post(
    '/password-reset',
    validator('json', (raw) => input(PasswordReset, raw)),
    async (c) => {
      if (new URL(c.req.url).search || c.req.raw.headers.has('Authorization'))
        throw new Fault('invalid_request')
      return respond(c, PasswordResetResult, await people.reset(c.req.valid('json'), hashPassword), 200)
    },
  )
  return new Hono().route('/', operator).route('/', reset)
}
export type OperatorUserApi = ApplyGlobalResponse<
  ReturnType<typeof operatorUserRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
