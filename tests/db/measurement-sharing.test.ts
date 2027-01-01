// Bought rankings, local measurements and AI answers leave the app only on a way that the stored
// supplier agreement names. A program hears that something is withheld, never that nothing exists.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { countAnswers, digest, importKeywords, storeDocument } from '@crawlfoundry/core'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { recordAgreement } from '../../packages/database/src/purchase-channel.ts'
import { agentServer, type Channel, type Reply } from '../agent.ts'
import { areaFixture } from '../area-fixture.ts'
import { aiCheck, bought, earlierAnswer } from '../capabilities/ai-visibility.ts'
import { areaRun, search } from '../capabilities/local.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { keywords } from './rankings-fixture.ts'

const day = 86400000
const data = ({ status, body, text }: Reply) => {
  assert.equal(status, 200, text)
  return body.data as Record<string, unknown>
}
const refused = ({ status, body }: Reply) => [status, body.error]
const withheld = [403, 'not_shared']
// The ID an installation gives its supplier account.
const newAccount = () => randomUUID().replace(/(?<=^.{14})./, '8')
// The own account of a self-hosted installation. Nothing is sent to it here.
const ratesOf = (accountId: string) =>
  exampleRates({ accountId, channel: 'selfhost', simulated: false, validUntil: Date.now() + day })
const reasons = ({ body }: Reply) => (body.missing as { reason: string }[]).map(({ reason }) => reason)

for (const channel of ['api', 'mcp'] satisfies Channel[]) {
  // Every question goes through the channel itself: a REST path for a key, a tool for an agent.
  async function world(use: AsyncDisposableStack, accountId = newAccount()) {
    const t = use.use(await setup())
    const server = use.use(await agentServer(t, { providers: { keywordRates: ratesOf(accountId) } }))
    const { a: site, owner, org, customerA: customer } = t.fixture
    const program = await server.connect(channel)
    const ask = (path: string, tool: string, args: object, home = `sites/${site}`) =>
      channel === 'api'
        ? server.rest(program, 'GET', `/api/v1/${home}${path}`)
        : server.call(program, tool, { ...(home.startsWith('sites') && { site }), ...args })
    // What the operator stores once the supplier agreed to a way.
    const agree = async (way: string, product: string, hash: string) => {
      const id = randomUUID()
      await t.admin.query(
        `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,
           product,recipient,reference,evidence_hash,expires_at)
         SELECT $1,$2,service_mode,$3,$4,'dataforseo',$5,$6,$7,$8,'test-approval',$9,$10 FROM app.installation`,
        [
          ...[id, t.epoch, org, site, hash, way, product, program.connection.id],
          ...[digest(id), Date.now() + 60000],
        ],
      )
    }
    return { t, ask, agree, prepared: { admin: t.admin, app: t.app, owner, site, org, customer } }
  }
  const other = channel === 'api' ? 'mcp' : 'api'
  const profile = (account: string) => digest(JSON.stringify(['keyword-data/v1', account, false]))

  await test(`bought rankings as ${channel}`, async () => {
    await using use = new AsyncDisposableStack()
    const accountId = newAccount()
    const { t, ask, agree, prepared } = await world(use, accountId)
    const { owner, site, org, customer } = prepared
    const {
      ids: [keyword = ''],
    } = await importKeywords(t.app, owner, site, {
      ...keywords([{ phrase: 'rosen', topic: null }]),
      ...{ tracked: true, list: null },
    })
    const order = randomUUID()
    const source = { channel: 'selfhost', simulated: false }
    const at = Date.now() - day
    // The guard of purchases only knows real ones. This row stands for one from before.
    await t.admin.query('ALTER TABLE jobs.keyword_order DISABLE TRIGGER USER')
    await t.admin.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
         modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,accepted_at,sent_at,settled_at,
         charged,delivered,tags,receipt)
       VALUES($1,$2,$3,$4,$5,$6,'session','access','modules',$7,$8,'completed',1,1,1,$9::bigint,$9::bigint+60000,$9,$9,$9,1,1,$10,$11)`,
      [
        ...[order, site, org, customer, t.epoch, 'fixture', profile(accountId)],
        {
          scope: profile(accountId),
          quote: {
            ...{ id: order, organizationId: org, workspaceId: site, kind: 'tracking', ...source },
            items: [{ id: keyword, unit: keyword }],
          },
          rates: { accountId, ...source, eurPerUsd: '1' },
        },
        at,
        JSON.stringify([{ id: keyword, tag: 'test' }]),
        {
          tickets: [{ id: keyword, tag: 'test', taskId: randomUUID(), costUsd: '0.01' }],
          statuses: [{ id: keyword, state: 'complete' }],
          ...{ costCents: 1, costUsd: '0.01' },
        },
      ],
    )
    await t.admin.query('ALTER TABLE jobs.keyword_order ENABLE TRIGGER USER')
    const results = [{ absolute: 4, organic: 3, url: 'https://garten.example/rosen', title: 'Rosen' }]
    const page = [
      { type: 'local_pack', absolute: 1, organic: null, title: null, text: null, host: null, url: null },
      { type: 'organic', ...results[0], host: 'garten.example', text: null },
    ]
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute)
       VALUES($1,$2,'serp',$3,'provider',$4,$5,10,3,4)`,
      [site, keyword, at, order, { depth: 10, results, page }],
    )
    const one = () =>
      ask(`/rankings/keywords/${keyword}`, 'rankings_keywords', { view: 'keyword', keywordId: keyword })
    const place = (reply: Reply) => data(reply).position
    const list = () => ask('/rankings/keywords', 'rankings_keywords', { view: 'table' })
    const summary = () => ask('/rankings/summary', 'rankings_get', { view: 'summary' })
    const closed = async () => {
      const [detail, table] = [await one(), await list()]
      assert.equal(place(detail), null)
      assert.deepEqual([data(detail).absolute, data(detail).above], [null, null])
      assert.equal(detail.body.asOf, null)
      assert.ok(reasons(table).includes('not_shared'), table.text)
      assert.deepEqual(refused(await summary()), withheld)
    }
    await closed()
    await agree(other, 'organic', profile(accountId))
    await agree(channel, 'keywordMetrics', profile(accountId))
    await closed()
    await agree(channel, 'organic', profile(accountId))
    assert.equal(place(await one()), 3)
    assert.partialDeepStrictEqual(data(await one()), { absolute: 4, above: ['local_pack'] })
    assert.ok(!reasons(await summary()).includes('not_shared'))
  })

  await test(`bought grids and business searches as ${channel}`, async () => {
    await using use = new AsyncDisposableStack()
    const { t, ask, agree, prepared } = await world(use)
    const [measurement, imported, found] = Array.from({ length: 3 }, () => randomUUID())
    const accountId = newAccount()
    for (const [id, age] of [
      [measurement, 2],
      [imported, 9],
    ] as const)
      await storeDocument(t.app, prepared.owner, prepared.site, {
        ...{ id: DocumentId.parse(id), title: 'Mitte', version: null, maximumCents: 0 },
        body: { ...areaFixture(Date.now() - age * day), phrase: age === 2 ? 'Gärtnerei' : 'Blumen' },
      })
    await search(prepared, found!, false)
    await areaRun(prepared, {
      ...{ schedule: found!, surface: 'organic', simulated: false, documents: [measurement!] },
    })
    const grid = (id: string) =>
      ask(`/local/measurements/${id}`, 'local_get', { view: 'measurement', measurementId: id })
    const places = () =>
      ask(`/local/business-searches/${found}`, 'local_businesses', { view: 'search', searchId: found })
    const list = () => ask('/local/measurements', 'local_get', { view: 'measurements' })
    const closed = async () => {
      assert.deepEqual(refused(await grid(measurement!)), withheld)
      const reply = await list()
      const ids = (data(reply).items as { id: string }[]).map(({ id }) => id)
      assert.deepEqual([ids, reasons(reply)], [[imported], ['not_shared']])
    }
    await closed()
    // What a person imported belongs to the customer.
    data(await grid(imported!))
    await agree(other, 'area', profile(accountId))
    await closed()
    await agree(channel, 'area', profile(accountId))
    // A run from before the account was stored stays in the app.
    await closed()
    await t.admin.query(
      `UPDATE jobs.area_run SET account_hash=billing.cloud_metrics_profile($2::uuid) WHERE schedule_id=$1`,
      [found, accountId],
    )
    data(await grid(measurement!))
    assert.deepEqual(refused(await places()), withheld)
    await agree(channel, 'areaMaps', profile(accountId))
    data(await places())
  })

  await test(`bought AI answers and checks as ${channel}`, async () => {
    await using use = new AsyncDisposableStack()
    const { t, ask, agree, prepared } = await world(use)
    const { owner, site, org } = prepared
    const [prompt, supplied, direct, mode] = Array.from({ length: 4 }, () => randomUUID())
    await storeDocument(t.app, owner, site, {
      ...{ id: DocumentId.parse(prompt), title: 'Frage', version: null, maximumCents: 0 },
      body: {
        ...{ kind: 'prompt', text: 'Welche Gärtnerei ist gut?', brand: 'GartenHaus', tracked: true },
        ...{ market: 'DE', language: 'de' },
      },
    })
    await t.admin.query('UPDATE data.document SET created_at=1,updated_at=1 WHERE id=$1', [prompt])
    for (const [id, provider, model] of [
      [supplied, 'google_ai_overview', 'google_ai_overview'],
      [mode, 'google_ai_mode', 'google_ai_mode'],
      [direct, 'openai', 'gpt-5'],
    ] as const)
      await bought(
        prepared,
        { id: id!, prompt: prompt!, provider, model, at: Date.now() - day },
        { response: `Antwort von ${provider}` },
      )
    await aiCheck(prepared, { number: 1, simulated: false })
    await aiCheck(prepared, { number: 2, simulated: false, mentions: true })
    const pending = randomUUID()
    await t.admin.query(
      `INSERT INTO data.visibility_exploration
       (id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,
        providers,maximum_cents,state,results,created_at)
       VALUES ($1,$2,$3,$4,'test',gen_random_uuid(),'Rosen?','Garten','DE','de','[]',0,'running',$5,$6)`,
      [
        pending,
        site,
        org,
        prepared.customer,
        JSON.stringify([
          {
            ...{ provider: 'local', label: 'Local', model: 'local', state: 'failed', response: null },
            ...{ citations: [], sources: [], followUps: [], brands: [], mentioned: false, cited: false },
            ...{ maximumCents: 0, chargedCents: null, actualUsd: null },
          },
        ]),
        Date.now(),
      ],
    )
    const earlier = async () =>
      data(await ask('/ai/explorations', 'ai_answers', { view: 'explorations' }))
    const detail = (explorationId: string, provider = 'local', textFrom = 0, linksFrom = 0) =>
      ask(
        `/ai/explorations/${explorationId}/${provider}?textFrom=${textFrom}&linksFrom=${linksFrom}`,
        'ai_answers',
        { view: 'exploration', explorationId, provider, textFrom, linksFrom },
      )
    const unrelated = randomUUID()
    await earlierAnswer({ ...prepared, customer: t.fixture.customerC }, unrelated, 'Other customer')
    assert.deepEqual(refused(await detail(unrelated)), [404, 'not_found'])
    const waiting = await earlier()
    assert.doesNotMatch(JSON.stringify(waiting), /Other customer/)
    assert.partialDeepStrictEqual(waiting, { items: [{ id: pending, running: true }] })
    assert.doesNotMatch(JSON.stringify(waiting), /failed/)
    assert.partialDeepStrictEqual(data(await detail(pending)), { state: 'running', text: null })
    await t.admin.query("UPDATE data.visibility_exploration SET state='failed' WHERE id=$1", [pending])
    assert.partialDeepStrictEqual(await earlier(), {
      items: [{ id: pending, results: [{ state: 'failed' }] }],
    })
    const id = randomUUID()
    const text = 'a'.repeat(5999) + '🌹' + 'b'.repeat(990)
    const links = Array.from({ length: 18 }, (_, i) => 'https://garten.example/' + String(i))
    await earlierAnswer(prepared, id, text, links)
    const first = data(await detail(id))
    const cut = channel === 'mcp' ? 5999 : text.length
    const limit = channel === 'mcp' ? 15 : links.length
    assert.partialDeepStrictEqual(first, {
      state: 'completed',
      text: text.slice(0, cut),
      characters: text.length,
      citations: links.slice(0, limit),
      sources: links.slice(1, limit + 1),
      textNext: channel === 'mcp' ? cut : null,
      linksNext: channel === 'mcp' ? limit : null,
    })
    assert.doesNotMatch(JSON.stringify(first), /Cents|Usd|Withheld|hidden.example/)
    if (channel === 'mcp') {
      assert.partialDeepStrictEqual(data(await detail(id, 'local', cut)), {
        text: text.slice(cut),
        citations: first.citations,
        sources: first.sources,
        textNext: null,
        linksNext: limit,
      })
      assert.partialDeepStrictEqual(data(await detail(id, 'local', 0, limit)), {
        text: first.text,
        citations: links.slice(limit),
        sources: links.slice(limit + 1),
        textNext: cut,
        linksNext: null,
      })
    }
    assert.partialDeepStrictEqual(data(await detail(id, 'local', 5999, 15)), {
      text: text.slice(5999),
      citations: links.slice(15),
      sources: links.slice(16),
      textNext: null,
      linksNext: null,
    })
    assert.deepEqual(refused(await detail(id, 'openai')), [404, 'not_found'])
    assert.deepEqual(refused(await detail(id, 'google_ai_mode')), withheld)
    const answer = (id: string) =>
      ask(`/ai/answers/${id}`, 'ai_answers', { view: 'answer', answerId: id })
    // Answers of the assistants themselves need no agreement.
    assert.match(JSON.stringify(data(await answer(direct!))), /Antwort von openai/)
    assert.deepEqual(refused(await answer(supplied!)), withheld)
    const list = await ask('/ai/answers', 'ai_answers', { view: 'list' })
    assert.equal((data(list).items as unknown[]).length, 1)
    assert.deepEqual(reasons(list), ['not_shared'])
    // Google names the account that bought an answer. Only an agreement for this account, this way
    // and this kind of data opens it, in the list like on its own.
    const [mine, foreign] = ['d'.repeat(64), 'e'.repeat(64)]
    for (const [id, hash] of [
      [supplied, mine],
      [mode, foreign],
    ])
      await t.admin.query('UPDATE data.visibility_run SET account_hash=$2 WHERE id=$1', [id, hash])
    const open = async () => {
      const shown = await ask('/ai/answers', 'ai_answers', { view: 'list' })
      const ids = (data(shown).items as { id: string }[]).map(({ id }) => id)
      return [ids.toSorted(), reasons(shown)]
    }
    const only = (...ids: (string | undefined)[]) => ids.map(String).toSorted()
    for (const [way, product, hash] of [
      [null, '', ''],
      [other, 'visibility', mine],
      [channel, 'visibility_app', mine],
      [channel, 'visibility', 'f'.repeat(64)],
    ] as const) {
      if (way) await agree(way, product, hash)
      for (const id of [supplied, mode]) assert.deepEqual(refused(await answer(id!)), withheld, product)
      assert.deepEqual(await open(), [only(direct), ['not_shared']], product)
    }
    await agree(channel, 'visibility', mine)
    assert.match(JSON.stringify(data(await answer(supplied!))), /Antwort von google_ai_overview/)
    assert.deepEqual(refused(await answer(mode!)), withheld)
    assert.deepEqual(await open(), [only(direct, supplied), ['not_shared']])
    // The figures of the interfaces say it as well, although Google is another origin.
    await countAnswers(t.app, new AbortController().signal)
    const summary = await ask('/ai/summary', 'ai_visibility_get', { view: 'summary' })
    assert.deepEqual(reasons(summary), ['not_shared'])

    const questions = () =>
      ask(
        '/ai-checks/2/questions',
        'ai_checks_get',
        { view: 'questions', check: 2 },
        `organizations/${org}`,
      )
    assert.deepEqual(refused(await questions()), withheld)
    const mentions = () =>
      ask('/ai-checks/2', 'ai_checks_get', { view: 'check', check: 2 }, `organizations/${org}`)
    assert.deepEqual(refused(await mentions()), withheld)
    const check = () =>
      ask('/ai-checks/1', 'ai_checks_get', { view: 'check', check: 1 }, `organizations/${org}`)
    assert.deepEqual(refused(await check()), withheld)
    await agree(other, 'visibility', 'a'.repeat(64))
    assert.deepEqual(refused(await check()), withheld)
    await agree(channel, 'visibility', 'a'.repeat(64))
    const result = data(await check())
    assert.match(JSON.stringify(result), /Gärtnerei Beispiel/)
    assert.partialDeepStrictEqual(result, {
      prompt: {
        assistants: [
          { assistant: 'chatgpt', answered: true, cited: true },
          { assistant: 'aiOverview', answered: false, cited: null },
        ],
      },
    })
    // The website approval cannot cover an order for the customer alone.
    assert.deepEqual(refused(await mentions()), withheld)
    await recordAgreement(
      t.admin,
      {
        epoch: t.epoch,
        channel: 'selfhost',
        supplier: 'dataforseo',
        reference: 'TEST-MENTIONS',
        accountHash: 'a'.repeat(64),
        uses: [channel],
        products: ['visibility'],
        startsAt: Date.now() - 1000,
        endsAt: null,
      },
      digest('mentions'),
    )
    assert.partialDeepStrictEqual(data(await questions()), {
      items: [{ question: 'Welche Rosen?', platform: 'google', volume: 35, cited: false }],
    })
    assert.partialDeepStrictEqual(data(await mentions()), {
      mentions: { gaps: [{ months: [10, 35], monthKeys: ['2026-01', '2026-03'] }] },
    })
    await agree(channel, 'visibility', foreign)
    assert.match(JSON.stringify(data(await answer(mode!))), /Antwort von google_ai_mode/)
    assert.deepEqual(refused(await detail(id, 'google_ai_mode')), withheld)
    assert.deepEqual(await open(), [only(direct, mode, supplied), []])
  })
}

// Whoever is not signed in gets a no from the database itself, never an unknown that a condition
// lets pass. The transaction is the one of a person. Only its sign-in goes.
await test('without a sign-in rankings, local and AI visibility stay closed', async () => {
  await using t = await setup()
  const { a: site, owner, org, customerA: customer } = t.fixture
  const {
    ids: [keyword = ''],
  } = await importKeywords(t.app, owner, site, {
    ...keywords([{ phrase: 'rosen', topic: null }]),
    ...{ tracked: false, list: null },
  })
  await aiCheck({ admin: t.admin, owner, site, org, customer }, { number: 1 })
  const place = JSON.stringify({ action: 'save', name: 'Garten', cid: '1234567890' })
  const { person, others } = await moduleCommand('keywords', t.app, owner, site, async (tx) => {
    const answers = async () => {
      const { rows } = await tx.execute(sql`SELECT data.lends(${site},'rankings') AS rankings,
        data.measure_manager(${site}) AS local,data.local_businesses(${site}) IS NOT NULL AS businesses,
        data.ai_check_shared(${org},1) AS checks,data.explorations(${site},'',20,0) IS NOT NULL AS questions`)
      const watched = await tx.execute(
        sql`UPDATE data.keyword SET tracked=NOT tracked WHERE id=${keyword} RETURNING id`,
      )
      return { ...rows[0], watched: watched.rows.length }
    }
    const signIn = (value: string) => tx.execute(sql`SELECT set_config('cf.credential',${value},true)`)
    const { rows } = await tx.execute(sql`SELECT current_setting('cf.credential') AS value`)
    const person = await answers()
    const others = []
    for (const credential of ['', '{"kind":"schedule"}', '{"kind":"mcp"}']) {
      await signIn(credential)
      others.push(await answers())
      await assert.rejects(
        tx.transaction((inner) =>
          inner.execute(sql`SELECT data.change_local_business(${site},${place}::jsonb)`),
        ),
      )
    }
    await signIn(String(rows[0]?.value))
    return { person, others }
  })
  const open = {
    rankings: true,
    local: true,
    businesses: true,
    checks: true,
    questions: true,
    watched: 1,
  }
  const shut = { rankings: false, local: false, businesses: false, checks: false, questions: false }
  assert.deepEqual(person, open)
  assert.deepEqual(others, Array(3).fill({ ...shut, watched: 0 }))
})
