import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  InvoiceCommand,
  InvoiceId,
  type InvoiceAnswer,
  type InvoiceView,
} from '@crawlfoundry/contracts/customer-invoice'
import { customerInvoices as invoices, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './fault.ts'

export type InvoiceService = ReturnType<typeof invoiceService>

// The invoices of an organization and the details they are written with. The
// database checks person and organization again on every call.
export function invoiceService(db: Database) {
  function buyer(actor: Principal) {
    if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
    return actor
  }
  return {
    view: async (actor: Principal, team: OrganizationId, page: number): Promise<InvoiceView> =>
      db.read(buyer(actor), async (tx) => {
        const shown = await invoices.page(tx, team, page)
        // Whether the details suffice does not depend on the amount.
        const quote = await invoices.quote(tx, team, 1000)
        return { ...shown, block: 'blocked' in quote ? quote : null }
      }),
    command: async (
      actor: Principal,
      team: OrganizationId,
      raw: InvoiceCommand,
    ): Promise<InvoiceAnswer> => {
      const input = InvoiceCommand.parse(raw)
      return db.write(buyer(actor), async (tx) => ({
        result:
          input.action === 'save'
            ? await invoices.save(tx, team, input.version, input.details)
            : input.action === 'amend'
              ? await invoices.amend(tx, team, input.id, input.requestId)
              : await invoices.resend(tx, team, input.id),
      }))
    },
    file: async (actor: Principal, team: OrganizationId, raw: string) => {
      const found = await db.read(buyer(actor), (tx) => invoices.file(tx, team, InvoiceId.parse(raw)))
      if (!found) throw new Fault('not_found')
      return found
    },
  }
}
