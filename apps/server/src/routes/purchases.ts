import { Hono } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ApprovalPrice,
  ApprovePurchase,
  BudgetAction,
  ConfirmBudget,
  ConnectionBudget,
  ConnectionPurchases,
  LowerBudget,
  PurchaseApproval,
  PurchaseApprovals,
  PurchasePayer,
  PurchasesQuery,
} from '@crawlfoundry/contracts/agent/budgets'
import { connectionBudgets as budgets, Fault, type PurchaseService } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// For people in the browser: what a connection may buy without asking, what it bought
// and the questions it asks (docs/adr/0020-agent-access.md). Programs never get here.
const connection = '/organizations/:organizationId/connections/:connectionId'
const questions = '/workspaces/:workspaceId/purchase-approvals'
const Position = z.coerce.number().int().positive()
export function purchaseRoutes({ db, actor }: Services, purchases: PurchaseService) {
  const session = sessionOnly(actor)
  // A list with a cursor: sessionOnly refuses every query.
  const reader = (request: Request) => {
    if (!request.headers.get('X-Crawl-Session') || request.headers.has('Authorization'))
      throw new Fault('forbidden')
    return actor(request)
  }
  const site = (value: string) => input(WorkspaceId, value)
  const number = (value: string) => input(Position, value)
  return new Hono()
    .basePath('/api/v1')
    .get('/organizations/:organizationId/purchase-payer', async (c) =>
      respond(
        c,
        PurchasePayer,
        await budgets.purchasePayer(
          db,
          await session(c.req.raw),
          input(z.uuid(), c.req.param('organizationId')),
        ),
        200,
      ),
    )
    .get(`${connection}/budget`, async (c) =>
      respond(
        c,
        ConnectionBudget,
        await budgets.connectionBudget(
          db,
          await session(c.req.raw),
          input(z.uuid(), c.req.param('organizationId')),
          input(z.uuid(), c.req.param('connectionId')),
        ),
        200,
      ),
    )
    .post(
      `${connection}/budget`,
      validator('json', (raw) => input(ConfirmBudget, raw)),
      async (c) =>
        respond(
          c,
          ConnectionBudget,
          await budgets.confirmBudget(
            db,
            await session(c.req.raw),
            input(z.uuid(), c.req.param('organizationId')),
            input(z.uuid(), c.req.param('connectionId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      `${connection}/budget/lower`,
      validator('json', (raw) => input(LowerBudget, raw)),
      async (c) =>
        respond(
          c,
          ConnectionBudget,
          await budgets.lowerBudget(
            db,
            await session(c.req.raw),
            input(z.uuid(), c.req.param('organizationId')),
            input(z.uuid(), c.req.param('connectionId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      `${connection}/budget/state`,
      validator('json', (raw) => input(BudgetAction, raw)),
      async (c) =>
        respond(
          c,
          ConnectionBudget,
          await budgets.setBudget(
            db,
            await session(c.req.raw),
            input(z.uuid(), c.req.param('organizationId')),
            input(z.uuid(), c.req.param('connectionId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get(
      `${connection}/purchases`,
      validator('query', (raw) => input(PurchasesQuery, raw)),
      async (c) =>
        respond(
          c,
          ConnectionPurchases,
          await budgets.connectionPurchases(
            db,
            await reader(c.req.raw),
            input(z.uuid(), c.req.param('organizationId')),
            input(z.uuid(), c.req.param('connectionId')),
            c.req.valid('query'),
          ),
          200,
        ),
    )
    .get(questions, async (c) =>
      respond(
        c,
        PurchaseApprovals,
        await purchases.approvals(await session(c.req.raw), site(c.req.param('workspaceId'))),
        200,
      ),
    )
    .get(`${questions}/:number`, async (c) =>
      respond(
        c,
        PurchaseApproval,
        await purchases.approval(
          await session(c.req.raw),
          site(c.req.param('workspaceId')),
          number(c.req.param('number')),
        ),
        200,
      ),
    )
    .post(`${questions}/:number/price`, async (c) =>
      respond(
        c,
        ApprovalPrice,
        await purchases.price(
          await session(c.req.raw),
          site(c.req.param('workspaceId')),
          number(c.req.param('number')),
        ),
        200,
      ),
    )
    .post(
      `${questions}/:number/approve`,
      validator('json', (raw) => input(ApprovePurchase, raw)),
      async (c) =>
        respond(
          c,
          PurchaseApproval,
          await purchases.approve(
            await session(c.req.raw),
            site(c.req.param('workspaceId')),
            number(c.req.param('number')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(`${questions}/:number/decline`, async (c) =>
      respond(
        c,
        PurchaseApproval,
        await purchases.decline(
          await session(c.req.raw),
          site(c.req.param('workspaceId')),
          number(c.req.param('number')),
        ),
        200,
      ),
    )
}

export type PurchaseApi = ApplyGlobalResponse<
  ReturnType<typeof purchaseRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
