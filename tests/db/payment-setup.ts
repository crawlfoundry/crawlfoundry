// Seller, buyer, accounts and orders for the tests of payments, refunds and sales.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { dashboard } from '@crawlfoundry/core'
import type { Database, Principal } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'

// Without a seller and invoice details no sale of our own can be ordered.
const seller = {
  active: true,
  name: 'Test Verkauf',
  street: 'Testweg 1',
  postal: '10115',
  city: 'Berlin',
  country: 'DE',
  email: 'rechnung@seller.example',
  taxNumber: '12/345/67890',
  taxation: 'regular',
  rate: 19,
  prefix: 'RE',
}
export const company = {
  kind: 'business',
  country: 'DE',
  name: 'Studio Nord GmbH',
  street: 'Allee 1',
  postal: '20095',
  city: 'Hamburg',
  email: 'buch@nord.example',
  locale: 'de',
}
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export type Value = string | number | null
const quote = (v: Value) =>
  v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replaceAll("'", "''")}'`
type Money = { net: number; tax: number }

export async function preparePayments(t: TestSystem) {
  const { org, foreignOrg, owner, other, reader } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  let app = t.app
  const first = await t.worker()
  let worker = first
  const run = async (db: Database, who: Principal | null, name: string, ...args: Value[]) => {
    const text = `SELECT billing.${name}(${args.map(quote).join(',')}) AS value`
    const query = async (tx: { execute(q: string): Promise<{ rows: unknown[] }> }) => {
      const [row] = (await tx.execute(text)).rows as { value: unknown }[]
      return row?.value
    }
    if (who) return db.write(who, (tx) => query(tx as never))
    return db === worker ? db.process((tx) => query(tx as never)) : db.entry((tx) => query(tx as never))
  }
  const signed = async (who: typeof owner, team = org) => {
    const info = (await dashboard(app, who)).directory?.organizations.find(
      (o) => o.organizationId === team,
    )
    assert.ok(info)
    return { ...who, expectedAccess: info.accessRevision }
  }
  const save = (
    id: string,
    version: number,
    provider: string,
    mode: string,
    reference: string,
    seller: string,
  ) =>
    run(
      t.app,
      other,
      'save_payment_account',
      id,
      version,
      provider,
      mode,
      reference,
      seller,
      'sealed-key',
      '1234',
      'sealed-hook',
      provider === 'polar' ? 'product' : null,
    )
  const enable = async (id: string) => {
    assert.equal(await run(t.app, other, 'record_payment_test', id, 1, 'ok'), true)
    assert.equal(await run(t.app, other, 'change_payment_account', id, 1, 'enable'), 'ok')
  }
  const state = async (team = org) => {
    const { rows } = await t.admin.query<{ s: Record<string, number | boolean> }>(
      'SELECT billing.reconciliation($1,(extract(epoch FROM clock_timestamp())*1000)::bigint) AS s',
      [team],
    )
    assert.equal(rows[0]!.s.matched, true)
    return rows[0]!.s
  }
  // What the adapter derives from the provider's current state.
  const purchase = (
    account: { id: string; provider: string; reference: string; mode?: string },
    checkoutId: string,
    m: Money,
    paymentId = 'pay_' + randomUUID(),
    at = Date.now(),
  ) => {
    const base = {
      provider: account.provider,
      mode: account.mode ?? 'test',
      account: account.reference,
      checkoutId,
      paymentId,
      occurredAt: at,
      pack: {
        netCents: m.net,
        taxCents: m.tax,
        grossCents: m.net + m.tax,
        currency: 'EUR',
        priceVersion: 1,
        taxVersion: account.provider === 'stripe' ? 'de-19' : 'polar',
      },
    }
    const send = async (eventId: string, extra: object) => {
      const receipt = { ...base, eventId, refundedGrossCents: 0, ...extra }
      return run(worker, null, 'receive_payment', account.id, JSON.stringify(receipt), sha(receipt))
    }
    return {
      paymentId,
      pay: () => send('pay:' + paymentId, { action: 'pay', feeCents: null }),
      // What one refund returned. The same reference is the same refund.
      refund: (
        gross: number,
        net: number | null = null,
        refundId?: string,
        refundRef = `${paymentId}:${gross}`,
      ) =>
        send('refund:' + refundRef, {
          action: 'refund',
          refundRef,
          refundedGrossCents: gross,
          ...(net === null ? {} : { refundedNetCents: net }),
          ...(refundId && { refundId }),
        }),
      // The provider reports this refund as failed.
      failed: (refundRef: string, refundId?: string) =>
        send('refund-failed:' + refundRef, {
          action: 'cancelRefund',
          refundRef,
          ...(refundId && { refundId }),
        }),
      dispute: (action: 'dispute' | 'win' | 'lose', id: string, contested = m.net + m.tax) =>
        send(`dispute:${id}:${action}`, { action, disputeId: id, disputedGrossCents: contested }),
    }
  }
  const tax = (net: number) => Math.round(net * 0.19)
  const order = async (account: string, net: number, ours = false, by = owner, team = org) => {
    const who = await signed(by, team)
    const made = (await run(
      app,
      who,
      'begin_checkout',
      team,
      randomUUID(),
      net,
      account,
      ours ? net + tax(net) : null,
      'true',
    )) as { id: string; error?: string }
    assert.equal(made.error, undefined)
    assert.equal(await run(app, who, 'bind_session', team, made.id, 'cs_' + made.id), true)
    return made.id
  }
  await run(t.app, other, 'approve_sales', 'Steuerberater, 20.12.')
  assert.equal(await run(t.app, other, 'save_seller', 0, JSON.stringify(seller)), 'ok')
  assert.equal(
    await run(t.app, await signed(owner), 'save_invoice_profile', org, 0, JSON.stringify(company)),
    'ok',
  )
  const use = (nextApp: Database, nextWorker: Database) => {
    app = nextApp
    worker = nextWorker
  }
  return {
    [Symbol.asyncDispose]: () => first.close(),
    use,
    org,
    foreignOrg,
    owner,
    other,
    reader,
    worker,
    run,
    signed,
    save,
    enable,
    state,
    purchase,
    order,
  }
}
