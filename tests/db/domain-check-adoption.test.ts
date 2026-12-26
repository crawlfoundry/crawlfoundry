// What a check bought stays readable and paid on the website that takes it over. Only the
// receipt of that purchase opens it, for this organization, account and website.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'
import type { CheckModule } from '@crawlfoundry/contracts/domain-checks'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { digest, issueReader, marketEvidence, quoteMarket, deleteDocument } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { organizations, type Principal } from '@crawlfoundry/database'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { domainCheckService } from '../../packages/core/src/domain-checks.ts'
import { checkAccount, type CheckAccount } from '../../packages/core/src/providers/check-account.ts'
import { MarketSupplier } from '../../packages/core/src/providers/market-supplier.ts'
import { setup, type TestSystem } from '../setup.ts'
import { assertCloud, becomeCloud, openCloud } from './cloud-fixture.ts'
import { market, marketReceipt } from './market-channel-fixture.ts'

const domain = 'fremd.example'
const day = (back = 0) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10)
type Wanted = { module: CheckModule; rows: number }[]
// Moves the website the way a person does. It only moves to a customer with a name.
async function moved(t: TestSystem, customerId: string) {
  const { org, a, customerA, customerB, owner } = t.fixture
  for (const [id, name] of [
    [customerA, 'Gartenbau Nord'],
    [customerB, 'Gartenbau Süd'],
  ])
    await t.admin.query('UPDATE app.customer SET name=$2 WHERE id=$1', [id, name])
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info && owner.kind === 'session')
  const changed = await t.app.write({ ...owner, expectedAccess: info.accessRevision }, (tx) =>
    organizations.change(
      tx,
      info,
      { action: 'assign', workspaceId: a, customerId },
      null,
      () => ({}),
      randomUUID(),
    ),
  )
  assert.deepEqual(changed, { organizationId: org, workspaceId: a })
}

async function system(mode: 'selfhost' | 'cloud' = 'selfhost') {
  const t = await setup({ price: 1 })
  const resources = new AsyncDisposableStack()
  resources.defer(t.close)
  t[Symbol.asyncDispose] = () => resources.disposeAsync()
  const { org, a, customerA, owner } = t.fixture
  if (mode === 'cloud') {
    await becomeCloud(t.admin)
    const app = await openCloud(t, 'app')
    resources.defer(() => app.close())
    t.app = app
    t.worker = () => openCloud(t, 'worker')
    await assertCloud(app, owner)
  }
  const played = checkAccount(
    MarketSupplier.parse({
      organizationId: org,
      workspaceId: randomUUID(),
      customerId: randomUUID(),
      grantId: randomUUID(),
      keepCopy: true,
      origin: 'https://market.example.test',
      bearer: 'x'.repeat(40),
      simulated: true,
      validUntil: Date.now() + 3600000,
      priceVersion: 1,
      dailyBudgetCents: 500,
      marketLinks: { maximumCents: 10, rows: 100 },
    }),
    false,
  )!
  const account: CheckAccount = { ...played, channel: 'cloud' }
  const checks = domainCheckService(t.app, () => account)
  const links = backlinkService(t.app)

  // What the purchase dialog shows. The played account only finds played checks.
  async function preview(modules: Wanted, fresh = false) {
    assert.ok(owner.kind === 'session')
    const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const buyer: Principal = { ...owner, expectedAccess: info.accessRevision }
    await t.admin.query('UPDATE data.domain_check SET simulated=true')
    const offer = await checks.quote(buyer, org, { check: { kind: 'links', domain, modules }, fresh })
    return { buyer, offer }
  }
  // Bought and delivered like any check. The played answers then count as real ones,
  // because a simulated purchase needs no agreement and would prove nothing here.
  async function bought(modules: Wanted) {
    const { buyer, offer } = await preview(modules)
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    const { number } = await checks.buy(buyer, org, { id, maximumCents, priceVersion })
    assert.ok(number)
    const state = async () => (await checks.entry(buyer, org, { number, site: null })).state
    const worker = await t.worker()
    try {
      for (let turn = 0; turn < 12 && (await state()) === 'running'; turn++)
        await checkRunner(worker, () => account, new AbortController().signal)()
    } finally {
      await worker.close()
    }
    assert.equal(await state(), 'complete')
    await t.admin.query('UPDATE jobs.check_order SET simulated=false')
    await t.admin.query('UPDATE data.domain_check SET simulated=false')
    return { number, buyer }
  }
  // Every row the check holds of a list, each once.
  async function held(module: 'referrers' | 'links') {
    const { rows } = await t.admin.query<{ key: string }>(
      module === 'links'
        ? `SELECT DISTINCT (r->>'from')||' '||(r->>'to') AS key FROM data.domain_check_page p
             CROSS JOIN jsonb_array_elements(p.body->'links') r WHERE p.module='links'`
        : `SELECT DISTINCT r->>'domain' AS key FROM data.domain_check_page p
             CROSS JOIN jsonb_array_elements(p.body#>'{report,rows}') r WHERE p.module='referrers'`,
    )
    return rows.map((row) => row.key).toSorted()
  }
  const table = (who: Principal, site: WorkspaceId, query: Partial<BacklinkTableQuery> = {}) =>
    links.table(who, site, { domain, span: 30, table: 'domains', size: 100, ...query })
  // Every row the website shows of the same list.
  async function shown(site: WorkspaceId, name: 'domains' | 'links' = 'domains') {
    const keys: string[] = []
    for (let page = 1, total = 1; keys.length < total; page++) {
      const part = await table(owner, site, { table: name, page })
      total = part.total
      if (!part.rows.length) break
      for (const row of part.rows)
        keys.push(
          'from' in row ? row.from + ' ' + row.to : 'domain' in row ? row.domain : row.links + '',
        )
    }
    return keys.toSorted()
  }
  // The price of the same list on the website, as its purchase dialog asks for it.
  const price = (type: 'referrers' | 'linkPages', scope?: string, refresh = true) =>
    quoteMarket(
      t.app,
      owner,
      a,
      {
        selection: MarketSelection.parse({
          kind: 'marketLinks',
          domain,
          from: day(),
          to: day(),
          page: 1,
          market,
        }),
        refresh,
        report: { type },
      },
      productionSupplier.parse({
        organizationId: org,
        workspaceId: a,
        customerId: customerA,
        grantId: randomUUID(),
        keepCopy: true,
        provider: 'dataforseo',
        login: 'test@example.org',
        password: randomUUID(),
        validUntil: Date.now() + 3600000,
        priceVersion: 4,
        dailyBudgetCents: 500,
        eurPerUsd: '0.95',
        marketLinks: { rows: 100 },
        ...(scope && { wallet: { channel: 'cloud', scope } }),
      }),
    )
  async function agreement(scope: string, uses: string[]) {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_agreement(id,epoch,channel,supplier,account_hash,products,uses,
         reference,evidence_hash,starts_at,created_at)
       VALUES($1,$2,'cloud','dataforseo',$3,ARRAY['marketLinks'],$4,'test-agreement',$5,1,1)`,
      [id, t.epoch, scope, uses, digest(id)],
    )
    return () =>
      t.admin.query('UPDATE billing.supplier_agreement SET revoked_at=created_at WHERE id=$1', [id])
  }
  const profile = domainProfileService(t.app)
  const exported = async () =>
    (
      await profile.exportDecision(owner, a, {
        kind: 'backlinks',
        table: 'domains',
        domain,
        date: day(),
      })
    ).allowed
  // The referring domains of the check as a list of a website, without any receipt yet.
  async function listed(site: WorkspaceId, name: string, date = day()) {
    const id = randomUUID()
    await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       SELECT $1,$2,'linkReport','Links',
         jsonb_set(jsonb_set(body,'{domain}',to_jsonb($3::text)),'{date}',to_jsonb($6::text)),$4,$5,$5
       FROM data.domain_check_page WHERE module='referrers' AND page=1`,
      [site, id, name, digest(id), Date.now(), date],
    )
    await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
    return id
  }
  // More pages of the referring domains, as a larger check would have bought them.
  async function grow(pages: number) {
    await t.admin.query(
      `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body,origin)
       SELECT check_id,module,n,observed_day,rows,total,jsonb_set(body,'{report,rows}',(
         SELECT jsonb_agg(jsonb_set(r,'{domain}',to_jsonb('p'||n||'-'||(r->>'domain'))))
         FROM jsonb_array_elements(body#>'{report,rows}') r)),origin
       FROM data.domain_check_page CROSS JOIN generate_series(2,$1::integer) n
       WHERE module='referrers' AND page=1`,
      [pages],
    )
    await t.admin.query(
      `INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,closed_at)
       SELECT order_id,module,n,maximum_usd,sent_at,state,actual_usd,closed_at
       FROM jobs.check_call CROSS JOIN generate_series(2,$1::integer) n
       WHERE module='referrers' AND step=1`,
      [pages],
    )
  }
  return {
    t,
    account,
    checks,
    links,
    grow,
    preview,
    bought,
    held,
    table,
    shown,
    price,
    agreement,
    exported,
    listed,
  }
}

await test('a hosted website reads the lists it took over, everyone else is refused', async () => {
  const s = await system('cloud')
  await using t = s.t
  const { owner, reader, other, org, foreignOrg, a, b, c, customerA } = t.fixture
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
    { module: 'links', rows: 1000 },
  ])
  // Neither another organization nor a person without the right to write takes it over.
  await assert.rejects(s.checks.adopt(other, c, number))
  await assert.rejects(s.checks.adopt(reader, a, number))
  assert.equal((await s.checks.adopt(owner, a, number)).copied, 3)

  // The agreement of another account opens nothing.
  await s.agreement(digest('another account'), ['app', 'api', 'export', 'reuse'])
  assert.equal((await s.table(owner, a)).date, null)
  assert.equal(await s.exported(), false)

  const revoke = await s.agreement(s.account.scope, ['app', 'api', 'export'])
  assert.deepEqual(await s.shown(a), await s.held('referrers'))
  assert.deepEqual(await s.shown(a, 'links'), await s.held('links'))
  assert.equal(await s.exported(), true)
  const { rows } = await t.admin.query<{ id: string }>(
    "SELECT id FROM data.document WHERE workspace_id=$1 AND kind='marketLinks'",
    [a],
  )
  const id = DocumentId.parse(rows[0]!.id)
  const grant = await issueReader(
    t.app,
    owner,
    a,
    {
      requestId: randomUUID(),
      client: 'market-reader',
      kind: 'api',
      domain: 'garten.example',
      scope: 'audit:read market:read',
      confirmed: true,
    },
    'http://127.0.0.1:3100',
  )
  const evidence = () =>
    marketEvidence(
      t.app,
      { kind: 'api', client: grant.client, resource: grant.resource, digest: digest(grant.token) },
      { workspaceId: a, kind: 'marketLinks', id },
    )
  assert.equal((await evidence()).entry.id, id)

  // Another customer, another website of the same customer without a release for reuse,
  // and another organization.
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'garden-shop.example')",
    [sibling, org, customerA],
  )
  assert.equal((await s.table(owner, b)).date, null)
  assert.equal((await s.table(owner, sibling)).date, null)
  await assert.rejects(s.table(other, a))
  await assert.rejects(s.checks.entry(other, foreignOrg, { number, site: null }))

  // A purchased list without any receipt stays closed, even beside a proven one.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  const copy = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     SELECT workspace_id,$2::uuid,kind,title,jsonb_set(body,'{domain}','"unproven.example"'),$3,created_at,updated_at
     FROM data.document WHERE workspace_id=$1 AND kind='linkReport' AND body#>>'{report,type}'='referrers'`,
    [a, copy, digest(copy)],
  )
  await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
  assert.equal((await s.table(owner, a, { domain: 'unproven.example' })).date, null)

  await revoke()
  assert.equal((await s.table(owner, a)).date, null)
  assert.equal(await s.exported(), false)
  await assert.rejects(evidence(), { code: 'not_found' })
})

await test('the lists stay readable and paid after the check is deleted', async () => {
  const s = await system('cloud')
  await using t = s.t
  const { owner, org, a } = t.fixture
  const { number, buyer } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ])
  await s.agreement(s.account.scope, ['app', 'export'])
  const rows = await s.held('referrers')
  assert.equal((await s.checks.adopt(owner, a, number)).copied, 2)
  await s.checks.remove(buyer, org, number)
  await assert.rejects(s.checks.entry(buyer, org, { number, site: null }), { code: 'not_found' })

  assert.deepEqual(await s.shown(a), rows)
  assert.equal(await s.exported(), true)
  const offer = await s.price('referrers', s.account.scope)
  assert.equal(offer.maximumCents, 0)
  assert.ok(offer.documentId)
})

await test('a website never pays again for a list it took over', async () => {
  const s = await system()
  await using t = s.t
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ])
  const before = await s.price('referrers')
  assert.ok(before.maximumCents > 0)
  await s.checks.adopt(t.fixture.owner, t.fixture.a, number)
  const after = await s.price('referrers')
  assert.equal(after.maximumCents, 0)
  assert.ok(after.documentId)
  // What the check never bought keeps its price.
  assert.ok((await s.price('linkPages')).maximumCents > 0)
})

await test('more than a thousand rows arrive complete', async () => {
  const s = await system()
  await using t = s.t
  const { owner, a } = t.fixture
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 2000 },
    { module: 'links', rows: 2000 },
  ])
  assert.equal((await s.checks.adopt(owner, a, number)).copied, 5)
  for (const [module, name] of [
    ['referrers', 'domains'],
    ['links', 'links'],
  ] as const) {
    const rows = await s.held(module)
    assert.ok(rows.length > 1000)
    assert.deepEqual(await s.shown(a, name), rows)
  }
  // No page pushes the entries of another one out of the merged lists.
  const { rows: states } = await t.admin.query<{ state: string }>(
    "SELECT DISTINCT state FROM data.domain_entity WHERE kind IN ('referrer','link')",
  )
  assert.deepEqual(states, [{ state: 'current' }])
})

await test('a list that was extended on another day is still one list', async () => {
  const s = await system()
  await using t = s.t
  const { owner, a } = t.fixture
  const wanted = (rows: number): Wanted => [
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows },
  ]
  const { number } = await s.bought(wanted(1000))
  await t.admin.query(
    `UPDATE data.domain_check_page SET observed_day=$1,body=jsonb_set(body,'{date}',to_jsonb($1::text))`,
    [day(1)],
  )
  assert.equal((await s.checks.adopt(owner, a, number)).copied, 2)
  assert.equal((await s.bought(wanted(2000))).number, number)
  // The website takes over what is new. Both parts belong to two purchases.
  assert.equal((await s.checks.adopt(owner, a, number)).copied, 1)
  const rows = await s.held('referrers')
  assert.ok(rows.length > 1000)
  assert.deepEqual(await s.shown(a), rows)
})

await test('a changed customer closes the lists like every other purchase', async () => {
  const s = await system('cloud')
  await using t = s.t
  const { owner, foreignOrg, a, customerA, customerB } = t.fixture
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ])
  await s.agreement(s.account.scope, ['app', 'export'])
  const rows = await s.held('referrers')
  const taken = await s.checks.adopt(owner, a, number)
  assert.deepEqual(taken, { workspaceId: a, copied: 2, present: 0, missing: [] })
  assert.deepEqual(await s.shown(a), rows)
  // A list the website bought itself, for comparison.
  const own = await s.listed(a, 'eigen.example')
  await s.agreement(await marketReceipt(t, a, own, false), ['app', 'export'])
  const both = async () => [
    (await s.table(owner, a)).date,
    (await s.table(owner, a, { domain: 'eigen.example' })).date,
  ]
  assert.deepEqual(await both(), [day(), day()])

  const assign = (customerId: string) => moved(t, customerId)
  await assign(customerB)
  assert.deepEqual(await both(), [null, null])
  assert.equal(await s.exported(), false)
  await assign(customerA)
  assert.deepEqual(await both(), [day(), day()])

  // The check still belongs to the organization, so it opens them for the new customer too.
  await assign(customerB)
  const again = await s.checks.adopt(owner, a, number)
  assert.deepEqual(again, { workspaceId: a, copied: 0, present: 2, missing: [] })
  assert.deepEqual(await both(), [day(), null])

  // With such lists a website never leaves for another organization.
  const { rows: moves } = await t.admin.query<{ blocks: string[] }>(
    'SELECT app.transfer_blocks(s,$2,$3) AS blocks FROM app.workspace s WHERE id=$1',
    [a, foreignOrg, owner.subject],
  )
  assert.ok(moves[0]!.blocks.includes('documents'))
  // Should it ever belong to someone else, the receipt opens nothing.
  await t.admin.query('UPDATE jobs.check_adoption SET organization_id=$1', [foreignOrg])
  assert.deepEqual(await both(), [null, null])
})

await test('the answer names every part that stays behind', async () => {
  const s = await system()
  await using t = s.t
  const { owner, a, b } = t.fixture
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
    { module: 'lostLinks', rows: 100 },
    { module: 'anchors', rows: 100 },
  ])
  const page = async (module: string) =>
    (
      await t.admin.query<{ rows: number }>('SELECT rows FROM data.domain_check_page WHERE module=$1', [
        module,
      ])
    ).rows[0]!.rows
  await t.admin.query("UPDATE data.domain_check SET state='running',finished_at=NULL")
  await assert.rejects(s.checks.adopt(owner, a, number), { code: 'conflict' })
  await t.admin.query("UPDATE data.domain_check SET state='complete',finished_at=created_at")

  const lost = { module: 'lostLinks', reason: 'lost', rows: await page('lostLinks') } as const
  assert.deepEqual((await s.checks.adopt(owner, a, number)).missing, [lost])
  const { rows } = await t.admin.query<{ id: string; version: number }>(
    `SELECT id,version FROM data.document WHERE workspace_id=$1 AND body#>>'{report,type}'='anchors'`,
    [a],
  )
  const [anchors] = rows
  assert.ok(anchors)
  await deleteDocument(t.app, owner, a, {
    id: DocumentId.parse(anchors.id),
    kind: 'linkReport',
    version: anchors.version,
    confirmed: true,
  })
  const erased = await s.checks.adopt(owner, a, number)
  assert.equal(erased.copied, 0)
  assert.equal(erased.present, 2)
  assert.deepEqual(erased.missing, [
    { module: 'anchors', reason: 'erased', rows: await page('anchors') },
    lost,
  ])
  // Its receipt left with the document.
  const receipts = await t.admin.query('SELECT FROM jobs.check_adoption WHERE document_id=$1', [
    anchors.id,
  ])
  assert.equal(receipts.rowCount, 0)

  await t.admin.query("UPDATE data.domain_check_page SET body=NULL WHERE module='referrers'")
  await t.admin.query("DELETE FROM jobs.check_call WHERE module='anchors'")
  const other = await s.checks.adopt(owner, b, number)
  assert.equal(other.copied, 1)
  assert.deepEqual(other.missing, [
    { module: 'anchors', reason: 'unproven', rows: await page('anchors') },
    lost,
    { module: 'referrers', reason: 'expired', rows: await page('referrers') },
  ])
})

await test('a list that began on a website is proven by the purchase of that website', async () => {
  const s = await system('cloud')
  await using t = s.t
  const { owner, org, a, b } = t.fixture
  const wanted: Wanted = [
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ]
  const first = await s.bought(wanted)
  const doc = await s.listed(a, domain)
  const scope = await marketReceipt(t, a, doc, false)
  await s.checks.remove(first.buyer, org, first.number)
  // The next check opens with the list of the website and buys only the totals.
  await t.admin.query('UPDATE data.domain_observation SET simulated=true')
  const { number, buyer } = await s.bought(wanted)
  const read = await s.checks.page(buyer, org, { number, module: 'referrers', page: 1 })
  assert.equal(read.free, true)
  const rows = await s.held('referrers')

  await s.agreement(s.account.scope, ['app', 'reuse'])
  const plain = await s.agreement(scope, ['app'])
  assert.deepEqual((await s.checks.adopt(owner, b, number)).missing, [])
  // The agreement of that account has to allow the use on a second website.
  assert.equal((await s.table(owner, b)).date, null)
  await plain()
  await s.agreement(scope, ['app', 'reuse'])
  assert.deepEqual(await s.shown(b), rows)

  // The same copies from before receipts existed. An update finds the purchase of the website.
  const receipts = async () =>
    (await t.admin.query('SELECT * FROM jobs.check_adoption ORDER BY document_id')).rows as unknown[]
  const written = await receipts()
  await t.admin.query('DELETE FROM jobs.check_adoption')
  await t.admin.query('UPDATE data.domain_observation SET delivery=NULL,page=NULL')
  assert.equal((await s.table(owner, b)).date, null)
  const source = await readFile('packages/database/migrations/domain_adoption_receipts.sql', 'utf8')
  await t.admin.query(source)
  assert.deepEqual(await receipts(), written)
  assert.deepEqual(await s.shown(b), rows)
})

await test('a preview names what a website holds as free and charges only the rest', async () => {
  const s = await system()
  await using t = s.t
  const { org, a } = t.fixture
  const wanted = (rows: number): Wanted => [
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows },
  ]
  // The website bought the list itself. No check holds it any more.
  const first = await s.bought(wanted(1000))
  await marketReceipt(t, a, await s.listed(a, domain), false)
  await s.checks.remove(first.buyer, org, first.number)
  await t.admin.query('UPDATE data.domain_observation SET simulated=true')

  const { offer } = await s.preview(wanted(1000))
  const { offer: whole } = await s.preview(wanted(1000), true)
  assert.ok(offer.state === 'offer' && whole.state === 'offer')
  const list = { id: 'referrers', rows: 1000, day: day() }
  assert.deepEqual(offer.free, [list])
  assert.deepEqual(
    offer.lines.map((line) => line.id),
    ['linkTotals'],
  )
  assert.deepEqual(whole.free, [])
  assert.ok(offer.cents < whole.cents)

  // Every request that left for the check that is there now. The first one lies in the trash.
  const asked = async (number: number) =>
    (
      await t.admin.query<{ module: string; step: number }>(
        `SELECT k.module,k.step FROM jobs.check_call k JOIN jobs.check_order o ON o.id=k.order_id
         JOIN data.domain_check c ON c.id=o.check_id WHERE c.number=$1 ORDER BY k.module,k.step`,
        [number],
      )
    ).rows
  const { number } = await s.bought(wanted(1000))
  assert.ok(number)
  assert.deepEqual(await asked(number), [{ module: 'linkTotals', step: 1 }])

  // Loading more keeps both parts for free and asks for the missing rows only.
  const { buyer, offer: more } = await s.preview(wanted(2000))
  const { modules } = await s.checks.entry(buyer, org, { number, site: null })
  const total = modules?.referrers?.total
  assert.ok(more.state === 'offer' && total && total > 1000)
  assert.equal(more.extends, number)
  assert.deepEqual(
    more.free.toSorted((x, y) => x.id.localeCompare(y.id)),
    [{ id: 'linkTotals', rows: modules.linkTotals?.rows, day: day() }, list],
  )
  assert.deepEqual(
    more.lines.map(({ id, rows }) => ({ id, rows })),
    [{ id: 'referrers', rows: Math.min(2000, total) - 1000 }],
  )
  assert.equal((await s.bought(wanted(2000))).number, number)
  assert.deepEqual(await asked(number), [
    { module: 'linkTotals', step: 1 },
    { module: 'referrers', step: 2 },
  ])
})

await test('a list taken over saves the next check, also after the first one is gone', async () => {
  const s = await system()
  await using t = s.t
  const { owner, org, a } = t.fixture
  const wanted: Wanted = [
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ]
  const { number, buyer } = await s.bought(wanted)
  await s.checks.adopt(owner, a, number)
  await s.checks.remove(buyer, org, number)
  // The played account only finds played lists.
  await t.admin.query('UPDATE jobs.check_order SET simulated=true')
  await t.admin.query('UPDATE data.domain_observation SET simulated=true')
  const next = await s.bought(wanted)
  const read = await s.checks.page(next.buyer, org, {
    number: next.number,
    module: 'referrers',
    page: 1,
  })
  assert.equal(read.free, true)
  // The amount stays with the check. The website shows none of its own.
  const { rows } = await t.admin.query<{ cents: number }>(
    'SELECT sum(charged_cents)::integer AS cents FROM data.domain_observation WHERE workspace_id=$1',
    [a],
  )
  assert.equal(rows[0]!.cents, 0)
})

await test('nobody reaches the receipts past the functions', async () => {
  await using t = await setup()
  const { rows } = await t.admin.query<{ open: boolean }>(
    `SELECT bool_or(has_table_privilege(r.rolname,'jobs.check_adoption','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) AS open
     FROM pg_roles r WHERE r.rolname IN ('cf_app','cf_worker','cf_agent','cf_auth')`,
  )
  assert.equal(rows[0]!.open, false)
  const { rows: inner } = await t.admin.query<{ open: boolean }>(
    `SELECT bool_or(has_function_privilege(r.rolname,f::regprocedure,'EXECUTE')) AS open
     FROM pg_roles r CROSS JOIN unnest(ARRAY['billing.adoption_permitted(uuid,uuid,text,uuid)',
       'billing.market_receipt(jobs.market_order,uuid,text,uuid)',
       'jobs.page_order(data.domain_check,data.domain_check_page)',
       'jobs.page_orders(data.domain_check,data.domain_check_page)','jobs.adoption_added()']) f
     WHERE r.rolname IN ('cf_app','cf_worker','cf_agent','cf_auth')`,
  )
  assert.equal(inner[0]!.open, false)
})

await test('a list stays free while it is fresh, new data costs again', async () => {
  const s = await system()
  await using t = s.t
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ])
  await t.admin.query(
    `UPDATE data.domain_check_page SET observed_day=$1,body=jsonb_set(body,'{date}',to_jsonb($1::text))`,
    [day(1)],
  )
  await s.checks.adopt(t.fixture.owner, t.fixture.a, number)
  const kept = await s.price('referrers', undefined, false)
  assert.equal(kept.maximumCents, 0)
  assert.ok(kept.documentId)
  assert.ok((await s.price('referrers')).maximumCents > 0)
})

await test('retention keeps or removes a list with all its pages', async () => {
  const s = await system()
  await using t = s.t
  const { owner, a } = t.fixture
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ])
  await s.grow(12)
  assert.equal((await s.checks.adopt(owner, a, number)).copied, 13)
  const maintain = async () =>
    (await t.admin.query<{ n: number }>('SELECT data.domain_maintain() AS n')).rows[0]!.n
  const saved = async () =>
    (
      await t.admin.query<{ taken: number; other: number }>(
        `SELECT count(*) FILTER (WHERE o.delivery IS NOT NULL)::integer AS taken,
           count(*) FILTER (WHERE o.delivery IS NULL)::integer AS other
         FROM data.domain_observation o JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id
         WHERE o.workspace_id=$1 AND o.module='referrers'`,
        [a],
      )
    ).rows[0]
  const old = Date.now() - 200 * 86400000
  await t.admin.query('UPDATE data.domain_observation SET fetched_at=$1', [old])
  // Twelve pages are one list, so the ten newest lists still hold it.
  assert.equal(await maintain(), 0)
  assert.deepEqual(await saved(), { taken: 12, other: 0 })
  for (let n = 0; n < 9; n++) await s.listed(a, domain)
  assert.equal(await maintain(), 0)
  await s.listed(a, domain)
  assert.equal(await maintain(), 12)
  assert.deepEqual(await saved(), { taken: 0, other: 10 })
  const { rows } = await t.admin.query<{ n: number }>(
    `SELECT count(*)::integer AS n FROM data.domain_observation
     WHERE module='referrers' AND delivery IS NOT NULL AND compacted_at IS NOT NULL`,
  )
  assert.equal(rows[0]!.n, 12)

  // One run removes about 500 documents. It ends between two lists, never inside one.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     SELECT $1,md5('list'||n||'-'||p)::uuid,'linkReport','Links',jsonb_set(d.body,'{domain}','"viele.example"'),
       encode(sha256(convert_to('list'||n||'-'||p,'UTF8')),'hex'),$2::bigint+n,$2::bigint+n
     FROM data.document d CROSS JOIN generate_series(1,60) n CROSS JOIN generate_series(1,12) p
     WHERE d.workspace_id=$1 AND d.body#>>'{report,type}'='linkTotals'`,
    [a, old],
  )
  await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
  await t.admin.query(
    `UPDATE data.domain_observation o SET delivery=md5('list'||n)::uuid,page=p
     FROM generate_series(1,60) n CROSS JOIN generate_series(1,12) p
     WHERE o.document_id=md5('list'||n||'-'||p)::uuid`,
  )
  const halves = async () =>
    (
      await t.admin.query(
        `SELECT FROM data.domain_observation WHERE delivery IS NOT NULL
         GROUP BY workspace_id,delivery,module HAVING count(compacted_at) NOT IN (0,count(*))`,
      )
    ).rowCount
  assert.equal(await maintain(), 504)
  assert.equal(await halves(), 0)
  assert.equal(await maintain(), 96)
  assert.equal(await halves(), 0)
  assert.equal(await maintain(), 0)
})

await test('a page that arrives later puts its whole list back in front of another one', async (suite) => {
  const row = (name: string, links: boolean, lost: string | null = null) =>
    links
      ? {
          from: 'https://' + name + '/',
          to: 'https://' + domain + '/',
          follow: null,
          anchor: null,
          first: null,
          lost,
        }
      : { domain: name, links: 1 }
  const cases = [
    ['a complete list', 'referrers', 4],
    ['an excerpt', 'referrers', 90],
    ['links', 'links', 90],
  ] as const
  for (const [name, module, total] of cases)
    await suite.test(name, async () => {
      const s = await system()
      await using t = s.t
      const { owner, a, customerB } = t.fixture
      const links = module === 'links'
      const path = links ? '{links}' : '{report,rows}'
      const { number } = await s.bought([
        { module: 'linkTotals', rows: 1 },
        { module, rows: 1000 },
      ])
      // One small page of the check, six days old.
      const page = (rows: object[], ago: number) =>
        t.admin.query(
          `UPDATE data.domain_check_page SET observed_day=$2,rows=$3,total=$4,
             body=jsonb_set(jsonb_set(jsonb_set(body,$5::text[],$6::jsonb),'{date}',to_jsonb($2::text)),
               '{total}',to_jsonb($4::integer))
           WHERE module=$1 AND page=$7`,
          [module, day(ago), rows.length, total, path, JSON.stringify(rows), ago ? 1 : 2],
        )
      await t.admin.query('DELETE FROM data.domain_check_page WHERE module=$1 AND page>1', [module])
      await page([row('eins.example', links), row('zwei.example', links, links ? day(20) : null)], 6)
      // A complete list of three days ago has none of its rows.
      await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
      await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
      const id = randomUUID()
      await t.admin.query(
        `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
         SELECT $1,$2,body->>'kind','Links',jsonb_set(body-'delivery',$4::text[],$5::jsonb)
           ||jsonb_build_object('date',$6::text,'total',1,'partial',$9::boolean),$7,$8,$8
         FROM data.domain_check_page WHERE module=$3 AND page=1`,
        [
          a,
          id,
          module,
          path,
          JSON.stringify([row('fremd-nur-hier.example', links)]),
          day(3),
          digest(id),
          Date.now() - 3 * 86400000,
          links,
        ],
      )
      await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
      await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
      const stored = async () =>
        (
          await t.admin.query<{ name: string; state: string; lost: string | null }>(
            `SELECT coalesce(e.value->>'domain',e.value->>'from') AS name,e.state,e.lost_day AS lost
             FROM data.domain_entity e JOIN data.domain_profile p ON p.id=e.profile_id
             JOIN app.workspace w ON w.organization_id=p.organization_id AND w.customer_id=p.customer_id
             WHERE w.id=$1 AND p.domain=$2 AND e.kind=$3 ORDER BY 1`,
            [a, domain, links ? 'link' : 'referrer'],
          )
        ).rows.map((entry) => [
          entry.name.replace(/^https:\/\/|\/$/g, '').replace('.example', ''),
          entry.state,
          entry.lost,
        ])
      // Working everything out again gives the same as the arrivals did.
      const settled = async () => {
        const before = await stored()
        await t.admin.query('SELECT data.domain_rebuild(id) FROM data.domain_profile')
        assert.deepEqual(await stored(), before)
        return before
      }
      const outside = links ? 'outside_latest_sample' : 'lost'
      const day3 = links ? null : day(3)
      const supplier = links ? ['zwei', 'lost', day(20)] : null
      assert.equal((await s.checks.adopt(owner, a, number)).copied, 2)
      assert.deepEqual(await settled(), [
        ['eins', outside, day3],
        ['fremd-nur-hier', 'current', null],
        supplier ?? ['zwei', outside, day3],
      ])

      // The check goes on today, so its list is the newest one now.
      await t.admin.query(
        `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body,origin)
         SELECT check_id,module,2,observed_day,rows,total,body,origin
         FROM data.domain_check_page WHERE module=$1 AND page=1`,
        [module],
      )
      await t.admin.query(
        `INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,closed_at)
         SELECT order_id,module,2,maximum_usd,sent_at,state,actual_usd,closed_at
         FROM jobs.check_call WHERE module=$1 AND step=1`,
        [module],
      )
      await page([row('drei.example', links), row('vier.example', links)], 0)
      assert.equal((await s.checks.adopt(owner, a, number)).copied, 1)
      const newest = [
        ['drei', 'current', null],
        ['eins', 'current', null],
        // Only the complete list proves that this one is gone.
        total === 4
          ? ['fremd-nur-hier', 'lost', day()]
          : ['fremd-nur-hier', 'outside_latest_sample', null],
        ['vier', 'current', null],
        supplier ?? ['zwei', 'current', null],
      ]
      assert.deepEqual(await settled(), newest)

      // With another customer the same documents arrive once more, by their day.
      await moved(t, customerB)
      assert.deepEqual(await settled(), newest)
    })
})

await test('deleting a state takes every page of it and no other state', async () => {
  const s = await system()
  await using t = s.t
  const { owner, reader, a, b } = t.fixture
  const wanted = (rows: number): Wanted => [
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows },
  ]
  const { number } = await s.bought(wanted(1000))
  await t.admin.query(
    `UPDATE data.domain_check_page SET observed_day=$1,body=jsonb_set(body,'{date}',to_jsonb($1::text))`,
    [day(1)],
  )
  assert.equal((await s.bought(wanted(2000))).number, number)
  const rows = await s.held('referrers')
  for (const site of [a, b]) {
    assert.equal((await s.checks.adopt(owner, site, number)).copied, 3)
    // A list the website bought itself on the day the check began.
    await s.listed(site, domain, day(1))
  }
  const states = async (site: WorkspaceId) =>
    (await s.links.checks(owner, site)).checks.filter((c) => c.domain === domain).map((c) => c.date)
  assert.deepEqual(await states(a), [day(), day(1)])
  await assert.rejects(s.links.removeCheck(reader, a, { domain, date: day() }))

  assert.equal((await s.links.removeCheck(owner, a, { domain, date: day() })).removed, 3)
  assert.deepEqual(await states(a), [day(1)])
  assert.equal((await s.table(owner, a)).date, day(1))
  // The other way round the pages of that first day stay with their list.
  assert.equal((await s.links.removeCheck(owner, b, { domain, date: day(1) })).removed, 1)
  assert.deepEqual(await states(b), [day()])
  assert.deepEqual(await s.shown(b), rows)
})

await test('an export carries every saved row, or nothing without every release', async () => {
  const s = await system('cloud')
  await using t = s.t
  const { owner, a } = t.fixture
  const { number } = await s.bought([
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1000 },
  ])
  await s.grow(12)
  await s.checks.adopt(owner, a, number)
  // Page 11 was bought with another account.
  const other = digest('another account')
  const second = randomUUID()
  await t.admin.query(
    `INSERT INTO jobs.check_order SELECT (jsonb_populate_record(o,jsonb_build_object('id',$1::text,'scope_key',$2::text))).*
     FROM jobs.check_order o`,
    [second, other],
  )
  await t.admin.query(
    `INSERT INTO jobs.check_call SELECT (jsonb_populate_record(k,jsonb_build_object('id',gen_random_uuid(),'order_id',$1::text))).*
     FROM jobs.check_call k WHERE k.module='referrers' AND k.step=11`,
    [second],
  )
  await t.admin.query(
    "UPDATE jobs.check_adoption SET check_order=$1 WHERE module='referrers' AND page=11",
    [second],
  )
  await s.agreement(s.account.scope, ['app', 'export'])
  const seen = await s.agreement(other, ['app'])

  const rows = await s.held('referrers')
  const first = await s.table(owner, a)
  assert.deepEqual(first.excerpt, { parts: 12, rows: rows.length })
  assert.equal(first.total, (rows.length / 12) * 10)
  // Neither the view nor the filter for losses takes an excerpt for the whole list.
  assert.equal(first.counts.lost, 0)
  const found: string[] = []
  for (let part = 1; part <= 12; part++) {
    const page = await s.table(owner, a, { part })
    assert.equal(page.date, first.date)
    assert.equal(page.rows.length, page.total)
    for (const row of page.rows) if ('domain' in row) found.push(row.domain)
  }
  assert.deepEqual(found.toSorted(), rows)
  // The view never reads page 11, the export would.
  assert.equal(await s.exported(), false)
  await seen()
  await s.agreement(other, ['app', 'export'])
  assert.equal(await s.exported(), true)
})
