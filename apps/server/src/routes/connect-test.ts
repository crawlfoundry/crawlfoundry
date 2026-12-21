import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  ConnectAction,
  ConnectResult,
  ConnectEnvelope,
  SignedReply,
} from '@crawlfoundry/contracts/connect'
import { connectAction, Fault, type ConnectTest } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond } from '../transport.ts'

export function connectRoutes({ db, actor }: Services, profile: ConnectTest) {
  const routes = new Hono()
  routes.post(
    '/api/v1/organizations/:organizationId/connect',
    validator('json', (raw) => input(ConnectAction, raw)),
    async (c) => {
      if (
        c.req.header('authorization') ||
        !c.req.header('X-Crawl-Session') ||
        !c.req.header('X-Crawl-Access') ||
        new URL(c.req.url).search
      )
        throw new Fault('forbidden')
      const result = await connectAction(
        db,
        await actor(c.req.raw),
        input(OrganizationId, c.req.param('organizationId')),
        profile,
        c.req.valid('json'),
      )
      return respond(c, ConnectResult, result, 200)
    },
  )
  if (profile.side === 'cloud')
    routes.post(
      profile.simulated ? '/api/v1/connect-test' : '/api/v1/connect',
      validator('json', (raw) => input(ConnectEnvelope, raw)),
      async (c) => {
        if (c.req.header('cookie') || new URL(c.req.url).search) throw new Fault('forbidden')
        return respond(
          c,
          SignedReply,
          await profile.relay(db, c.req.valid('json'), c.req.header('authorization') ?? ''),
          200,
        )
      },
    )
  return routes
}
