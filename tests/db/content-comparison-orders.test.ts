import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  ComparisonJob,
  comparisonLimits,
  type ComparisonPreview,
} from '@crawlfoundry/contracts/content-comparison'
import {
  contentComparison,
  comparisonOrders,
  maintainComparisons,
  processComparisonText,
  runComparisonJob,
} from '@crawlfoundry/core/content-comparison'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { work } from '@crawlfoundry/database'
import { setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { briefSystem } from './company-brief-fixture.ts'
import { fingerprint } from '../cloud-metrics.ts'
import { changeModule, digest, Fault, purchaseService, visibilityService } from '@crawlfoundry/core'
import { origin } from '../agent.ts'
import { serpShop } from '../serp-purchases.ts'
import { noResults, resultPage, type Hit } from '../serp-supplier.ts'

// One consent for everything a content comparison buys, from a simulated supplier.
const search = { market: 'DE', language: 'de' } as const

const compare = {
  ...search,
  action: 'start',
  phrase: 'Gartenhaus kaufen',
  device: 'desktop',
  assistants: ['google_ai_overview'],
  location: null,
  ownChoice: null,
} satisfies ComparisonPreview

async function comparisonShop(resources: AsyncDisposableStack, reply?: Parameters<typeof serpShop>[1]) {
  const t = await serpShop(resources, reply)
  const { a, owner } = t.fixture
  await work.markSiteCrawl(t.worker, true)
  const service = purchaseService(t.app, { keywordRates: undefined, research: t.research }, origin)
  const call = contentComparison(t.app, service.comparisons())
  const preview = async (phrase: string = compare.phrase) => {
    const offer = await call(owner, a, 'preview', { ...compare, phrase })
    assert.equal(offer.state, 'ready')
    assert.ok(offer.previewId)
    assert.equal(
      offer.items.reduce((n, item) => n + item.cents, 0),
      offer.maximumCents,
    )
    const consent = {
      previewId: offer.previewId,
      maximumCents: offer.maximumCents,
      request: randomUUID(),
    }
    return { offer, consent, start: () => call(owner, a, 'start', consent) }
  }
  return { ...t, call, previewComparison: preview }
}

await test('one comparison consent reserves once and an unsent page releases the whole hold', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources)
  const { a, owner, reader, other, b } = t.fixture
  const before = await t.wallet()
  const { offer, consent, start } = await t.previewComparison()
  assert.equal(offer.comparison.assistants[0]?.state, 'included')
  assert.equal(offer.comparison.charges?.[0]?.payer, 'wallet')
  assert.ok(offer.maximumCents > 0)
  assert.deepEqual(await t.wallet(), before)
  await assert.rejects(t.call(other, a, 'start', consent))
  await assert.rejects(t.call(owner, b, 'start', consent))
  await assert.rejects(t.call(reader, a, 'start', consent))
  await assert.rejects(t.call(owner, a, 'start', { ...consent, maximumCents: 0 }))
  const [first, second] = await Promise.all([start(), start()])
  assert.equal(first.id, second.id)
  assert.equal((await t.wallet())?.reserved, offer.maximumCents)
  await assert.rejects(t.call(owner, a, 'start', { ...consent, request: randomUUID() }))
  const stopped = await t.call(owner, a, 'stop', { id: first.id })
  assert.equal(stopped.state, 'stopped')
  await t.drain()
  assert.deepEqual(await t.wallet(), before)
  assert.equal(t.requests.length, 0)
})

await test('comparison admission rejects expiry, a higher price, lost funds and revoked access', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources)
  const { a, owner, org } = t.fixture
  const expired = await t.previewComparison()
  await t.admin.query('UPDATE jobs.comparison_purchase SET expires_at=1 WHERE id=$1', [
    expired.consent.previewId,
  ])
  await assert.rejects(expired.start())
  const changed = await t.previewComparison()
  await t.admin.query(
    `UPDATE jobs.comparison_purchase SET offer=jsonb_set(offer,'{items,0,unitPrice}','"0"')
    WHERE id=$1`,
    [changed.consent.previewId],
  )
  await assert.rejects(changed.start(), { code: 'conflict' })
  const short = await t.previewComparison()
  await t.admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [org])
  await assert.rejects(short.start())
  assert.equal((await t.wallet())?.reserved, 0)
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [org])
  const revoked = await t.previewComparison()
  await changeModule(t.app, owner, a, {
    feature: 'content',
    level: 'organization',
    version: 0,
    enabled: false,
  })
  await assert.rejects(revoked.start())
  assert.equal(
    (await t.admin.query('SELECT id FROM data.content_comparison WHERE workspace_id=$1', [a])).rowCount,
    0,
  )
  assert.equal(t.requests.length, 0)
})

await test('a restarted comparison reads a lost receipt and never resends the page', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources, (request) => {
    if (request.body?.includes('verloren')) throw new Error('Lost supplier reply')
    return undefined
  })
  const { consent, start, offer } = await t.previewComparison('verloren')
  const run = await start()
  await t.drain()
  const again = purchaseService(t.app, { keywordRates: undefined, research: t.research }, origin)
  const call = contentComparison(t.app, again.comparisons())
  const { a, owner } = t.fixture
  assert.equal((await call(owner, a, 'start', consent)).id, run.id)
  await t.drain()
  for (let i = 0; i < 3; i++) {
    const found = await t.admin.query<{ job: unknown }>(
      'SELECT jobs.comparison_job(r) AS job FROM data.content_comparison r WHERE id=$1',
      [run.id],
    )
    const job = ComparisonJob.parse(found.rows[0]?.job)
    await runComparisonJob(
      t.worker,
      job,
      () => assert.fail('Unexpected page read'),
      new AbortController().signal,
      false,
      comparisonOrders(t.worker),
    )
  }
  const view = await call(owner, a, 'read', { id: run.id })
  assert.equal(view.parts.find((p) => p.kind === 'serp')?.state, 'unknown')
  assert.equal(t.requests.length, 1)
  assert.ok(((await t.wallet())?.reserved ?? 0) <= offer.maximumCents)
})

await test('comparison page failures leave only the delivered lookup charged and reusable', async () => {
  await using resources = new AsyncDisposableStack()
  const hits = Array.from({ length: 10 }, (_, i) => ({ domain: `platz${i + 1}.auditfixture` }))
  const t = await comparisonShop(resources, (request) => resultPage(request, hits))
  const { owner, a } = t.fixture
  const { start, offer } = await t.previewComparison()
  const { id } = await start()
  await t.drain()
  const before = await t.wallet()
  assert.ok(before && before.balance < 1000 && before.balance >= 1000 - offer.maximumCents)
  assert.equal(before.reserved, 0)
  let failures = 0
  for (let i = 0; i < 10; i++) {
    // Let the host rest between attempts without making the test sleep.
    if (failures > 0 && failures < comparisonLimits.attempts)
      await t.admin.query(
        `UPDATE jobs.content_comparison_page SET read_at=read_at-$3::bigint
         WHERE workspace_id=$1 AND comparison_id=$2 AND state='waiting' AND reason='status'`,
        [a, id, comparisonLimits.hostMs + 1],
      )
    const found = await t.admin.query<{ job: unknown }>(
      'SELECT jobs.comparison_job(r) AS job FROM data.content_comparison r WHERE id=$1',
      [id],
    )
    await runComparisonJob(
      t.worker,
      ComparisonJob.parse(found.rows[0]?.job),
      async (page, _signal, permit) => {
        assert.equal(await permit?.(), true)
        if (page.origin === 'https://platz2.auditfixture') {
          failures++
          return { ok: false, reason: 'unreachable' }
        }
        return {
          ok: true,
          path: page.path,
          status: 200,
          redirects: 0,
          html:
            '<main><h1>Gartenhaus</h1><h2>Was kostet der Aufbau?</h2><p>' +
            'Die Montage ist im Preis enthalten. '.repeat(30) +
            '</p></main>',
        }
      },
      new AbortController().signal,
      false,
      comparisonOrders(t.worker),
    )
    if ((await t.call(owner, a, 'read', { id })).finishedAt) break
  }
  const done = await t.call(owner, a, 'read', { id })
  assert.ok(done.finishedAt)
  assert.equal(failures, 3)
  assert.equal(done.state, 'partial')
  assert.equal(
    done.result?.answers.find((answer) => answer.provider === 'google_ai_overview')?.noOverview,
    false,
  )
  assert.equal(done.parts.find((p) => p.kind === 'serp')?.state, 'ready')
  assert.equal(done.chargedCents, 1000 - before.balance)
  const reuse = await t.previewComparison()
  assert.equal(reuse.offer.maximumCents, 0)
  assert.equal(reuse.offer.comparison.assistants[0]?.state, 'stored')
  assert.equal(reuse.offer.reused.count, 1)
  await t.call(owner, a, 'stop', { id: (await reuse.start()).id })
  await t.drain()
  assert.equal(t.requests.length, 1)
  assert.deepEqual(await t.wallet(), before)
})

async function comparisonTextShop(resources: AsyncDisposableStack) {
  // Drive the server manually so its background poll cannot take the ticket.
  const timer = globalThis.setInterval
  globalThis.setInterval = ((run: () => void) => timer(run, 2 ** 30)) as typeof timer
  using restore = new DisposableStack()
  restore.defer(() => {
    globalThis.setInterval = timer
  })
  const domain = 'garten-tirol.de'
  const hits = Array.from({ length: 10 }, (_, i) => {
    const host = i ? 'platz' + i + '-haus.de' : domain
    return { domain: host, url: 'https://' + host + '/gartenhaus' }
  })
  const t = await comparisonShop(resources, (request) => resultPage(request, hits))
  const { owner, a } = t.fixture
  await t.admin.query("UPDATE app.workspace SET domain=$2,origin='https://'||$2 WHERE id=$1", [
    a,
    domain,
  ])
  const brief = await briefSystem({ app: t.app, worker: t.worker, admin: t.admin, owner })
  await setPurchaseChannel(t.admin, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const account = await t.admin.query<{ hash: string }>('SELECT billing.model_account() AS hash')
  await t.permit({ supplier: 'openrouter', products: ['agent'], accountHash: account.rows[0]!.hash })
  const service = purchaseService(
    t.app,
    {
      research: t.research,
      keywordRates: undefined,
      knowledgeHub: brief.options.hub,
      textSend: brief.options.send,
    },
    origin,
  )
  const call = contentComparison(t.app, service.comparisons())
  const signal = new AbortController().signal
  const orders = comparisonOrders(t.worker)
  const maintain = () => maintainComparisons(t.worker, orders)
  const send = (db = t.app) => processComparisonText(db, brief.options, signal)
  const start = async (phrase: string) => {
    const offer = await call(owner, a, 'preview', { ...compare, phrase })
    assert.equal(offer.comparison.method, 'model')
    assert.equal(offer.comparison.calls, comparisonLimits.calls)
    const { id } = await call(owner, a, 'start', {
      previewId: offer.previewId!,
      maximumCents: offer.maximumCents,
      request: randomUUID(),
    })
    await t.drain()
    return id
  }
  const step = async (id: string) => {
    const { rows } = await t.admin.query<{ job: unknown }>(
      'SELECT jobs.comparison_job(r) AS job FROM data.content_comparison r WHERE id=$1',
      [id],
    )
    await runComparisonJob(
      t.worker,
      ComparisonJob.parse(rows[0]?.job),
      async (page, _signal, permit) => {
        assert.equal(await permit?.(), true)
        const html = '<main><h2>Was kostet der Aufbau?</h2><p>Die Montage kostet 450 Euro.</p></main>'
        return { ok: true, path: page.path, status: 200, redirects: 0, html }
      },
      signal,
      false,
      orders,
    )
  }
  const queue = async (id: string) => {
    for (let i = 0; i < 50; i++) {
      await step(id)
      const pending = await t.admin.query(
        'SELECT FROM jobs.comparison_purchase WHERE run=$1 AND pending IS NOT NULL',
        [id],
      )
      if (pending.rowCount) return
    }
    assert.fail('No comparison text queued')
  }
  const reply = (content: string, cost = 0.002) =>
    JSON.stringify({
      id: 'gen-local',
      model: (JSON.parse(brief.sent.at(-1)!) as { model: string }).model,
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 900, completion_tokens: 90, cost },
    })
  return { ...t, ...brief, call, start, step, queue, sendText: send, maintain, reply, domain }
}

await test('comparison retries before dispatch and preserves slow and waiting calls of one organization', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonTextShop(resources)
  const one = await t.start(compare.phrase)
  const two = await t.start('Gartenhaus aufbauen')
  await t.queue(one)
  await t.admin.query(
    'UPDATE jobs.content_comparison_page SET read_at=read_at-$2::bigint WHERE comparison_id=$1',
    [one, comparisonLimits.hostMs + 1],
  )
  await t.queue(two)
  await t.admin.query(
    "UPDATE jobs.comparison_purchase SET pending=pending||jsonb_build_object('at',1) WHERE run=$1",
    [one],
  )
  let step = 0
  await t.sendText({
    ...t.app,
    entry: (work) =>
      ++step === 2
        ? Promise.reject(Object.assign(new Error('Deadlock'), { code: '40P01' }))
        : t.app.entry(work),
  })
  assert.equal(t.sent.length, 0)
  await t.maintain()
  let overlap = false
  t.play.reply = async () => {
    if (t.sent.length === 1) {
      await t.admin.query('UPDATE jobs.comparison_purchase SET sent_at=sent_at-130000 WHERE run=$1', [
        one,
      ])
      await t.maintain()
      await t.sendText()
      overlap = t.sent.length > 1
      return t.reply('[]')
    }
    return t.reply('[{}]')
  }
  step = 0
  let locked = false
  await t.sendText({
    ...t.app,
    entry: async (work) => {
      if (++step !== 2) return t.app.entry(work)
      await t.admin.query('BEGIN')
      try {
        await t.admin.query('SELECT FROM data.content_comparison WHERE id=$1 FOR UPDATE', [one])
        const sending = t.app.entry(work)
        await new Promise((resolve) => setTimeout(resolve, 200))
        await t.admin.query('SELECT FROM jobs.comparison_purchase WHERE run=$1 FOR UPDATE NOWAIT', [one])
        locked = true
        return sending
      } finally {
        await t.admin.query('ROLLBACK')
      }
    },
  })
  assert.ok(locked)
  assert.equal(overlap, false)
  await t.sendText()
  assert.equal(t.sent.length, 2)
  for (const id of [one, two]) await t.step(id)
  await t.maintain()
  await t.maintain()
  for (const id of [one, two]) {
    const { rows } = await t.admin.query<{ charged: number; usd: string }>(
      `SELECT b.charged_cents AS charged,b.usd FROM jobs.company_brief b
       JOIN jobs.comparison_purchase c ON c.ref=b.id WHERE c.run=$1`,
      [id],
    )
    assert.equal(Number(rows[0]?.usd), 0.002)
    assert.equal(rows[0]?.charged, id === one ? 1 : 0)
  }
  assert.equal((await t.wallet())?.reserved, 0)
})

await test('a bad second comparison reply counts only on the supplier invoice', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonTextShop(resources)
  const id = await t.start(compare.phrase)
  await t.queue(id)
  const row = {
    passage: 1,
    question: 'Was kostet der Aufbau?',
    quote: 'Die Montage kostet 450 Euro.',
    level: 'answered',
  }
  t.play.reply = () => Promise.resolve(t.reply(JSON.stringify([row])))
  await t.sendText()
  await t.queue(id)
  t.play.reply = () => Promise.resolve(t.reply('unreadable'))
  await t.sendText()
  await t.step(id)
  await t.maintain()
  const { rows } = await t.admin.query<{ charged: number; usd: string }>(
    `SELECT b.charged_cents AS charged,b.usd FROM jobs.company_brief b
     JOIN jobs.comparison_purchase c ON c.ref=b.id WHERE c.run=$1`,
    [id],
  )
  assert.equal(Number(rows[0]?.usd), 0.004)
  assert.equal(rows[0]?.charged, 1)
  assert.equal((await t.wallet())?.reserved, 0)
})

await test('a page change waits for settlement, then accepts an unknown text receipt', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonTextShop(resources)
  const { owner, a } = t.fixture
  const id = await t.start(compare.phrase)
  await t.queue(id)
  const url = 'https://' + t.domain + '/gartenhaus'
  const preview = () => t.call(owner, a, 'preview', { action: 'own', id, url })
  t.play.reply = async () => {
    await t.call(owner, a, 'stop', { id })
    throw new Error('Missing receipt')
  }
  await t.sendText()
  await assert.rejects(preview(), { code: 'conflict' })
  await t.maintain()
  await t.maintain()
  const done = await t.call(owner, a, 'read', { id })
  assert.equal(done.parts.find((p) => p.kind === 'text')?.state, 'unknown')
  const offer = await preview()
  const run = await t.call(owner, a, 'own', {
    id,
    url,
    previewId: offer.previewId!,
    maximumCents: offer.maximumCents,
    request: randomUUID(),
  })
  assert.equal(run.id, id)
  await t.call(owner, a, 'stop', { id })
  assert.equal(t.sent.length, 1)
})

await test('an unavailable subscription never moves comparison text to the wallet', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources)
  const { owner, a } = t.fixture
  await t.admin.query('INSERT INTO app.chatgpt_link(user_id) VALUES($1) ON CONFLICT DO NOTHING', [
    owner.subject,
  ])
  await t.admin.query(
    `UPDATE app.chatgpt_link SET plan_id=$2,model='gpt-5',reason='reconnect' WHERE user_id=$1`,
    [owner.subject, randomUUID()],
  )
  const service = purchaseService(
    t.app,
    {
      research: t.research,
      keywordRates: undefined,
      knowledgeHub: { profile: t.research.profile, refresh: () => Promise.resolve() },
    },
    origin,
  )
  const call = contentComparison(t.app, service.comparisons())
  const offer = await call(owner, a, 'preview', compare)
  assert.equal(offer.comparison.method, 'words')
  assert.equal(offer.comparison.calls, 0)
  assert.equal(offer.comparison.unavailableWay, 'chatgpt_plan')
  assert.deepEqual(
    offer.comparison.charges?.map((c) => c.part),
    ['serp'],
  )
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.equal(t.requests.length, 0)
})

await test('a rejected answer admission rolls back the lookup, run and wallet together', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources)
  const { owner, a } = t.fixture
  await t.permit({
    supplier: 'openrouter',
    accountHash: fingerprint('openrouter-account'),
    products: ['visibility'],
  })
  await setPurchaseChannel(t.admin, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const calls: string[] = []
  const desk = visibilityService(t.app, {
    openrouter: { apiKey: randomUUID() },
    transports: {
      openrouter: () => {
        calls.push('openrouter')
        return Promise.resolve('{}')
      },
    },
  })
  let admitted = false
  const service = purchaseService(
    t.app,
    {
      research: t.research,
      keywordRates: undefined,
      questions: () => ({
        ...desk,
        async acceptExploration(...args) {
          await desk.acceptExploration(...args)
          admitted = true
          throw new Fault('limit_reached')
        },
      }),
    },
    origin,
  )
  const call = contentComparison(t.app, service.comparisons())
  const offer = await call(owner, a, 'preview', { ...compare, assistants: ['openrouter'] })
  assert.ok(offer.previewId)
  assert.deepEqual(
    offer.comparison.charges?.map((c) => c.part),
    ['serp', 'answers'],
  )
  const before = await t.wallet()
  await assert.rejects(
    call(owner, a, 'start', {
      request: randomUUID(),
      previewId: offer.previewId,
      maximumCents: offer.maximumCents,
    }),
    { code: 'limit_reached' },
  )
  assert.equal(admitted, true)
  await t.drain()
  assert.deepEqual(await t.wallet(), before)
  assert.equal(
    (await t.admin.query('SELECT id FROM data.visibility_exploration WHERE workspace_id=$1', [a]))
      .rowCount,
    0,
  )
  assert.equal(
    (await t.admin.query('SELECT id FROM data.content_comparison WHERE workspace_id=$1', [a])).rowCount,
    0,
  )
  assert.deepEqual(calls, [])
  assert.deepEqual(t.requests, [])
})

await test('comparison mandates must cover all three groups before automatic purchase', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources)
  const program = await t.server.connect('api')
  await t.agree(program, { groups: ['content', 'research'] })
  const actor = {
    kind: program.channel,
    digest: digest(program.token),
    client: '',
    area: 'content',
    right: 'buy',
    resource: new URL(program.address, t.server.origin).href,
  } as const
  const service = purchaseService(
    t.app,
    { keywordRates: undefined, research: t.research },
    t.server.origin,
  )
  const call = { actor, site: t.fixture.a }
  const offer = await service.preview(call, 'content.comparison', compare)
  assert.equal(offer.state, 'needs_approval')
  assert.equal(offer.reason, 'not_included')
  assert.ok(offer.previewId)
  const pending = await service.confirm(call, offer.previewId, () => actor)
  assert.equal(pending.state, 'waiting_approval')
  assert.deepEqual(pending.runs, [])
  await t.drain()
  assert.equal(t.requests.length, 0)
  assert.equal((await t.wallet())?.reserved, 0)
})

for (const channel of ['api', 'mcp'] as const) {
  await test(channel + ' comparison confirmation asks for approval outside the mandate', async () => {
    await using resources = new AsyncDisposableStack()
    const t = await comparisonShop(resources)
    const program = await t.server.connect(channel)
    const post = (suffix: string, tool: string, body: object) =>
      channel === 'api'
        ? t.send(program, '/content/comparisons' + suffix, body)
        : t.server.call(program, tool, body)
    const preview = async (phrase: string) =>
      t.data(
        PurchasePreview,
        await post('/preview', 'content_comparison_preview', { comparison: { ...compare, phrase } }),
      )
    const pending = await preview('Gartenhaus')
    assert.equal(pending.state, 'needs_approval')
    assert.ok(pending.previewId)
    const consent = {
      previewId: pending.previewId,
      maximumCents: pending.maximumCents,
      request: randomUUID(),
    }
    const start = (value: object) => post('', 'content_comparison_start', value)
    assert.equal((await start({ ...consent, maximumCents: pending.maximumCents + 1 })).status, 409)
    const asked = t.data(Purchase, await start(consent))
    assert.equal(asked.state, 'waiting_approval')
    assert.ok(asked.approval?.url)
    assert.deepEqual(asked.runs, [])
    assert.equal((await t.confirm(program, pending.previewId)).state, 'waiting_approval')
    assert.equal(t.requests.length, 0)
    assert.equal((await t.wallet())?.reserved, 0)

    await t.agree(program, { groups: ['content', 'research', 'ai_visibility'] })
    const ready = await preview('Gartenhaus kaufen')
    assert.equal(ready.state, 'ready')
    assert.ok(ready.previewId)
    const input = {
      ...consent,
      request: randomUUID(),
      previewId: ready.previewId,
      maximumCents: ready.maximumCents,
    }
    const stranger = await t.server.connect(channel)
    const foreign =
      channel === 'api'
        ? await t.send(stranger, '/content/comparisons', input)
        : await t.server.call(stranger, 'content_comparison_start', input)
    assert.equal(foreign.status, 404)
    const bought = t.data(Purchase, await start(input))
    assert.equal(bought.state, 'accepted')
    assert.equal(bought.kind, 'content.comparison')
    assert.deepEqual((await t.confirm(program, ready.previewId)).runs, bought.runs)
    assert.deepEqual(t.data(Purchase, await start(input)).runs, bought.runs)
    const runs = await t.admin.query('SELECT id FROM data.content_comparison WHERE workspace_id=$1', [
      t.fixture.a,
    ])
    assert.equal(runs.rowCount, 1)
  })
}

// Hosts rest between two pages. The tests do not wait for it.
const rest = (t: Pick<Awaited<ReturnType<typeof comparisonShop>>, 'admin'>, site: string) =>
  t.admin.query(
    'UPDATE jobs.content_comparison_page SET read_at=read_at-$2::bigint WHERE workspace_id=$1',
    [site, comparisonLimits.hostMs + 1],
  )
// A whole run with the same short page behind every address.
async function complete(t: Awaited<ReturnType<typeof comparisonShop>>, id: string) {
  const { owner, a } = t.fixture
  for (let i = 0; i < 20; i++) {
    const view = await t.call(owner, a, 'read', { id })
    if (view.finishedAt) return view
    await rest(t, a)
    const { rows } = await t.admin.query<{ job: unknown }>(
      'SELECT jobs.comparison_job(r) AS job FROM data.content_comparison r WHERE id=$1',
      [id],
    )
    await runComparisonJob(
      t.worker,
      ComparisonJob.parse(rows[0]?.job),
      async (page, _signal, permit) => {
        assert.equal(await permit?.(), true)
        const html = '<main><h2>Was kostet der Aufbau?</h2><p>Die Montage kostet 450 Euro.</p></main>'
        return { ok: true, path: page.path, status: 200, redirects: 0, html }
      },
      new AbortController().signal,
      false,
      comparisonOrders(t.worker),
    )
  }
  const { rows } = await t.admin.query('SELECT state,lease_until FROM data.content_comparison')
  const parts = await t.admin.query('SELECT kind,state,reason FROM jobs.content_comparison_part')
  const tasks = await t.admin.query('SELECT state,issue,progress,charged_cents FROM data.discovery_task')
  return assert.fail(JSON.stringify([rows, parts.rows, tasks.rows]))
}
const tenHits = (): Hit[] =>
  Array.from({ length: 10 }, (_, i) => ({ domain: `platz${i + 1}.auditfixture` }))
function refused(request: Parameters<typeof noResults>[0], code: number) {
  const reply = JSON.parse(noResults(request)) as { cost: number; tasks: object[] }
  return JSON.stringify({
    ...reply,
    cost: 0,
    tasks: reply.tasks.map((task) => ({ ...task, status_code: code, cost: 0 })),
  })
}

await test('a refused results page names its reason and is repeated alone', async () => {
  await using resources = new AsyncDisposableStack()
  let broken = true
  const t = await comparisonShop(resources, (request) =>
    broken ? refused(request, 40200) : resultPage(request, tenHits()),
  )
  const { owner, a, reader } = t.fixture
  const { start } = await t.previewComparison()
  const { id } = await start()
  await t.drain()
  // The balance of an own account is the business of its operator. In the cloud it is nobody else's.
  await t.admin.query(
    `UPDATE data.discovery_task SET plan=jsonb_set(plan,'{channel}','"selfhost"') WHERE workspace_id=$1`,
    [a],
  )
  const failed = await complete(t, id)
  const serp = failed.parts.find((part) => part.kind === 'serp')
  const overview = failed.parts.find((part) => part.kind === 'answer')
  assert.ok(serp && overview)
  assert.deepEqual([serp.state, serp.reason], ['failed', 'provider_balance'])
  assert.deepEqual([failed.state, failed.reason], ['failed', 'provider_balance'])
  assert.equal((await t.wallet())?.reserved, 0)
  const again = (part: string) => t.call(owner, a, 'preview', { action: 'retry', id, part })
  // The overview has no order of its own.
  await assert.rejects(again(overview.operationId), { code: 'conflict' })
  await assert.rejects(t.call(reader, a, 'preview', { action: 'retry', id, part: serp.operationId }))
  broken = false
  const offer = await again(serp.operationId)
  assert.deepEqual(
    offer.comparison.charges?.map(({ part }) => part),
    ['serp'],
  )
  assert.ok(offer.maximumCents > 0)
  const sent = t.requests.length
  await t.call(owner, a, 'retry', {
    ...{ id, part: serp.operationId, previewId: offer.previewId!, maximumCents: offer.maximumCents },
    request: randomUUID(),
  })
  await t.drain()
  const done = await complete(t, id)
  assert.equal(t.requests.length, sent + 1)
  assert.deepEqual(done.result?.google, { state: 'ready', unknown: [] })
  assert.equal(done.result?.sources.filter((source) => source.role === 'result').length, 10)
  await assert.rejects(again(serp.operationId), { code: 'conflict' })
})

await test('only an answer without results says that Google shows nothing', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources, (request) =>
    request.body?.includes('leer') ? noResults(request) : refused(request, 40501),
  )
  for (const [phrase, reason] of [
    ['leer', 'no_results'],
    ['gescheitert', 'supplier'],
  ] as const) {
    const { id } = await (await t.previewComparison(phrase)).start()
    await t.drain()
    assert.equal((await complete(t, id)).reason, reason)
  }
})

await test('a place of the results page without a known website stays unknown', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources, (request) => {
    const page = JSON.parse(resultPage(request, tenHits())) as {
      tasks: {
        result: { items: { type: string; rank_group: number; url?: string; domain?: string }[] }[]
      }[]
    }
    for (const item of page.tasks[0]!.result[0]!.items)
      if (item.type === 'organic' && item.rank_group === 4) {
        delete item.url
        delete item.domain
      }
    return JSON.stringify(page)
  })
  const { owner, a } = t.fixture
  const url = 'https://garten-tirol.de/gartenhaus'
  await t.admin.query("UPDATE app.workspace SET domain=$2,origin='https://'||$2 WHERE id=$1", [
    a,
    'garten-tirol.de',
  ])
  const { id } = await (await t.previewComparison()).start()
  await t.drain()
  const done = await complete(t, id)
  assert.deepEqual(done.result?.google, { state: 'ready', unknown: [4] })
  // A page of the website itself that Google did not show.
  const own = await t.call(owner, a, 'preview', { action: 'own', id, url })
  await t.call(owner, a, 'own', {
    ...{ id, url, previewId: own.previewId! },
    ...{ maximumCents: own.maximumCents, request: randomUUID() },
  })
  const { result } = await complete(t, id)
  assert.ok(result && 'url' in result.own)
  assert.deepEqual([result.own.place, result.own.placeState], [null, 'unclear'])
})

await test('a refused AI text costs nothing, names its reason and is repeated alone', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonTextShop(resources)
  const { owner, a } = t.fixture
  const id = await t.start(compare.phrase)
  const before = await t.wallet()
  t.play.reply = () =>
    Promise.reject(
      new ProviderResponse(429, JSON.stringify({ error: { code: 'credit_balance_exhausted' } })),
    )
  const finish = async () => {
    for (let i = 0; i < 20; i++) {
      await rest(t, a)
      await t.step(id)
      await t.sendText()
      const view = await t.call(owner, a, 'read', { id })
      if (view.finishedAt) return view
    }
    return assert.fail('The comparison did not end')
  }
  const failed = await finish()
  const text = failed.parts.find((part) => part.kind === 'text')
  assert.ok(text)
  assert.deepEqual([text.state, text.reason, failed.method], ['failed', 'provider_balance', 'words'])
  assert.ok(failed.result?.topics.length)
  assert.equal((await t.wallet())?.reserved, 0)
  assert.equal((await t.wallet())?.balance, before?.balance)
  const bought = t.requests.length
  const offer = await t.call(owner, a, 'preview', { action: 'retry', id, part: text.operationId })
  assert.deepEqual(
    offer.comparison.charges?.map(({ part }) => part),
    ['text'],
  )
  await t.call(owner, a, 'retry', {
    ...{ id, part: text.operationId, previewId: offer.previewId!, maximumCents: offer.maximumCents },
    request: randomUUID(),
  })
  t.play.reply = () => Promise.resolve(t.reply('[]'))
  const done = await finish()
  const again = done.parts.find((part) => part.kind === 'text')
  assert.equal(again?.state, 'ready')
  assert.notEqual(again?.operationId, text.operationId)
  assert.equal(t.requests.length, bought)
  assert.equal((await t.wallet())?.reserved, 0)
})

await test('an assistant whose account is empty says so and stays repeatable', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await comparisonShop(resources, (request) => resultPage(request, tenHits()))
  const { owner, a } = t.fixture
  await t.permit({
    supplier: 'openrouter',
    accountHash: fingerprint('openrouter-account'),
    products: ['visibility'],
  })
  await setPurchaseChannel(t.admin, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const desk = visibilityService(t.app, {
    openrouter: { apiKey: randomUUID() },
    transports: {
      openrouter: () => Promise.reject(new ProviderResponse(429)),
    },
  })
  const service = purchaseService(
    t.app,
    { research: t.research, keywordRates: undefined, questions: () => desk },
    origin,
  )
  const call = contentComparison(t.app, service.comparisons())
  const offer = await call(owner, a, 'preview', { ...compare, assistants: ['openrouter'] })
  const { id } = await call(owner, a, 'start', {
    ...{ request: randomUUID(), previewId: offer.previewId!, maximumCents: offer.maximumCents },
  })
  await t.drain()
  // What the adapter stores after HTTP 429 with the code of an empty account of one's own.
  await t.admin.query(
    `UPDATE data.visibility_exploration SET results=jsonb_build_array((results->0)
      ||'{"refusal":"balance","maximumCents":0}') WHERE workspace_id=$1`,
    [a],
  )
  const done = await complete(t, id)
  const part = done.parts.find(({ kind }) => kind === 'answer')
  assert.deepEqual([part?.state, part?.reason], ['failed', 'provider_balance'])
  assert.equal(done.result?.answers[0]?.reason, 'provider_balance')
  const again = await call(owner, a, 'preview', { action: 'retry', id, part: part!.operationId })
  assert.deepEqual(
    again.comparison.charges?.map((charge) => charge.part),
    ['answers'],
  )
})
