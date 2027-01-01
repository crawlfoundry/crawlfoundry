import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { BriefId } from '@crawlfoundry/contracts/agent/content'
import { sample } from '@crawlfoundry/contracts/agent/content-api'
import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  careTasks,
  changeModule,
  createBrief,
  digest,
  importKeywords,
  readBrief,
} from '@crawlfoundry/core'
import { createTask, finishTask, listTasks, readTask, restoreTask } from '@crawlfoundry/core/task-work'
import { removeTask } from '@crawlfoundry/core/tasks'
import { listStatements, reviewStatements } from '@crawlfoundry/core/website-knowledge'
import { company, keywordOrders } from '@crawlfoundry/database'
import { agentServer, without, type Channel, type Program, type Reply } from '../agent.ts'
import { prepare } from '../capabilities/content.ts'
import { prepare as prepareKnowledge } from '../capabilities/knowledge.ts'
import { setup, type TestSystem } from '../setup.ts'
import { gardenAudit, searchSource } from './content-fixture.ts'

const path = (site: string, rest: string) => `/api/v1/sites/${site}/content/${rest}`
const dataOf = <T>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as T
}
const codeOf = ({ status, body }: Reply) => [status, body.error]
type Row = { id: string; url: string; clicks: number | null; advice: string; decision: object | null }
type Rows = { items: Row[] }
type Missing = { fields: string[]; reason: string }[]

await test('a connection works through the content of one website', async (suite) => {
  await using t = await setup()
  const { a, b, owner, customerA, org } = t.fixture
  await gardenAudit(t)
  await searchSource(t)
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const inventory = (args: object) =>
    server.call(program, 'content_inventory', { site: a, view: 'care', ...args })

  await suite.test('search figures need the right for Search Console', async () => {
    const limited = await server.connect('mcp', { rights: without('search_console', 'read') })
    const closed = await server.call(limited, 'content_inventory', { site: a, view: 'pages' })
    assert.ok(dataOf<Rows>(closed).items.every(({ clicks }) => clicks === null))
    const missing = closed.body.missing as Missing
    assert.deepEqual(
      missing.map(({ reason }) => reason),
      ['no_right'],
    )
    assert.ok(missing[0]!.fields.includes('items.clicks'))
    // Package D opens the readings of Search Console. The area is asked for its own right.
    await t.admin.query(
      `INSERT INTO app.grant_opening(area,need,feature) VALUES('search_console','read','googleSearch'),
        ('search_console','read','') ON CONFLICT DO NOTHING`,
    )
    const { items } = dataOf<Rows>(await inventory({ view: 'pages', sort: '-clicks' }))
    assert.deepEqual([items[0]?.url, items[0]?.clicks], ['https://garten.example/rosen-pflege', 40])
    const still = await server.call(limited, 'content_inventory', { site: a, view: 'pages' })
    assert.ok(dataOf<Rows>(still).items.every(({ clicks }) => clicks === null))
  })

  await suite.test(
    'a page is left alone by its path, twice with the same result, and taken back',
    async () => {
      const [first] = dataOf<Rows>(await inventory({})).items
      assert.ok(first && first.advice !== 'leave')
      const page = new URL(first.url).pathname
      const args = {
        site: a,
        action: 'pages',
        pages: [page],
        decision: 'leave',
        reason: 'Saison endet.',
      }
      for (let time = 0; time < 2; time++)
        assert.deepEqual(dataOf(await server.call(program, 'content_decide', args)), {
          ids: [first.id],
          decision: 'leave',
        })
      const urls = async (more = {}) => dataOf<Rows>(await inventory(more)).items.map(({ url }) => url)
      assert.ok(!(await urls()).includes(first.url))
      const { rows } = await t.admin.query('SELECT 1 FROM data.content_decision WHERE workspace_id=$1', [
        a,
      ])
      assert.equal(rows.length, 1)
      const kept = dataOf<Rows>(await inventory({ decided: true, fields: ['decision'] })).items.find(
        ({ id }) => id === first.id,
      )
      assert.partialDeepStrictEqual(kept?.decision, { reason: 'Saison endet.', by: 'connection' })
      dataOf(await server.call(program, 'content_decide', { ...args, decision: 'open' }))
      assert.ok((await urls()).includes(first.url))
      assert.deepEqual(
        codeOf(await server.call(program, 'content_decide', { ...args, pages: ['/fehlt'] })),
        [404, 'not_found'],
      )
    },
  )

  await suite.test('a link suggestion needs a reason to be turned down', async () => {
    const links = async (state: string) =>
      dataOf<{ items: { id: string }[] }>(
        await server.call(program, 'link_suggestions', { site: a, view: 'pages', state }),
      ).items.map(({ id }) => id)
    const [id] = await links('open')
    assert.ok(id)
    const args = { site: a, action: 'links', ids: [id], state: 'rejected' }
    const refused = await server.call(program, 'content_decide', args)
    assert.deepEqual(refused.body.fields, [{ path: 'reason', issue: 'required' }])
    dataOf(await server.call(program, 'content_decide', { ...args, reason: 'Passt nicht.' }))
    assert.ok(!(await links('open')).includes(id))
    assert.ok((await links('rejected')).includes(id))
  })

  await suite.test('a check names the rules of the client it does not check', async () => {
    const text = 'Willst du deinen Rasen vertikutieren? Wir beraten besser als der Baumarkt.'
    type Result = { unmeasured: string[]; clientRules: { kind: string; title: string }[] | null }
    const check = async (by = program) => {
      const reply = await server.call(by, 'content_check', { site: a, text })
      return { ...dataOf<Result>(reply), missing: reply.body.missing as Missing }
    }
    const before = await check()
    assert.deepEqual(before.clientRules, [])
    assert.ok(!before.unmeasured.includes('client_rules'))
    for (const [category, title] of [
      ['rule', 'Immer mit Sie'],
      ['decision', 'Kein Vergleich mit Baumärkten'],
    ])
      dataOf(
        await server.call(program, 'project_remember', { site: a, category, title, text: title + '.' }),
      )
    // What a program notes counts once a person confirmed it.
    assert.deepEqual((await check()).clientRules, [])
    const { items: open } = await listStatements(t.app, owner, a, { state: 'proposed' })
    assert.equal(open.length, 2)
    await reviewStatements(t.app, owner, a, {
      items: open.map(({ id, version, field }) => ({ id, version, field, action: 'confirm' })),
    })
    const { clientRules, unmeasured } = await check()
    assert.deepEqual(clientRules?.map(({ kind, title }) => [kind, title]).sort(), [
      ['decision', 'Kein Vergleich mit Baumärkten'],
      ['rule', 'Immer mit Sie'],
    ])
    assert.ok(unmeasured.includes('client_rules') && unmeasured.includes('client_decisions'))
    const closed = await check(await server.connect('mcp', { rights: without('knowledge', 'read') }))
    assert.equal(closed.clientRules, null)
    assert.ok(closed.missing.some(({ fields }) => fields.includes('clientRules')))
  })

  type Opened = { tasks: { id: string; taskId: PackageId; status: string }[] }
  const decide = (args: object, from = program) =>
    server.call(from, 'content_decide', { site: a, ...args })
  const planned = async (args: object) => dataOf<Opened>(await decide(args)).tasks

  await suite.test('a page of the care list becomes one task with its figures', async () => {
    const { items } = dataOf<Rows>(await inventory({}))
    const losing = items.find(({ url }) => url.endsWith('/rosen-pflege')) ?? assert.fail()
    const args = { action: 'page_tasks', pages: ['/rosen-pflege'] }
    const [task, ...more] = await planned(args)
    assert.ok(task && !more.length)
    assert.partialDeepStrictEqual(task, { id: losing.id, status: 'created' })
    // By address or ID, by this connection or a person: the same page is the same task.
    for (const page of [losing.url, losing.id])
      assert.deepEqual(await planned({ ...args, pages: [page] }), [{ ...task, status: 'same' }])
    assert.partialDeepStrictEqual(
      await careTasks(t.app, { reader: owner, writer: owner }, a, ['/rosen-pflege']),
      [{ taskId: task.taskId, status: 'same' }],
    )
    const { item, evidence } = await readTask(t.app, owner, a, task.taskId)
    assert.deepEqual(item.pages, [losing.url])
    const stated = Object.fromEntries(evidence.map(({ label, value }) => [label, value]))
    assert.partialDeepStrictEqual(stated, {
      Klicks: 40,
      'Klicks davor': 70,
      'Zeitraum der Suchdaten': '2026-11-01 – 2026-11-28',
      'Stand des Audits': new Date().toISOString().slice(0, 10),
    })
    // Another open task on the page is named beside the page and beside its own task.
    const other = await createTask(t.app, owner, a, {
      from: 'free',
      task: { goal: 'Rosenratgeber zusammenlegen', rationale: 'Beide.', pages: [losing.url + '/'] },
    })
    const { number } = (await readTask(t.app, owner, a, other.packageId)).item
    type Hinted = { items: { url: string; openTasks: number[] | null }[] }
    const beside = async (by = program) => {
      const reply = await server.call(by, 'content_inventory', { site: a, view: 'care' })
      const { items: seen } = dataOf<Hinted>(reply)
      return { page: seen.find(({ url }) => url === losing.url), missing: reply.body.missing }
    }
    assert.deepEqual((await beside()).page?.openTasks, [item.number, number])
    assert.deepEqual(await planned(args), [{ ...task, status: 'same', openTasks: [number] }])
    const closed = await beside(await server.connect('mcp', { rights: without('actions', 'read') }))
    assert.equal(closed.page?.openTasks, null)
    assert.ok(
      (closed.missing as Missing).some(
        ({ fields, reason }) => fields.includes('items.openTasks') && reason === 'no_right',
      ),
    )
    await removeTask(t.app, owner, a, task.taskId, {
      code: 'wrong_finding',
      note: 'This seasonal dip is expected.',
      key: randomUUID(),
    })
    assert.deepEqual(await planned(args), [{ ...task, status: 'dismissed', openTasks: [number] }])
    assert.equal((await beside()).page, undefined)
    await restoreTask(t.app, owner, a, task.taskId)
    assert.ok((await beside()).page)
    await removeTask(t.app, owner, a, other.packageId, { code: 'not_relevant', key: randomUUID() })
    await removeTask(t.app, owner, a, task.taskId, { code: 'not_relevant', key: randomUUID() })
    assert.deepEqual(await planned(args), [{ ...task, status: 'dismissed' }])
    assert.deepEqual((await beside()).page?.openTasks, [])
  })

  await suite.test('an open link suggestion becomes one task on the linking page', async () => {
    const found = await server.call(program, 'link_suggestions', { site: a, view: 'pages' })
    const [first, second] = dataOf<{ items: { id: string; from: string; anchor: string }[] }>(
      found,
    ).items
    assert.ok(first && second)
    const args = { action: 'link_tasks', ids: [first.id] }
    const [task] = await planned(args)
    assert.ok(task)
    assert.partialDeepStrictEqual(task, { id: first.id, status: 'created' })
    assert.deepEqual(await planned(args), [{ ...task, status: 'same' }])
    const { item, evidence } = await readTask(t.app, owner, a, task.taskId)
    assert.deepEqual(item.pages, [first.from])
    assert.ok(evidence.some(({ value }) => value === first.anchor))
    dataOf(await decide({ action: 'links', ids: [second.id], state: 'done' }))
    const settled = await decide({ action: 'link_tasks', ids: [first.id, second.id] })
    assert.deepEqual(settled.body.fields, [{ path: 'ids.1', issue: 'not_open' }])
    dataOf(await decide({ action: 'links', ids: [second.id], state: 'open' }))

    // Finished a while ago, and the newer audit still finds the link missing.
    await finishTask(t.app, owner, a, task.taskId, true)
    assert.deepEqual(await planned(args), [{ ...task, status: 'same' }])
    await t.admin.query('DELETE FROM data.impact_measurement WHERE package_id=$1', [task.taskId])
    const finished = Date.now() - 30 * 86_400_000
    await t.admin.query(
      'UPDATE data.work_package SET created_at=$2::bigint-1,decided_at=$2 WHERE id=$1',
      [task.taskId, finished],
    )
    const [again] = await planned(args)
    assert.equal(again?.status, 'created')
    assert.notEqual(again.taskId, task.taskId)
  })

  await suite.test('a refused plan opens no task', async () => {
    const before = await listTasks(t.app, owner, a, {})
    const [first] = dataOf<Rows>(await inventory({})).items
    assert.ok(first)
    const args = { action: 'page_tasks', pages: [first.url, '/fehlt'] }
    assert.deepEqual(codeOf(await decide(args)), [404, 'not_found'])
    dataOf(await decide({ action: 'pages', pages: [first.url], decision: 'leave' }))
    const left = await decide({ ...args, pages: [first.url] })
    assert.deepEqual(left.body.fields, [{ path: 'pages.0', issue: 'not_on_care_list' }])
    dataOf(await decide({ action: 'pages', pages: [first.url], decision: 'open' }))
    const writer = await server.connect('mcp', { rights: without('actions', 'write') })
    assert.deepEqual(codeOf(await decide({ ...args, pages: [first.url] }, writer)), [403, 'forbidden'])
    const agents = { feature: 'agents', level: 'organization' } as const
    await changeModule(t.app, owner, a, { ...agents, enabled: false, version: 0 })
    assert.deepEqual(codeOf(await decide({ ...args, pages: [first.url] })), [403, 'forbidden'])
    await changeModule(t.app, owner, a, { ...agents, enabled: true, version: 1 })
    assert.equal((await listTasks(t.app, owner, a, {})).total, before.total)
  })

  await suite.test('another website of the same client stays closed', async () => {
    const elsewhere = await server.connect('api', { customer: customerA, sites: [a] })
    for (const [method, rest, body] of [
      ['GET', 'care'],
      ['POST', 'care/decisions', { pages: ['/balkon'], decision: 'leave' }],
      ['POST', 'briefs', { keyword: 'rosen' }],
    ] as const)
      assert.deepEqual(codeOf(await server.rest(elsewhere, method, path(b, rest), body)), [
        404,
        'not_found',
      ])
    const { rows } = await t.admin.query(
      'SELECT 1 FROM data.content_brief WHERE workspace_id=$1 UNION ALL SELECT 1 FROM data.content_decision WHERE workspace_id=$1',
      [b],
    )
    assert.equal(rows.length, 0)
    assert.ok(org && owner)
  })

  await suite.test('a closed area answers nothing to a connection', async () => {
    await changeModule(t.app, owner, a, {
      ...{ feature: 'content', level: 'organization', enabled: false, version: 2 },
    })
    assert.deepEqual(codeOf(await inventory({})), [403, 'forbidden'])
  })
})

for (const channel of ['api', 'mcp'] satisfies Channel[])
  await test(`drafts and briefings as ${channel}`, async (suite) => {
    await using t = await setup()
    const { a, org, customerA, owner } = t.fixture
    const site = { admin: t.admin, app: t.app, owner, site: a, org, customer: customerA }
    await prepare(site)
    await prepareKnowledge(site)
    // Names ending in .example never leave the test network, so the site gets a public one.
    await t.admin.query("UPDATE app.workspace SET origin='https://garten.auditfixture' WHERE id=$1", [a])
    // The account whose purchases this installation may read.
    const accountId = randomUUID()
    const account = digest(JSON.stringify(['keyword-data/v1', accountId, false]))
    const db = keywordOrders.withProfile(t.app, account, 'selfhost')
    await using server = await agentServer(t, { db })
    // Only a tool chooses by view, an address has said it already.
    const ask = (
      program: Program,
      tool: string,
      method: string,
      rest: string,
      { view, ...args }: { view?: string; [name: string]: unknown },
    ) =>
      channel === 'mcp'
        ? server.call(program, tool, { site: a, ...(view && { view }), ...args })
        : server.rest(program, method, path(a, rest), method === 'GET' ? undefined : args)

    await suite.test('a reader checks a text, only a writer has a page read', async () => {
      const reader = await server.connect(channel, { rights: without('content', 'write') })
      const check = (program: Program, args: Record<string, unknown>) =>
        ask(program, 'content_check', 'POST', 'checks', args)
      const { words } = dataOf<{ words: number }>(
        await check(reader, { text: '# Rosen\n\nRosen blühen.' }),
      )
      assert.ok(words > 0)
      const refused = await check(reader, { url: 'https://garten.auditfixture/rosen' })
      assert.deepEqual(codeOf(refused), [400, 'invalid_request'])
      assert.deepEqual(refused.body.fields, [{ path: 'url', issue: 'needs_content_write_send_text' }])
      const orders = async () =>
        (await t.admin.query('SELECT grant_id FROM jobs.company_page')).rows as { grant_id: string }[]
      assert.deepEqual(await orders(), [])
      const writer = await server.connect(channel)
      const { page } = dataOf<{ page: { title: string } }>(
        await check(writer, { url: 'https://garten.auditfixture/rosen' }),
      )
      assert.equal(page.title, 'Versand')
      assert.deepEqual(await orders(), [{ grant_id: writer.connection.id }])
      // Only pages of the own website.
      assert.equal((await check(writer, { url: 'https://quelle.auditfixture/' })).status, 400)
      assert.equal((await check(writer, {})).status, 400)
      assert.equal((await check(writer, { text: 'a', url: '/rosen' })).status, 400)
    })

    await suite.test('an ended connection stops the page it ordered', async () => {
      const writer = await server.connect(channel)
      dataOf(
        await ask(writer, 'content_check', 'POST', 'checks', {
          url: 'https://garten.auditfixture/topf',
        }),
      )
      // The same order twice more, as if the worker had not come to it yet.
      await t.admin.query('ALTER TABLE jobs.company_page DISABLE TRIGGER sample_page')
      const orders: string[] = [randomUUID(), randomUUID()]
      for (const id of orders)
        await t.admin.query(
          `INSERT INTO jobs.company_page SELECT (jsonb_populate_record(p,jsonb_build_object('id',$1::text,'state','queued',
             'origin','https://garten.auditfixture','path','/topf','output',NULL))).* FROM jobs.company_page p WHERE p.grant_id=$2 LIMIT 1`,
          [id, writer.connection.id],
        )
      const worker = await t.worker()
      const running = await company.claimPage(worker)
      assert.ok(running && orders.includes(running.id))
      assert.equal(await company.recheckPage(worker, running.id), true)
      await server.end(writer)
      assert.equal(await company.recheckPage(worker, running.id), false)
      assert.equal(await company.claimPage(worker), null)
      await worker.close()
      await t.admin.query('ALTER TABLE jobs.company_page ENABLE TRIGGER sample_page')
    })

    await suite.test('a briefing is deleted once, found in the trash and comes back whole', async () => {
      const writer = await server.connect('api')
      const at = path(a, 'briefs/' + sample.brief)
      const before = await server.rest(writer, 'GET', at)
      const gone = dataOf<{ trashId: string }>(await server.rest(writer, 'DELETE', at))
      assert.deepEqual(dataOf(await server.rest(writer, 'DELETE', at)), gone)
      assert.equal((await server.rest(writer, 'GET', at)).status, 404)
      const keeper = await server.connect('api', { rights: without('content', 'delete') })
      assert.equal((await server.rest(keeper, 'DELETE', at)).status, 403)
      dataOf(await server.rest(writer, 'POST', at + '/restore', {}))
      assert.deepEqual((await server.rest(writer, 'GET', at)).body.data, before.body.data)
      assert.equal((await server.rest(writer, 'POST', at + '/restore', {})).status, 404)
    })

    await suite.test('a briefing hides what was bought until the agreement names the way', async () => {
      const keyword = await bought(t, account, accountId)
      const id = BriefId.parse(randomUUID())
      await createBrief(db, owner, a, { keyword: 'Rosen' }, id)
      const { body } = await readBrief(db, owner, a, id)
      assert.deepEqual(
        [body.intent?.purchased, body.results?.items.length, body.questions?.items, body.related],
        [true, 1, ['Wann schneidet man Rosen?'], ['rosen schneiden']],
      )
      const program = await server.connect(channel)
      type Seen = Record<'intent' | 'volume' | 'results' | 'questions', object | null> & {
        related: string[]
      }
      const seen = async (stored: boolean) => {
        const reply = stored
          ? await ask(program, 'content_briefs', 'GET', 'briefs/' + id, { view: 'brief', briefId: id })
          : await ask(program, 'content_briefs', 'POST', 'briefs/preview', {
              view: 'preview',
              keyword: 'Rosen',
            })
        const { brief } = dataOf<{ brief: Seen }>(reply)
        const { intent, volume, results, questions, related } = brief
        const shut = (reply.body.missing as Missing).filter(({ reason }) => reason === 'not_shared')
        return {
          open: [intent, volume, results, questions].map((part) => part !== null),
          related: related.length,
          shut: shut.flatMap(({ fields }) => fields).sort(),
        }
      }
      const results = ['brief.questions', 'brief.related', 'brief.results']
      const figures = ['brief.intent', 'brief.volume']
      const nothing = {
        ...{ open: [false, false, false, false], related: 0 },
        shut: [...results, ...figures].sort(),
      }
      const text = async () => {
        const args = { view: 'brief', briefId: id, format: 'md' }
        const rest = `briefs/${id}?format=md`
        return (await ask(program, 'content_briefs', 'GET', rest, args)).text
      }
      for (const stored of [true, false]) assert.deepEqual(await seen(stored), nothing)
      assert.doesNotMatch(await text(), /Wann schneidet man|rival\.example|rosen schneiden/)
      const agree = async (way: string, product: string) => {
        const agreement = randomUUID()
        await t.admin.query(
          `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,
             channel,product,recipient,reference,evidence_hash,expires_at)
           SELECT $1,$2,service_mode,$3,$4,'dataforseo',$5,$6,$7,$8,'test-approval',$9,$10 FROM app.installation`,
          [
            ...[agreement, t.epoch, org, a, account, way, product, program.connection.id],
            ...[digest(agreement), Date.now() + 60000],
          ],
        )
        return () =>
          t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at+1 WHERE id=$1', [
            agreement,
          ])
      }
      await agree(channel === 'api' ? 'mcp' : 'api', 'keywordMetrics')
      for (const stored of [true, false]) assert.deepEqual(await seen(stored), nothing)
      const end = await agree(channel, 'keywordMetrics')
      for (const stored of [true, false])
        assert.deepEqual(await seen(stored), {
          ...nothing,
          open: [true, true, false, false],
          shut: results,
        })
      await agree(channel, 'organic')
      const all = { open: [true, true, true, true], related: 1, shut: [] }
      for (const stored of [true, false]) assert.deepEqual(await seen(stored), all)
      assert.match(await text(), /Wann schneidet man/)
      await end()
      for (const stored of [true, false])
        assert.deepEqual(await seen(stored), {
          ...all,
          open: [false, false, true, true],
          shut: figures,
        })
      assert.ok(keyword)
      // Without the area nothing of it is told, bought or not.
      const narrow = await server.connect(channel, { rights: without('keywords', 'read') })
      const closed = await ask(narrow, 'content_briefs', 'GET', 'briefs/' + id, {
        ...{ view: 'brief', briefId: id },
      })
      assert.equal(dataOf<{ brief: Seen }>(closed).brief.intent, null)
      assert.ok((closed.body.missing as Missing).some(({ reason }) => reason === 'no_right'))
    })
  })

// One keyword with figures and results from two purchases. No supplier is asked.
async function bought(t: TestSystem, account: string, accountId: string) {
  const { a, org, customerA, owner } = t.fixture
  assert.equal(owner.kind, 'session')
  const { ids } = await importKeywords(t.app, owner, a, {
    entries: [{ phrase: 'Rosen', topic: null }],
    ...{ tracked: true, maximumCents: 0, source: 'manual', list: null, market: 'DE', language: 'de' },
    ...{ engine: 'google', device: 'desktop', location: null },
  })
  const [keyword] = ids
  assert.ok(keyword)
  for (const name of ['jobs.keyword_order', 'data.keyword_reading'])
    await t.admin.query(`ALTER TABLE ${name} DISABLE TRIGGER USER`)
  const metrics = {
    ...{ volume: 400, difficulty: 20, competition: 30, intent: 'informational', trend: [] },
    cpc: { minor: 85, currency: 'EUR' },
  }
  const serp = {
    ...{ depth: 10, ended: true },
    results: [{ absolute: 1, organic: 1, url: 'https://rival.example/', title: 'Rosen' }],
    questions: ['Wann schneidet man Rosen?'],
    related: ['rosen schneiden'],
  }
  for (const [kind, value, depth] of [
    ['metrics', metrics, null],
    ['serp', serp, 10],
  ] as const) {
    const id = randomUUID()
    const quote = {
      id,
      organizationId: org,
      workspaceId: a,
      kind,
      channel: 'selfhost',
      simulated: false,
    }
    const plan = {
      scope: account,
      quote: { ...quote, items: [{ id: keyword, unit: keyword }] },
      rates: { accountId, channel: 'selfhost', simulated: false, eurPerUsd: '1' },
    }
    const receipt = {
      tickets: [{ id: keyword, tag: 'test', taskId: randomUUID(), costUsd: '0.01' }],
      statuses: [{ id: keyword, state: 'complete' }],
      ...{ costCents: 1, costUsd: '0.01' },
    }
    await t.admin.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
         access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,
         accepted_at,sent_at,settled_at,charged,delivered,tags,receipt)
       VALUES($1,$2,$3,$4,$5,$6,'session','stamp','modules',$7,$8,'completed',3,1,1,100,200,110,115,120,3,1,$9,$10)`,
      [
        ...[id, a, org, customerA, t.epoch, owner.subject, account, plan],
        ...[JSON.stringify([{ id: keyword, tag: 'test' }]), receipt],
      ],
    )
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth)
       VALUES($1,$2,$3,$4,'provider',$5,$6,$7)`,
      [a, keyword, kind, Date.now() - 2000, id, value, depth],
    )
  }
  for (const name of ['jobs.keyword_order', 'data.keyword_reading'])
    await t.admin.query(`ALTER TABLE ${name} ENABLE TRIGGER USER`)
  return keyword
}
