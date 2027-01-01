import { InvitationReceipt } from '@crawlfoundry/contracts/mail'
import { requestLanguage } from '../language.ts'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { ChatOptions, ChatSettings } from '@crawlfoundry/contracts/chat'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ActivityPage,
  ClientBudgets,
  OrganizationResult,
  OrgView,
  SpendLimit,
  TeamView,
  OrganizationAvailability,
  OrganizationCommand,
  CreateOrganization,
  InvitationPreview,
  InvitationSignup,
  InvitationTicket,
} from '@crawlfoundry/contracts/organization'
import {
  ActivityDays,
  ActivityDaysRequest,
  ActivityOverview,
  ActivityOverviewRequest,
  Timeline,
  TimelineRequest,
} from '@crawlfoundry/contracts/activity'
import {
  SpendingJobs,
  SpendingJobsRequest,
  SpendingOverview,
  SpendingQuery,
  SpendingReport,
  SpendingRequest,
} from '@crawlfoundry/contracts/spending-report'
import { HandoverCommand, HandoverResult } from '@crawlfoundry/contracts/site-transfer'
import { AvailableBalance, Funds, HeaderBalance } from '@crawlfoundry/contracts/funds'
import { BillingReport, BillingRequest } from '@crawlfoundry/contracts/billing-report'
import {
  BillingProfile,
  CheckoutBook,
  CheckoutCommand,
  CheckoutResult,
} from '@crawlfoundry/contracts/checkout'
import { ConnectionOverview, ConnectionSearch } from '@crawlfoundry/contracts/connections'
import {
  connectionOverview,
  Fault,
  chatSettings,
  organizationService,
  type headerBalanceService,
} from '@crawlfoundry/core'
import { hashPassword, type Sessions } from '../auth.ts'
import { titleOf } from '@crawlfoundry/core/capabilities'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'
import { visitorAddress } from '../visitor.ts'

// What a connected program did in the words of its capability.
const titled = ({ days, ...rest }: ActivityDays): ActivityDays => ({
  ...rest,
  days: days.map((day) => ({
    ...day,
    changes: day.changes.map((change) =>
      change.action === 'program' ? { ...change, title: titleOf(change.target ?? '') } : change,
    ),
  })),
})

export function organizationRoutes(
  { db, actor }: Services,
  auth: Sessions,
  key: Buffer,
  headerBalance: ReturnType<typeof headerBalanceService>,
  samplePayments?: Buffer,
  origin?: string,
  // In a hosted installation a new person proves the mailbox first (routes/signup.ts).
  invitationWay?: () => Promise<'direct' | 'code'>,
  visitor: ReturnType<typeof visitorAddress> = visitorAddress(false),
  accepted?: (receipt: string) => Promise<void>,
  spendingRate?: (org: string) => string | undefined,
) {
  const org = organizationService(db, key, samplePayments, origin)
  function check(req: Request) {
    if (new URL(req.url).search) throw new Fault('invalid_request')
    if (req.headers.has('authorization')) throw new Fault('forbidden')
  }
  function session(req: Request, scoped = true) {
    check(req)
    if (!req.headers.get('X-Crawl-Session') || (scoped && !req.headers.get('X-Crawl-Access')))
      throw new Fault('forbidden')
    return actor(req)
  }
  async function optional(req: Request) {
    check(req)
    if (req.headers.has('X-Crawl-Session')) return session(req, false)
    const existing = await auth.actor(req.headers).catch((e: unknown) => {
      if (e instanceof Fault && e.code === 'unauthorized') return undefined
      throw e
    })
    if (existing) throw new Fault('forbidden')
    return undefined
  }
  const id = (raw: string) => input(OrganizationId, raw)
  const site = new Hono()
    .basePath('/api/v1/organizations/:organizationId')
    .get('/', async (c) =>
      respond(
        c,
        OrgView,
        await org.view(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/chat-settings', async (c) =>
      respond(
        c,
        ChatOptions,
        await chatSettings(db, await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .post(
      '/chat-settings',
      validator('json', (raw) => input(ChatSettings, raw)),
      async (c) =>
        respond(
          c,
          ChatOptions,
          await chatSettings(
            db,
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/connection-overview',
      validator('json', (raw) => input(ConnectionSearch, raw)),
      async (c) =>
        respond(
          c,
          ConnectionOverview,
          await connectionOverview(
            db,
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/site-handovers',
      validator('json', (raw) => input(HandoverCommand, raw)),
      async (c) => {
        const input = c.req.valid('json')
        const { change } = input
        const result = await org.handover(
          await session(c.req.raw),
          id(c.req.param('organizationId')),
          change.action === 'claim' ? { ...input, change: { ...change, receipt: undefined } } : input,
          visitor(c),
          requestLanguage(c.req.raw),
        )
        if (result.action === 'claim' && change.action === 'claim' && change.receipt)
          await accepted?.(change.receipt)
        return respond(c, HandoverResult, result, 200)
      },
    )
    .get('/team', async (c) =>
      respond(
        c,
        TeamView,
        await org.team(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/balance', async (c) =>
      respond(
        c,
        AvailableBalance,
        await org.balance(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/header-balance', async (c) =>
      respond(
        c,
        HeaderBalance,
        await headerBalance(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/funds', async (c) =>
      respond(
        c,
        Funds,
        await org.funds(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/budgets', async (c) =>
      respond(
        c,
        ClientBudgets,
        await org.budgets(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/spend-limit', async (c) =>
      respond(
        c,
        SpendLimit,
        await org.spendLimit(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .post(
      '/billing-report',
      validator('json', (raw) => input(BillingRequest, raw)),
      async (c) =>
        respond(
          c,
          BillingReport,
          await org.billingReport(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/spending',
      validator('json', (raw) => input(SpendingRequest, raw)),
      async (c) => {
        const report = await org.spending(
          await session(c.req.raw),
          id(c.req.param('organizationId')),
          c.req.valid('json'),
        )
        const eurPerUsd = report.supplier && spendingRate?.(report.organizationId)
        return respond(c, SpendingReport, eurPerUsd ? { ...report, eurPerUsd } : report, 200)
      },
    )
    .post(
      '/spending/overview',
      validator('json', (raw) => input(SpendingQuery, raw)),
      async (c) =>
        respond(
          c,
          SpendingOverview,
          await org.spendingOverview(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/spending/jobs',
      validator('json', (raw) => input(SpendingJobsRequest, raw)),
      async (c) =>
        respond(
          c,
          SpendingJobs,
          await org.spendingJobs(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/billing-profile', async (c) =>
      respond(
        c,
        BillingProfile,
        await org.billingProfile(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/checkouts/:page', async (c) =>
      respond(
        c,
        CheckoutBook,
        await org.checkoutBook(
          await session(c.req.raw),
          id(c.req.param('organizationId')),
          input(z.coerce.number().int().min(1).max(10000), c.req.param('page')),
        ),
        200,
      ),
    )
    .post(
      '/checkouts',
      validator('json', (raw) => input(CheckoutCommand, raw)),
      async (c) =>
        respond(
          c,
          CheckoutResult,
          await org.checkoutAction(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/timeline',
      validator('json', (raw) => input(TimelineRequest, raw)),
      async (c) =>
        respond(
          c,
          Timeline,
          await org.timeline(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/activity/overview',
      validator('json', (raw) => input(ActivityOverviewRequest, raw)),
      async (c) =>
        respond(
          c,
          ActivityOverview,
          await org.activityOverview(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/activity/days',
      validator('json', (raw) => input(ActivityDaysRequest, raw)),
      async (c) =>
        respond(
          c,
          ActivityDays,
          titled(
            await org.activityDays(
              await session(c.req.raw),
              id(c.req.param('organizationId')),
              c.req.valid('json'),
            ),
          ),
          200,
        ),
    )
    .get('/activity/:page', async (c) =>
      respond(
        c,
        ActivityPage,
        await org.activity(
          await session(c.req.raw),
          id(c.req.param('organizationId')),
          input(z.coerce.number().int().min(1).max(10000), c.req.param('page')),
        ),
        200,
      ),
    )
    .post(
      '/change',
      validator('json', (raw) => input(OrganizationCommand, raw)),
      async (c) =>
        respond(
          c,
          OrganizationResult,
          await org.change(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
            requestLanguage(c.req.raw),
          ),
          200,
        ),
    )
  const actions = new Hono()
    .basePath('/api/v1')
    .post(
      '/organizations',
      validator('json', (raw) => input(CreateOrganization, raw)),
      async (c) =>
        respond(
          c,
          OrganizationResult,
          await org.create(await session(c.req.raw, false), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/operator/organizations',
      validator('json', (raw) => input(OrganizationAvailability, raw)),
      async (c) =>
        respond(
          c,
          OrganizationAvailability,
          await org.availability(await session(c.req.raw, false), c.req.valid('json').enabled),
          200,
        ),
    )
    .post(
      '/invitations/preview',
      validator('json', (raw) => input(InvitationTicket, raw)),
      async (c) =>
        respond(
          c,
          InvitationPreview,
          await org.preview(await optional(c.req.raw), c.req.valid('json').token),
          200,
        ),
    )
    .post(
      '/invitations/accept',
      validator('json', (raw) =>
        input(InvitationTicket.extend({ receipt: InvitationReceipt.optional() }), raw),
      ),
      async (c) => {
        const { token, receipt } = c.req.valid('json')
        const result = await org.join(await session(c.req.raw, false), token)
        if (receipt) await accepted?.(receipt)
        return respond(c, OrganizationResult, result, 200)
      },
    )
    .post(
      '/invitations/register',
      validator('json', (raw) => input(InvitationSignup, raw)),
      async (c) => {
        if (await optional(c.req.raw)) throw new Fault('forbidden')
        if ((await invitationWay?.()) === 'code') throw new Fault('forbidden')
        const body = c.req.valid('json')
        const { email, result } = await org.register(body, hashPassword)
        const cookies = await auth.login({ email, password: body.password }, c.req.raw.headers)
        for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
        return respond(c, OrganizationResult, result, 200)
      },
    )
  return new Hono().route('/', site).route('/', actions)
}
export type OrganizationApi = ApplyGlobalResponse<
  ReturnType<typeof organizationRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
