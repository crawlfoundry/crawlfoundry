import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  StartAnalysis,
  type AnalysisRun,
  type StatementKey,
} from '@crawlfoundry/contracts/website-knowledge'
import { origin } from '../agent.ts'
import { contentComparison } from '@crawlfoundry/core/content-comparison'
import { purchaseService, startAudit } from '@crawlfoundry/core'
import {
  analysisService,
  analysisStatus,
  listStatements,
  processKnowledge,
  readKnowledgePages,
} from '@crawlfoundry/core/website-knowledge'
import { processAudit } from '@crawlfoundry/core/worker'
import { work, type Database, type Principal } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { standard } from '../setup.ts'
import { briefSystem } from './company-brief-fixture.ts'

type System = { app: Database; worker: Database; admin: Client; owner: Principal; a: WorkspaceId }
type Item = { page: number; area: string; text: string; quote: string }
export const key = ({ id, version, field }: StatementKey) => ({ id, version, field })

// A checked website whose pages the test writes itself, and a model that repeats their first line.
export async function analysing(system: System) {
  const { options, play, sent, key: secret } = await briefSystem(system)
  const site = await analysisSite(system, options)
  const answers = () => site.answer(sent.at(-1)!)
  play.reply = answers
  return { ...site, options, play, answers, sent, secret }
}

export async function analysisSite(
  { app, worker, admin, owner, a }: System,
  options: Parameters<typeof processKnowledge>[1],
) {
  const { operationId } = await startAudit(app, owner, a, randomUUID(), standard)
  await processAudit(worker, sampleSource, operationId)
  await admin.query("UPDATE app.workspace SET origin='https://garten.auditfixture' WHERE id=$1", [a])
  const html = new Map<string, string>()
  // The most important page first. A page can carry other facts, a query is a page of its own.
  async function pages(
    list: string[],
    change: Record<string, { status?: number; facts?: object }> = {},
  ) {
    await work.markSiteCrawl(worker, true)
    for (const path of list) if (!html.has(path)) html.set(path, `<p>Satz von ${path}.</p>`)
    await admin.query('DELETE FROM data.audit_page WHERE workspace_id=$1', [a])
    await admin.query(
      `INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,(SELECT max(normalization) FROM data.url_ref WHERE workspace_id=$1),p FROM unnest($2::text[]) p
       WHERE NOT EXISTS(SELECT FROM data.url_ref u WHERE u.workspace_id=$1 AND u.path=p)`,
      [a, list],
    )
    await admin.query(
      `INSERT INTO data.audit_page(workspace_id,audit_id,ordinal,url_id,status,facts,issues,incoming)
       SELECT $1,(SELECT id FROM data.audit WHERE workspace_id=$1 ORDER BY checked_at DESC LIMIT 1),t.n-1,
         (SELECT id FROM data.url_ref u WHERE u.workspace_id=$1 AND u.path=t.p LIMIT 1),
         coalesce(($3::jsonb->t.p->>'status')::integer,200),coalesce($3::jsonb->t.p->'facts','{}'),'{}',(1000-t.n)::integer
       FROM unnest($2::text[]) WITH ORDINALITY t(p,n)`,
      [a, list, JSON.stringify(change)],
    )
  }
  // What the model got, per call and page.
  const read = (body: string) => {
    const { messages } = JSON.parse(body) as { messages: { content: string }[] }
    const content = messages[1]!.content
    const data = content.slice(content.indexOf('['), content.lastIndexOf(']') + 1)
    return JSON.parse(data) as { page: number; text: string }[]
  }
  const model = {
    cost: 0.001 as number | null,
    items: (texts: { page: number; text: string }[]): Item[] =>
      texts.flatMap(({ page, text }) => {
        const quote = text.split('\n')[0]!
        return quote ? [{ page, area: 'offer', text: quote, quote }] : []
      }),
    content: undefined as string | undefined,
  }
  const calls: string[] = []
  const answer = (body: string) => {
    calls.push(body)
    if (options.connect) {
      const { provider, max_tokens: limit } = JSON.parse(body) as {
        provider: object
        max_tokens: number
      }
      assert.partialDeepStrictEqual(provider, { zdr: true, data_collection: 'deny' })
      assert.equal(limit, 3600)
    }
    const content = model.content ?? JSON.stringify({ items: model.items(read(body)) })
    return Promise.resolve(
      JSON.stringify({
        id: options.connect ? 'gen-knowledge-' + calls.length : 'gen-local',
        choices: [{ message: { content } }],
        ...(model.cost !== null && {
          usage: { prompt_tokens: 32, completion_tokens: 10, cost: model.cost },
        }),
      }),
    )
  }
  const service = analysisService(app, options.hub, options.connect)
  const quote = async (person: Principal = owner) => {
    // The page reader counts as down 45 seconds after its last sign of life.
    await work.markSiteCrawl(worker, true)
    const { offer, status } = await service.preview(person, a, {})
    assert.equal(status, 'ready')
    assert.ok(offer)
    return offer
  }
  const start = async (person: Principal = owner) => {
    const { previewId, maximumCents } = await quote(person)
    const { run } = await service.start(person, a, { previewId, maximumCents, confirmed: true })
    return run ?? assert.fail()
  }
  const status = async (id?: string): Promise<AnalysisRun> =>
    (await analysisStatus(app, owner, a, id ? { id } : {})).run ?? assert.fail()
  const stop = new AbortController()
  const fetched: string[] = []
  const reads = () =>
    readKnowledgePages(
      worker,
      async (job, _, permit) => {
        assert.equal(job.binding?.workspaceId, a)
        assert.equal(job.origin, 'https://garten.auditfixture')
        assert.ok(await permit?.())
        fetched.push(job.path)
        const page = html.get(job.path)
        if (page === undefined) return { ok: false, reason: 'unreachable' }
        return { ok: true, path: job.path, status: 200, redirects: 0, html: page }
      },
      stop.signal,
    )
  const pass = () => processKnowledge(app, options, stop.signal)
  // One group: the server waits while the worker reads.
  async function group(during?: () => Promise<unknown>) {
    let busy = true
    const done = pass().finally(() => (busy = false))
    while (busy) if (!(await reads())) await Promise.all([delay(15), during?.()])
    await done
  }
  // The same beside a server that takes groups on its own.
  async function until(done: (run: AnalysisRun) => boolean) {
    for (let i = 0; i < 400; i++) {
      const now = await status()
      if (done(now)) return now
      await group()
    }
    return assert.fail('The analysis did not get there')
  }
  async function run(person: Principal = owner) {
    const { id } = await start(person)
    for (let i = 0; i < 12; i++) {
      const now = await status(id)
      if (!['queued', 'running', 'cancelling'].includes(now.state)) return now
      await group()
    }
    return assert.fail('The analysis did not end')
  }
  const list = async (filter: Parameters<typeof listStatements>[3] = {}) =>
    (await listStatements(app, owner, a, { limit: 100, ...filter })).items
  // Lets the lease of the server run out, as after a crash.
  const expire = () =>
    admin.query('UPDATE jobs.knowledge_analysis SET lease_until=1 WHERE lease_until>1')
  return {
    ...{ calls, answer, html, pages, read, model, service, quote, start },
    ...{ status, stop, fetched, reads, pass, group, until, run, list, expire },
  }
}

export async function extendedKnowledge(
  site: Awaited<ReturnType<typeof analysisSite>>,
  { owner: operator, a }: System,
  balance: () => Promise<number>,
  legacy: { active: boolean },
) {
  const start = await balance()
  await site.pages(Array.from({ length: 101 }, (_, i) => '/more-' + i))
  const preview = () => site.service.preview(operator, a, { pages: 101 })
  legacy.active = true
  assert.partialDeepStrictEqual(await preview(), { status: 'closed', offer: null })
  const small = await site.quote()
  assert.equal(small.pages, 100)
  legacy.active = false
  const { offer } = await preview()
  assert.ok(offer?.connectPayer)
  assert.equal(offer.groups, 11)
  assert.ok(offer.maximumCents >= small.maximumCents)
  const { previewId, maximumCents } = offer
  const order = { previewId, maximumCents, confirmed: true as const }
  legacy.active = true
  await assert.rejects(site.service.start(operator, a, order), { code: 'conflict' })
  assert.equal(await balance(), start)
  legacy.active = false
  await site.service.start(operator, a, order)
  for (let i = 0; i < 11; i++) await site.group()
  const result = await site.status(previewId)
  assert.partialDeepStrictEqual(result, { state: 'completed', processed: 101 })
  assert.ok(result.chargedCents && result.chargedCents <= maximumCents)
  assert.equal(await balance(), start - result.chargedCents)
}

export async function unconfirmedSize(
  site: Awaited<ReturnType<typeof analysisSite>>,
  { app, owner, a }: System,
  hub: Parameters<typeof analysisService>[1],
  connect: NonNullable<Parameters<typeof analysisService>[2]>,
) {
  await site.pages(Array.from({ length: 500 }, (_, i) => '/guide-' + i))
  const prices: number[] = []
  const service = analysisService(app, hub, {
    textProof: connect.textProof,
    textClient: async (...args) => {
      const client = await connect.textClient(...args)
      assert.ok(client)
      return {
        ...client,
        // The relay can price a long list but never confirms support for more parts.
        price: async (usd: string[], signal?: AbortSignal) => {
          const reply = await client.price(usd, signal)
          assert.ok('maximumCents' in reply)
          prices.push(reply.maximumCents.length)
          return reply
        },
      }
    },
  })
  const large = await service.preview(owner, a, { pages: 500 })
  assert.partialDeepStrictEqual(large, { status: 'closed', offer: null })
  assert.equal((await service.preview(owner, a, {})).offer?.pages, 100)
  assert.deepEqual(prices, [50, 10])
}

export async function settlePages(
  site: Awaited<ReturnType<typeof analysisSite>>,
  { app, owner, a }: System,
  reader: Principal,
  pages: 100 | 500,
  balance: () => Promise<number>,
) {
  const paths = Array.from({ length: pages + 1 }, (_, i) => `/batch-${pages}-${i}`)
  await site.pages(paths)
  const before = await balance()
  const calls = site.calls.length
  const fetched = site.fetched.length
  const choice = pages === 100 ? {} : { pages }
  await assert.rejects(site.service.preview(reader, a, choice), { code: 'forbidden' })
  const { status, offer } = await site.service.preview(owner, a, choice)
  assert.equal(status, 'ready')
  assert.ok(offer?.connectPayer)
  assert.partialDeepStrictEqual(offer, { payer: 'wallet', currency: 'EUR', pages, groups: pages / 10 })
  const { previewId, maximumCents } = offer
  const order = { previewId, maximumCents, confirmed: true as const }
  await assert.rejects(site.service.start(reader, a, order), { code: 'forbidden' })
  assert.equal(await balance(), before)
  assert.equal(site.calls.length, calls)

  const { run } = await site.service.start(owner, a, order)
  assert.partialDeepStrictEqual(run, { id: previewId, maximumCents, pages })
  for (let i = 0; i < offer.groups; i++) await site.group()
  assert.deepEqual(site.fetched.slice(fetched).sort(), paths.slice(0, pages).sort())
  assert.equal(site.calls.length - calls, pages / 10)
  // USD 0.001 per group at EUR 0.90 plus 40%, rounded once per order.
  const chargedCents = pages === 100 ? 2 : 7
  const result = await site.status(previewId)
  assert.partialDeepStrictEqual(result, {
    state: 'completed',
    processed: pages,
    skipped: 0,
    chargedCents,
  })
  assert.ok(chargedCents <= maximumCents)
  assert.equal(await balance(), before - chargedCents)
  const hidden = { id: previewId, maximumCents: null, chargedCents: null }
  assert.partialDeepStrictEqual(await analysisStatus(app, reader, a, { id: previewId }), {
    run: hidden,
    completed: hidden,
  })
}

export async function checkKnowledgeGroups(
  site: Awaited<ReturnType<typeof analysisSite>>,
  { owner, a, admin }: System,
  other: WorkspaceId,
  drop: () => void,
  cloud: Client,
) {
  async function parts(id: string) {
    const { rows } = await cloud.query<{ n: number; delivered: boolean }>(
      `SELECT p.n,p.state='answered' AND p.served_at IS NOT NULL AS delivered
      FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
      WHERE s.operation_id=$1 AND p.path='text/knowledge' ORDER BY p.n`,
      [id],
    )
    assert.ok(rows.every((p) => p.delivered))
    return rows.map((p) => p.n)
  }
  const { previewId, maximumCents, connectPayer, groups } = await site.quote()
  assert.ok(connectPayer)
  assert.equal(groups, 3)
  const input = { previewId, maximumCents, confirmed: true as const }
  await assert.rejects(site.service.start(owner, other, input))
  assert.equal(StartAnalysis.safeParse({ ...input, confirmed: false }).success, false)
  await assert.rejects(site.service.start(owner, a, { ...input, maximumCents: maximumCents - 1 }))
  assert.equal(site.calls.length, 0)
  await site.service.start(owner, a, input)
  assert.equal((await site.service.start(owner, a, input)).run?.id, previewId)
  drop()
  await site.group()
  assert.deepEqual([site.calls.length, (await site.status()).processed], [1, 0])
  await site.expire()
  await site.group()
  assert.equal(site.calls.length, 1)
  assert.equal((await site.list()).find((x) => x.page === '/')?.text, 'Satz von /.')
  const before = (await site.status()).proposed
  site.model.content = '{"items":[]}'
  await site.group()
  site.model.content = undefined
  assert.partialDeepStrictEqual(await site.status(), { processed: 20, proposed: before })
  await site.group()
  assert.deepEqual(await parts(previewId), [1, 2, 3])
  assert.partialDeepStrictEqual(await site.status(), { state: 'completed', chargedCents: 1 })
  assert.partialDeepStrictEqual(await site.run(), { reused: 21, chargedCents: 0 })
  assert.equal(site.calls.length, 3)
  for (const path of site.html.keys())
    site.html.set(path, '<p>Neue Angaben zu ' + path + '.</p><p>' + '花'.repeat(5400) + '</p>')
  const { id } = await site.start()
  await site.group()
  await site.group()
  await site.service.cancel(owner, a, { id })
  await site.group()
  assert.partialDeepStrictEqual(await site.status(), {
    state: 'cancelled',
    processed: 20,
    chargedCents: 1,
  })
  assert.deepEqual(await parts(id), [1, 2])
  const rest = await site.run()
  assert.deepEqual(await parts(rest.id), [3])
  assert.deepEqual([rest.reused, rest.chargedCents, site.calls.length], [20, 1, 6])
  site.html.set('/', '<p>Wir verkaufen Gartenmöbel.</p>')
  site.model.content = '{"items":[{"page":0,"area":"offer","text":"Erfunden","quote":"Nirgends"}]}'
  const bad = await site.run()
  assert.partialDeepStrictEqual(bad, { reason: 'invalid_response', chargedCents: 0 })

  site.model.content = '{"items":[]}'
  const denied = await site.start()
  drop()
  await site.group()
  await admin.query("UPDATE jobs.knowledge_analysis SET stamp='obsolete' WHERE id=$1 AND sent", [
    denied.id,
  ])
  await site.expire()
  await site.group()
  assert.partialDeepStrictEqual(await site.status(denied.id), {
    state: 'failed',
    reason: 'no_access',
    chargedCents: 0,
  })
  const uncollected = await cloud.query(
    `SELECT p.state,p.served_at,s.charged FROM billing.connect_part p
     JOIN billing.connect_sale s ON s.id=p.sale_id WHERE s.operation_id=$1`,
    [denied.id],
  )
  assert.deepEqual(uncollected.rows, [{ state: 'answered', served_at: null, charged: 0 }])
  return bad.id
}

// Use the real unusable answer as the twentieth loss on an isolated UTC day.
export async function checkKnowledgeLimit(admin: Client, id: string, link: string) {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT other.id FROM billing.connect_grant g JOIN billing.connect_grant other
       ON other.organization_id=g.organization_id AND other.id<>g.id WHERE g.id=$1`,
    [link],
  )
  const other = rows[0]!.id
  const allowed = async (at = 1) =>
    (await admin.query<{ ok: boolean }>('SELECT billing.connect_losses_ok($1,$2) AS ok', [other, at]))
      .rows[0]!.ok
  await admin.query('BEGIN')
  try {
    const copies = await admin.query(
      `INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,sent_at,closed_at,cost_usd)
       SELECT p.sale_id,nr,p.request_hash,p.path,p.tags,p.maximum_usd,p.state,1,p.closed_at,p.cost_usd
       FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
       CROSS JOIN generate_series(2,20) nr WHERE s.operation_id=$1 AND s.grant_id=$2
         AND p.path='text/knowledge' AND p.state='failed' AND p.cost_usd>0`,
      [id, link],
    )
    assert.equal(copies.rowCount, 19)
    assert.ok(await allowed())
    await admin.query(
      `UPDATE billing.connect_part p SET sent_at=1 FROM billing.connect_sale s
       WHERE s.id=p.sale_id AND s.operation_id=$1 AND p.n=1`,
      [id],
    )
    assert.equal(await allowed(), false)

    const expiry = 604800002
    await admin.query(
      `UPDATE billing.connect_part p SET state='answered',sent_at=1,served_at=1
       FROM billing.connect_sale s WHERE s.id=p.sale_id AND s.operation_id=$1`,
      [id],
    )
    await admin.query(
      'UPDATE billing.connect_sale SET touched_at=2,settled_at=3 WHERE operation_id=$1',
      [id],
    )
    assert.ok(await allowed(3), 'collected answers never count')
    await admin.query(
      `UPDATE billing.connect_part p SET served_at=NULL FROM billing.connect_sale s
       WHERE s.id=p.sale_id AND s.operation_id=$1`,
      [id],
    )
    assert.equal(await allowed(3), false, 'closed without collection')
    await admin.query(
      `UPDATE billing.connect_sale SET state='sent',charged=NULL,receipt=NULL,settled_at=NULL
       WHERE operation_id=$1`,
      [id],
    )
    assert.ok(await allowed(3))
    assert.ok(await allowed(expiry - 1))
    assert.equal(await allowed(expiry), false, 'expired before settlement')
    await admin.query("UPDATE billing.connect_sale SET product='agent' WHERE operation_id=$1", [id])
    assert.equal(await allowed(expiry), false, 'agent rounds share the limit')
    assert.ok(await allowed(expiry + 86400000))
  } finally {
    await admin.query('ROLLBACK')
  }
}

export async function comparisonQuote(
  { app, admin, worker, a, owner }: System,
  { hub, connect }: Parameters<typeof processKnowledge>[1],
) {
  const page = {
    depth: 10,
    features: { ai: 'present' },
    results: [{ absolute: 1, organic: 1, url: 'https://platz.auditfixture/seite', title: null }],
  }
  await work.markSiteCrawl(worker, true)
  await admin.query(
    `INSERT INTO data.serp_lookup(id,workspace_id,order_id,kind,phrase,normalized,market,language,device,
       measured_at,asked,depth,value,created_at)
     VALUES($1,$2,$3,'page','hochbeet','hochbeet','DE','de','desktop',$4,10,10,$5,$4)`,
    [randomUUID(), a, randomUUID(), Date.now() - 1000, JSON.stringify(page)],
  )
  const purchases = purchaseService(
    app,
    {
      keywordRates: undefined,
      knowledgeHub: hub,
      ...(connect && { textAccess: connect }),
    },
    origin,
  )
  const call = contentComparison(app, purchases.comparisons())
  const preview = await call(owner, a, 'preview', {
    action: 'start',
    phrase: 'hochbeet',
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    ownChoice: null,
    assistants: ['google_ai_overview'],
  })
  const { comparison, maximumCents, previewId } = preview
  assert.ok(previewId)
  assert.ok(maximumCents > 0)
  assert.equal(comparison.serpStored, true)
  assert.equal(comparison.method, 'model')
  assert.equal(comparison.calls, 6)
  assert.equal(comparison.charges?.length, 1)
  assert.partialDeepStrictEqual(comparison.charges?.[0], {
    part: 'text',
    payer: connect ? 'connect' : 'own_key',
    currency: connect ? 'EUR' : 'USD',
    maximumCents,
  })
  return { call, consent: { previewId, maximumCents, request: randomUUID() } }
}
