import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  WelcomeDecision,
  WelcomeOverview,
  WelcomeSetting,
  WelcomeState,
} from '@crawlfoundry/contracts/signup'
import { welcomeService } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { throwaway } from '../throwaway-mail.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function welcomeRoutes(
  services: Services,
  db: Parameters<typeof welcomeService>[0],
  key: Buffer,
  // Local servers keep no backup of their address marks and use the common key.
  { welcomeKey = key }: { welcomeKey?: Buffer },
) {
  const gifts = welcomeService(db, welcomeKey, throwaway)
  const session = sessionOnly(services.actor)
  const team = (raw: string) => input(OrganizationId, raw)
  const own = new Hono()
    .basePath('/api/v1/organizations/:organizationId/welcome')
    .get('/', async (c) =>
      respond(
        c,
        WelcomeState,
        await gifts.state(await session(c.req.raw), team(c.req.param('organizationId'))),
        200,
      ),
    )
    .post('/', async (c) =>
      respond(
        c,
        WelcomeState,
        await gifts.start(await session(c.req.raw), team(c.req.param('organizationId'))),
        200,
      ),
    )
  const manage = new Hono()
    .basePath('/api/v1/operator/welcome')
    .get('/', async (c) =>
      respond(c, WelcomeOverview, await gifts.overview(await session(c.req.raw)), 200),
    )
    .post(
      '/',
      validator('json', (raw) => input(WelcomeSetting, raw)),
      async (c) =>
        respond(
          c,
          WelcomeOverview,
          await gifts.configure(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/:userId',
      validator('json', (raw) => input(WelcomeDecision, raw)),
      async (c) =>
        respond(
          c,
          WelcomeOverview,
          await gifts.decide(
            await session(c.req.raw),
            input(z.string().min(1).max(100), c.req.param('userId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
  return new Hono().route('/', own).route('/', manage)
}
export type WelcomeApi = ApplyGlobalResponse<
  ReturnType<typeof welcomeRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
