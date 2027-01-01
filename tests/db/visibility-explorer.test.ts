import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { digest, listExplorations, readExploration, visibilityService } from '@crawlfoundry/core'
import { ExplorationAnswer, ExplorationStatus } from '@crawlfoundry/contracts/agent/ai-visibility'
import { providerSettings, type Principal } from '@crawlfoundry/database'
import { origin, type Program } from '../agent.ts'
import { buying, sampled } from '../purchases.ts'
import { simulatedSuppliers } from '../visibility-suppliers.ts'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityAction } from '@crawlfoundry/contracts/visibility'
import { setup } from '../setup.ts'

await test('one model order is sent once after confirmation and leaves no saved prompt', async () => {
  await using resources = new AsyncDisposableStack()
  const installation = await sampled(resources)
  const { calls, config } = simulatedSuppliers()
  const service = visibilityService(installation.app, config)
  const t = await buying(resources, {
    ...installation,
    desk: { questions: () => service },
  })
  const { a, owner, org, c } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [org])
  const program = await t.server.connect('mcp')
  const wish = {
    text: 'Wer baut Hochbeete?',
    brand: 'GartenHaus',
    market: 'DE',
    language: 'de',
    providers: ['openai'],
  }
  const principal = (connection: Program, right: 'read' | 'buy'): Principal => ({
    ...{ kind: connection.channel, digest: digest(connection.token), client: '' },
    ...{ area: 'ai_visibility', right, resource: origin + connection.address },
  })
  const pending = await t.people.preview(
    { actor: principal(program, 'buy'), site: a },
    'ai_visibility.exploration',
    wish,
  )
  assert.equal(pending.state, 'needs_approval')
  const exploration = {
    text: wish.text,
    brand: wish.brand,
    market: wish.market,
    language: wish.language,
    models: ['gpt-6-luna'],
  }
  assert.deepEqual(pending.exploration, exploration)
  const waiting = await t.confirm(program, pending.previewId)
  assert.equal(waiting.state, 'waiting_approval')
  assert.deepEqual(calls, [])
  const number = waiting.approval?.number ?? assert.fail()
  await assert.rejects(t.people.approval(t.fixture.reader, a, number), { code: 'not_found' })
  assert.deepEqual((await t.people.approval(owner, a, number)).shown.exploration, exploration)
  const { offerId, preview } = await t.people.price(owner, a, number)
  assert.deepEqual(preview.exploration, exploration)
  await t.people.approve(owner, a, number, {
    offerId: offerId ?? assert.fail(),
    maximumCents: preview.maximumCents,
    supplierUsd: preview.supplierUsd,
    confirmed: true,
  })
  assert.deepEqual(calls, ['openai'])
  assert.equal((await t.confirm(program, pending.previewId)).state, 'accepted')
  const api = await t.server.connect('api')
  await t.agree(api)
  const actor = principal(api, 'buy')
  const quote = (text: string) =>
    t.people.preview({ actor, site: a }, 'ai_visibility.exploration', { ...wish, text })
  const beforePause = await quote('Wer verkauft Rosen?')
  assert.equal(beforePause.state, 'ready')
  await t.setBudget(api, 'pause')
  assert.equal((await t.confirm(api, beforePause.previewId)).state, 'waiting_approval')
  assert.deepEqual(calls, ['openai'])
  await t.setBudget(api, 'resume')
  const offer = await quote('Welche Gärtnerei liefert?')
  assert.equal(offer.state, 'ready')
  assert.ok(offer.maximumCents > 0)
  assert.equal(
    offer.items.reduce((sum, line) => sum + line.cents, 0),
    offer.maximumCents,
  )
  const buy = () => t.people.confirm({ actor, site: a }, offer.previewId ?? assert.fail(), () => actor)
  const order = await buy()
  assert.equal(order.state, 'accepted')
  const explorationId = order.runs[0] ?? assert.fail()
  const answer = t.data(
    ExplorationAnswer,
    await t.server.call(program, 'ai_answers', {
      view: 'exploration',
      explorationId,
      provider: 'openai',
    }),
  )
  assert.equal(answer.state, 'completed')
  assert.match(answer.text ?? '', /GartenHaus/)
  const reader = await t.server.connect('mcp', {
    rights: { sites: ['read'], ai_visibility: ['read'] },
  })
  const limited = principal(reader, 'read')
  const detail = await readExploration(t.app, limited, a, DocumentId.parse(explorationId))
  const list = await listExplorations(t.app, limited, a, '', { limit: 20, offset: 0 })
  const hidden = { maximumCents: null, chargedCents: null, actualUsd: null }
  for (const row of [detail, list.items.find((item) => item.id === explorationId)]) {
    assert.partialDeepStrictEqual(row, { ...hidden, results: [hidden] })
    assert.equal(row?.results[0]?.response, answer.text)
  }
  const path = '/ai/explorations/' + explorationId + '/reconcile'
  const wallet = await t.wallet()
  assert.equal(wallet?.reserved, 0)
  assert.equal(t.data(ExplorationStatus, await t.send(api, path, {})).state, 'completed')
  assert.equal((await t.send(api, path, {}, c)).status, 404)
  assert.deepEqual((await buy()).runs, [explorationId])
  assert.ok(order.chargedCents !== null)
  assert.deepEqual(await buy(), order)
  assert.deepEqual(await t.wallet(), wallet)
  assert.deepEqual(calls, ['openai', 'openai'])
  const saved = await t.admin.query(
    "SELECT id FROM data.document WHERE workspace_id=$1 AND kind='prompt'",
    [a],
  )
  assert.equal(saved.rowCount, 0)
})

async function modelShop(resources: AsyncDisposableStack, payer: 'wallet' | 'supplier') {
  const installation = await sampled(resources)
  const { config, calls } = simulatedSuppliers()
  const service = visibilityService(installation.app, config)
  const t = await buying(resources, {
    ...installation,
    options: payer === 'wallet' ? installation.options : {},
    desk: { questions: () => service },
  })
  const program = await t.server.connect('api')
  const actor: Principal = {
    ...{ kind: program.channel, digest: digest(program.token), client: '' },
    ...{ area: 'ai_visibility', right: 'buy', resource: origin + program.address },
  }
  const call = { actor, site: t.fixture.a }
  async function offer(state: 'ready' | 'needs_approval' = 'ready') {
    if (state === 'ready') await t.agree(program)
    const preview = await t.people.preview(call, 'ai_visibility.exploration', {
      text: 'Wer liefert Hochbeete?',
      brand: 'GartenHaus',
      market: 'DE',
      language: 'de',
      providers: ['openai'],
    })
    assert.equal(preview.state, state)
    assert.equal(preview.payer, payer)
    assert.ok(preview.maximumCents > 0)
    const id = preview.previewId ?? assert.fail()
    return { preview, confirm: () => t.people.confirm(call, id, () => actor) }
  }
  return { t, service, config, calls, program, offer }
}

await test('parallel model confirmations send and charge once', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, calls, offer } = await modelShop(resources, 'wallet')
  const { preview, confirm } = await offer()
  const before = await t.wallet()
  assert.ok(before)
  const orders = await Promise.all([confirm(), confirm()])
  const receipt = await confirm()
  assert.equal(receipt.runs.length, 1)
  for (const order of orders) {
    assert.equal(order.state, 'accepted')
    assert.deepEqual(order.runs, receipt.runs)
  }
  assert.deepEqual(calls, ['openai'])
  const cents = receipt.chargedCents
  assert.ok(cents && cents <= preview.maximumCents)
  assert.ok(orders.some((order) => order.chargedCents === cents))
  assert.deepEqual(await t.wallet(), { balance: before.balance - cents, reserved: 0 })
})

await test('parallel owner approvals of one model order share one receipt', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, calls, offer } = await modelShop(resources, 'wallet')
  const { owner, a } = t.fixture
  const { confirm } = await offer('needs_approval')
  const number = (await confirm()).approval?.number ?? assert.fail()
  const { offerId, preview } = await t.people.price(owner, a, number)
  const approve = () =>
    t.people.approve(owner, a, number, {
      offerId: offerId ?? assert.fail(),
      maximumCents: preview.maximumCents,
      supplierUsd: preview.supplierUsd,
      confirmed: true,
    })
  const before = await t.wallet()
  assert.ok(before)
  const approvals = await Promise.all([approve(), approve()])
  for (const approval of approvals) assert.equal(approval.state, 'accepted')
  const receipt = await confirm()
  assert.equal(receipt.runs.length, 1)
  assert.deepEqual(calls, ['openai'])
  const cents = receipt.chargedCents
  assert.ok(cents && cents <= preview.maximumCents)
  assert.deepEqual(await t.wallet(), { balance: before.balance - cents, reserved: 0 })
})

await test('a new price version invalidates the model preview before any hold', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, calls, offer } = await modelShop(resources, 'wallet')
  const { confirm } = await offer()
  const before = await t.wallet()
  await t.admin.query(
    'UPDATE billing.wallet SET price_version=price_version+1 WHERE organization_id=$1',
    [t.fixture.org],
  )
  await assert.rejects(confirm(), { code: 'conflict' })
  assert.deepEqual(calls, [])
  assert.deepEqual(await t.wallet(), before)
  const orders = await t.admin.query('SELECT FROM data.visibility_exploration WHERE workspace_id=$1', [
    t.fixture.a,
  ])
  assert.equal(orders.rowCount, 0)
})

await test('withdrawing the mandate at provider reservation stops the model request', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, service, config, calls, program, offer } = await modelShop(resources, 'supplier')
  const grantId = randomUUID()
  await t.admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,updated_at)
     VALUES('openai','{"monthlyLimitCents":5000}','simulated',$1,1,1)`,
    [grantId],
  )
  const binding = providerSettings.priceBinding({ grantId, version: 1 })
  const meter = installationMeter(t.app)
  let reserved = ''
  service.configure(
    { openai: { ...config.openai, eurPerUsd: '1', binding } },
    {
      ...meter,
      async reserve(...args) {
        const result = await meter.reserve(...args)
        if (result === 'ok') {
          await t.setBudget(program, 'end')
          reserved = args[1]
        }
        return result
      },
    },
  )
  const { confirm } = await offer()
  const before = await t.wallet()
  const receipt = await confirm()
  assert.ok(reserved)
  assert.deepEqual(calls, [])
  assert.equal(receipt.chargedCents, 0)
  const usage = await t.admin.query('SELECT cost_cents FROM app.provider_usage WHERE id=$1', [reserved])
  assert.deepEqual(usage.rows, [{ cost_cents: 0 }])
  assert.deepEqual(await t.wallet(), before)
})

await test('Explorer pages reach run 50, isolate sites and search literally', async () => {
  await using t = await setup()
  const { owner, a, b } = t.fixture
  const service = visibilityService(t.app)
  const signal = new AbortController().signal
  const results = JSON.stringify([
    {
      provider: 'local',
      label: 'Local',
      model: 'local',
      state: 'completed',
      response: 'Antwort',
      citations: [],
      sources: [],
      followUps: [],
      brands: [],
      mentioned: false,
      cited: false,
      maximumCents: 0,
      chargedCents: 0,
      actualUsd: null,
    },
  ])
  await t.admin.query(
    `INSERT INTO data.visibility_exploration
 (workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,providers,maximum_cents,charged_cents,state,results,created_at)
 SELECT w.id,w.organization_id,w.customer_id,'test',gen_random_uuid(),'Frage '||n,'Test','DE','de','[]',0,0,'completed',$2,1000-n
 FROM app.workspace w CROSS JOIN generate_series(1,51) n WHERE w.id=$1`,
    [a, results],
  )
  const read = (page: number, search?: string, site = a) =>
    service.change(
      owner,
      site,
      VisibilityAction.parse({ action: 'explorer-status', page, search }),
      signal,
    )
  await assert.rejects(
    service.change(t.fixture.other, a, { action: 'explorer-status', page: 3 }, signal),
    { code: 'not_found' },
  )
  const legacy = await service.change(owner, a, { action: 'explorer-status' }, signal)
  assert.equal(legacy?.explorationTotal, undefined)
  assert.equal(legacy?.explorations?.length, 20)
  const first = await read(1)
  assert.equal(first?.explorations?.length, 20)
  assert.equal(first?.explorationTotal, 51)
  const third = await read(3)
  assert.equal(third?.explorations?.length, 11)
  assert.equal(third?.explorations?.[9]?.text, 'Frage 50')
  assert.equal((await read(1, 'FRAGE 50'))?.explorations?.[0]?.id, third?.explorations?.[9]?.id)
  assert.equal((await read(1, '%'))?.explorationTotal, 0)
  assert.equal((await read(1, 'Frage', b))?.explorationTotal, 0)
  assert.equal(VisibilityAction.safeParse({ action: 'explorer-status', page: 0 }).success, false)

  const row = third?.explorations?.[9]
  assert.ok(row)
  const lookup = VisibilityAction.parse({ action: 'explorer-status', explorationId: row.id })
  const selected = await service.change(owner, a, lookup, signal)
  assert.equal(selected?.exploration?.id, row.id)
  assert.deepEqual(selected?.explorations, legacy?.explorations)
  await assert.rejects(service.change(owner, b, lookup, signal), { code: 'not_found' })
  await assert.rejects(service.change(t.fixture.other, a, lookup, signal), { code: 'not_found' })
  const save = VisibilityAction.parse({
    action: 'explorer-save',
    explorationId: row.id,
    title: row.text,
    tracked: true,
  })
  await assert.rejects(service.change(owner, b, save, signal), { code: 'not_found' })
  await assert.rejects(service.change(t.fixture.other, a, save, signal), { code: 'not_found' })
  const saved = (await service.change(owner, a, save, signal))?.exploration
  assert.equal(saved?.id, row.id)
  assert.ok(saved?.savedPromptId)
  assert.equal(
    (await service.change(owner, a, save, signal))?.exploration?.savedPromptId,
    saved.savedPromptId,
  )
  assert.equal((await read(1))?.explorations?.[0]?.savedPromptId, null)
  const again = await service.change(owner, a, { action: 'reconcile', explorationId: row.id }, signal)
  assert.equal(again?.exploration?.id, row.id)
})

await test('Explorer counts receipts once, rounds each group and keeps old holds visible', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const now = Date.now()
  const old = now - 40 * 86400000
  await t.admin.query(
    `INSERT INTO data.visibility_exploration
     (workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,
      providers,maximum_cents,charged_cents,state,results,created_at,finished_at,actual_usd,eur_per_usd)
     SELECT w.id,w.organization_id,w.customer_id,'test',gen_random_uuid(),'Question '||n,'Test','DE','de',
      '[{"provider":"openrouter","maximumCents":7,"eurPerUsd":"1"}]',
      CASE WHEN n=1003 THEN 0 ELSE 7 END,
      CASE WHEN n<>1002 THEN 0 END,
      CASE n WHEN 1001 THEN 'failed' WHEN 1002 THEN 'unresolved' ELSE 'completed' END,
      jsonb_build_array(jsonb_build_object('provider','openrouter','state',
        CASE n WHEN 1001 THEN 'failed' WHEN 1002 THEN 'unresolved' ELSE 'completed' END,'actualUsd',usd)),
      CASE WHEN n=1002 THEN $3::bigint ELSE $2::bigint END,
      CASE WHEN n=1002 THEN $3::bigint+50 ELSE $2::bigint END,usd,'1'
     FROM app.workspace w CROSS JOIN generate_series(1,1003) n
     CROSS JOIN LATERAL (SELECT CASE n WHEN 1001 THEN '0.02' WHEN 1002 THEN NULL
      WHEN 1003 THEN '0.03' ELSE '0.0018' END AS usd) x WHERE w.id=$1`,
    [a, now, old],
  )
  await t.admin.query(
    `INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at,cost_cents,settled_at)
     SELECT data.exploration_reference(id,'openrouter'),'openrouter',7,created_at,
       ceil(actual_usd::numeric*100)::integer,finished_at
     FROM data.visibility_exploration WHERE workspace_id=$1 AND state='completed'`,
    [a],
  )
  const board = operatorBoardService(t.app)
  const view = await board.figures(owner, { from: now, until: now + 1 })
  assert.equal(view.products.length, 2)
  assert.partialDeepStrictEqual(
    view.products.find((r) => r.channel === 'cloud'),
    {
      product: 'visibility',
      supplierCents: 182,
      lostCents: 2,
      marginCents: -182,
      openCount: 1,
      openMaximumCents: 7,
      oldestOpenAt: old,
    },
  )
  assert.partialDeepStrictEqual(
    view.products.find((r) => r.channel === 'selfhost'),
    {
      product: 'visibility',
      supplierCents: 3,
      marginCents: -3,
    },
  )
  assert.equal(view.total.supplierCents, 185)
  assert.equal(view.daily.length, 2)
  const empty = await board.figures(owner, { from: now + 1, until: now + 2 })
  assert.deepEqual(empty.daily, [])
  assert.partialDeepStrictEqual(empty.total, { oldestOpenAt: old, openCount: 1, supplierCents: 0 })
})
