import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Feature } from '@crawlfoundry/contracts/modules'
import { PreferencePatch } from '@crawlfoundry/contracts/settings'
import { HandoverCommand } from '@crawlfoundry/contracts/site-transfer'
import {
  addresses,
  changeModule,
  connectionOverview,
  dashboard,
  getModules,
  getSettings,
  organizationService,
  requireOperator,
  updateSettings,
} from '@crawlfoundry/core'
import { deliverMail, mailKey } from '@crawlfoundry/core/mail'
import { mail } from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { selfhost } from './area-run-fixture.ts'
import { boughtKeyword } from './bought-fixture.ts'

type System = Pick<TestSystem, 'app' | 'admin' | 'fixture'>
async function session(t: System, person: 'owner' | 'other' | 'editor') {
  const actor = t.fixture[person]
  const id = person === 'other' ? t.fixture.foreignOrg : t.fixture.org
  const { directory } = await dashboard(t.app, actor)
  const org = directory?.organizations.find((row) => row.organizationId === id)
  assert.ok(org)
  return { actor: { ...actor, expectedAccess: org.accessRevision }, id, revision: org.revision }
}

function owners(t: System) {
  const key = randomBytes(32)
  const service = organizationService(t.app, key, undefined, 'https://studio.example')
  const party =
    (person: 'owner' | 'other' | 'editor') =>
    async (change: unknown, visitor: string = person) => {
      const { actor, id, revision } = await session(t, person)
      return service.handover(actor, id, HandoverCommand.parse({ revision, change }), visitor)
    }
  const source = party('owner')
  const target = party('other')
  const check = async () => {
    const review = await source({ action: 'check', workspaceId: t.fixture.a })
    assert.equal(review.action, 'check')
    return review
  }
  const create = async (email?: string) => {
    const result = await source({ action: 'create', scope: (await check()).scope, email })
    assert.equal(result.action, 'create')
    return result
  }
  const inspect = async (code: string) => {
    const reply = await target({ action: 'inspect', code })
    assert.equal(reply.action, 'inspect')
    const { blockers, ...seen } = reply
    assert.deepEqual(blockers, [])
    return seen
  }
  const claim = async (customerId: string | null = t.fixture.customerC) => {
    const { code, link } = await create()
    const seen = await inspect(link)
    const reply = await target({ ...seen, action: 'claim', code, customerId })
    assert.equal(reply.action, 'claim')
    return { ...seen, action: 'confirm', confirmed: true, recipient: reply.recipient }
  }
  return { source, target, editor: party('editor'), check, create, inspect, claim, service, key }
}

await test('connection counts precede paging and respect customers, grants and search', async () => {
  await using t = await setup()
  const { a, b, org } = t.fixture
  const owner = await session(t, 'owner')
  const editor = await session(t, 'editor')
  await t.admin.query(
    `INSERT INTO data.index_ping(workspace_id,key,host,checked_at)
     VALUES($1,replace(gen_random_uuid()::text,'-',''),'radhaus.example',$2)`,
    [b, Date.now()],
  )
  const first = await connectionOverview(t.app, owner.actor, org, { size: 1 })
  assert.equal(first.total, 2)
  assert.equal(first.counts.indexNow, 1)
  assert.equal(first.waiting.indexNow, 0)
  assert.equal(first.items[0]?.workspaceId, a)
  assert.equal(first.items[0]?.services.gsc.lastSuccessAt, null)
  const second = await connectionOverview(t.app, owner.actor, org, { page: 2, size: 1 })
  assert.equal(second.items[0]?.workspaceId, b)
  const scoped = await connectionOverview(t.app, editor.actor, org, {})
  assert.equal(scoped.counts.indexNow, 0)
  assert.deepEqual(
    scoped.items.map((row) => row.workspaceId),
    [a],
  )
  assert.equal((await connectionOverview(t.app, editor.actor, org, { search: 'RAD' })).total, 0)
  // An old success never hides why a connection needs attention now.
  await t.admin.query(
    `INSERT INTO data.bing_site(workspace_id,address,linked_at,fetched_at)
     VALUES($1,'https://radhaus.example/',5,7)`,
    [b],
  )
  await t.admin.query("UPDATE data.index_ping SET host=NULL,reason='missing' WHERE workspace_id=$1", [b])
  const [troubled] = (await connectionOverview(t.app, owner.actor, org, { search: 'rad' })).items
  assert.partialDeepStrictEqual(troubled?.services, {
    bing: { state: 'attention', connected: false, lastSuccessAt: 7, reason: 'access' },
    indexNow: { state: 'attention', connected: false, lastSuccessAt: null, reason: 'unavailable' },
    gsc: { state: 'disconnected', reason: 'disconnected' },
  })
  await t.admin.query(
    "UPDATE app.customer SET name='Zweirad Nord' WHERE id=(SELECT customer_id FROM app.workspace WHERE id=$1)",
    [b],
  )
  // Filters and sorting apply before paging, and the counts of the filters follow the search.
  const list = async (input: Parameters<typeof connectionOverview>[3]) => {
    const { items, total, found } = await connectionOverview(t.app, owner.actor, org, input)
    return { sites: items.map((row) => row.workspaceId), total, found }
  }
  assert.deepEqual(await list({ filter: 'attention', size: 1 }), {
    sites: [b],
    total: 1,
    found: { all: 2, attention: 1, missing: 2 },
  })
  assert.deepEqual((await list({ filter: 'attention', service: 'gsc' })).sites, [])
  assert.deepEqual((await list({ filter: 'missing', service: 'bing' })).sites, [a])
  assert.deepEqual((await list({ search: 'zweirad' })).found, { all: 1, attention: 1, missing: 1 })
  assert.deepEqual((await list({ sort: 'domain', descending: true })).sites, [b, a])
  assert.deepEqual((await list({ sort: 'bing' })).sites, [b, a])
  // A website without a client of its own comes last in both directions.
  await t.admin.query(
    "UPDATE app.customer SET name='' WHERE id=(SELECT customer_id FROM app.workspace WHERE id=$1)",
    [a],
  )
  for (const descending of [false, true])
    assert.deepEqual((await list({ sort: 'customer', descending })).sites, [b, a])
  const all = await connectionOverview(t.app, owner.actor, org, {})
  assert.deepEqual(
    all.items.map((row) => row.customer),
    [null, 'Zweirad Nord'],
  )
  assert.partialDeepStrictEqual(all, { troubled: { bing: 1, indexNow: 1, gsc: 0 }, providers: {} })
  // A switched off module rests: neither a problem nor something to connect.
  await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['googleSearch'] WHERE id=$1", [
    org,
  ])
  const rests = await connectionOverview(t.app, owner.actor, org, { search: 'rad' })
  assert.equal(rests.items[0]?.services.bing.state, 'off')
  assert.equal(rests.troubled.bing, 0)
  assert.deepEqual((await list({ filter: 'missing', service: 'gsc' })).sites, [])
  await t.admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [org])
  await using server = await agentServer(t)
  const api = await server.connect('api', { rights: { sites: ['read'] } })
  const mcp = await server.connect('mcp', { rights: { sites: ['read'] } })
  const rest = await server.rest(api, 'GET', '/api/v1/organizations/' + org + '/connection-overview')
  const tool = await server.call(mcp, 'sites_connections', {})
  const card = await server.call(mcp, 'sites_card', { site: a })
  assert.equal(card.status, 200)
  assert.partialDeepStrictEqual(card.body.data, {
    addressTiming: null,
    effects: { agents: { agents: 'paused' } },
  })
  assert.equal(rest.status, 200)
  assert.equal(tool.status, 200)
  assert.deepEqual(tool.body.data, rest.body.data)
  assert.partialDeepStrictEqual(rest.body.data, { total: 1, counts: { programs: 1, indexNow: 0 } })
})

await test('a single preference needs the current revision and leaves the other fields intact', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const initial = await getSettings(t.app, owner, a)
  assert.equal(initial.addressTiming, null)
  const changed = await updateSettings(t.app, owner, a, { revision: initial.revision, name: 'Süd' })
  assert.equal(changed.name, 'Süd')
  assert.deepEqual(changed.crawl, initial.crawl)
  await assert.rejects(updateSettings(t.app, owner, a, { revision: initial.revision, name: null }), {
    code: 'conflict',
  })
  // A stale page changes another field. Only the same field in between is a conflict.
  const stale = initial.revision
  const market = { revision: stale, market: 'AT', was: { market: initial.market } } as const
  const other = await updateSettings(t.app, owner, a, market)
  assert.deepEqual([other.name, other.market], ['Süd', 'AT'])
  await assert.rejects(
    updateSettings(t.app, owner, a, { revision: stale, name: 'Nord', was: { name: initial.name } }),
    { code: 'conflict' },
  )
  assert.equal(
    PreferencePatch.safeParse({ revision: 1, name: 'x', was: { market: 'DE' } }).success,
    false,
  )
  // Two people save two fields at the same moment.
  const seen = { revision: other.revision }
  await Promise.all([
    updateSettings(t.app, owner, a, { ...seen, pageLimit: 77, was: { pageLimit: other.pageLimit } }),
    updateSettings(t.app, owner, a, { ...seen, language: 'en', was: { language: other.language } }),
  ])
  const both = await getSettings(t.app, owner, a)
  assert.deepEqual([both.pageLimit, both.language, both.name], [77, 'en', 'Süd'])
  const cleared = await updateSettings(t.app, owner, a, { revision: both.revision, name: null })
  assert.equal(cleared.name, null)
  await addresses.renameWorkspace(t.app, owner, a, { slug: 'neuer-garten' })
  const first = (await getSettings(t.app, owner, a)).addressTiming
  assert.ok(first?.correctionUntil)
  assert.equal(first.nextChangeAt - first.lastChangeAt, 30 * 86400000)
  await addresses.renameWorkspace(t.app, owner, a, { slug: 'garten-neu' })
  const correction = (await getSettings(t.app, owner, a)).addressTiming
  assert.ok(correction && correction.lastChangeAt >= first.lastChangeAt)
  assert.equal(correction.nextChangeAt, first.nextChangeAt)
  assert.equal(correction.correctionUntil, null)
})

const missing = { code: 'not_found' }
await test('codes are private, expire, bind one receiver and never bypass either owner', async () => {
  await using t = await setup()
  const { a, customerA, customerC, foreignOrg, other } = t.fixture
  const { source, target, editor, create, inspect, check } = owners(t)
  await assert.rejects(editor({ action: 'check', workspaceId: a }), { code: 'forbidden' })
  const review = await check()
  assert.deepEqual(review.scope.stays, ['documents', 'tasks', 'purchased'])
  const old = await create()
  const url = new URL(old.link)
  assert.equal(url.search, '')
  assert.ok(url.hash.includes(old.code))
  assert.ok(Math.abs(old.expiresAt - Date.now() - 86400000) < 60000)
  const stored = await t.admin.query<{ token_hash: string }>(
    'SELECT token_hash FROM app.site_handover WHERE id=$1',
    [old.id],
  )
  assert.equal(stored.rows[0]?.token_hash, createHash('sha256').update(old.code).digest('hex'))
  assert.ok(!JSON.stringify(await source({ action: 'list' })).includes(old.code))
  await assert.rejects(source({ action: 'inspect', code: old.code }), missing)
  await assert.rejects(target({ action: 'inspect', code: 'wrong' }), missing)
  await assert.rejects(
    target({ action: 'inspect', code: old.link.replace('studio.', 'other.') }),
    missing,
  )
  await t.admin.query('UPDATE app.site_handover SET expires_at=1 WHERE id=$1', [old.id])
  await assert.rejects(target({ action: 'inspect', code: old.code }), missing)
  const { code, link } = await create()
  // Sixteen characters without look-alikes. Case, spaces, dashes and mistaken letters do not matter.
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/)
  const typed = code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')
  const seen = await inspect(' ' + typed)
  assert.deepEqual(await inspect(code.replaceAll('-', '')), seen)
  const claim = { ...seen, action: 'claim', code: link, customerId: customerC }
  await assert.rejects(target({ ...claim, customerId: customerA }), missing)
  const answer = await target(claim)
  assert.equal(answer.action, 'claim')
  await assert.rejects(target(claim), missing)
  await assert.rejects(target({ action: 'inspect', code }), missing)
  const confirm = { ...seen, action: 'confirm', confirmed: true, recipient: answer.recipient }
  // The current owner learns who receives it, not the chosen client or an account ID.
  assert.deepEqual(answer.recipient, {
    name: other.name,
    organizationId: foreignOrg,
    organization: answer.recipient.organization,
  })
  // Nobody promises a message without a mail server.
  assert.equal(answer.mailed, false)
  const mine = await source({ action: 'list' })
  assert.equal(mine.action, 'list')
  assert.partialDeepStrictEqual(mine.items, [{ direction: 'outgoing', own: true, customerId: null }])
  assert.ok(!JSON.stringify(mine).includes(customerC) && !JSON.stringify(mine).includes(other.subject))
  const theirs = await target({ action: 'list' })
  assert.equal(theirs.action, 'list')
  assert.partialDeepStrictEqual(theirs.items, [
    { direction: 'incoming', own: true, customerId: customerC },
  ])
  await assert.rejects(source({ ...confirm, recipient: { ...answer.recipient, name: 'Changed' } }), {
    code: 'conflict',
  })
  await t.admin.query('UPDATE auth."user" SET name=$2 WHERE id=$1', [other.subject, 'New name'])
  await assert.rejects(source(confirm), { code: 'conflict' })
  await t.admin.query("UPDATE app.membership SET role='admin' WHERE organization_id=$1 AND user_id=$2", [
    foreignOrg,
    other.subject,
  ])
  await assert.rejects(source(confirm), missing)
  assert.equal((await source({ action: 'withdraw', id: seen.id })).action, 'withdraw')
})

await test('only confirmation moves data, old access ends and a second confirmation fails', async () => {
  await using t = await setup()
  const { org, a, foreignOrg, customerC, apiKey } = t.fixture
  const { source, claim } = owners(t)
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,phrase,normalized,source,market,language,device,location,engine,
       lists,tracked,created_at,updated_at)
     VALUES($1,'Rose','rose','manual','DE','de','mobile','','google','{}',true,$2,$2)`,
    [a, Date.now()],
  )
  const confirm = await claim()
  assert.equal(confirm.scope.inventory.keywords, 1)
  assert.equal(confirm.recipient.organizationId, foreignOrg)
  const pending = await source({ action: 'list' })
  assert.equal(pending.action, 'list')
  assert.deepEqual(pending.items[0]?.recipient, confirm.recipient)
  const result = await source(confirm)
  assert.equal(result.action, 'confirm')
  const { rows } = await t.admin.query(
    `SELECT w.organization_id,w.customer_id,k.phrase,w.offline FROM app.workspace w
     JOIN data.keyword k ON k.workspace_id=w.id WHERE w.id=$1`,
    [result.workspaceId],
  )
  assert.deepEqual(rows, [
    { organization_id: foreignOrg, customer_id: customerC, phrase: 'Rose', offline: true },
  ])
  const old = await t.admin.query(
    `SELECT app.closure_state(w.id) AS state,g.revoked FROM app.workspace w
     JOIN app.access_grant g ON g.workspace_id=w.id WHERE w.id=$1 AND w.organization_id=$2 AND g.id=$3`,
    [a, org, apiKey.id],
  )
  assert.deepEqual(old.rows, [{ state: 'archived', revoked: true }])
  await assert.rejects(source(confirm), missing)
})

await test('only what the scope names moves, also after a ranking check in between', async () => {
  await using t = await setup()
  const { a, foreignOrg } = t.fixture
  const { source, claim } = owners(t)
  const now = Date.now()
  await boughtKeyword(t, a, 'https://garten.example/rosen')
  await t.admin.query("UPDATE data.keyword SET lists='{Beete}' WHERE workspace_id=$1", [a])
  await t.admin.query(
    `INSERT INTO data.keyword_list(workspace_id,name,created_at,updated_at,color,icon)
     VALUES($1,'Beete',$2,$2,'green','tag'),($1,'Leer',$2,$2,'teal','list')`,
    [a, now],
  )
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,absolute)
     SELECT workspace_id,id,'serp',$2::bigint,'manual','{}',10,4,4 FROM data.keyword WHERE workspace_id=$1`,
    [a, now - 5000],
  )
  await t.admin.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),'workspace',$1,'jobs','parallel',1),(gen_random_uuid(),'workspace',$1,'cents','monthly',500)
     ON CONFLICT DO NOTHING`,
    [a],
  )
  const confirm = await claim(null)
  assert.partialDeepStrictEqual(confirm.scope.inventory, { keywords: 1, rankings: 1, metrics: 0 })
  // A daily check touches the keyword, its purchased value stays.
  await t.admin.query('UPDATE data.keyword SET version=version+1,updated_at=$2 WHERE workspace_id=$1', [
    a,
    now + 1000,
  ])
  const result = await source(confirm)
  assert.equal(result.action, 'confirm')
  const { rows } = await t.admin.query(
    `SELECT c.name AS client,c.organization_id AS team,w.access_revision AS access,
       (SELECT jsonb_agg(r.source) FROM data.keyword_reading r WHERE r.workspace_id=w.id) AS readings,
       (SELECT jsonb_agg(jsonb_build_array(l.name,l.color,l.icon)) FROM data.keyword_list l
          WHERE l.workspace_id=w.id) AS lists
     FROM app.workspace w JOIN app.customer c ON c.id=w.customer_id WHERE w.id=$1`,
    [result.workspaceId],
  )
  assert.deepEqual(rows, [
    {
      client: null,
      team: foreignOrg,
      access: 1,
      readings: ['manual'],
      lists: [['Beete', 'green', 'tag']],
    },
  ])
  // Money ends, the limit of parallel runs stays for a restored website.
  const budgets = await t.admin.query<{ unit: string; maximum: number }>(
    "SELECT unit,maximum::integer FROM billing.budget WHERE kind='workspace' AND subject=$1 ORDER BY unit",
    [a],
  )
  assert.ok(budgets.rows.some((row) => row.unit === 'jobs' && row.maximum > 0))
  assert.ok(budgets.rows.every((row) => row.unit === 'jobs' || row.maximum === 0))
})

await test('concurrent withdrawal and confirmation have exactly one winner', async () => {
  await using t = await setup()
  const { source, target, claim } = owners(t)
  const confirm = await claim()
  const results = await Promise.allSettled([
    source(confirm),
    target({ action: 'withdraw', id: confirm.id }),
  ])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const moved = results[0]?.status === 'fulfilled'
  const { rows } = await t.admin.query(
    'SELECT id FROM app.workspace WHERE domain=$1 AND organization_id=$2',
    [confirm.scope.domain, t.fixture.foreignOrg],
  )
  assert.equal(rows.length, moved ? 1 : 0)
})

await test('a paid run starting after the claim blocks the final handover', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const { source, check, claim } = owners(t)
  const confirm = await claim()
  await t.start()
  await t.tick()
  assert.deepEqual((await check()).blockers, ['jobs'])
  assert.deepEqual(await source(confirm), { action: 'blocked', blockers: ['jobs'] })
})

await test('attempts survive failed requests', async () => {
  await using t = await setup()
  const { target, source, create } = owners(t)
  const bad = { action: 'inspect', code: 'bad' }
  const limited = { code: 'rate_limited' }
  for (let i = 0; i < 30; i++) await assert.rejects(target(bad, 'network'), missing)
  // The person on another network and another person on the same network.
  await assert.rejects(target(bad), limited)
  await assert.rejects(source(bad, 'network'), limited)
  await assert.rejects(source(bad), missing)
  const { code } = await create()
  await assert.rejects(target({ action: 'inspect', code }), limited)
  // Neither the address nor the network is stored readable.
  const { rows } = await t.admin.query<{ row: string }>('SELECT x::text AS row FROM app.attempt_limit x')
  assert.ok(rows.length > 0 && !rows.some(({ row }) => row.includes('network')))
})

await test('only the entered mailbox receives the sealed invitation, with delivery limits', async () => {
  await using t = await setup()
  const { key, source, check, create } = owners(t)
  const email = 'recipient@studio.example'
  assert.equal((await check()).mailUnavailable, 'mail_unavailable')
  await assert.rejects(create(email), { code: 'mail_unavailable' })
  await t.admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.test',587,'starttls','sender@studio.example',1,$1)`,
    [Date.now()],
  )
  assert.equal((await check()).mailUnavailable, null)
  const issued = await create(email)
  assert.equal(issued.mailed, true)
  const { rows } = await t.admin.query<{ id: string; recipient: string; text_body: string }>(
    'SELECT id,recipient,text_body FROM app.mail_outbox',
  )
  assert.deepEqual(
    rows.map((row: { recipient: string }) => row.recipient),
    [email],
  )
  const queued = rows[0]
  assert.ok(queued && !queued.text_body.includes(issued.code))
  const worker = await t.worker()
  try {
    let sent = 0
    const result = await deliverMail(worker, queued.id, mailKey(key), {}, (_settings, message) => {
      assert.equal(message.to, email)
      assert.ok(message.text.includes(issued.link))
      sent++
      return Promise.resolve()
    })
    assert.equal(result, 'sent')
    assert.equal(sent, 1)
  } finally {
    await worker.close()
  }
  await source({ action: 'withdraw', id: issued.id })
  await assert.rejects(create(email), { code: 'rate_limited' })
  assert.equal((await t.admin.query('SELECT id FROM app.mail_outbox')).rowCount, 1)
})

await test('every module describes all four effects before and after a switch', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const before = await getModules(t.app, owner, a)
  assert.ok(before.effects)
  assert.deepEqual(Object.keys(before.effects).sort(), [...Feature.options].sort())
  for (const effect of Object.values(before.effects))
    assert.deepEqual(Object.keys(effect).sort(), ['agents', 'fetches', 'notifications', 'schedules'])
  const after = await changeModule(t.app, owner, a, {
    level: 'organization',
    version: before.organizationVersion,
    feature: 'agents',
    enabled: false,
  })
  assert.equal(after.effects?.agents.agents, 'paused')
  assert.equal(after.effects?.reports.schedules, 'paused')
  assert.equal(after.effects?.monitoring.notifications, 'partial')
})

await test('an organization owner cannot open operator settings, including directly in SQL', async () => {
  await using t = await setup()
  const { owner, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  await using server = await agentServer(t)
  const headers = {
    cookie: 'owner',
    'X-Crawl-Session': createHash('sha256').update(owner.sessionId).digest('hex'),
  }
  assert.equal((await server.request('/api/v1/operator/mail', { headers })).status, 403)
  await assert.rejects(requireOperator(t.app, owner), { code: 'forbidden' })
  await assert.rejects(mail.settings(t.app, owner), { code: 'forbidden' })
  await requireOperator(t.app, other)
  assert.ok(await mail.settings(t.app, other))
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await assert.rejects(requireOperator(t.app, other), { code: 'forbidden' })
  assert.equal((await server.request('/api/v1/operator/mail', { headers })).status, 200)
  // The keys and programs of the operator stay outside.
  const rights = { sites: ['read', 'write', 'delete'] } as const
  const key = await server.connect('api', { rights: { sites: [...rights.sites] } })
  for (const path of ['', '/mail', '/providers', '/payments', '/users/' + randomUUID()])
    assert.equal((await server.rest(key, 'GET', '/api/v1/operator' + path)).status, 403, path)
})

await test('a new code ends the previous one, another owner may withdraw but not confirm', async () => {
  await using t = await setup()
  const { org, editor: colleague } = t.fixture
  const { source, target, editor, create, inspect, claim } = owners(t)
  const first = await create()
  const second = await create()
  await assert.rejects(target({ action: 'inspect', code: first.code }), missing)
  await inspect(second.code)
  const open = await t.admin.query('SELECT FROM app.site_handover')
  assert.equal(open.rowCount, 1)
  const confirm = await claim()
  await assert.rejects(create(), { code: 'conflict' })
  await t.admin.query(
    "UPDATE app.membership SET role='owner',scope='all',level='manage' WHERE organization_id=$1 AND user_id=$2",
    [org, colleague.subject],
  )
  const seen = await editor({ action: 'list' })
  assert.ok(seen.action === 'list')
  assert.partialDeepStrictEqual(seen.items, [{ direction: 'outgoing', own: false }])
  await assert.rejects(editor(confirm), missing)
  assert.equal((await editor({ action: 'withdraw', id: confirm.id })).action, 'withdraw')
  await assert.rejects(source(confirm), missing)
})

await test('the new owner gets one message in their own language, never the current owner their address', async () => {
  for (const [locale, words] of [
    ['de', /garten\.example gehört jetzt zu Atelier West/],
    ['en', /garten\.example now belongs to Atelier West/],
  ] as const) {
    await using t = await setup()
    const { a, other, foreignOrg } = t.fixture
    const { source, claim } = owners(t)
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','sender@studio.example',1,$1)`,
      [Date.now()],
    )
    // Without a chosen language the one of the website decides.
    if (locale === 'en')
      await t.admin.query("INSERT INTO app.appearance(user_id,locale,theme) VALUES($1,'en','light')", [
        other.subject,
      ])
    const { rows } = await t.admin.query<{ email: string }>(
      'SELECT email FROM auth."user" WHERE id=$1',
      [other.subject],
    )
    const address = rows[0]?.email
    assert.ok(address)
    const confirm = await claim()
    assert.equal((await t.admin.query('SELECT FROM app.mail_outbox')).rowCount, 0)
    const done = await source(confirm)
    assert.ok(done.action === 'confirm')
    assert.deepEqual(Object.keys(done).sort(), ['action', 'workspaceId'])
    const sent = await t.admin.query<{ recipient: string; subject: string; text_body: string }>(
      'SELECT recipient,subject,text_body FROM app.mail_outbox',
    )
    assert.equal(sent.rowCount, 1)
    const [message] = sent.rows
    assert.equal(message?.recipient, address)
    assert.match(message.subject, words)
    const place = await t.admin.query<{ path: string }>(
      `SELECT '/o/'||o.slug||'/w/'||w.slug AS path FROM app.workspace w
       JOIN app.organization o ON o.id=w.organization_id WHERE w.id=$1 AND o.id=$2`,
      [done.workspaceId, foreignOrg],
    )
    assert.ok(message.text_body.endsWith('https://studio.example' + (place.rows[0]?.path ?? '?')))
    assert.ok(!message.text_body.includes(a))
  }
})
