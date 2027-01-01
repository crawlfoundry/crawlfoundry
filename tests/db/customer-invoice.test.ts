import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { dashboard } from '@crawlfoundry/core'
import { samplePayments } from '../../packages/core/src/checkout.ts'
import type { Database, Principal } from '@crawlfoundry/database'
import { InvoiceDetails, InvoiceId, SellerDetails } from '@crawlfoundry/contracts/customer-invoice'
import * as invoices from '../../packages/database/src/customer-invoice.ts'
import { agentServer, type Program } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'

const day = 86_400_000
type Value = string | number | boolean | null | object
type Row = Record<string, never> & {
  id: string
  number: string
  kind: string
  reason: string
  net: number
  tax: number
  gross: number
  tax_case: string
  buyer: Record<string, string>
  parent_id: string
  issued_at: string
}
const seller = {
  active: true,
  name: 'Test Verkauf',
  street: 'Testweg 1',
  postal: '10115',
  city: 'Berlin',
  country: 'DE',
  email: 'rechnung@seller.example',
  taxNumber: '12/345/67890',
  vatId: 'DE000000000',
  taxation: 'regular',
  rate: 19,
  prefix: 'RE',
}
const company = {
  kind: 'business',
  country: 'DE',
  name: 'Studio Nord GmbH',
  street: 'Allee 1',
  postal: '20095',
  city: 'Hamburg',
  email: 'buch@nord.example',
  locale: 'de',
}

async function prepare(t: TestSystem) {
  const { org, foreignOrg, owner, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  const worker = await t.worker()
  const call = async (
    db: Database,
    who: Principal | null,
    name: string,
    ...args: Value[]
  ): Promise<never> => {
    const text = args
      .map((a) =>
        a === null
          ? 'NULL'
          : typeof a === 'object'
            ? `'${JSON.stringify(a).replaceAll("'", "''")}'::jsonb`
            : typeof a === 'string'
              ? `'${a.replaceAll("'", "''")}'`
              : String(a),
      )
      .join(',')
    const query = async (tx: unknown) => {
      const run = tx as { execute(q: string): Promise<{ rows: { value: never }[] }> }
      return (await run.execute(`SELECT billing.${name}(${text}) AS value`)).rows[0]!.value
    }
    if (who) return db.write(who, query)
    return db === worker ? db.process(query) : db.entry(query)
  }
  const signed = async (who: Principal, team: string) => {
    const info = (await dashboard(t.app, who)).directory?.organizations.find(
      (o) => o.organizationId === team,
    )
    assert.ok(info)
    return { ...who, expectedAccess: info.accessRevision } as Principal
  }
  const shop = samplePayments(t.app, Buffer.alloc(32, 7))
  const packs = (await t.app.read(await signed(owner, org), (tx) => shop.book(tx, org, 1))).packs
  const act = async (
    who: Principal,
    team: typeof org,
    id: string,
    action: string,
    extra: object = {},
  ) => {
    const { rows } = await t.admin.query<{ version: number }>(
      'SELECT version FROM billing.checkout WHERE id=$1',
      [id],
    )
    await shop.act(await signed(who, team), team, {
      action,
      id,
      version: rows[0]!.version,
      confirmed: true,
      ...extra,
    } as never)
  }
  const order = async (net = 5000, who: Principal = owner, team = org) => {
    const pack = packs.find((p) => p.netCents === net)!
    const { id } = await shop.act(await signed(who, team), team, {
      action: 'create',
      requestId: randomUUID(),
      pack,
      confirmed: true,
    })
    await t.admin.query('SELECT billing.invoice_prepare($1,$2)', [id, Date.now()])
    return id
  }
  const buy = async (net = 5000, who: Principal = owner, team = org) => {
    const id = await order(net, who, team)
    await act(who, team, id, 'pay')
    return id
  }
  const papers = async (checkout: string) =>
    (
      await t.admin.query<Row>('SELECT * FROM billing.invoice WHERE checkout_id=$1 ORDER BY number', [
        checkout,
      ])
    ).rows
  const profile = async (value: object, who: Principal = owner, team = org) => {
    const { rows } = await t.admin.query<{ version: number }>(
      'SELECT version FROM billing.invoice_profile WHERE organization_id=$1',
      [team],
    )
    const details = InvoiceDetails.parse({
      vatId: null,
      email: null,
      reference: null,
      ...value,
    })
    return t.app.write(await signed(who, team), (tx) =>
      invoices.save(tx, team, rows[0]?.version ?? 0, details),
    )
  }
  const quote = async (net = 5000) =>
    (await t.app.read(await signed(owner, org), (tx) => invoices.quote(tx, org, net))) as Record<
      string,
      unknown
    >
  const sell = async (value: object = {}) => {
    const { rows } = await t.admin.query<{ v: number }>(
      'SELECT coalesce(max(version),0)::int AS v FROM billing.seller_profile',
    )
    return t.app.write(other, (tx) =>
      invoices.saveSeller(tx, rows[0]!.v, SellerDetails.parse({ register: null, ...seller, ...value })),
    )
  }
  return {
    [Symbol.asyncDispose]: () => worker.close(),
    org,
    foreignOrg,
    owner,
    other,
    worker,
    call,
    signed,
    act,
    order,
    buy,
    papers,
    profile,
    quote,
    sell,
  }
}

await test('customer invoices', async (s) => {
  await using t = await setup()
  await using x = await prepare(t)
  const { org, foreignOrg, owner, other } = x
  const denied = (p: Promise<unknown>) => assert.rejects(p)

  await s.test('nothing is sold without a seller and a company with its address', async () => {
    assert.deepEqual(await x.quote(), { blocked: 'seller' })
    await denied(x.call(t.app, owner, 'save_seller', 0, seller))
    assert.equal(await x.sell(), 'ok')
    assert.equal(await x.call(t.app, other, 'save_seller', 0, seller), 'conflict')
    assert.deepEqual(await x.quote(), {
      blocked: 'profile',
      missing: ['country', 'name', 'street', 'postal', 'city'],
    })
    const form = { ...company, vatId: null, reference: null }
    assert.ok(InvoiceDetails.safeParse(form).success)
    for (const wrong of [{ name: 'Фирма' }, { name: null }, { city: ' ' }, { kind: 'private' }])
      assert.equal(InvoiceDetails.safeParse({ ...form, ...wrong }).success, false)
    assert.equal(await x.profile(company), 'ok')
    const who = await x.signed(owner, org)
    for (const wrong of [{ name: 'Фирма' }, { name: null }, { kind: 'private' }])
      await denied(x.call(t.app, who, 'save_invoice_profile', org, 1, { ...company, ...wrong }))
    assert.equal((await x.quote(20000)).case, 'domestic')
    const kind = (value: string) =>
      t.admin.query('UPDATE billing.invoice_profile SET kind=$1 WHERE organization_id=$2', [value, org])
    await kind('private')
    assert.deepEqual(await x.quote(), { blocked: 'business' })
    await kind('business')
  })

  await s.test('the server decides the tax', async () => {
    await x.profile(company)
    assert.deepEqual(await x.quote(), {
      case: 'domestic',
      rate: 19,
      netCents: 5000,
      taxCents: 950,
      grossCents: 5950,
      taxVersion: 'de-19',
    })
    await x.profile({ ...company, country: 'US' })
    assert.deepEqual(await x.quote(), { blocked: 'outside' })
    const vienna = { ...company, country: 'AT', vatId: 'ATU00000000' }
    await x.profile(vienna)
    assert.deepEqual(await x.quote(), { blocked: 'vat' }, 'an unconfirmed number proves no company')
    const version = async () =>
      (
        await t.admin.query<{ version: number }>(
          'SELECT version FROM billing.invoice_profile WHERE organization_id=$1',
          [org],
        )
      ).rows[0]!.version
    const who = await x.signed(owner, org)
    assert.equal(
      await x.call(t.app, who, 'record_vat_check', org, await version(), 'ATU11111111', true, {}),
      'conflict',
    )
    assert.equal(
      await x.call(t.app, who, 'record_vat_check', org, await version(), 'ATU00000000', true, {
        id: 'test',
      }),
      'ok',
    )
    const free = await x.quote()
    assert.deepEqual([free.case, free.taxCents, free.taxVersion], ['eu_business', 0, 'reverse-charge'])
    await t.admin.query('UPDATE billing.invoice_profile SET vat_checked_at=$1', [Date.now() - 31 * day])
    assert.deepEqual(await x.quote(), { blocked: 'vat' }, 'an old confirmation no longer counts')
    await t.admin.query('UPDATE billing.invoice_profile SET vat_checked_at=$1', [Date.now()])
    await x.profile({ ...vienna, name: 'Andere GmbH' })
    assert.deepEqual(await x.quote(), { blocked: 'vat' }, 'a new name needs a new check')
    await x.sell({ vatId: null })
    assert.deepEqual(await x.quote(), { blocked: 'abroad' })
    await x.sell({ taxation: 'small', rate: 0 })
    assert.deepEqual(await x.quote(), { blocked: 'abroad' })
    await x.profile(company)
    const small = await x.quote()
    assert.deepEqual([small.case, small.taxCents, small.grossCents], ['small_business', 0, 5000])
    await denied(x.sell({ taxation: 'small', rate: 19 }))
    await x.sell()
  })

  await s.test('one payment gives one document, a repeated event none', async () => {
    const id = await x.buy()
    const [paper, ...rest] = await x.papers(id)
    assert.equal(rest.length, 0)
    assert.match(paper!.number, /^TEST-\d{4}-\d{6}$/)
    assert.deepEqual(
      [paper!.net, paper!.tax, paper!.gross, paper!.buyer.name],
      [5000, 950, 5950, 'Studio Nord GmbH'],
    )
    await t.admin.query('SELECT billing.invoice_sync($1,$2,$3)', [id, randomUUID(), Date.now()])
    assert.equal((await x.papers(id)).length, 1)
    const { rows } = await t.admin.query('SELECT FROM billing.invoice_request WHERE checkout_id=$1', [
      id,
    ])
    assert.equal(rows.length, 0)
    await x.profile({ ...company, name: 'Neuer Name GmbH' })
    assert.equal((await x.papers(id))[0]!.buyer.name, 'Studio Nord GmbH')
    await x.profile(company)
  })

  await s.test('partial refunds and disputes add up to the cent', async () => {
    const id = await x.buy(1000)
    for (const netCents of [1, 332, 334]) {
      await x.act(owner, org, id, 'requestRefund', { netCents })
      await x.act(owner, org, id, 'refund')
    }
    let papers = await x.papers(id)
    const sum = (key: 'net' | 'tax' | 'gross') => papers.reduce((n, p) => n + p[key], 0)
    assert.equal(papers.length, 4)
    const {
      rows: [state],
    } = await t.admin.query<{ gross: number; refunded_gross: number }>(
      'SELECT gross,refunded_gross FROM billing.checkout WHERE id=$1',
      [id],
    )
    assert.deepEqual([sum('net'), sum('gross')], [333, state!.gross - state!.refunded_gross])
    await x.act(owner, org, id, 'dispute')
    assert.equal((await x.papers(id)).length, 4, 'an open dispute changes nothing')
    await x.act(owner, org, id, 'lose')
    papers = await x.papers(id)
    assert.deepEqual(
      [papers.at(-1)!.reason, sum('net'), sum('tax'), sum('gross')],
      ['dispute_lost', 0, 0, 0],
    )
    await x.act(owner, org, id, 'win')
    papers = await x.papers(id)
    assert.deepEqual([papers.at(-1)!.reason, sum('net')], ['dispute_won', 333])
    assert.ok(papers.slice(1).every((p) => p.parent_id === papers[0]!.id))
  })

  await s.test(
    'fifty payments at once leave no gap and no double number, nor do rollbacks',
    async () => {
      await x.profile({ ...company, name: 'Atelier West' }, other, foreignOrg)
      const orders: [string, Principal, typeof org][] = []
      for (let n = 0; n < 50; n++) {
        const [who, team] = n % 2 ? [owner, org] : [other, foreignOrg]
        orders.push([await x.order(1000, who, team), who, team])
      }
      await Promise.all(orders.map(([id, who, team]) => x.act(who, team, id, 'pay')))
      const clients = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const c = new Client({ connectionString: t.urls.migrate })
          await c.connect()
          return c
        }),
      )
      try {
        await Promise.all(
          clients.map(async (c, n) => {
            for (let i = 0; i < 10; i++) {
              await c.query('BEGIN')
              await c.query("SELECT billing.invoice_number('GAP',$1)", [Date.now()])
              await c.query((n + i) % 3 ? 'COMMIT' : 'ROLLBACK')
            }
          }),
        )
        const { rows } = await t.admin.query<{ prefix: string; last: number }>(
          'SELECT prefix,last FROM billing.invoice_series',
        )
        const kept = Array.from({ length: 60 }, (_, k) => ((k % 6) + Math.floor(k / 6)) % 3).filter(
          Boolean,
        ).length
        assert.equal(rows.find((r) => r.prefix === 'GAP')!.last, kept)
      } finally {
        await Promise.all(clients.map((c) => c.end()))
      }
      const { rows } = await t.admin.query<{ number: string }>(
        "SELECT number FROM billing.invoice WHERE mode='test' ORDER BY number",
      )
      assert.deepEqual(
        rows.map((r) => Number(r.number.split('-').at(-1))),
        rows.map((_, n) => n + 1),
      )
    },
  )

  await s.test('a document never changes and only its organization reads it', async () => {
    const id = await x.buy(1000)
    const [paper] = await x.papers(id)
    await denied(t.admin.query('UPDATE billing.invoice SET net=1 WHERE id=$1', [paper!.id]))
    await denied(t.admin.query('DELETE FROM billing.invoice WHERE id=$1', [paper!.id]))
    const who = await x.signed(owner, org)
    const page = await t.app.read(who, (tx) => invoices.page(tx, org, 1))
    assert.deepEqual(
      [page.selling, page.profile?.name, page.years.length],
      [true, 'Studio Nord GmbH', 1],
    )
    assert.equal(page.items[0]!.id, paper!.id)
    assert.ok('ready' in page.items[0]! && !page.items[0].ready)
    const key = InvoiceId.parse(paper!.id)
    assert.equal(await t.app.read(who, (tx) => invoices.file(tx, org, key)), null)
    await t.admin.query(
      "INSERT INTO billing.invoice_file VALUES($1,encode(sha256('pdf'::bytea),'hex'),'pdf'::bytea,1)",
      [key],
    )
    assert.equal((await t.app.read(who, (tx) => invoices.file(tx, org, key)))?.content.toString(), 'pdf')
    await using server = await agentServer(t)
    for (const channel of ['api', 'mcp'] as const) {
      const read = (program: Program, invoiceId: string) => {
        const team = program.connection.organizationId
        return channel === 'api'
          ? server.rest(program, 'GET', `/api/v1/organizations/${team}/invoices/${invoiceId}/file`)
          : server.call(program, 'team_organization_read', { view: 'invoice_file', invoiceId })
      }
      const rights = { team: ['read' as const] }
      const whole = await server.connect(channel, { whole: true, rights })
      const limited = await server.connect(channel, { rights })
      const foreign = await server.connect(channel, {
        whole: true,
        rights,
        person: other,
        organization: foreignOrg,
      })
      const file = await read(whole, key)
      assert.equal(file.status, 200)
      assert.deepEqual(file.body.data, { bytes: 3, content: 'cGRm', nextOffset: null })
      for (const reply of [
        await read(limited, key),
        await read(foreign, key),
        await read(whole, randomUUID()),
      ]) {
        assert.equal(reply.status, 404)
        assert.equal(reply.body.error, 'not_found')
      }
    }
    assert.equal(
      (await t.app.read(who, (tx) => invoices.year(tx, org, new Date().getFullYear()))).length,
      page.total,
    )
    assert.equal(
      await t.app.write(who, (tx) => invoices.resend(tx, org, key)),
      'unavailable',
      'it is still on its way',
    )
    await denied(x.call(t.app, who, 'invoice_page', foreignOrg, 1))
    await denied(x.signed(t.fixture.reader, org).then((r) => x.call(t.app, r, 'invoice_page', org, 1)))
    await denied(
      x
        .signed(t.fixture.reader, org)
        .then((r) => x.call(t.app, r, 'save_invoice_profile', org, 1, company)),
    )
    for (const db of [t.app, x.worker])
      await denied(db.entry((tx) => tx.execute('SELECT * FROM billing.invoice')))
    const stranger = await x.signed(other, foreignOrg)
    assert.equal(
      await x.call(t.app, stranger, 'amend_invoice', foreignOrg, paper!.id, randomUUID()),
      'not_found',
    )
  })

  await s.test('a purchase sold by the provider is listed without a document of ours', async () => {
    const id = await x.order(1000)
    await t.admin.query('DELETE FROM billing.invoice_request WHERE checkout_id=$1', [id])
    await t.admin.query("UPDATE billing.checkout SET seller='polar' WHERE id=$1", [id])
    await x.act(owner, org, id, 'pay')
    assert.equal((await x.papers(id)).length, 0)
    const page = await t.app.read(await x.signed(owner, org), (tx) => invoices.page(tx, org, 1))
    const [sale] = page.items
    assert.deepEqual([sale?.id, sale?.kind, sale?.grossCents], [id, 'merchant', 1190])
    const { rows } = await t.admin.query('SELECT FROM billing.invoice WHERE organization_id=$1', [org])
    assert.equal(page.total, rows.length + 1)
  })

  await s.test('a wrong address gives an amendment, a different tax does not', async () => {
    const id = await x.buy(1000)
    const [paper] = await x.papers(id)
    const who = await x.signed(owner, org),
      request = randomUUID()
    const amend = (key = request) => x.call(t.app, who, 'amend_invoice', org, paper!.id, key)
    assert.equal(await amend(), 'unavailable', 'nothing changed')
    await x.profile({ ...company, street: 'Neue Allee 2' })
    assert.equal(await amend(), 'ok')
    assert.equal(await amend(), 'ok')
    await x.act(owner, org, id, 'requestRefund', { netCents: 1000 })
    await x.act(owner, org, id, 'refund')
    const papers = await x.papers(id)
    assert.deepEqual(
      papers.map((p) => [p.kind, p.net]),
      [
        ['invoice', 1000],
        ['amendment', 1000],
        ['correction', -1000],
      ],
    )
    assert.equal(papers[2]!.buyer.street, 'Neue Allee 2')
    await x.profile({ ...company, country: 'AT' })
    assert.equal(await amend(randomUUID()), 'unavailable')
    await x.profile(company)
  })

  await s.test('the worker stores one file and mails once', async () => {
    const body = Buffer.from('%PDF-test'),
      hash = createHash('sha256').update(body).digest('hex')
    await denied(x.call(t.app, null, 'claim_invoice'))
    const {
      rows: [early],
    } = await t.admin.query<{ invoice_id: string }>('SELECT invoice_id FROM billing.invoice_file')
    const read = early!.invoice_id,
      seen = new Set<string>()
    for (;;) {
      const job = (await x.call(x.worker, null, 'claim_invoice')) as {
        id: string
        recipient: string
        seller: { name: string }
        buyer: object
      } | null
      if (!job) break
      assert.ok(!seen.has(job.id))
      seen.add(job.id)
      assert.equal(job.seller.name, 'Test Verkauf')
      assert.ok(!('vatProof' in job.buyer))
      const store = () => x.worker.process((tx) => invoices.store(tx, job.id, body))
      if (seen.size === 1) await x.call(x.worker, null, 'finish_invoice', job.id)
      assert.equal(await store(), job.id !== read)
      assert.equal(await store(), false)
      await x.call(x.worker, null, 'finish_invoice', job.id)
    }
    const { rows } = await t.admin.query<{ open: number; files: number; same: boolean; all: number }>(
      `SELECT
      (SELECT count(*)::int FROM billing.invoice_job WHERE mailed_at IS NULL) AS open,(SELECT count(*)::int FROM billing.invoice_file) AS files,
      (SELECT bool_and(sha256=$1 OR content='pdf'::bytea) FROM billing.invoice_file) AS same,(SELECT count(*)::int FROM billing.invoice) AS all`,
      [hash],
    )
    assert.deepEqual(rows[0], { open: 0, files: seen.size, same: true, all: seen.size })
    await denied(t.admin.query("UPDATE billing.invoice_file SET content='x'"))
  })

  await s.test('a restored backup never repeats a number', async () => {
    const stamp = Date.now()
    const next = async () =>
      (await t.admin.query<{ n: string }>("SELECT billing.invoice_number('OLD',$1) AS n", [stamp]))
        .rows[0]!.n
    const y = new Date().getFullYear()
    assert.deepEqual([await next(), await next()], [`OLD-${y}-000001`, `OLD-${y}-000002`])
    await t.admin.query('BEGIN')
    await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER USER')
    await t.admin.query('UPDATE app.installation SET epoch=$1', [randomUUID()])
    assert.deepEqual([await next(), await next()], [`OLD-${y}-2-000001`, `OLD-${y}-2-000002`])
    await t.admin.query('ROLLBACK')
    // Berlin decides the year, not UTC.
    const night = async (iso: string) =>
      (
        await t.admin.query<{ n: string }>("SELECT billing.invoice_number('NYE',$1) AS n", [
          Date.parse(iso),
        ])
      ).rows[0]!.n
    assert.deepEqual(
      [await night('2026-12-31T22:59:59Z'), await night('2026-12-31T23:00:00Z')],
      ['NYE-2026-000001', 'NYE-2027-000001'],
    )
  })

  await s.test(
    'closing keeps the documents, removes the details and waits for open matters',
    async () => {
      const open = async (team: string) =>
        (await t.admin.query<{ o: string[] }>('SELECT billing.invoice_open($1) AS o', [team])).rows[0]!.o
      await x.buy(1000)
      const waiting = await x.order(1000)
      assert.deepEqual(await open(org), ['payment', 'file'])
      await denied(t.admin.query('SELECT billing.invoice_close($1,$2)', [org, Date.now()]))
      await t.admin.query('SELECT billing.invoice_release($1)', [waiting])
      await t.admin
        .query(`INSERT INTO billing.invoice_file SELECT i.id,encode(sha256('x'::bytea),'hex'),'x'::bytea,1 FROM billing.invoice i
      WHERE NOT EXISTS(SELECT FROM billing.invoice_file f WHERE f.invoice_id=i.id)`)
      assert.deepEqual(await open(org), [])
      const count = async () =>
        (await t.admin.query('SELECT FROM billing.invoice WHERE organization_id=$1', [org])).rows.length
      const before = await count()
      await t.admin.query('SELECT billing.invoice_close($1,$2)', [org, Date.now()])
      assert.equal(await count(), before)
      for (const name of ['invoice_profile', 'invoice_job', 'invoice_request'])
        assert.equal(
          (await t.admin.query(`SELECT FROM billing.${name} WHERE organization_id=$1`, [org])).rows
            .length,
          0,
          name,
        )
      // A chargeback after closing still gets its document, sent to the operator only.
      const {
        rows: [paid],
      } = await t.admin.query<{ id: string }>(
        "SELECT c.id FROM billing.checkout c WHERE c.organization_id=$1 AND c.paid_at IS NOT NULL AND c.dispute='none' AND c.refunded_gross=0 LIMIT 1",
        [org],
      )
      await t.admin.query('BEGIN')
      await t.admin.query('UPDATE app.membership SET active=false WHERE organization_id=$1', [org])
      await t.admin.query("UPDATE billing.checkout SET dispute='lost' WHERE id=$1", [paid!.id])
      await t.admin.query('SELECT billing.invoice_sync($1,$2,$3)', [paid!.id, randomUUID(), Date.now()])
      const { rows } = await t.admin.query(
        'SELECT recipient FROM billing.invoice_job WHERE organization_id=$1',
        [org],
      )
      assert.deepEqual(rows, [{ recipient: seller.email }])
      await t.admin.query('ROLLBACK')
    },
  )

  await s.test('documents leave eight years after the year of the newest one', async () => {
    const id = await x.buy(1000, other, foreignOrg)
    const expired = async (iso: string) =>
      (
        await t.admin.query<{ e: boolean }>('SELECT billing.invoice_expired($1,$2) AS e', [
          id,
          Date.parse(iso),
        ])
      ).rows[0]!.e
    const y = new Date().getFullYear()
    assert.equal(await expired(`${y + 8}-12-31T22:59:59Z`), false)
    assert.equal(await expired(`${y + 8}-12-31T23:00:00Z`), true)
    assert.equal(await x.call(x.worker, null, 'purge_invoices', 100), 0)
    await x.call(t.app, other, 'pause_invoice_retention', true)
    assert.equal(await expired(`${y + 20}-01-01T00:00:00Z`), false)
    await x.call(t.app, other, 'pause_invoice_retention', false)
    // An old purchase with file, job and correction leaves as a whole.
    const old = Date.parse('2010-05-01T10:00:00Z'),
      parent = randomUUID()
    const {
      rows: [free],
    } = await t.admin.query<{ id: string }>(
      `INSERT INTO billing.checkout SELECT (jsonb_populate_record(c,jsonb_build_object(
      'id',gen_random_uuid(),'request_id',gen_random_uuid(),'payment_id','old'))).* FROM billing.checkout c WHERE c.id=$1 RETURNING id`,
      [id],
    )
    for (const [key, up, net] of [
      [parent, null, 1000],
      [randomUUID(), parent, -1000],
    ] as const) {
      await t.admin.query(
        `INSERT INTO billing.invoice SELECT (jsonb_populate_record(i,jsonb_build_object('id',$2::text,'number',$2::text,'event_id',$2::text,
        'checkout_id',$3::text,'parent_id',$4::text,'kind',CASE WHEN $4::text IS NULL THEN 'invoice' ELSE 'correction' END,
        'reason',CASE WHEN $4::text IS NOT NULL THEN 'refund' END,'net',$5::int,'tax',0,'gross',$5::int,'issued_at',$6::bigint))).*
        FROM billing.invoice i WHERE i.checkout_id=$1 AND i.kind='invoice'`,
        [id, key, free!.id, up, net, old],
      )
      await t.admin.query(
        "INSERT INTO billing.invoice_file VALUES($1,encode(sha256('x'::bytea),'hex'),'x'::bytea,1)",
        [key],
      )
    }
    assert.equal(await x.call(x.worker, null, 'purge_invoices', 100), 1)
    assert.equal((await x.papers(free!.id)).length, 0)
    assert.equal((await x.papers(id)).length, 1)
  })
})
