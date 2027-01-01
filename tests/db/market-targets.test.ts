// Lists of a folder, page or host name stay apart from the lists of the whole domain
// (market_targets.sql): no merged entries, no losses, no figures, their own rights.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { SaveDocument } from '@crawlfoundry/contracts/documents'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { work, type Principal } from '@crawlfoundry/database'
import { linkCheckService } from '@crawlfoundry/core/link-checks'
import { setup } from '../setup.ts'
import { market } from './market-channel-fixture.ts'
import {
  date,
  folder,
  isLinks,
  openDocuments,
  saveBody,
  saveTarget,
  type TargetType,
} from './market-targets-fixture.ts'

const domain = 'garten.example'
const types = ['targetKeywords', 'targetPages', 'targetReferrers', 'targetLinks'] as const
const groupOf = (type: TargetType) => (isLinks(type) ? 'backlinks' : 'keywords')
async function system() {
  const t = await setup()
  await openDocuments(t)
  const profile = domainProfileService(t.app)
  const read = (
    type: TargetType,
    target = folder('/blog'),
    who: Principal = t.fixture.owner,
    site = t.fixture.a,
  ) => profile.target(who, site, { domain, group: groupOf(type), market, target })
  const ids = async (...args: Parameters<typeof read>) =>
    (await read(...args)).documents.map((d) => d.id)
  return Object.assign(t, { profile, read, ids })
}

await test('a list of a folder changes nothing about the domain', async () => {
  await using t = await system()
  const { a, owner } = t.fixture
  await saveBody(t, a, 'domainSnapshot', 3, {
    origin: 'snapshot',
    depth: 100,
    total: 2,
    rows: ['rosen', 'tulpen'].map((phrase) => ({
      phrase,
      organic: [{ position: 4, url: 'https://garten.example/' + phrase }],
    })),
  })
  await saveBody(t, a, 'marketLinks', 3, {
    origin: 'snapshot',
    total: 1,
    links: [
      {
        from: 'https://eins.example/',
        to: 'https://garten.example/',
        follow: null,
        anchor: null,
        first: null,
        lost: null,
      },
    ],
  })
  const whole = async () => ({
    entities: (await t.admin.query('SELECT * FROM data.domain_entity ORDER BY kind,key'))
      .rows as unknown[],
    metrics: (await t.admin.query('SELECT * FROM data.domain_metric ORDER BY metric,day'))
      .rows as unknown[],
    keywords: await t.profile.modules(owner, a, { domains: [domain], group: 'keywords', market }),
    links: (await backlinkService(t.app).view(owner, a, { domain, span: 30 })).modules.links,
    states: (await t.profile.status(owner, a, { domain, group: 'keywords', market })).modules,
  })
  const before = await whole()
  assert.ok(before.entities.length === 3 && before.links)
  for (const type of types) await saveTarget(t, type, folder('/blog'))
  assert.deepEqual(await whole(), before)
  // Working the lists out again does not take them in either.
  await t.admin.query('SELECT data.domain_rebuild(id) FROM data.domain_profile')
  assert.equal((await whole()).entities.length, 3)
})

await test('each part of a domain keeps its own newest list', async () => {
  await using t = await system()
  const { a, owner } = t.fixture
  const older = await saveTarget(t, 'targetKeywords', folder('/blog'), { ago: 2 })
  const blog = await saveTarget(t, 'targetKeywords', folder('/blog'))
  const shop = await saveTarget(t, 'targetKeywords', folder('/shop'))
  const page = await saveTarget(t, 'targetKeywords', { scope: 'page', path: '/blog' })
  const host = await saveTarget(t, 'targetKeywords', { scope: 'host', path: '' })
  assert.deepEqual(await t.ids('targetKeywords'), [blog])
  assert.deepEqual(await t.ids('targetKeywords', folder('/shop')), [shop])
  assert.deepEqual(await t.ids('targetKeywords', { scope: 'page', path: '/blog' }), [page])
  assert.deepEqual(await t.ids('targetKeywords', { scope: 'host', path: '' }), [host])
  assert.deepEqual(await t.ids('targetKeywords', folder('/Blog')), [])
  const { observations } = await t.profile.observations(owner, a, { domain, group: 'keywords' })
  assert.equal(observations.length, 5)
  assert.deepEqual(observations.find((o) => o.documentId === older)?.target, folder('/blog'))

  // Old lists go per part: ten newer ones of the same folder, never of another one.
  await t.admin.query('DELETE FROM data.document')
  await t.admin.query('DELETE FROM data.domain_observation')
  for (let n = 0; n < 11; n++) await saveTarget(t, 'targetKeywords', folder('/blog'), { ago: 200 + n })
  const lone = await saveTarget(t, 'targetKeywords', folder('/shop'), { ago: 300 })
  await t.admin.query('SELECT data.domain_maintain()')
  const kept = await t.admin.query<{ id: string }>('SELECT id FROM data.document')
  assert.equal(kept.rows.length, 11)
  assert.ok(kept.rows.some((row) => row.id === lone))
})

await test('an order of one folder is not the state of the domain or of another folder', async () => {
  await using t = await system()
  const { a, org, customerA, owner } = t.fixture
  const open = (path: string, state: 'queued' | 'failed') => {
    const now = Date.now()
    const done = state === 'failed'
    return t.admin.query(
      `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
         access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,failure,price,price_version,
         created_at,expires_at,accepted_at,settled_at,charged)
       VALUES ($1,$2,$3,$4,$5,'fixture','x','x','x',$6,$7,$8,'marketLinks',$9,$10,6,1,$11,$12,$11,$13,$14)`,
      [
        randomUUID(),
        a,
        org,
        customerA,
        t.epoch,
        'e'.repeat(64),
        path === '/blog' ? 'a'.repeat(64) : 'b'.repeat(64),
        JSON.stringify({
          selection: { kind: 'marketLinks', domain, market, from: date(), to: date(), page: 1 },
          report: { type: 'targetLinks', target: folder(path) },
          simulated: true,
        }),
        state,
        done ? 'rejected' : null,
        now,
        now + 600000,
        done ? now : null,
        done ? 0 : null,
      ],
    )
  }
  await open('/blog', 'queued')
  await open('/shop', 'failed')
  const state = async (path: string) =>
    (await t.read('targetLinks', folder(path))).modules.find((m) => m.module === 'targetLinks')
  assert.equal((await state('/blog'))?.state, 'running')
  assert.partialDeepStrictEqual(await state('/shop'), {
    state: 'failed',
    reason: 'rejected',
    chargedCents: 0,
  })
  const read = await t.read('targetLinks', folder('/shop'), t.fixture.reader)
  assert.partialDeepStrictEqual(
    read.modules.find((m) => m.module === 'targetLinks'),
    {
      state: 'failed',
      reason: 'rejected',
      chargedCents: null,
      offered: false,
    },
  )
  assert.equal((await state('/other'))?.state, 'missing')
  const { modules } = await t.profile.status(owner, a, { domain, group: 'backlinks', market })
  assert.ok(modules.every((m) => m.state === 'missing'))
  const failures = await t.admin.query('SELECT FROM jobs.market_link_failures($1,$2)', [a, domain])
  assert.equal(failures.rowCount, 0)
})

await test('a page has no list of pages', async () => {
  await using t = await system()
  const { modules } = await t.read('targetKeywords', { scope: 'page', path: '/blog' })
  assert.deepEqual(
    modules.map((m) => m.module),
    ['targetKeywords'],
  )
})

await test('a free check accepts a stored folder link only for the matching scope', async () => {
  await using t = await system()
  const { owner, a } = t.fixture
  const target = folder('/blog')
  await saveTarget(t, 'targetLinks', target)
  const worker = await t.worker()
  try {
    await work.markSiteCrawl(worker, true)
    const checks = linkCheckService(t.app)
    const links = [{ from: 'https://quelle.example/', to: 'https://garten.example/blog/a' }]
    const request = { domain, selection: { kind: 'links' as const, links } }
    await assert.rejects(checks.start(owner, a, { ...request, target: folder('/shop') }), {
      code: 'not_found',
    })
    assert.equal((await checks.start(owner, a, { ...request, target })).check.counts.total, 1)
  } finally {
    await worker.close()
  }
})

await test('deleting a day takes its parts along, a named part goes alone', async () => {
  await using t = await system()
  const { a, owner, reader } = t.fixture
  const links = backlinkService(t.app)
  const blog = await saveTarget(t, 'targetLinks', folder('/blog'))
  const shop = await saveTarget(t, 'targetReferrers', folder('/shop'))
  const words = await saveTarget(t, 'targetKeywords', folder('/blog'))
  await saveBody(t, a, 'marketLinks', 0, { origin: 'snapshot', total: 0, links: [] })
  // The trash holds lists without an order under the ID of their document.
  const left = async () =>
    (
      await t.admin.query<{ id: string }>(
        'SELECT id FROM data.document WHERE id::text NOT IN (SELECT item FROM app.trash_entry)',
      )
    ).rows.map((row) => row.id)
  const one = { domain, date: date(), target: folder('/blog') }
  await assert.rejects(links.removeCheck(reader, a, one), { code: 'forbidden' })
  assert.equal((await links.removeCheck(owner, a, one)).removed, 1)
  assert.ok(!(await left()).includes(blog) && (await left()).includes(shop))
  await assert.rejects(links.removeCheck(owner, a, one), { code: 'not_found' })
  assert.equal((await links.removeCheck(owner, a, { domain, date: date() })).removed, 2)
  // Search lists are not backlinks.
  assert.deepEqual(await left(), [words])
})

await test('reading and exporting follow website, customer, module and release', async (suite) => {
  await using t = await system()
  const { a, b, c, org, customerA, owner, other, reader } = t.fixture
  const sibling = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garten-shop.example')`,
    [sibling, org, customerA],
  )
  const target = folder('/blog')
  const saved = new Map<TargetType, string>()
  for (const type of types) saved.set(type, await saveTarget(t, type, target))
  const both = (group: 'keywords' | 'backlinks') =>
    types.filter((type) => groupOf(type) === group).map((type) => saved.get(type)!)
  const exported = async (
    group: 'keywords' | 'backlinks',
    documents: string[],
    who: Principal = owner,
    site = a,
  ) => (await t.profile.exportDecision(who, site, { kind: 'targetList', group, documents })).allowed

  await suite.test('the customer shares a list, nobody else finds it', async () => {
    for (const type of ['targetKeywords', 'targetLinks'] as const) {
      const wanted = both(groupOf(type)).toSorted()
      assert.deepEqual((await t.ids(type)).toSorted(), wanted)
      assert.deepEqual((await t.ids(type, target, reader)).toSorted(), wanted)
      assert.deepEqual((await t.ids(type, target, owner, sibling)).toSorted(), wanted)
      assert.deepEqual(await t.ids(type, target, owner, b), [])
      assert.deepEqual(await t.ids(type, target, other, c), [])
      await assert.rejects(t.read(type, target, other, a), { code: 'not_found' })
    }
  })
  await suite.test('an export names only lists of its group and customer', async () => {
    assert.equal(await exported('keywords', both('keywords')), true)
    assert.equal(await exported('backlinks', both('backlinks')), true)
    assert.equal(await exported('keywords', both('backlinks')), false)
    assert.equal(await exported('keywords', [...both('keywords'), both('backlinks')[0]!]), false)
    assert.equal(await exported('keywords', [...both('keywords'), randomUUID()]), false)
    assert.equal(await exported('keywords', both('keywords'), owner, b), false)
  })
  await suite.test('a real purchase needs a release for another website', async () => {
    const id = await saveTarget(t, 'targetLinks', folder('/shop'), { simulated: false })
    assert.deepEqual(await t.ids('targetLinks', folder('/shop')), [id])
    assert.deepEqual(await t.ids('targetLinks', folder('/shop'), owner, sibling), [])
  })
  await suite.test('nobody saves such a list by hand', () => {
    for (const kind of ['targetReport', 'targetLinkReport'])
      assert.throws(() =>
        SaveDocument.parse({
          id: randomUUID(),
          title: 'Import',
          version: null,
          maximumCents: 0,
          body: {
            kind,
            domain,
            date: date(),
            market,
            partial: true,
            source: 'Import',
            report: {
              type: kind === 'targetReport' ? 'targetKeywords' : 'targetLinks',
              target,
              rows: [],
            },
          },
        }),
      )
  })
  await suite.test('a module that is off hides its lists everywhere', async () => {
    const off = (modules: string[]) =>
      t.admin.query(
        'UPDATE app.organization SET modules_version=modules_version+1,disabled_modules=$2 WHERE id=$1',
        [org, modules],
      )
    await off(['backlinks'])
    assert.equal((await t.ids('targetKeywords')).length, 2)
    await assert.rejects(t.read('targetLinks'), { code: 'forbidden' })
    await assert.rejects(exported('backlinks', both('backlinks')), { code: 'forbidden' })
    const { observations } = await t.profile.observations(owner, a, { group: 'keywords' })
    assert.ok(observations.length && observations.every((o) => !isLinks(o.module)))
    await off(['keywords'])
    assert.equal((await t.ids('targetLinks')).length, 2)
    await assert.rejects(t.read('targetKeywords'), { code: 'forbidden' })
  })
})

await test('kind and module of a list have to agree', async () => {
  await using t = await system()
  const report = { target: folder('/blog'), rows: [] }
  for (const [kind, type] of [
    ['targetReport', 'targetLinks'],
    ['targetLinkReport', 'targetKeywords'],
    ['domainReport', 'targetKeywords'],
  ])
    await assert.rejects(saveBody(t, t.fixture.a, kind!, 0, { report: { type, ...report } }), {
      code: '23514',
    })
  await assert.rejects(
    saveBody(t, t.fixture.a, 'targetReport', 0, { report: { type: 'targetPages', rows: [] } }),
    {
      code: '23514',
    },
  )
})
