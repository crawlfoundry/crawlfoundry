import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  InvoiceAnswer,
  InvoiceCommand,
  InvoiceId,
  InvoiceView,
} from '@crawlfoundry/contracts/customer-invoice'
import type { InvoiceService } from '@crawlfoundry/core/customer-invoices'
import type { Services } from '../services.ts'
import { input, respond, respondPdf, sessionOnly, type FailureStatus } from '../transport.ts'

export function invoiceRoutes({ actor }: Services, invoices: InvoiceService) {
  const session = sessionOnly(actor)
  const organization = (raw: string) => input(OrganizationId, raw)
  return new Hono()
    .basePath('/api/v1/organizations/:organizationId/invoices')
    .get('/page/:page', async (c) =>
      respond(
        c,
        InvoiceView,
        await invoices.view(
          await session(c.req.raw),
          organization(c.req.param('organizationId')),
          input(z.coerce.number().int().min(1).max(10000), c.req.param('page')),
        ),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(InvoiceCommand, raw)),
      async (c) =>
        respond(
          c,
          InvoiceAnswer,
          await invoices.command(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/:id/file', async (c) => {
      const { number, content } = await invoices.file(
        await session(c.req.raw),
        organization(c.req.param('organizationId')),
        input(InvoiceId, c.req.param('id')),
      )
      return respondPdf(c, number, content)
    })
}
export type InvoiceApi = ApplyGlobalResponse<
  ReturnType<typeof invoiceRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
