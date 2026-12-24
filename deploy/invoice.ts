import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { z } from 'zod'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'

const args = z.object({
  email: z.email(),
  organization: z.uuid().toLowerCase(),
  workspace: z.uuid().toLowerCase(),
  grant: Invoice.shape.grant,
  receipt: z.tuple([z.string().min(1)]),
})

export function checkInvoice(options: unknown, read: (query: Record<string, unknown>) => unknown) {
  const {
    email,
    organization,
    workspace,
    grant,
    receipt: [file],
  } = args.parse(options)
  const info = statSync(file)
  if (!info.isFile() || !info.size || info.size > 2 * 1024 * 1024)
    throw new Error('Supply one USD invoice of up to 2 MiB')
  const bytes = readFileSync(file)
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const invoice = Invoice.parse(JSON.parse(source))
  // JSON.parse alone silently keeps the last amount for a repeated key.
  const keyCount =
    Object.keys(invoice).length + invoice.items.reduce((n, item) => n + Object.keys(item).length, 0)
  if (source.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length !== keyCount)
    throw new Error('Repeated invoice field')
  if (
    organization !== invoice.organization ||
    workspace !== invoice.workspace ||
    grant !== invoice.grant
  )
    throw new Error('Invoice scope mismatch')
  const { fromMs, untilMs, checks } = invoice
  const report = compareInvoice(
    invoice,
    read({
      email,
      organization,
      workspace,
      fromMs,
      untilMs,
      ...(grant && { grant }),
      ...(checks && { checks }),
    }),
  )
  return { evidenceSha256: createHash('sha256').update(bytes).digest('hex'), ...report }
}
