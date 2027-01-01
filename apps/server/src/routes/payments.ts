import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BankTransfer,
  CheckPayment,
  CheckPaymentAccount,
  PaymentSetups,
  PaymentAccountResult,
  PaymentBoard,
  PaymentCommand,
  PaymentDocument,
  PaymentStatus,
  PaymentView,
  RefundAnswer,
  RefundRequest,
  SavePaymentAccount,
  StartedPayment,
  StartPayment,
  TransferPrice,
  TransferQuote,
  TransferResult,
} from '@crawlfoundry/contracts/payments'
import type { PaymentService } from '@crawlfoundry/core/payments'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// The database checks person, organization and operator again on every call.
export function paymentRoutes({ actor }: Services, payments: PaymentService) {
  const session = sessionOnly(actor)
  const organization = (raw: string) => input(OrganizationId, raw)
  const purchase = (raw: string) => input(z.uuid(), raw)
  const team = new Hono()
    .basePath('/api/v1/organizations/:organizationId/payments')
    .get('/page/:page', async (c) =>
      respond(
        c,
        PaymentView,
        await payments.view(
          await session(c.req.raw),
          organization(c.req.param('organizationId')),
          input(z.coerce.number().int().min(1).max(10000), c.req.param('page')),
        ),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(StartPayment, raw)),
      async (c) =>
        respond(
          c,
          StartedPayment,
          await payments.start(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    // Asks the provider again. It never books by itself.
    .post(
      '/:id/check',
      validator('json', (raw) => input(CheckPayment, raw)),
      async (c) =>
        respond(
          c,
          PaymentStatus,
          await payments.status(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            purchase(c.req.param('id')),
            true,
            c.req.valid('json').claimCelebration,
          ),
          200,
        ),
    )
    .post(
      '/:id/document',
      validator('json', (raw) => input(z.strictObject({}), raw)),
      async (c) =>
        respond(
          c,
          PaymentDocument,
          await payments.document(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            purchase(c.req.param('id')),
          ),
          200,
        ),
    )
    .post(
      '/:id/refund',
      validator('json', (raw) => input(RefundRequest, raw)),
      async (c) =>
        respond(
          c,
          RefundAnswer,
          await payments.refund(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            purchase(c.req.param('id')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
  const operator = new Hono()
    .basePath('/api/v1/operator/payments')
    .get('/', async (c) => respond(c, PaymentBoard, await payments.board(await session(c.req.raw)), 200))
    .get('/setup', async (c) =>
      respond(c, PaymentSetups, await payments.setup(await session(c.req.raw)), 200),
    )
    .post(
      '/check',
      validator('json', (raw) => input(CheckPaymentAccount, raw)),
      async (c) =>
        respond(
          c,
          PaymentAccountResult,
          await payments.check(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/account',
      validator('json', (raw) => input(SavePaymentAccount, raw)),
      async (c) =>
        respond(
          c,
          PaymentAccountResult,
          await payments.save(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/command',
      validator('json', (raw) => input(PaymentCommand, raw)),
      async (c) =>
        respond(
          c,
          PaymentAccountResult,
          await payments.command(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/transfer-quote',
      validator('json', (raw) => input(TransferQuote, raw)),
      async (c) =>
        respond(
          c,
          TransferPrice,
          await payments.transferQuote(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/transfer',
      validator('json', (raw) => input(BankTransfer, raw)),
      async (c) =>
        respond(
          c,
          TransferResult,
          await payments.transfer(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
  return new Hono().route('/', team).route('/', operator)
}
export type PaymentApi = ApplyGlobalResponse<
  ReturnType<typeof paymentRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
