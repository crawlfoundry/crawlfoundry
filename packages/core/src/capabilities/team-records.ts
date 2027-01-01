import { z } from 'zod'
import { InvoiceId } from '@crawlfoundry/contracts/customer-invoice'
import { agentTeam, customerInvoices } from '@crawlfoundry/database'
import { Fault } from '../access.ts'
import { capability, type Call } from './registry.ts'
import { slice } from './paging.ts'

type Part = Parameters<typeof agentTeam.records>[2]
const scope = { reach: 'organization', right: 'read' } as const
const rows = (call: Call<'organization'>, part: Part) =>
  call.db.read(call.actor, (tx) => agentTeam.records(tx, call.connection.organizationId, part))
function records(
  part: Exclude<Part, 'modules'>,
  id: `team.${string}`,
  path: string,
  de: string,
  en: string,
  row: z.ZodObject,
  untrusted: string[],
) {
  return capability({
    ...scope,
    id,
    title: { de, en },
    text: { de: de + ' für die ganze Organisation.', en: en + ' for the whole organization.' },
    input: z.strictObject({}),
    output: z.strictObject({ items: z.array(row) }),
    paged: true,
    untrusted,
    rest: { method: 'GET', path },
    example: {},
    async run(call) {
      const { items, ...page } = slice(call.page, await rows(call, part))
      return { data: { items: z.array(row).parse(items) }, ...page }
    },
  })
}
export const members = records(
  'members',
  'team.member_spending',
  '/spending/members',
  'Monatsausgaben je Person',
  'Monthly spending per member',
  z.strictObject({
    id: z.uuid(),
    name: z.string().nullable(),
    maximumCents: z.int().nullable(),
    usedCents: z.int(),
    zone: z.string(),
  }),
  ['items.name', 'items.zone'],
)
export const installations = records(
  'installations',
  'team.installations',
  '/connected-installations',
  'Verbundene Installationen',
  'Connected installations',
  z.strictObject({
    id: z.uuid(),
    label: z.string(),
    origin: z.string(),
    state: z.enum(['pending', 'paused', 'active']),
    since: z.int(),
    seenAt: z.int().nullable(),
  }),
  ['items.label', 'items.origin'],
)
export const closures = records(
  'closures',
  'team.closures',
  '/pending-closures',
  'Laufende Schließungen',
  'Pending closures',
  z.strictObject({
    id: z.uuid(),
    kind: z.enum(['organization', 'customer', 'site']),
    name: z.string().nullable(),
    at: z.int(),
    dueAt: z.int().nullable(),
    paused: z.boolean(),
    state: z.string(),
  }),
  ['items.name', 'items.state'],
)
export const modules = capability({
  ...scope,
  id: 'team.modules',
  title: { de: 'Aktive Module', en: 'Active modules' },
  text: {
    de: 'Welche Bereiche sind für die Organisation aktiv?',
    en: 'Which modules are active for this organization?',
  },
  input: z.strictObject({}),
  output: z.strictObject({ modules: z.array(z.string()) }),
  untrusted: ['modules'],
  rest: { method: 'GET', path: '/active-modules' },
  example: {},
  async run(call) {
    return { data: { modules: z.array(z.string()).parse(await rows(call, 'modules')) } }
  },
})
const chunk = 3072
export const file = capability({
  ...scope,
  id: 'team.invoice_file',
  title: { de: 'Rechnung als PDF', en: 'Invoice PDF' },
  text: {
    de: 'Lies die Datei in Teilen. Mit nextOffset geht es weiter.',
    en: 'Read the PDF in base64 chunks. Continue at nextOffset until null.',
  },
  input: z.strictObject({
    invoiceId: InvoiceId,
    offset: z.int().nonnegative().multipleOf(chunk).optional(),
  }),
  output: z.strictObject({ content: z.base64(), nextOffset: z.int().nullable(), bytes: z.int() }),
  rest: { method: 'GET', path: '/invoices/{invoiceId}/file' },
  example: { invoiceId: 'f0000000-0000-4000-8000-000000000001' },
  async run({ db, actor, connection }, { invoiceId, offset = 0 }) {
    const file = await db.read(actor, (tx) =>
      customerInvoices.file(tx, connection.organizationId, invoiceId),
    )
    if (!file || offset >= file.content.length) throw new Fault('not_found')
    const bytes = file.content.length
    return {
      data: {
        bytes,
        content: file.content.subarray(offset, offset + chunk).toString('base64'),
        nextOffset: offset + chunk < bytes ? offset + chunk : null,
      },
    }
  },
})
