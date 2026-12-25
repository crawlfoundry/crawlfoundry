import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { printable } from '@crawlfoundry/contracts/customer-invoice'
import { invoiceData, InvoiceJob, invoicePdf } from '@crawlfoundry/worker/customer-invoice-pdf'
import { invoiceAssets, invoiceMail } from '@crawlfoundry/worker/customer-invoices'

// The font reader that pdfkit itself uses.
const worker = createRequire(import.meta.resolve('@crawlfoundry/worker/customer-invoice-pdf'))
const { create } = createRequire(worker.resolve('pdfkit'))('fontkit') as {
  create: (data: Buffer) => { hasGlyphForCodePoint(code: number): boolean }
}
const assets = await invoiceAssets()
const at = Date.parse('2026-12-31T23:30:00Z')
const job: InvoiceJob = {
  id: '00000000-0000-4000-8000-000000000001',
  number: 'RE-2027-000001',
  kind: 'invoice',
  reason: null,
  issuedAt: at,
  paidAt: at,
  method: 'online',
  netCents: 5000,
  taxCents: 950,
  grossCents: 5950,
  currency: 'EUR',
  taxCase: 'domestic',
  rate: 19,
  test: false,
  parentNumber: null,
  parentIssuedAt: null,
  buyer: {
    kind: 'business',
    country: 'DE',
    locale: 'de',
    name: 'A & B <GmbH>',
    street: 'Weg 1',
    postal: '20095',
    city: 'Hamburg',
  },
  seller: {
    name: 'Beispiel',
    street: 'Weg 2',
    postal: '10115',
    city: 'Berlin',
    country: 'DE',
    email: 'a@seller.example',
    taxNumber: '12/345/67890',
  },
}
const tag = (xml: string, name: string) =>
  [...xml.matchAll(new RegExp(`<ram:${name}[^>]*>([^<]*)<`, 'g'))].map((m) => m[1])

await test('the embedded data states the same document as the page', () => {
  const xml = invoiceData(job)!
  assert.match(xml, /A &amp; B &lt;GmbH&gt;/)
  assert.match(xml, /format="102">20270101</, 'the date is the one in Berlin')
  assert.deepEqual(
    [tag(xml, 'TaxBasisTotalAmount'), tag(xml, 'TaxTotalAmount'), tag(xml, 'GrandTotalAmount')],
    [['50.00'], ['9.50'], ['59.50']],
  )
  const credit = invoiceData({
    ...job,
    kind: 'correction',
    reason: 'refund',
    netCents: -5,
    taxCents: -1,
    grossCents: -6,
    parentNumber: 'RE-2027-000001',
    parentIssuedAt: at,
  })!
  assert.deepEqual(
    [tag(credit, 'TypeCode')[0], tag(credit, 'GrandTotalAmount'), tag(credit, 'IssuerAssignedID')],
    ['381', ['0.06'], ['RE-2027-000001']],
  )
  const abroad = invoiceData({ ...job, taxCase: 'eu_business', rate: 0, taxCents: 0, grossCents: 5000 })!
  assert.deepEqual(new Set(tag(abroad, 'CategoryCode')), new Set(['AE']))
  assert.equal(InvoiceJob.safeParse({ ...job, buyer: { ...job.buyer, kind: 'private' } }).success, false)
  assert.equal(invoiceData({ ...job, netCents: 0, taxCents: -950, grossCents: -950 }), null)
})

await test('the same document always gives the same file', async () => {
  const [a, b] = await Promise.all([invoicePdf(job, assets), invoicePdf(job, assets)])
  assert.ok(a.equals(b))
  assert.ok(a.includes('factur-x.xml') && a.includes('pdfaid:part>3<'))
  await assert.rejects(invoicePdf({ ...job, buyer: { ...job.buyer, name: 'Фирма' } }, assets))
  // Everything the form accepts can be printed in both weights.
  for (const data of [assets.regular, assets.bold]) {
    const face = create(data)
    const missing = Array.from({ length: 0x3000 }, (_, code) => code).filter(
      (code) => printable.test(String.fromCharCode(code)) && !face.hasGlyphForCodePoint(code),
    )
    assert.deepEqual(missing, [])
  }
  await assert.rejects(invoicePdf({ ...job, number: '' }, assets))
  // Every reason of a correction has its own line in both languages.
  for (const reason of ['refund', 'refund_failed', 'dispute_lost', 'dispute_won', 'details'] as const)
    for (const locale of ['de', 'en'] as const)
      assert.ok(
        await invoicePdf(
          {
            ...job,
            kind: reason === 'details' ? 'amendment' : 'correction',
            reason,
            parentNumber: 'RE-2027-000001',
            parentIssuedAt: at,
            buyer: { ...job.buyer, locale },
          },
          assets,
        ),
      )
})

await test('the mail names the document in the language of the buyer', () => {
  const german = invoiceMail(job)
  assert.equal(german.subject, 'Rechnung RE-2027-000001')
  assert.match(german.text, /im Anhang/)
  const english = invoiceMail({
    ...job,
    kind: 'correction',
    test: true,
    buyer: { ...job.buyer, locale: 'en' },
  })
  assert.equal(english.subject, 'Invoice correction RE-2027-000001')
  assert.match(english.text, /This is a test document/)
})
