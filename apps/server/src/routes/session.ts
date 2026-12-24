import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  Capabilities,
  Setup,
  OperatorStatus,
  OperatorDiagnostics,
  Credentials,
  SessionState,
  DemoInput,
  type DemoProfile,
} from '@crawlfoundry/contracts/session'
import { Fault, needsSetup, setupOwner, operatorStatus } from '@crawlfoundry/core'
import { input, respond, type FailureStatus } from '../transport.ts'
import { hashPassword, type Sessions } from '../auth.ts'
import type { Services } from '../services.ts'

export type DemoLogin = (profile: DemoProfile, headers: Headers) => Promise<string[]>
export function sessionRoutes(
  auth: Sessions,
  demo: DemoLogin | undefined,
  release: string,
  services: Services,
  sellsConnect = false,
) {
  const isDemo = Boolean(demo)
  return new Hono()
    .basePath('/api/v1')
    .get('/capabilities', async (c) =>
      respond(
        c,
        Capabilities,
        // sample repeats demo for older clients.
        {
          demo: isDemo,
          sample: isDemo,
          release,
          setup: !isDemo && (await needsSetup(services.db)),
          ...(sellsConnect && { connect: true }),
          ...(services.db.serviceMode === 'connect-local' && { formerConnect: true }),
        },
        200,
      ),
    )
    .get('/operator', async (c) => {
      const diagnostics = c.req.header('X-Crawl-Diagnostics') === '1'
      const preview = diagnostics && c.req.header('X-Crawl-Update-Preview') === '1'
      const status = await operatorStatus(
        services.db,
        await services.actor(c.req.raw),
        preview ? release : undefined,
      )
      if (diagnostics) return respond(c, OperatorDiagnostics, status, 200)
      return respond(c, OperatorStatus, OperatorStatus.strip().parse(status), 200)
    })
    .post(
      '/setup',
      validator('json', (raw) => input(Setup, raw)),
      async (c) => {
        if (demo) throw new Fault('not_found')
        const body = c.req.valid('json')
        await setupOwner(services.db, body, hashPassword)
        const cookies = await auth.login(
          { email: body.email, password: body.password },
          c.req.raw.headers,
        )
        for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
        return respond(c, SessionState, { authenticated: true }, 200)
      },
    )
    .post(
      '/demo',
      validator('json', (raw) => input(DemoInput, raw)),
      async (c) => {
        if (!demo) throw new Fault('not_found')
        const cookies = await demo(c.req.valid('json').profile, c.req.raw.headers)
        for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
        return respond(c, SessionState, { authenticated: true }, 200)
      },
    )
    .post(
      '/login',
      validator('json', (raw) => input(Credentials, raw)),
      async (c) => {
        const cookies = await auth.login(c.req.valid('json'), c.req.raw.headers)
        for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
        return respond(c, SessionState, { authenticated: true }, 200)
      },
    )
    .post('/logout', async (c) => {
      if (c.req.header('X-Crawl-Session') !== undefined) await services.actor(c.req.raw)
      const cookies = await auth.logout(c.req.raw.headers)
      for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
      return respond(c, SessionState, { authenticated: false }, 200)
    })
}
export type SessionApi = ApplyGlobalResponse<
  ReturnType<typeof sessionRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
