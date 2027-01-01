import { verifyPassword } from 'better-auth/crypto'
import { Hono, type MiddlewareHandler } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  OperatorBoard,
  OperatorCauses,
  OperatorChanged,
  OperatorConnectLimit,
  OperatorDaily,
  OperatorFigures,
  OperatorOrganization,
  OperatorPeriod,
  OperatorQueue,
  OperatorRunQuery,
  OperatorRuns,
  OperatorStopAll,
  OperatorStopped,
  OperatorStopSales,
} from '@crawlfoundry/contracts/operator-board'
import { automaticBackup, operatorStatus, requireOperator } from '@crawlfoundry/core'
import type { ConnectService } from '@crawlfoundry/core/connect-installation'
import { mailSettings } from '@crawlfoundry/core/mail'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import type { providerSettingsService } from '@crawlfoundry/core/provider-settings'
import type { Sessions } from '../auth.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'
import type { SignupOptions } from './signup.ts'

const instant = z
  .string()
  .regex(/^[0-9]{1,16}$/)
  .transform(Number)
const causes = z.strictObject({ since: instant })
const period = z.strictObject({ from: instant, until: instant }).pipe(OperatorPeriod)

export function operatorGuard({ actor, db }: Services): MiddlewareHandler {
  const session = sessionOnly(actor)
  const queried = sessionOnly(actor, 'validated')
  return async (c, next) => {
    // The existing status endpoint conceals itself with a 404.
    if (c.req.path !== '/api/v1/operator') {
      const query =
        c.req.method === 'GET' &&
        (c.req.path === '/api/v1/operator/figures' || c.req.path === '/api/v1/operator/causes')
      await requireOperator(db, await (query ? queried : session)(c.req.raw))
    }
    await next()
  }
}

export function operatorBoardRoutes(
  { actor, db }: Services,
  auth: Sessions,
  { signup, visitor }: Pick<SignupOptions, 'signup' | 'visitor'>,
  release: string,
  providers: ReturnType<typeof providerSettingsService>,
  connect: ConnectService,
) {
  const session = sessionOnly(actor)
  const queried = sessionOnly(actor, 'validated')
  const service = operatorBoardService(db)
  return new Hono()
    .basePath('/api/v1/operator')
    .get('/board', async (c) => {
      const who = await session(c.req.raw)
      const attention = await service.attention(who)
      const [status, backup, settings, mail, link] = await Promise.all([
        operatorStatus(db, who, release).catch(() => null),
        automaticBackup(db, who).catch(() => null),
        providers.view(who).catch(() => null),
        mailSettings(db, who).catch(() => null),
        connect.status(who).catch(() => null),
      ])
      return respond(
        c,
        OperatorBoard,
        {
          complete: !!(status && backup && settings && mail && link),
          attention,
          status,
          backup,
          providers: settings && {
            ...('market' in settings && { market: settings.market }),
            fallback: settings.fallback,
            items: settings.items.map(
              ({ kind, testOutcome, testedAt, testReason, usage, settings: limits }) => ({
                kind,
                testOutcome,
                testedAt,
                testReason,
                usage,
                dailyLimitCents:
                  typeof limits.dailyLimitCents === 'number' ? limits.dailyLimitCents : null,
                monthlyLimitCents:
                  typeof limits.monthlyLimitCents === 'number' ? limits.monthlyLimitCents : null,
              }),
            ),
          },
          mail: mail && { configured: mail.configured, test: mail.test },
          connect: link && {
            available: link.available,
            reachable: link.reachable,
            waiting: link.waiting,
            source: link.sources.data.source,
            link: link.link && {
              state: link.link.state,
              stopped: link.link.stopped,
              contactAt: link.link.contactAt,
            },
          },
        },
        200,
      )
    })
    .get(
      '/figures',
      validator('query', (raw) => input(period, raw)),
      async (c) =>
        respond(
          c,
          OperatorFigures,
          await service.figures(await queried(c.req.raw), c.req.valid('query')),
          200,
        ),
    )
    .get(
      '/causes',
      validator('query', (raw) => input(causes, raw)),
      async (c) =>
        respond(
          c,
          OperatorCauses,
          await service.causes(await queried(c.req.raw), c.req.valid('query').since),
          200,
        ),
    )
    .get('/queue', async (c) =>
      respond(c, OperatorQueue, await service.queues(await session(c.req.raw)), 200),
    )
    .post(
      '/runs',
      validator('json', (raw) => input(OperatorRunQuery, raw)),
      async (c) =>
        respond(c, OperatorRuns, await service.runs(await session(c.req.raw), c.req.valid('json')), 200),
    )
    .get('/organizations/:organizationId', async (c) =>
      respond(
        c,
        OperatorOrganization,
        await service.organization(
          await session(c.req.raw),
          input(OrganizationId, c.req.param('organizationId')),
        ),
        200,
      ),
    )
    .post(
      '/sales/stop',
      validator('json', (raw) => input(OperatorStopSales, raw)),
      async (c) =>
        respond(
          c,
          OperatorChanged,
          await service.stop(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/sales/stop-all',
      validator('json', (raw) => input(OperatorStopAll, raw)),
      async (c) =>
        respond(
          c,
          OperatorStopped,
          await service.stopAll(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/connect/limit',
      validator('json', (raw) => input(OperatorConnectLimit, raw)),
      async (c) => {
        const who = await session(c.req.raw)
        const command = c.req.valid('json')
        if (command.expectedCents === null || command.cents > command.expectedCents)
          await signup.limit('code_ip', visitor(c))
        const result = await service.limit(
          who,
          command,
          verifyPassword,
          async (id, code) => auth.factor?.verifyOperator(id, code, c.req.raw.headers) ?? false,
        )
        return respond(c, OperatorChanged, result, 200)
      },
    )
    .post(
      '/daily',
      validator('json', (raw) => input(OperatorDaily, raw)),
      async (c) =>
        respond(
          c,
          OperatorChanged,
          await service.daily(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
}
export type OperatorBoardApi = ApplyGlobalResponse<
  ReturnType<typeof operatorBoardRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
