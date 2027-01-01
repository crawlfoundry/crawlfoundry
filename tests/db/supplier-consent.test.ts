// Programs and the second supplier of SEO data (supplier_consent.sql): a consent of its own, every
// answer names who measured, nothing is left out silently, and purchases count both suppliers.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { lineNotes, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import { consentWording } from '@crawlfoundry/contracts/provider-settings'
import {
  dataSourceService,
  digest,
  discoveryRunner,
  keywordDiscoveryService,
  purchaseService,
} from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { supplierDomainService } from '@crawlfoundry/core/domain-profile'
import { linkDataService } from '@crawlfoundry/core/link-insights'
import {
  installationMeter,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import type { Transport } from '@crawlfoundry/core/providers'
import type { Principal } from '@crawlfoundry/database'
import { origin, type Program, type Reply } from '../agent.ts'
import { metrics } from '../keyword-supplier.ts'
import { buying, figures } from '../purchases.ts'
import { seRankingKey, seRankingStub } from '../seranking.ts'
import { setup } from '../setup.ts'
import { beforeMigration } from './before-migration.ts'

const first = {
  kind: 'dataforseo' as const,
  version: 0,
  settings: {
    ...{ login: 'api@studio.example', eurPerUsd: '0.95', keywords: true, domainRows: 100 },
    ...{ linkRows: 100, aiSearch: false, dailyLimitCents: 5000, monthlyLimitCents: 50000 },
  },
  secret: 'local-synthetic-password',
}
const second = {
  kind: 'seranking' as const,
  version: 0,
  settings: { eurPer1000Units: '0.18', dailyLimitCents: 10000, monthlyLimitCents: 10000 },
  secret: seRankingKey,
}
type Values = Record<string, unknown>
type Lack = { fields: string[]; reason: string; next?: string }
const at = (reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  const { data, missing, ...frame } = reply.body as { data: Values; missing: Lack[] } & Values
  return { ...frame, data, missing } as { data: Values; missing: Lack[]; origin?: string }
}
const shut = (missing: Lack[], field: string) =>
  missing.find(({ fields, reason }) => reason === 'not_shared' && fields.includes(field))

// Both accounts are typed in by the administrator. Only the stand-ins answer.
async function world(resources: AsyncDisposableStack, both = true) {
  const t = resources.use(await setup())
  const { a, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const stub = seRankingStub()
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const settings = providerSettingsService(t.app, key, hub, stub.check)
  assert.ok((await settings.save(owner, first)).ok)
  if (both) assert.ok((await settings.save(owner, second)).ok)
  assert.deepEqual(stub.checks, both ? ['dataforseo', 'seranking'] : ['dataforseo'])
  const scope = (await hub.scopeOf(a)) ?? assert.fail()
  const supplier = hub.supplier(scope) ?? assert.fail()
  const source = (transport: Transport) => keywordSource(supplier, transport) ?? assert.fail()
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const workerHub = providerHub(worker, key)
  await workerHub.refresh()
  const runner = discoveryRunner(worker, {
    profile: () => workerHub.profile(),
    autocomplete: () => undefined,
    meter: installationMeter(worker),
    supplier: workerHub.supplier,
    receiptDelays: [],
    send: { seranking: (request) => stub.send(request) },
  })
  const options = { providers: { keywordRates: source(figures).rates }, connectionKey: key }
  const shop = await buying(resources, { ...t, worker, source, options })
  const allow = async (
    name: 'dataforseo' | 'seranking' | undefined,
    allowed = true,
    version = 1,
    who: Principal = owner,
  ) =>
    settings.allowPrograms(who, {
      ...(name && { supplier: name }),
      ...{ version, allowed, language: 'de', confirmed: true },
    })
  const consent = async () => {
    const { programs, secondPrograms } = await settings.view(owner)
    return [programs, secondPrograms]
  }
  const drain = async () => {
    await workerHub.refresh()
    for (let i = 0; i < 20; i++) if (!(await runner.step())) return
    throw new Error('Tasks did not settle')
  }
  const lead = (
    supplier: 'dataforseo' | 'seranking',
    kind: 'keywordMetrics' | 'keywordDiscovery' = 'keywordMetrics',
  ) => dataSourceService(t.app).choose(owner, a, { kind, supplier })
  const researching = {
    ...{ profile: () => hub.profile(), autocomplete: () => undefined },
    ...{ meter: installationMeter(t.app), channel: () => 'selfhost' as const },
  }
  // The page on which a person answers a program.
  const people = purchaseService(t.app, { keywordRates: undefined, research: researching }, origin)
  // A finished research with one keyword of its own.
  const research = async () => {
    const service = keywordDiscoveryService(t.app, researching)
    const start = { seeds: ['Kaffeemaschine'], market: 'DE', language: 'de', groups: ['base'] }
    await service.create(owner, a, start)
    await drain()
  }
  const programs = {
    api: await shop.server.connect('api'),
    mcp: await shop.server.connect('mcp'),
  }
  // The same question over both ways answers alike.
  const read = async (path: string, tool: string, args: Values) => {
    const rest = at(await shop.server.rest(programs.api, 'GET', `/api/v1/sites/${a}${path}`))
    const mcp = at(await shop.server.call(programs.mcp, tool, args))
    assert.deepEqual(mcp.data, rest.data)
    assert.deepEqual([mcp.origin, mcp.missing], [rest.origin, rest.missing])
    for (const secret of [seRankingKey, first.secret, 'accountHash'])
      assert.ok(!JSON.stringify(rest).includes(secret))
    return rest
  }
  const word = async (id: string) => {
    const found = await read(`/keywords/${id}`, 'keywords_list', {
      ...{ view: 'details', keywordId: id },
    })
    return { ...found, row: found.data.keyword as Values }
  }
  // Buys as a person does and lets both suppliers answer. omit: unknown to the first one.
  const person = async (ids: KeywordId[], omit?: number) => {
    const { keywordDataService, keywordBatches, keywordOrderService } =
      await import('@crawlfoundry/core')
    const orders = keywordOrderService(t.app, source(figures).rates)
    const data = keywordDataService(t.app, orders, keywordBatches(orders))
    const quote = await data.quote(owner, a, {
      ...{ selection: { kind: 'ids', ids }, source: 'leading', fillGaps: true, fresh: false },
    })
    const done = await data.confirm(owner, a, randomUUID(), {
      first: quote.first && {
        orders: quote.first.quotes.map(({ id, priceVersion, maximumCents, externalUsd }) => ({
          ...{ id, priceVersion, maximumCents, externalUsd, confirmed: true as const },
        })),
        ...{ maximumCents: quote.first.maximumCents, externalUsd: quote.first.externalUsd },
        confirmed: true,
      },
      second: quote.second && {
        ...{ id: quote.second.id, priceVersion: quote.second.priceVersion },
        maximumCents: quote.second.maximumCents,
      },
      ...{ maximumCents: quote.maximumCents, confirmed: true },
    })
    assert.equal(done.open, null)
    for (const { id } of quote.first?.quotes ?? []) await shop.deliver(id, answering(omit))
    await drain()
  }
  return {
    ...{ t, a, owner, stub, settings, shop, allow, consent, drain, lead, research, programs, read },
    ...{ word, person, people },
  }
}
// Whose consent is missing. Without a supplier it is the first one.
const cause = ({ body }: Reply) => [
  ...[body.error, body.reason],
  (body.fields as { path: string }[] | undefined)?.map(({ path }) => path),
]
const unconfirmed = ['not_shared', 'consent_missing', ['supplier']]
const answering =
  (omit?: number): Transport =>
  (request) =>
    request.url.endsWith('/appendix/user_data')
      ? figures(request)
      : Promise.resolve(metrics(request, { cost: 0.01212, ...(omit !== undefined && { omit }) }))

await test('one consent for each supplier, off at first and ended by a new key', async () => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const { admin, fixture } = w.t
  assert.deepEqual(await w.consent(), [false, false])
  assert.ok((await w.allow('seranking')).ok)
  assert.deepEqual(await w.consent(), [false, true])
  const { rows } = await admin.query<Values>(
    'SELECT * FROM billing.supplier_agreement WHERE confirmed_by IS NOT NULL',
  )
  const { allow, confirm } = consentWording('de', 'seranking')
  assert.ok(confirm.includes('SE Ranking') && !confirm.includes('DataForSEO'))
  assert.equal(rows.length, 1)
  assert.partialDeepStrictEqual(rows[0], {
    ...{ channel: 'selfhost', supplier: 'seranking', products: ['all'], uses: ['api', 'mcp'] },
    ...{ wording: `${allow}. ${confirm}`, evidence_hash: digest(`${allow}. ${confirm}`) },
    ...{ confirmed_by: w.owner.subject, revoked_at: null },
  })
  // Without a name it is the one for DataForSEO, as before.
  assert.ok((await w.allow(undefined)).ok)
  assert.deepEqual(await w.consent(), [true, true])
  assert.ok((await w.allow('seranking', false)).ok)
  assert.deepEqual(await w.consent(), [true, false])
  assert.deepEqual(await w.allow('seranking', true, 7), { ok: false, issue: 'conflict' })

  // Another price keeps it, another key does not.
  assert.ok((await w.allow('seranking')).ok)
  const { secret, ...plain } = second
  const price = { ...plain, version: 1, settings: { ...second.settings, eurPer1000Units: '0.19' } }
  assert.ok((await w.settings.save(w.owner, price)).ok)
  assert.deepEqual(w.stub.checks, ['dataforseo', 'seranking'])
  assert.deepEqual(await w.consent(), [true, true])
  assert.ok((await w.settings.save(w.owner, { ...second, version: 2, secret: secret + '1' })).ok)
  assert.deepEqual(w.stub.checks, ['dataforseo', 'seranking', 'seranking'])
  assert.deepEqual(await w.consent(), [true, false])
  // Neither does the other supplier end it, nor does it come back with the account.
  assert.ok((await w.allow('seranking', true, 3)).ok)
  assert.ok((await w.settings.save(w.owner, { ...first, version: 1, secret: 'another-password-1' })).ok)
  assert.deepEqual(await w.consent(), [true, true])
  assert.ok((await w.settings.remove(w.owner, { kind: 'seranking', version: 3, confirmed: true })).ok)
  assert.deepEqual(await w.consent(), [true, undefined])
  assert.ok((await w.settings.save(w.owner, second)).ok)
  assert.deepEqual(await w.consent(), [true, false])
  const events = await admin.query<{ event: string }>(
    "SELECT event FROM app.system_event WHERE event LIKE 'program_consent_%'",
  )
  const count = (event: string) => events.rows.filter((row) => row.event === event).length
  assert.deepEqual(
    ['program_consent_given', 'program_consent_withdrawn', 'program_consent_lapsed'].map(count),
    [4, 1, 2],
  )

  // Nobody else decides, and no program does.
  for (const who of [fixture.editor, fixture.reader, fixture.grant.identity as Principal])
    await assert.rejects(w.allow('seranking', true, 1, who), { code: 'forbidden' })
  const body = { supplier: 'seranking', version: 1, allowed: true, language: 'de', confirmed: true }
  for (const who of Object.values(w.programs)) {
    const reply = await w.shop.server.rest(who, 'POST', '/api/v1/operator/providers/programs', body)
    assert.ok([401, 403].includes(reply.status), reply.text)
  }
})

await test('an update keeps every agreement and opens nothing', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, epoch, upgrade } = await beforeMigration(
    resources,
    'supplier_consent.sql',
    'supplier_agreement_consent',
  )
  await db.query(
    `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
     SELECT $1,'selfhost',s,$2,ARRAY['keywordMetrics'],ARRAY['api'],'contract-'||s,$3,1,1 FROM unnest(ARRAY['dataforseo','seranking']) s`,
    [epoch, 'a'.repeat(64), 'e'.repeat(64)],
  )
  await db.query('COMMIT')
  const state = async () => {
    const rows = await db.query<Values>('SELECT * FROM billing.supplier_agreement ORDER BY supplier')
    const open = await db.query<{ open: boolean }>(
      `SELECT billing.agreement_covers('selfhost',s,$1,'keywordMetrics',u) AS open
       FROM unnest(ARRAY['dataforseo','seranking']) s, unnest(ARRAY['api','mcp']) u ORDER BY s,u`,
      ['a'.repeat(64)],
    )
    return [rows.rows, open.rows.map((row) => row.open)]
  }
  const before = await state()
  assert.deepEqual(before[1], [true, false, true, false])
  await upgrade('next')
  assert.deepEqual(await state(), before)
})

await test('keywords say who measured them, and withheld values say why', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const ids = await w.shop.add(['hochbeet', 'kompost'])
  assert.ok((await w.allow('dataforseo')).ok)
  await w.person(ids, 1)
  assert.equal(w.stub.paid().length, 1)
  const asked = w.stub.asked()[0]?.[0]
  const rows = new Map(['hochbeet', 'kompost'].map((phrase, i) => [phrase, ids[i] ?? assert.fail()]))
  const gap = rows.get(asked ?? '') ?? assert.fail()
  const known = [...rows.values()].find((id) => id !== gap) ?? assert.fail()
  const list = async () => {
    const all = { view: 'rows', fields: ['volume'], sort: 'phrase' }
    const query = '?fields[]=volume&sort=phrase'
    const found = await w.read('/keywords' + query, 'keywords_list', all)
    const items = found.data.items as Values[]
    return { ...found, by: (id: string) => items.find((row) => row.id === id) ?? assert.fail() }
  }

  await suite.test('a gap without the consent is null with its reason', async () => {
    const { row, missing, origin } = await w.word(gap)
    assert.equal(origin, undefined)
    assert.partialDeepStrictEqual(row, { volume: null, difficulty: null, measuredAt: null })
    assert.match(shut(missing, 'keyword.volume')?.next ?? '', /SE Ranking/)
    const rest = await w.word(known)
    assert.equal(rest.origin, 'dataforseo')
    assert.equal(rest.row.scale, 'dataforseo')
    assert.ok(!('metricsOrigin' in rest.row) && !shut(rest.missing, 'keyword.volume'))
    const { by, missing: why } = await list()
    assert.equal(by(gap).volume, null)
    assert.ok(shut(why, 'items.volume'))
  })
  await suite.test('the same goes for figures from a research', async () => {
    const [idea = assert.fail()] = await w.shop.add(['laube'])
    const { rowCount } = await w.t.admin.query(
      `INSERT INTO data.supplier_idea(workspace_id,market,language,key,supplier,volume,trend,measured_at,account_hash)
       SELECT k.workspace_id,k.market,k.language,data.rank_fold(k.normalized),'seranking',700,'[]',m.observed_at,m.account_hash
       FROM data.keyword k CROSS JOIN (SELECT observed_at,account_hash FROM data.supplier_metric LIMIT 1) m WHERE k.id=$1`,
      [idea],
    )
    assert.equal(rowCount, 1)
    const held = await w.word(idea)
    assert.equal(held.row.volume, null)
    assert.match(shut(held.missing, 'keyword.volume')?.next ?? '', /SE Ranking/)
    assert.ok((await w.allow('seranking')).ok)
    const open = await w.word(idea)
    assert.partialDeepStrictEqual(open.row, { volume: 700, metricsOrigin: 'seranking' })
    assert.ok(!shut(open.missing, 'keyword.volume'))
    assert.ok((await w.allow('seranking', false)).ok)
  })
  await suite.test('with it the value names the other supplier once', async () => {
    assert.ok((await w.allow('seranking')).ok)
    const { row, missing, origin } = await w.word(gap)
    assert.equal(origin, 'seranking' === row.metricsOrigin ? 'dataforseo' : assert.fail())
    assert.partialDeepStrictEqual(row, { volume: 900, scale: 'seranking' })
    assert.ok(!shut(missing, 'keyword.volume'))
    const { by, origin: frame } = await list()
    assert.equal(frame, 'dataforseo')
    // The origin stays with a figure even if a program asks for the figure only.
    assert.deepEqual(by(gap), {
      ...{ id: gap, volume: 900, metricsOrigin: 'seranking', scale: 'seranking' },
    })
    assert.ok(!('metricsOrigin' in by(known)))
  })
  await suite.test('where the second one leads, the first never stands in for it', async () => {
    await w.lead('seranking')
    await w.person([known])
    const open = await w.word(known)
    assert.equal(open.origin, 'seranking')
    assert.partialDeepStrictEqual(open.row, { volume: 900, scale: 'seranking' })
    assert.ok(!('metricsOrigin' in open.row))
    assert.ok((await w.allow('seranking', false)).ok)
    const { row, data, missing } = await w.word(known)
    assert.partialDeepStrictEqual(row, { volume: null, difficulty: null })
    assert.deepEqual(data.metrics, [])
    assert.ok(shut(missing, 'keyword.volume'))
    const summary = await w.read('/keywords/insights/summary', 'keywords_list', { view: 'summary' })
    assert.ok(shut(summary.missing, 'volume'))
    // The app still shows it, and the other direction holds too.
    assert.ok((await w.allow('dataforseo', false)).ok)
    assert.ok((await w.allow('seranking')).ok)
    assert.equal((await w.word(known)).row.volume, 900)
  })
  await suite.test('what an old key bought stays closed after a new consent', async () => {
    assert.ok((await w.settings.save(w.owner, { ...second, version: 1, secret: seRankingKey + '1' })).ok)
    assert.ok((await w.allow('seranking', true, 2)).ok)
    const { row, missing } = await w.word(known)
    assert.equal(row.volume, null)
    assert.ok(shut(missing, 'keyword.volume'))
  })
  await suite.test('another website never answers', async () => {
    const { b } = w.t.fixture
    const reply = await w.shop.server.rest(w.programs.api, 'GET', `/api/v1/sites/${b}/keywords/${known}`)
    assert.equal(reply.status, 404)
  })
})

await test('what is held back follows the same websites as what is shown', async () => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const { org, customerA, customerB, b } = w.t.fixture
  // A second website of the same customer buys. The profile of a domain belongs to the customer.
  const sister = randomUUID() as typeof w.a
  await w.t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garten-shop.example')`,
    [sister, org, customerA],
  )
  const domain = 'garten.example'
  const orders = supplierDomainService(w.t.app)
  const parts = ['overview', 'keywords'] as const
  const { second: terms } = await orders.quote(w.owner, sister, { domain, market: 'DE', parts })
  const { id, priceVersion, maximumCents } = terms ?? assert.fail()
  const agreed = { id, priceVersion, maximumCents, confirmed: true }
  await orders.confirm(w.owner, sister, randomUUID(), agreed)
  await w.drain()
  const view = { view: 'second_source', domain, market: 'DE' }
  const own = () => w.read(`/domains/${domain}/second-source?market=DE`, 'domains_get', view)
  // A website of another customer in the same organization.
  const stranger = await w.shop.server.connect('api', { sites: [b], customer: customerB })
  const foreign = async () => {
    const path = `/api/v1/sites/${b}/domains/${domain}/second-source?market=DE`
    const found = at(await w.shop.server.rest(stranger, 'GET', path))
    assert.partialDeepStrictEqual(found.data, { totals: null, keywords: null })
    assert.deepEqual(found.missing, [
      { fields: ['totals', 'keywords', 'rivals', 'history'], reason: 'not_measured' },
    ])
  }
  const unmeasured = { fields: ['rivals', 'history'], reason: 'not_measured' }
  const closed = await own()
  assert.deepEqual(shut(closed.missing, 'totals')?.fields, ['totals', 'keywords'])
  assert.deepEqual(closed.missing[1], unmeasured)
  await foreign()

  assert.ok((await w.allow('seranking')).ok)
  const open = await own()
  assert.partialDeepStrictEqual(open.data, { totals: { organic: { keywords: 21 } } })
  assert.deepEqual(open.missing, [unmeasured])
  await foreign()

  // A newer list of the sister that stays closed hides nothing of an older one that is open.
  await w.t.admin.query(
    `INSERT INTO data.supplier_domain SELECT (jsonb_populate_record(d,jsonb_build_object(
       'workspace_id',$1::uuid,'task_id',gen_random_uuid(),'observed_at',d.observed_at-1000))).*
     FROM data.supplier_domain d WHERE d.workspace_id=$2 AND d.part='overview'`,
    [w.a, sister],
  )
  await w.t.admin.query('UPDATE data.supplier_domain SET account_hash=NULL WHERE workspace_id=$1', [
    sister,
  ])
  const mixed = await own()
  assert.partialDeepStrictEqual(mixed.data, { totals: { organic: { keywords: 21 } }, keywords: null })
  assert.deepEqual(shut(mixed.missing, 'keywords')?.fields, ['keywords'])
  assert.deepEqual(mixed.missing[1], unmeasured)
})
await test('domains and backlinks of the second supplier are a view of their own', async () => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const { app } = w.t
  const domain = 'garten.example'
  const parts = ['overview', 'keywords', 'competitors', 'history'] as const
  const quote = await supplierDomainService(app).quote(w.owner, w.a, { domain, market: 'DE', parts })
  const terms = quote.second ?? assert.fail()
  const agreed = ({ id, priceVersion, maximumCents }: typeof terms | typeof priced) => ({
    ...{ id, priceVersion, maximumCents, confirmed: true },
  })
  const priced = await linkDataService(app).quote(w.owner, w.a, {
    ...{ domain, parts: ['summary', 'links', 'domains', 'anchors', 'history'], limit: 100 },
  })
  await supplierDomainService(app).confirm(w.owner, w.a, randomUUID(), agreed(terms))
  await linkDataService(app).confirm(w.owner, w.a, randomUUID(), agreed(priced))
  await w.drain()
  const view = { view: 'second_source', domain }
  const figuresOf = () =>
    w.read(`/domains/${domain}/second-source?market=DE`, 'domains_get', { ...view, market: 'DE' })
  const linksOf = (more: Values = {}) =>
    w.read(
      '/backlinks/second-source?' +
        new URLSearchParams({ domain, ...(more as Record<string, string>) }).toString(),
      'backlinks_get',
      { ...view, ...more },
    )
  const closed = await figuresOf()
  assert.partialDeepStrictEqual(closed.data, { totals: null, keywords: null, rivals: null })
  assert.deepEqual(shut(closed.missing, 'totals')?.fields, ['totals', 'keywords', 'rivals', 'history'])
  assert.equal(closed.origin, undefined)
  const exportLinks = () =>
    w.shop.server.rest(
      w.programs.api,
      'GET',
      `/api/v1/sites/${w.a}/backlinks/export?type=second_source&part=links&format=json&domain=${domain}&search=ref.example%2F99`,
    )
  const exportAnchors = () =>
    w.shop.server.call(w.programs.mcp, 'backlinks_site_read', {
      site: w.a,
      view: 'export',
      type: 'second_source',
      part: 'anchors',
      domain,
      search: 'shop',
    })
  const none = await linksOf()
  assert.partialDeepStrictEqual(none.data, { totals: null, links: null, scale: null })
  assert.ok(shut(none.missing, 'links'))
  // The consent for the first supplier changes nothing about it.
  assert.ok((await w.allow('dataforseo')).ok)
  assert.ok(shut((await figuresOf()).missing, 'totals'))
  for (const request of [exportLinks, exportAnchors])
    assert.equal((await request()).body.error, 'not_shared')

  assert.ok((await w.allow('seranking')).ok)
  const open = await figuresOf()
  assert.equal(open.origin, 'seranking')
  assert.deepEqual(open.missing, [])
  assert.partialDeepStrictEqual(open.data, {
    totals: { organic: { keywords: 21, traffic: 203 }, paid: { keywords: 2, traffic: 12 } },
    keywords: {
      ...{ total: 1, skipped: 0 },
      rows: [{ keyword: 'garden', position: 4, previousPosition: 6, volume: 22400, traffic: 836 }],
    },
    rivals: {
      ...{ total: 1, skipped: 0 },
      rows: [{ domain: 'other.example', commonKeywords: 1076, traffic: 291 }],
    },
    history: {
      skipped: 0,
      // A month the supplier left out has a reason, never just an empty figure.
      months: [
        { month: '2025-11-01', missing: null },
        { month: '2025-12-01', keywords: null, traffic: null, missing: 'unavailable' },
        { month: '2026-01-01', missing: null },
      ],
    },
  })
  const links = await linksOf()
  assert.partialDeepStrictEqual(links, { origin: 'seranking', missing: [] })
  assert.partialDeepStrictEqual(links.data, {
    ...{ scale: 'seranking', totals: { links: 12000, linkingDomains: 3 } },
    links: { total: 100, skipped: 0, next: 5 },
    domains: { rows: [{ domain: 'ref.example', links: 12, firstSeen: '2019-02-22' }] },
  })
  assert.equal(typeof (links.data.totals as Values).inlinkRank, 'number')
  const saved = at(await exportLinks()).data
  assert.equal(saved.rows, 1)
  const anchors = at(await exportAnchors()).data
  assert.equal(anchors.rows, 1)
  const download = () =>
    w.shop.server.rest(w.programs.api, 'GET', `/api/v1/sites/${w.a}/exports/${String(saved.id)}`)
  const browser = (file = saved) =>
    w.shop.server.request(String(file.url), { headers: { cookie: 'owner' } })
  assert.partialDeepStrictEqual((await download()).body, [{ from: 'https://ref.example/99' }])
  assert.partialDeepStrictEqual(await (await browser()).json(), [{ from: 'https://ref.example/99' }])
  const one = await linksOf({ part: 'links' })
  const page = one.data.links as { rows: Values[]; next: number; listId: string }
  const continued = await linksOf({ part: 'links', skip: page.next })
  assert.match(page.listId, /^[0-9a-f]{64}$/)
  assert.equal((continued.data.links as Values).listId, page.listId)
  assert.deepEqual([page.rows.length, page.next, one.data.domains], [50, 50, null])
  assert.partialDeepStrictEqual(page.rows[0], {
    ...{ inlinkRank: 37, alsoFirst: false, title: 'Garden links', nofollow: false },
    ...{ firstSeen: '2021-11-05', lastVisited: '2023-06-01' },
  })
  // Without the area the view is closed like every other one.
  const rights = presetRights('view')
  delete rights.domains
  const narrow = await w.shop.server.connect('api', { rights })
  const path = `/api/v1/sites/${w.a}/domains/${domain}/second-source?market=DE`
  assert.equal((await w.shop.server.rest(narrow, 'GET', path)).status, 403)
  assert.ok((await w.allow('seranking', false)).ok)
  assert.equal((await exportAnchors()).body.error, 'not_shared')
  assert.equal((await download()).status, 404)
  assert.equal((await browser()).status, 404)
  assert.ok((await w.allow('seranking')).ok)
  assert.equal((await browser()).status, 200)
  // Rows from before the account was kept stay in the app.
  await w.t.admin.query('UPDATE data.supplier_domain SET account_hash=NULL')
  assert.ok(shut((await figuresOf()).missing, 'totals'))
  await w.shop.server.end(w.programs.api)
  assert.equal((await browser()).status, 404)
  assert.equal((await browser(anchors)).status, 200)
  assert.ok((await w.settings.save(w.owner, { ...second, version: 1, secret: seRankingKey + '1' })).ok)
  assert.ok((await w.allow('seranking', true, 2)).ok)
  assert.equal((await browser(anchors)).status, 404)
})

await test('a read-only connection can export links until its read right is withdrawn', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, a, owner, shop, allow, drain, stub } = await world(resources)
  const service = linkDataService(t.app)
  const domain = 'garten.example'
  const { id, priceVersion, maximumCents } = await service.quote(owner, a, {
    domain,
    parts: ['links'],
    limit: 100,
  })
  await service.confirm(owner, a, randomUUID(), { id, priceVersion, maximumCents, confirmed: true })
  await drain()
  assert.ok((await allow('seranking')).ok)
  const { server } = shop
  const reader = await server.connect('api', { rights: presetRights('view') })
  const path = `/api/v1/sites/${a}/backlinks/export?type=second_source&part=links&format=json&domain=${domain}`
  const create = async () => at(await server.rest(reader, 'GET', path)).data
  const download = (file: Values) => server.request(String(file.url), { headers: { cookie: 'owner' } })
  const first = await create()
  assert.equal(first.rows, 100)
  const opened = await server.rest(reader, 'GET', `/api/v1/sites/${a}/exports/${String(first.id)}`)
  assert.partialDeepStrictEqual(opened.body, [{ from: 'https://ref.example/0' }])
  assert.equal((await download(first)).status, 200)
  const next = await create()
  await t.admin.query(
    "DELETE FROM app.grant_right WHERE grant_id=$1 AND area='backlinks' AND need='read'",
    [reader.connection.id],
  )
  assert.equal((await download(next)).status, 404)
  assert.equal((await server.rest(reader, 'GET', path)).status, 403)
  assert.equal(stub.paid().length, 1)
})

await test('with one supplier nothing changes', async () => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources, false)
  assert.deepEqual(await w.consent(), [false, undefined])
  assert.ok((await w.allow(undefined)).ok)
  assert.equal((await w.allow('seranking')).ok, false)
  const [id = assert.fail()] = await w.shop.add(['hochbeet'])
  const { items, state } = await w.shop.preview(w.programs.api, { keywordIds: [id] })
  assert.deepEqual(
    items.map(({ item }) => item),
    ['keyword_metrics'],
  )
  assert.equal(state, 'needs_approval')
  await w.person([id])
  const found = await w.word(id)
  assert.equal(found.row.volume, 40)
  assert.ok(!('origin' in found) || found.origin === undefined)
  for (const name of ['metricsOrigin', 'scale']) assert.ok(!(name in found.row))
  const list = await w.read('/keywords', 'keywords_list', { view: 'rows' })
  assert.ok(!JSON.stringify(list).includes('dataforseo'))
  const view = await w.read('/domains/garten.example/second-source?market=DE', 'domains_get', {
    ...{ view: 'second_source', domain: 'garten.example', market: 'DE' },
  })
  assert.equal(view.missing[0]?.reason, 'not_configured')
  assert.equal(w.stub.requests.length, 0)
})

await test('programs buy from both suppliers inside one price and one budget', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const { shop, programs } = w
  const { api, mcp } = programs
  const refused = async (who: Program, input: object) => {
    const { status, body, text } = await shop.ask(
      ...([who, '/keywords/data/preview', 'keyword_data_preview', input] as const),
    )
    return { code: [status, body.error, body.reason], text }
  }
  assert.ok((await w.allow('dataforseo')).ok)
  for (const who of [api, mcp]) await shop.agree(who)

  await suite.test('without the consent the second one takes no part', async () => {
    const keywordIds = await shop.add(['zaun'])
    const { items, state } = await shop.preview(api, { keywordIds })
    assert.deepEqual([items.map(({ item }) => item), state], [['keyword_metrics'], 'ready'])
    await w.lead('seranking')
    for (const who of [api, mcp]) {
      const { code, text } = await refused(who, { keywordIds })
      assert.deepEqual(code, [403, 'not_shared', 'consent_missing'])
      if (who === mcp) assert.match(text, /SE Ranking/)
      else assert.match(text, /"path":"supplier"/)
    }
    await w.lead('dataforseo')
    assert.equal(w.stub.requests.length, 0)
  })
  assert.ok((await w.allow('seranking')).ok)
  const spent = ({ total }: { total: { chargedCents: number; reservedCents: number } }) =>
    total.chargedCents + total.reservedCents
  await suite.test('one preview, one confirmation, two receipts', async () => {
    for (const [i, who] of [api, mcp].entries()) {
      const keywordIds = await shop.add([`hochbeet ${i}`, `kompost ${i}`])
      const offer = await shop.preview(who, { keywordIds })
      const [plain, extra, ...none] = offer.items
      assert.ok(plain && extra && !none.length)
      assert.partialDeepStrictEqual(extra, {
        ...{ item: 'second_source', quantity: 2, cents: 2, note: lineNotes.second_source },
        unitPrice: '0.009',
      })
      assert.equal(offer.maximumCents, plain.cents + extra.cents)
      assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'supplier' })
      const before = (await shop.budget(who)).budget ?? assert.fail()
      const paid = w.stub.paid().length
      const done = await shop.confirm(who, offer.previewId)
      assert.deepEqual([done.state, done.runs.length], ['accepted', 2])
      // The same confirmation again buys nothing.
      assert.deepEqual((await shop.confirm(who, offer.previewId)).runs, done.runs)
      const after = (await shop.budget(who)).budget ?? assert.fail()
      assert.equal(spent(after) - spent(before), offer.maximumCents)
      const { rows } = await w.t.admin.query<{ id: string }>(
        'SELECT id FROM data.discovery_task WHERE id=ANY($1::uuid[])',
        [done.runs],
      )
      assert.equal(rows.length, 1)
      for (const run of done.runs) if (run !== rows[0]?.id) await shop.deliver(run, answering(0))
      await w.drain()
      assert.equal(w.stub.paid().length, paid + 1)
      assert.equal(w.stub.asked().at(-1)?.length, 1)
      const ended = await shop.confirm(who, offer.previewId)
      // The first supplier did not know one of them, the second one did.
      assert.equal(ended.state, 'incomplete')
      assert.ok(ended.chargedCents !== null && ended.chargedCents <= offer.maximumCents)
      const run = at(await shop.server.call(mcp, 'runs_get', { runId: rows[0]?.id }))
      assert.equal(run.data.state, 'completed')
      const again = await shop.preview(who, { keywordIds })
      assert.deepEqual([again.state, again.reused.count, again.items], ['nothing_to_buy', 2, []])
    }
  })
  await suite.test('a budget that covers only one part asks a person', async () => {
    const tight = await shop.server.connect('api')
    const keywordIds = await shop.add(['laube', 'teich'])
    const { items, maximumCents } = await shop.preview(tight, { keywordIds })
    assert.equal(items.length, 2)
    await shop.agree(tight, { perPurchaseCents: maximumCents - 1 })
    const offer = await shop.preview(tight, { keywordIds })
    assert.deepEqual([offer.state, offer.reason], ['needs_approval', 'per_purchase'])
  })
  await suite.test('new phrases and a leading second supplier', async () => {
    await w.lead('seranking')
    assert.ok((await w.allow('dataforseo', false)).ok)
    const offer = await shop.preview(api, { phrases: ['gartenweg'], market: 'DE', language: 'de' })
    assert.deepEqual([offer.items.map(({ item }) => item), offer.state], [['second_source'], 'ready'])
    assert.partialDeepStrictEqual(offer, { supplierUsd: null, newKeywords: 1 })
    const done = await shop.confirm(api, offer.previewId)
    assert.equal(done.runs.length, 1)
    await w.drain()
    const found = await w.read('/keywords?search=gartenweg', 'keywords_list', {
      view: 'rows',
      search: 'gartenweg',
    })
    assert.partialDeepStrictEqual((found.data.items as Values[])[0], { volume: 900 })
  })
  await suite.test('a consent that ends stops what is priced and what is ordered', async () => {
    const priced = await shop.preview(api, { keywordIds: await shop.add(['pflaster']) })
    const ordered = await shop.preview(api, { keywordIds: await shop.add(['kiesweg']) })
    const { runs } = await shop.confirm(api, ordered.previewId)
    assert.ok((await w.allow('seranking', false)).ok)
    const paid = w.stub.paid().length
    const reply = await shop.send(api, '/purchases', { previewId: priced.previewId })
    assert.deepEqual([reply.status, ...cause(reply)], [403, ...unconfirmed])
    await w.drain()
    assert.equal(w.stub.paid().length, paid)
    const { rows } = await w.t.admin.query<Values>(
      'SELECT charged_cents::int AS charged FROM data.discovery_task WHERE id=$1',
      [runs[0]],
    )
    assert.ok(!rows[0]?.charged)
  })
  await suite.test('domains and links are bought in the app only', async () => {
    for (const path of ['domains/quotes/data', 'links/quotes/data', 'keywords/quotes/data']) {
      const url = `/api/v1/workspaces/${w.a}/${path}`
      const { status } = await shop.server.rest(api, 'POST', url, {})
      assert.ok([400, 401, 403, 404].includes(status), path)
    }
  })
})

await test('more keywords for a research come from the supplier that leads', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const { shop, programs, stub } = w
  const { api, mcp } = programs
  const idea = (keyword: string, volume: number) => ({
    ...{ keyword, volume, cpc: 1.2, competition: 0.41, difficulty: 35 },
    ...{ intents: ['C'], serp_features: [], history_trend: null },
  })
  stub.ideas = { Kaffeemaschine: [idea('kaffeemaschine test', 900), idea('kaffeemaschine leise', 700)] }
  await w.research()
  const ask = (who: Program, methods: string[]) =>
    shop.ask(...([who, '/research-runs/1/orders/preview', 'research_preview'] as const), {
      ...(who === mcp && { action: 'research', run: 1 }),
      data: 'related',
      methods,
      rows: 10,
    })
  const price = async (who: Program, methods: string[]) =>
    shop.data(PurchasePreview, await ask(who, methods))
  const found = () => w.read('/research-runs/1/keywords', 'research_get', { view: 'keywords', run: 1 })
  assert.ok((await w.allow('dataforseo')).ok)
  for (const who of [api, mcp]) await shop.agree(who)

  await suite.test('while the first one leads it stays the seller', async () => {
    assert.ok((await w.allow('seranking')).ok)
    for (const who of [api, mcp]) {
      const { items, state, supplierUsd } = await price(who, ['related'])
      assert.deepEqual([items.map(({ item }) => item), state], [['related_searches'], 'ready'])
      assert.ok(supplierUsd)
    }
    assert.equal((await found()).origin, 'dataforseo')
    assert.ok((await w.allow('seranking', false)).ok)
  })
  await suite.test('without its consent the answer names it and nobody takes its place', async () => {
    await w.lead('seranking', 'keywordDiscovery')
    for (const who of [api, mcp]) {
      const reply = await ask(who, ['related'])
      assert.deepEqual(cause(reply), unconfirmed)
      if (who === mcp) assert.match(reply.text, /SE Ranking/)
    }
    assert.equal(stub.askedIdeas().length, 0)
  })
  await suite.test('one price in euros, one confirmation, one request', async () => {
    assert.ok((await w.allow('seranking')).ok)
    for (const [who, method] of [
      [api, 'related'],
      [mcp, 'ideas'],
    ] as const) {
      const offer = await price(who, [method])
      assert.partialDeepStrictEqual(offer, {
        ...{ state: 'ready', payer: 'supplier', supplierUsd: null },
        items: [{ item: 'second_source', quantity: 10, cents: offer.maximumCents }],
      })
      assert.ok(offer.maximumCents > 0)
      const asked = stub.askedIdeas().length
      const before = (await shop.budget(who)).budget ?? assert.fail()
      const done = await shop.confirm(who, offer.previewId)
      assert.deepEqual([done.state, done.runs.length], ['accepted', 1])
      assert.deepEqual((await shop.confirm(who, offer.previewId)).runs, done.runs)
      const after = (await shop.budget(who)).budget ?? assert.fail()
      assert.equal(after.total.reservedCents - before.total.reservedCents, offer.maximumCents)
      // Another program sees that it is on its way.
      const other = await price(who === api ? mcp : api, [method])
      assert.deepEqual([other.state, other.running], ['nothing_to_buy', done.runs])
      await w.drain()
      assert.equal(stub.askedIdeas().length, asked + 1)
      const ended = await shop.confirm(who, offer.previewId)
      assert.equal(ended.state, 'delivered')
      assert.ok(ended.chargedCents !== null && ended.chargedCents <= offer.maximumCents)
      const run = at(await shop.server.call(mcp, 'runs_get', { runId: done.runs[0] }))
      assert.equal(run.data.state, 'completed')
      const again = await price(who, [method])
      assert.deepEqual([again.state, again.reused.count], ['nothing_to_buy', 1])
      assert.ok(again.reused.oldestAt)
    }
    const { origin, data } = await found()
    assert.equal(origin, 'seranking')
    assert.ok((data.items as Values[]).some((row) => row.volume === 900))
  })
  await suite.test('a budget that is too small asks a person, who buys the same', async () => {
    const tight = await shop.server.connect('api')
    const waiting = await price(tight, ['suggestions'])
    assert.equal(waiting.state, 'needs_approval')
    const asked = await shop.confirm(tight, waiting.previewId)
    const number = asked.approval?.number ?? assert.fail()
    assert.ok((await w.allow('seranking', false)).ok)
    await assert.rejects(w.people.price(w.owner, w.a, number), {
      ...{ code: 'not_shared' },
      details: { reason: 'consent_missing', fields: [{ path: 'supplier', issue: 'custom' }] },
    })
    assert.ok((await w.allow('seranking')).ok)
    const { offerId, preview } = await w.people.price(w.owner, w.a, number)
    assert.equal(preview.items[0]?.item, 'second_source')
    const { maximumCents, supplierUsd } = preview
    assert.ok(offerId)
    const consent = { offerId, maximumCents, supplierUsd, confirmed: true as const }
    assert.equal((await w.people.approve(w.owner, w.a, number, consent)).state, 'accepted')
  })
  await suite.test('a consent that ends stops the price and the order', async () => {
    const paid = stub.askedIdeas().length
    // The purchase of the person before is still waiting for the worker.
    const offer = await price(mcp, ['suggestions', 'related'])
    assert.equal(offer.state, 'nothing_to_buy')
    assert.ok((await w.allow('seranking', false)).ok)
    await w.drain()
    assert.equal(stub.askedIdeas().length, paid)
  })
})
