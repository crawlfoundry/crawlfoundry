import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { InvoiceId, SellerDetails } from '@crawlfoundry/contracts/customer-invoice'
import { invoiceService } from '@crawlfoundry/core/customer-invoices'
import { deliverMail, mailKey, saveMailSettings } from '@crawlfoundry/core/mail'
import { customerInvoices } from '@crawlfoundry/database'
import { invoiceWorker, runInvoice } from '@crawlfoundry/worker/customer-invoices'
import { setup } from '../setup.ts'
import { fakeSmtp } from '../smtp.ts'
import { company, preparePayments } from './payment-setup.ts'

const local = { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 }
const seller = SellerDetails.parse({
  active: true,
  name: 'Test Verkauf',
  street: 'Testweg 1',
  postal: '10115',
  city: 'Berlin',
  country: 'DE',
  email: 'rechnung@seller.example',
  register: null,
  taxNumber: '12/345/67890',
  vatId: null,
  taxation: 'regular',
  rate: 19,
  prefix: 'RE',
})
const details = { ...company, kind: 'business', vatId: null, reference: null, locale: 'de' } as const

await test('a paid top-up becomes a stored document and a mail with it', async (s) => {
  await using t = await setup()
  await using smtp = await fakeSmtp()
  await using x = await preparePayments(t)
  const { org, foreignOrg, owner, other, reader, worker } = x
  const service = invoiceService(t.app)
  const account = { id: randomUUID(), provider: 'stripe', reference: 'acct_1' }
  await x.save(account.id, 0, 'stripe', 'test', 'acct_1', 'operator')
  await x.enable(account.id)
  const buy = async () => {
    const id = await x.order(account.id, 5000, true)
    await x.purchase(account, id, { net: 5000, tax: 950 }).pay()
  }
  const outbox = async () =>
    (
      await t.admin.query<{ id: string; recipient: string }>(
        'SELECT id,recipient FROM app.mail_outbox WHERE invoice_id IS NOT NULL ORDER BY created_at,id',
      )
    ).rows
  const open = async () =>
    (await t.admin.query('SELECT FROM billing.invoice_job WHERE mailed_at IS NULL')).rows.length
  const who = await x.signed(owner)

  await s.test('without a mail server the document is still written once', async () => {
    assert.equal(await runInvoice(worker), false)
    await buy()
    assert.equal((await service.view(who, org, 1)).total, 1)
    assert.equal(await runInvoice(worker), true)
    assert.equal(await runInvoice(worker), false)
    assert.deepEqual([await open(), (await outbox()).length], [0, 0])
  })
  const [document] = (await service.view(who, org, 1)).items
  assert.ok(document && document.kind === 'invoice' && document.ready && document.test)
  const id = InvoiceId.parse(document.id)
  const { content, number } = await service.file(who, org, id)
  assert.equal(number, document.number)
  assert.ok(content.subarray(0, 5).equals(Buffer.from('%PDF-')) && content.includes('factur-x.xml'))

  await s.test('only people with billing rights read, change and send documents', async () => {
    const stranger = await x.signed(other, foreignOrg)
    await assert.rejects(service.file(stranger, foreignOrg, id), { code: 'not_found' })
    await assert.rejects(service.file(stranger, org, id))
    assert.deepEqual(await service.command(stranger, foreignOrg, { action: 'resend', id }), {
      result: 'unavailable',
    })
    const plain = await x.signed(reader)
    await assert.rejects(service.view(plain, org, 1))
    await assert.rejects(service.command(plain, org, { action: 'save', version: 1, details }))
    await assert.rejects(service.view(owner, org, 1), { code: 'forbidden' })
  })

  await s.test('sent again, the mail carries the same file', async () => {
    const key = mailKey(randomBytes(32))
    const saved = await saveMailSettings(
      t.app,
      other,
      key,
      {
        version: 0,
        host: 'smtp.studio.example',
        port: smtp.port,
        security: 'starttls',
        username: 'relay',
        password: 'Relay-Secret:7f3e',
        sender: 'reports@studio.example',
      },
      local,
    )
    assert.ok(saved.ok)
    assert.deepEqual(await service.command(who, org, { action: 'resend', id }), {
      result: 'unavailable',
    })
    await t.admin.query('UPDATE billing.invoice_job SET mailed_at=mailed_at-61000')
    assert.deepEqual(await service.command(who, org, { action: 'resend', id }), { result: 'ok' })
    assert.equal(await runInvoice(worker), true)
    const mails = await outbox()
    assert.deepEqual(
      mails.map((mail) => mail.recipient),
      [company.email],
    )
    assert.equal(await deliverMail(worker, mails[0]!.id, key, local), 'sent')
    const [sent] = smtp.messages
    assert.ok(sent)
    assert.ok(sent.includes(`filename="${number}.pdf"`))
    const attached = sent.split(/Content-Disposition: attachment[^\r]*\r\n(?:[^\r]+\r\n)*\r\n/)[1]
    assert.ok(Buffer.from(attached!.split('\r\n--')[0]!, 'base64').equals(content))
  })

  await s.test('the loop writes what is due and ends on request', async () => {
    const stop = invoiceWorker(worker, 20)
    try {
      await buy()
      for (let i = 0; i < 200 && ((await open()) || (await outbox()).length < 2); i++) await delay(50)
      assert.deepEqual([await open(), (await outbox()).length], [0, 2])
    } finally {
      await stop()
    }
    await buy()
    await delay(100)
    assert.equal(await open(), 1)
  })

  await s.test('without seller details nothing of ours is sold or switched on', async () => {
    const save = (version: number, active: boolean) =>
      t.app.write(other, (tx) => customerInvoices.saveSeller(tx, version, { ...seller, active }))
    const enabled = async () =>
      (
        await t.admin.query<{ enabled: boolean; version: number }>(
          'SELECT enabled,version FROM billing.payment_account WHERE id=$1',
          [account.id],
        )
      ).rows[0]!
    assert.equal((await enabled()).enabled, true)
    assert.equal(await save(1, false), 'ok')
    const { version, ...now } = await enabled()
    assert.deepEqual(now, { enabled: false })
    const enable = (at: number) =>
      x.run(t.app, other, 'change_payment_account', account.id, at, 'enable')
    assert.equal(await enable(version), 'seller_missing')
    assert.deepEqual((await service.view(who, org, 1)).block, { blocked: 'seller' })
    assert.equal(await save(2, true), 'ok')
    assert.equal((await enabled()).enabled, false, 'nothing is switched on by itself')
    assert.equal(await enable(version), 'ok')
    assert.equal((await service.view(who, org, 1)).block, null)
    // The document keeps the seller it was written with.
    assert.ok((await service.file(who, org, id)).content.equals(content))
  })
})
