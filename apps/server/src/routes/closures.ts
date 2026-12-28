import { verifyPassword } from 'better-auth/crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AccountClosure,
  AccountClosureResult,
  ClosureCommand,
  ClosurePreview,
  ClosureResult,
  Closures,
  ClosureTarget,
  HeldClosures,
  OwnClosures,
  ReleaseClosure,
} from '@crawlfoundry/contracts/closure'
import { Fault } from '@crawlfoundry/core'
import { closureService } from '@crawlfoundry/core/closures'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function closureRoutes({ actor, db, applyTrackingPause }: Services, key: Buffer, demo: boolean) {
  const closures = closureService(db, key, verifyPassword)
  const session = sessionOnly(actor)
  const id = (raw: string) => input(OrganizationId, raw)
  const team = new Hono()
    .basePath('/api/v1/organizations/:organizationId')
    .get('/closures', async (c) =>
      respond(
        c,
        Closures,
        await closures.list(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .post(
      '/closures/preview',
      validator('json', (raw) => input(ClosureTarget, raw)),
      async (c) =>
        respond(
          c,
          ClosurePreview,
          await closures.preview(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/closures',
      validator('json', (raw) => input(ClosureCommand, raw)),
      async (c) => {
        const result = await closures.change(
          await session(c.req.raw),
          id(c.req.param('organizationId')),
          c.req.valid('json'),
        )
        if (result.ok) await applyTrackingPause?.()
        return respond(c, ClosureResult, result, 200)
      },
    )
  const person = new Hono()
    .basePath('/api/v1')
    // The only page of a person whose account waits for its deletion. Every other request
    // refuses that person, so the page learns its session here instead of the dashboard.
    .get('/account/closure', async (c) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (c.req.raw.headers.has('Authorization')) throw new Fault('forbidden')
      return respond(c, OwnClosures, await closures.own(await actor(c.req.raw)), 200)
    })
    .post(
      '/account/closure',
      validator('json', (raw) => input(AccountClosure, raw)),
      async (c) => {
        const command = c.req.valid('json')
        if (demo && command.action === 'delete') throw new Fault('forbidden')
        return respond(
          c,
          AccountClosureResult,
          await closures.account(await session(c.req.raw), command),
          200,
        )
      },
    )
    .get('/operator/closures', async (c) =>
      respond(c, HeldClosures, await closures.held(await session(c.req.raw)), 200),
    )
    .post(
      '/operator/closures',
      validator('json', (raw) => input(ReleaseClosure, raw)),
      async (c) =>
        respond(
          c,
          HeldClosures,
          await closures.release(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
  return new Hono().route('/', team).route('/', person)
}
export type ClosureApi = ApplyGlobalResponse<
  ReturnType<typeof closureRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
