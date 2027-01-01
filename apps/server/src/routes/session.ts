import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  AutomaticBackup,
  BackupRequested,
  Capabilities,
  Setup,
  SetupCode,
  SetupChecked,
  OperatorStatus,
  OperatorDiagnostics,
  Credentials,
  SessionState,
  DemoInput,
  type DemoProfile,
} from '@crawlfoundry/contracts/session'
import {
  Fault,
  automaticBackup,
  requestBackup,
  needsSetup,
  checkSetupCode,
  setupOwner,
  operatorStatus,
  welcomeOffer,
} from '@crawlfoundry/core'
import {
  FactorChange,
  FactorLogin,
  FactorLoginResult,
  FactorResult,
  FactorState,
} from '@crawlfoundry/contracts/factor'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'
import { hashPassword, type Sessions } from '../auth.ts'
import { requestLanguage } from '../language.ts'
import { factorAsked } from '../factor.ts'
import type { Services } from '../services.ts'
import type { SignupOptions } from './signup.ts'

export type DemoLogin = (profile: DemoProfile, headers: Headers) => Promise<string[]>
export function sessionRoutes(
  auth: Sessions,
  demo: DemoLogin | undefined,
  release: string,
  services: Services,
  { signup, visitor }: Pick<SignupOptions, 'signup' | 'visitor'>,
  sellsConnect = false,
) {
  const isDemo = Boolean(demo)
  const session = sessionOnly(services.actor)
  const factor = () => {
    // The sample signs its people in without a password step, so it never offers this.
    if (isDemo || !auth.factor) throw new Fault('unavailable')
    return auth.factor
  }
  return (
    new Hono()
      .basePath('/api/v1')
      .get('/capabilities', async (c) => {
        const setup = !isDemo && (await needsSetup(services.db))
        return respond(
          c,
          Capabilities,
          // sample repeats demo for older clients.
          {
            demo: isDemo,
            sample: isDemo,
            release,
            setup,
            ...(sellsConnect && { connect: true }),
            ...(services.db.serviceMode === 'connect-local' && { formerConnect: true }),
            signup: isDemo ? 'closed' : await signup.registration(),
            welcome: isDemo ? 'none' : await welcomeOffer(services.db),
            invitation: isDemo ? 'direct' : await signup.invitationWay(),
            ...(setup && !signup.named && { sharedNetwork: true as const }),
            mail: !isDemo && (await signup.resetReady()),
            ...(isDemo ? {} : { links: await signup.links() }),
            hosted: (services.db.serviceMode ?? 'selfhost') !== 'selfhost',
          },
          200,
        )
      })
      .get('/operator/backup', async (c) =>
        respond(c, AutomaticBackup, await automaticBackup(services.db, await session(c.req.raw)), 200),
      )
      .post('/operator/backup', async (c) =>
        respond(c, BackupRequested, await requestBackup(services.db, await session(c.req.raw)), 202),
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
        '/setup/check',
        validator('json', (raw) => input(SetupCode, raw)),
        async (c) => {
          if (demo) throw new Fault('not_found')
          if (new URL(c.req.url).search) throw new Fault('invalid_request')
          if (c.req.raw.headers.has('Authorization') || c.req.raw.headers.has('X-Crawl-Session'))
            throw new Fault('forbidden')
          await signup.limit('setup_ip', visitor(c))
          await checkSetupCode(services.db, c.req.valid('json').code)
          return respond(c, SetupChecked, { valid: true }, 200)
        },
      )
      .post(
        '/setup',
        validator('json', (raw) => input(Setup, raw)),
        async (c) => {
          if (demo) throw new Fault('not_found')
          const body = c.req.valid('json')
          await signup.limit('setup_ip', visitor(c))
          await setupOwner(services.db, body, hashPassword, requestLanguage(c.req.raw))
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
          const body = c.req.valid('json')
          const cookies = await signup.guardLogin(body.email, visitor(c), () =>
            auth.login(body, c.req.raw.headers),
          )
          for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
          if (factorAsked(cookies))
            return respond(c, SessionState, { authenticated: false, factor: true }, 200)
          return respond(c, SessionState, { authenticated: true }, 200)
        },
      )
      // The second step. A wrong code is an answer, not a fault, because it counts.
      .post(
        '/login/factor',
        validator('json', (raw) => input(FactorLogin, raw)),
        async (c) => {
          await signup.limit('code_ip', visitor(c))
          const { result, cookies } = await factor().finish(c.req.valid('json').code, c.req.raw.headers)
          for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
          return respond(c, FactorLoginResult, { result }, 200)
        },
      )
      .get('/account/factor', async (c) => {
        await session(c.req.raw)
        return respond(c, FactorState, await factor().state(c.req.raw.headers), 200)
      })
      .post(
        '/account/factor',
        validator('json', (raw) => input(FactorChange, raw)),
        async (c) => {
          await session(c.req.raw)
          const { result, cookies } = await factor().change(c.req.valid('json'), c.req.raw.headers)
          for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
          return respond(c, FactorResult, result, 200)
        },
      )
      .post('/logout', async (c) => {
        if (c.req.header('X-Crawl-Session') !== undefined) await services.actor(c.req.raw)
        const cookies = await auth.logout(c.req.raw.headers)
        for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
        return respond(c, SessionState, { authenticated: false }, 200)
      })
  )
}
export type SessionApi = ApplyGlobalResponse<
  ReturnType<typeof sessionRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
