import { answerLab, runLabJob } from '@crawlfoundry/core/answer-lab'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityOffer, type ExplorationProviderResult } from '@crawlfoundry/contracts/visibility'
import { organizationService, storeDocument } from '@crawlfoundry/core'
import { organizations, providerSettings, visibilityRuns } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'

const prompt = {
  text: 'Welche Fahrräder bietet RadHaus an?',
  brand: 'RadHaus',
  market: 'DE',
  language: 'de',
} as const
const offer = VisibilityOffer.parse({
  provider: 'openai',
  label: 'OpenAI',
  model: 'test-model',
  profile: 'a'.repeat(64),
  maximumCents: 0,
  payer: 'operator',
  externalMaximumCents: 5,
  paid: true,
  webSearch: false,
  estimatedUsd: '0.01',
  maximumUsd: '0.05',
  eurPerUsd: '1',
  unitFeeUsd: null,
  priceVersion: 1,
  outputTokens: 100,
})
const proof = (requestId: string, costCents: number) => ({
  provider: offer.provider,
  requestId,
  costCents,
  payer: 'operator',
  settlesWithResult: true,
})
const answer = { response: 'RadHaus', citations: [], sources: [], chargedCents: 0, actualUsd: '0.02' }

function rejected(error: unknown) {
  assert.ok(error instanceof Error && error.cause instanceof Error)
  assert.equal('code' in error.cause && error.cause.code, '23514')
  return true
}

await test('operator visibility admits one purchase and closes only matching receipts', async (suite) => {
  await using t = await setup()
  const { owner, editor, a, b, org, customerA, customerB } = t.fixture
  const service = organizationService(t.app, randomBytes(32))
  await suite.test(
    'the sender and the private database settlement agree on a subrequest ID',
    async () => {
      const result = await t.admin.query(`SELECT
      data.exploration_reference('78094043-8154-4368-89bd-15893f643561','openai') AS ref,
      has_function_privilege('cf_app','data.settle_visibility_operator(uuid,text,jsonb,boolean)','EXECUTE') AS direct,
      has_function_privilege('cf_worker','data.continue_exploration(uuid,uuid)','EXECUTE') AS worker`)
      // deterministicUuid([explorationId, 'openai']) from the sender.
      assert.deepEqual(result.rows, [
        { ref: '242d7698-d926-4999-a8ba-91dffc490860', direct: false, worker: false },
      ])
    },
  )
  await t.admin.query(
    "UPDATE app.customer SET name=CASE WHEN id=$1 THEN 'Garden' ELSE 'Bikes' END WHERE organization_id=$2",
    [customerA, org],
  )
  await t.admin.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),'customer',$1,'cents','monthly',100),
       (gen_random_uuid(),'workspace',$2,'cents','monthly',100)
     ON CONFLICT(kind,subject,unit,period) DO UPDATE SET maximum=excluded.maximum`,
    [customerA, a],
  )
  const held = async (reserved: number, consumed: number) => {
    const { rows } = await t.admin.query(
      `SELECT b.kind,c.reserved,c.consumed FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
       WHERE b.unit='cents' AND c."window"='monthly'
       AND (b.kind,b.subject) IN (('organization',$1),('customer',$2),('workspace',$3)) ORDER BY b.kind`,
      [org, customerA, a],
    )
    assert.deepEqual(
      rows,
      ['customer', 'organization', 'workspace'].map((kind) => ({ kind, reserved, consumed })),
    )
  }
  const grantId = randomUUID()
  await t.admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,updated_at)
    VALUES('openai','{"monthlyLimitCents":100}','simulated',$1,1,1)`,
    [grantId],
  )
  async function reserve(id: string) {
    const binding = providerSettings.priceBinding({ grantId, version: 1 })
    assert.equal(await providerSettings.reserve(t.app, 'openai', id, 5, binding), 'ok')
  }
  async function usage(id: string) {
    const r = await t.admin.query<{ cost_cents: number | null }>(
      'SELECT cost_cents FROM app.provider_usage WHERE id=$1',
      [id],
    )
    return r.rows[0]?.cost_cents
  }
  const doc = await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: 'Räder',
    body: { ...prompt, kind: 'prompt', tracked: true },
  })
  const consent = {
    prompt: doc.id,
    version: doc.version,
    profile: offer.profile,
    maximumCents: 0,
    priceVersion: 1,
    confirmed: true,
  } as const
  const claim = (request = randomUUID()) =>
    moduleCommand('visibility', t.app, owner, a, (tx, scope) =>
      visibilityRuns.claim(tx, [], { scope, offer, input: { ...consent, action: 'run', request } }),
    )
  const send = (id: DocumentId) =>
    moduleCommand('visibility', t.app, owner, a, (tx) => visibilityRuns.markSent(tx, id, offer.profile))

  await suite.test(
    'a dropped response retains the operator hold, blocks manual and scheduled starts and settles once',
    async () => {
      const request = randomUUID()
      const first = await claim(request)
      assert.ok(first && typeof first !== 'string')
      const { id } = first
      assert.equal(await claim(request), 'replay')
      assert.equal(await send(id), true)
      await reserve(id)
      assert.equal(
        await moduleCommand('visibility', t.app, owner, a, (tx) =>
          visibilityRuns.finish(tx, id, offer.profile, {
            issue: 'unavailable',
            confirmedUnbilled: false,
            receipt: { payer: 'operator', requestId: id },
          }),
        ),
        true,
      )
      const status = async () =>
        (
          await t.admin.query<{
            failure: string | null
            charged_cents: number | null
            actual_usd: string | null
          }>('SELECT failure,charged_cents,actual_usd FROM data.visibility_run WHERE id=$1', [id])
        ).rows
      const unresolved = [{ failure: 'unresolved', charged_cents: null, actual_usd: null }]
      assert.deepEqual(await status(), unresolved)
      await held(5, 0)
      await t.admin.query(
        `UPDATE billing.period_state p SET started_at=started_at-32*86400000::bigint
         FROM billing.budget b WHERE p.budget=b.id AND b.subject IN ($1,$2,$3)`,
        [org, customerA, a],
      )
      assert.equal(await claim(), 'busy')
      assert.equal(
        await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
          visibilityRuns.schedule(
            tx,
            s,
            {
              ...consent,
              action: 'schedule',
              days: 1,
              runs: 1,
              previous: null,
            },
            offer.provider,
            offer,
          ),
        ),
        'ok',
      )
      await t.admin.query('UPDATE data.visibility_plan SET next_at=1 WHERE prompt=$1', [doc.id])
      assert.equal(await t.app.entry((tx) => visibilityRuns.claim(tx, [offer])), null)
      assert.deepEqual(
        (await t.admin.query('SELECT remaining FROM data.visibility_plan WHERE prompt=$1', [doc.id]))
          .rows,
        [{ remaining: 1 }],
      )
      const recover = (receipt = proof(id, 2)) =>
        moduleCommand('visibility', t.app, owner, a, (tx, s) =>
          visibilityRuns.reconcile(tx, s, id, {
            status: 'completed',
            ...answer,
            receipt,
          }),
        )
      await assert.rejects(recover(proof(randomUUID(), 2)), rejected)
      await assert.rejects(recover(proof(id, 6)), rejected)
      assert.equal(await usage(id), null)
      assert.deepEqual(await status(), unresolved)
      assert.equal((await t.admin.query('SELECT FROM data.document WHERE id=$1', [id])).rowCount, 0)
      assert.deepEqual((await Promise.all([recover(), recover()])).sort(), [false, true])
      assert.equal(await usage(id), 2)
      await held(0, 2)
      await assert.rejects(
        t.admin.query('UPDATE app.workspace SET customer_id=$2 WHERE id=$1', [a, customerB]),
        { code: 'CF403' },
      )
      assert.deepEqual(await status(), [{ failure: null, charged_cents: 0, actual_usd: '0.02' }])
      assert.equal((await t.admin.query('SELECT FROM data.document WHERE id=$1', [id])).rowCount, 1)
    },
  )
  await suite.test(
    'lease expiry, sweep and a later zero confirmation never authorize a second send early',
    async () => {
      const run = await t.app.entry((tx) => visibilityRuns.claim(tx, [offer]))
      assert.ok(run && typeof run !== 'string')
      const { id } = run
      assert.equal(await t.app.entry((tx) => visibilityRuns.markSent(tx, id, offer.profile)), true)
      await reserve(id)
      await t.admin.query('UPDATE data.visibility_run SET started_at=1 WHERE id=$1', [id])
      assert.equal(await claim(), 'busy')
      assert.equal(await t.app.entry(visibilityRuns.recover), 1)
      assert.equal(await claim(), 'busy')
      assert.equal(await usage(id), null)
      assert.equal(
        await t.app.entry((tx) =>
          visibilityRuns.finish(tx, id, offer.profile, {
            issue: 'invalid',
            confirmedUnbilled: true,
            receipt: proof(id, 0),
          }),
        ),
        true,
      )
      assert.equal(await usage(id), 0)
      const next = await claim()
      assert.ok(next && typeof next !== 'string')
      assert.equal(await send(next.id), true)
      await reserve(next.id)
      assert.equal(
        await moduleCommand('visibility', t.app, owner, a, (tx) =>
          visibilityRuns.finish(tx, next.id, offer.profile, {
            issue: 'invalid',
            confirmedUnbilled: true,
            receipt: proof(next.id, 0),
          }),
        ),
        true,
      )
      assert.equal(await usage(next.id), 0)
      await held(0, 2)
    },
  )

  // Moving the site invalidates the schedule's authority, so let its last run finish first.
  await suite.test('the recovered charge stays with the original client after a move', async () => {
    async function move(customerId: typeof customerA) {
      const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
      assert.ok(info)
      await service.change({ ...owner, expectedAccess: info.accessRevision }, org, {
        revision: info.revision,
        change: { action: 'assign', workspaceId: a, customerId },
      })
    }
    await move(customerB)
    try {
      const byOrder = await t.admin.query(
        `SELECT x.client,sum(x.spent)::int AS spent FROM billing.budget b
         CROSS JOIN LATERAL billing.client_month($1::uuid,b.id,0) x
         JOIN app.workspace w ON w.id=x.site AND w.customer_id=$3
         WHERE b.kind='organization' AND b.subject=$1::text AND b.unit='cents' AND b.period='monthly'
           AND x.site=$2 GROUP BY x.client`,
        [org, a, customerB],
      )
      assert.deepEqual(byOrder.rows, [{ client: customerA, spent: 2 }])
    } finally {
      await move(customerA)
    }
  })

  await suite.test(
    'one pending provider query protects duplicates under other prompt IDs and in the Explorer',
    async () => {
      const body = {
        ...prompt,
        kind: 'prompt' as const,
        tracked: true,
        text: 'welche  Fahrräder bietet RadHaus an?',
        brand: 'Rad',
      }
      const copy = await storeDocument(t.app, owner, a, {
        id: DocumentId.parse(randomUUID()),
        version: null,
        maximumCents: 0,
        title: 'Räder im Handel',
        body,
      })
      const start = () =>
        moduleCommand('visibility', t.app, owner, a, (tx, s) =>
          visibilityRuns.startExploration(tx, s, {
            ...prompt,
            request: randomUUID(),
            selection: [offer],
            maximumCents: 0,
            priceVersion: 1,
            eurPerUsd: '1',
          }),
        )
      const run = await moduleCommand('visibility', t.app, owner, a, (tx, scope) =>
        visibilityRuns.claim(tx, [], {
          scope,
          offer,
          input: {
            ...consent,
            prompt: copy.id,
            version: copy.version,
            action: 'run',
            request: randomUUID(),
          },
        }),
      )
      assert.ok(run && typeof run !== 'string')
      assert.equal(await send(run.id), true)
      await reserve(run.id)
      assert.equal(await claim(), 'busy')
      assert.equal((await start())?.status, 'conflict')
      const key = await t.admin.query<{ query_hash: string; receipt: unknown }>(
        'SELECT query_hash,receipt FROM data.visibility_run WHERE id=$1',
        [run.id],
      )
      assert.match(key.rows[0]!.query_hash, /^[0-9a-f]{64}$/)
      assert.equal(key.rows[0]!.receipt, null)
      await assert.rejects(
        t.admin.query('UPDATE data.visibility_run SET query_hash=NULL WHERE id=$1', [run.id]),
        { code: '42501' },
      )
      await storeDocument(t.app, owner, a, {
        id: copy.id,
        version: copy.version,
        maximumCents: 0,
        title: 'Räder im Handel',
        body: { ...body, text: 'Wie pflege ich mein Rad?' },
      })
      await t.admin.query('UPDATE data.visibility_run SET started_at=1 WHERE id=$1', [run.id])
      assert.equal(await t.app.entry(visibilityRuns.recover), 1)
      assert.equal(await claim(), 'busy')
      assert.equal((await start())?.status, 'conflict')
      const alternatives = await t.admin.query<{ different: boolean }>(
        `SELECT data.visibility_query_pending(w,data.visibility_query(w,$1,mkt,'de'),'openai',profile) AS different
         FROM (VALUES ($2::uuid,'AT',$4),($3::uuid,'DE',$4),($2::uuid,'DE',repeat('c',64))) v(w,mkt,profile)`,
        [prompt.text, a, b, offer.profile],
      )
      assert.deepEqual(
        alternatives.rows.map((r) => r.different),
        [false, false, false],
      )
      const closed = await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
        visibilityRuns.reconcile(tx, s, run.id, { status: 'failed', receipt: proof(run.id, 0) }),
      )
      assert.equal(closed, true)
      assert.equal(await usage(run.id), 0)
      const exp = await start()
      assert.ok(exp?.status === 'ok')
      assert.equal(await claim(), 'busy')
      await t.admin.query('UPDATE data.visibility_exploration SET created_at=1 WHERE id=$1', [exp.id])
      assert.equal(await claim(), 'busy')
      assert.equal(await t.app.entry(visibilityRuns.recover), 1)
      const [manual, explorer] = await Promise.all([claim(), start()])
      if (manual === 'busy') assert.equal(explorer?.status, 'ok')
      else {
        assert.ok(manual && typeof manual !== 'string')
        assert.equal(explorer?.status, 'conflict')
      }
      await t.admin.query(
        'UPDATE data.visibility_run SET started_at=1 WHERE finished_at IS NULL AND workspace_id=$1',
        [a],
      )
      await t.admin.query(
        'UPDATE data.visibility_exploration SET created_at=1 WHERE finished_at IS NULL AND workspace_id=$1',
        [a],
      )
      assert.equal(await t.app.entry(visibilityRuns.recover), 1)
    },
  )

  await suite.test(
    'overlapping selections serialize and incremental receipts cannot rewind paid results',
    async () => {
      const selection = [
        offer,
        { ...offer, provider: 'gemini' as const, label: 'Gemini', profile: 'b'.repeat(64) },
      ]
      const start = (
        request = randomUUID(),
        actor = owner,
        items = selection,
        text: string = prompt.text,
      ) =>
        moduleCommand('visibility', t.app, actor, a, (tx, s) =>
          visibilityRuns.startExploration(tx, s, {
            ...prompt,
            text,
            request,
            selection: items,
            maximumCents: 0,
            priceVersion: 1,
            eurPerUsd: '1',
          }),
        )
      assert.equal((await start(randomUUID(), owner, [offer, offer]))?.status, 'conflict')
      const requests = [randomUUID(), randomUUID()]
      const starts = await Promise.all(requests.map((request) => start(request)))
      assert.deepEqual(starts.map((s) => s?.status).sort(), ['conflict', 'ok'])
      const i = starts.findIndex((s) => s?.status === 'ok')
      await held(10, 2)
      const first = starts[i]
      assert.ok(first?.status === 'ok')
      const { id } = first
      const active = (actor = owner, site = a) =>
        moduleCommand('visibility', t.app, actor, site, (tx, s) =>
          visibilityRuns.activeExploration(tx, s, id),
        )
      const replay = await start(requests[i])
      assert.equal(replay?.status, 'replay')
      assert.equal(await start(requests[i], owner, [offer]), null)
      assert.equal(await start(requests[i], editor), null)
      assert.equal(await active(), false)
      assert.equal(
        await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
          visibilityRuns.markExplorationSent(tx, s, id),
        ),
        true,
      )
      assert.equal(await active(), true)
      assert.equal(await active(editor), false)
      assert.equal(await active(owner, b), false)
      const ref = (
        await t.admin.query<{ id: string }>("SELECT data.exploration_reference($1,'openai') id", [id])
      ).rows[0]!.id
      await reserve(ref)
      const pending = replay.exploration.results.map((line) => ({
        ...line,
        state: 'unresolved' as const,
      }))
      const finish = (results: ExplorationProviderResult[]) =>
        moduleCommand('visibility', t.app, owner, a, (tx, s) =>
          visibilityRuns.finishExploration(tx, s, id, 'unresolved', results, null, null, null),
        )
      await assert.rejects(finish(pending.slice(1)), rejected)
      await assert.rejects(finish(pending.toReversed()), rejected)
      assert.equal(await active(), true)
      assert.equal(await usage(ref), null)
      await t.admin.query('UPDATE data.visibility_exploration SET created_at=1 WHERE id=$1', [id])
      assert.equal(await active(), false)
      assert.equal(await t.app.entry(visibilityRuns.recover), 1)
      assert.equal(
        (await start(randomUUID(), editor, [offer], ' Welche   Fahrräder bietet RadHaus an? '))?.status,
        'conflict',
      )
      const row = await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
        visibilityRuns.explorationReceipt(tx, s, id),
      )
      assert.equal(row?.exploration.state, 'unresolved')
      assert.equal(await claim(), 'busy')
      const [one, two] = row.exploration.results
      assert.ok(one && two)
      const closed = { ...one, ...answer, state: 'completed' as const }
      const items = [{ ...proof(ref, 2), status: 'completed', subRequestId: ref }]
      const reconcile = (results: ExplorationProviderResult[], complete = false, receipt = { items }) =>
        moduleCommand('visibility', t.app, owner, a, (tx, s) =>
          visibilityRuns.reconcileExploration(
            tx,
            s,
            id,
            complete ? 'partial' : 'unresolved',
            results,
            complete ? 0 : null,
            complete ? '0.02' : null,
            receipt,
          ),
        )
      assert.equal(await reconcile([closed, two]), true)
      assert.equal(await usage(ref), 2)
      assert.equal(await reconcile([closed, two]), false)
      const failed = { ...two, state: 'unavailable' as const, chargedCents: 0, actualUsd: '0' }
      assert.equal(await reconcile([one, failed]), false)
      assert.equal(await reconcile([closed, failed], true, { items: [] }), false)
      assert.equal(await reconcile([closed, failed], true), true)
      assert.equal(await reconcile([closed, failed], true), false)
      assert.equal(await usage(ref), 2)
      await held(0, 4)
      assert.equal((await start())?.status, 'ok')
    },
  )
  await suite.test(
    'an older operator hold without a grant or surviving prompt stays fenced',
    async () => {
      const ref = randomUUID()
      await t.admin.query(
        `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,
         maximum_cents,started_at,sent_at,finished_at,failure)
       VALUES ($1,$2,gen_random_uuid(),gen_random_uuid(),$3,repeat('a',64),'openrouter',
         repeat('c',64),'legacy',0,1,1,2,'unresolved')`,
        [ref, a, owner.subject],
      )
      await t.admin.query(
        "INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at) VALUES ($1,'openrouter',5,1)",
        [ref],
      )
      const check = () =>
        t.admin.query<{ pending: boolean; foreign_site: boolean; exposed: boolean }>(
          `SELECT data.visibility_query_pending($1,repeat('1',64),'openrouter',repeat('d',64)) AS pending,
        data.visibility_query_pending($2,repeat('1',64),'openrouter',repeat('d',64)) AS foreign_site,
        has_function_privilege('cf_app','data.visibility_query_pending(uuid,text,text,text,boolean)','EXECUTE') AS exposed`,
          [a, b],
        )
      assert.deepEqual((await check()).rows, [{ pending: true, foreign_site: false, exposed: false }])
    },
  )

  await suite.test(
    'a historical answer with no client never becomes a zero or a new client charge',
    async () => {
      const changed = await t.admin.query(
        `UPDATE data.visibility_run r SET customer_id=NULL WHERE r.workspace_id=$1
       AND EXISTS(SELECT FROM billing.visibility_hold h WHERE h.run_id=r.id AND h.captured>0)`,
        [a],
      )
      assert.ok(changed.rowCount)
      const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
      assert.ok(info)
      const { items } = await service.budgets({ ...owner, expectedAccess: info.accessRevision }, org)
      assert.partialDeepStrictEqual(
        items.find((item) => item.target === customerA),
        {
          usageReason: 'missing_customer',
          usedCents: null,
          reservedCents: null,
        },
      )
      assert.equal(items.find((item) => item.target === a)?.usedCents, 14)
    },
  )
})

await test('free lab: scoped, idempotent and without supplier calls, stale delivery cannot change a choice', async () => {
  await using t = await setup()
  const { owner, reader, a, b, other } = t.fixture
  const lab = answerLab(t.app)
  const input = {
    request: randomUUID(),
    question: { text: 'Was kostet der Versand?' },
    own: { kind: 'text' as const, text: 'Der Versand kostet 12 Euro.' },
  }
  await assert.rejects(lab(reader, a, 'start', input))
  const { id } = await lab(owner, a, 'start', input)
  assert.equal((await lab(owner, a, 'start', input)).id, id)
  await assert.rejects(lab(owner, a, 'start', { ...input, question: { text: 'Preis?' } }))
  await assert.rejects(lab(other, a, 'read', { id }))
  await assert.rejects(lab(owner, b, 'read', { id }))
  const worker = await t.worker()
  try {
    const { rows } = await t.admin.query<{ delivery: Parameters<typeof runLabJob>[1] }>(
      'SELECT jobs.answer_lab_delivery(j) delivery FROM jobs.answer_lab j WHERE run_id=$1',
      [id],
    )
    const job = rows[0]!.delivery
    const run = (message = job) =>
      runLabJob(
        worker,
        message,
        () => assert.fail('Unexpected page read'),
        AbortSignal.timeout(5000),
        false,
      )
    await run({ ...job, org: randomUUID() })
    await run({ ...job, site: b })
    assert.equal((await lab(owner, a, 'read', { id })).state, 'queued')
    await Promise.all([run(), run()])
    const view = await lab(owner, a, 'read', { id })
    assert.equal(view.state, 'ready')
    assert.ok(view.proof.some((row) => row.own && row.selected))
    assert.deepEqual(view.trials, [])
    assert.deepEqual(view.shares, [])
    assert.equal(view.found.state, 'unmeasured')
    const { revision } = view
    await assert.rejects(lab(owner, a, 'pick', { id, revision, passages: ['missing'] }))
    const picked = await lab(owner, a, 'pick', { id, revision, passages: [] })
    assert.ok(picked.revision > revision)
    assert.ok(picked.fit.every((row) => !row.selected))
    await run()
    assert.equal((await lab(owner, a, 'read', { id })).revision, picked.revision)
    await assert.rejects(lab(owner, a, 'pick', { id, revision, passages: [] }))
    await assert.rejects(lab(reader, a, 'remove', { id }))
    assert.deepEqual(await lab(owner, a, 'remove', { id }), { removed: true })
    await assert.rejects(lab(owner, a, 'read', { id }))
  } finally {
    await worker.close()
  }
})
