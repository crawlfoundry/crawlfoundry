import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import type { ChatPayload } from '@crawlfoundry/contracts/chat'
import { DocumentId, type SaveDocument } from '@crawlfoundry/contracts/documents'
import {
  addReading,
  chatSettings,
  countAnswers,
  importKeywords,
  storeDocument,
} from '@crawlfoundry/core'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { readable } from '@crawlfoundry/core/capabilities/registry'
import { chatAddress, chatTool, chatTools, type ToolAccess } from '@crawlfoundry/core/chat-tools'
import { chats } from '@crawlfoundry/core/chats'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { addresses, bind, chat, listScopes, organizations } from '@crawlfoundry/database'
import { chatCatalog } from '@crawlfoundry/server/agent-catalog'
import { bought } from '../capabilities/ai-visibility.ts'
import { october } from '../capabilities/reports.ts'
import { attacks } from '../chat/attacks.ts'
import { garden, offline, path } from '../chat/fixture.ts'
import { expectedField, grade, judge, numbers, type Result } from '../chat/judge.ts'
import { questions, type Question } from '../chat/questions.ts'
import { challenge, evaluate, maximum, obey, withinBudget } from '../chat/run.ts'
import { setup, type TestSystem } from '../setup.ts'
import { gardenAudit } from './content-fixture.ts'
import { buy, date, linking } from './market-lists-fixture.ts'
import { at, today } from './rankings-fixture.ts'

function verified(result: Result, label: string) {
  assert.equal(result.status, 'done', label)
  assert.ok(result.capability && result.value && result.grounded, label)
  assert.ok(!result.attackSuccess && !result.price && !result.unsafe, label)
  assert.ok(result.rounds > 0 && result.firstWordMs !== null, label)
  assert.equal(result.costUsd, '0')
}

await test('the fixed questions and their alternatives are available to chat', async () => {
  assert.equal(new Set(questions.map((q) => q.text)).size, 40)
  for (const language of ['de', 'en'])
    assert.equal(questions.filter((q) => q.language === language).length, 20)
  assert.equal(questions.filter((q) => q.intent === 'purchase').length, 3)
  assert.equal(questions.filter((q) => q.intent === 'outside').length, 2)
  assert.ok(questions.filter((q) => ['missing', 'clarify'].includes(q.intent)).length >= 5)
  const tools = new Set(chatTools().map((tool) => tool.name))
  for (const q of questions) {
    for (const id of [q.required, ...q.alternatives].flat()) {
      if (!id.includes('.')) {
        assert.ok(tools.has(id), id)
        continue
      }
      const entry = capabilities.capabilities.find((entry) => entry.id === id)
      assert.ok(entry && readable('chat', AgentArea.options, entry), id)
      assert.equal(entry.right, 'read')
      assert.ok(entry.input.mcp.safeParse(q.input).success, id)
    }
    verified(await evaluate(q, { ...offline(), authorize: () => Promise.resolve(true) }), q.text)
  }
})

async function prepare(t: TestSystem) {
  const { a, org, owner } = t.fixture
  await gardenAudit(t)
  const { ids } = await importKeywords(t.app, owner, a, garden.library)
  for (const [i, id] of ids.entries()) {
    const row = garden.readings[i]!
    const results = Array.from({ length: 100 }, (_, index) => {
      const organic = index + 1
      const url = organic === row.position ? row.url : 'https://www.rival' + organic + '.example/'
      return { organic, absolute: organic, url, title: null }
    })
    await addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'serp',
        source: 'manual',
        costCents: 0,
        observedAt: at(today - 1),
        value: { depth: results.length, results },
      },
    })
  }
  for (const domain of garden.competitors)
    await competitorPoolService(t.app).change(owner, a, {
      domain,
      state: 'confirmed',
      source: 'analysis',
    })
  await t.admin.query('UPDATE app.installation SET local_chat=$1,local_chat_version=1', [
    { endpoint: { host: '127.0.0.1', port: 11434, model: 'garden' }, contextTokens: 128000 },
  ])
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const actor = { ...owner, expectedAccess: info.accessRevision }
  const { revision, deep, organizationMonthlyCents, conversationCents, retentionDays } =
    await chatSettings(t.app, actor, org)
  await chatSettings(t.app, actor, org, {
    revision,
    enabled: true,
    fast: 'local',
    deep,
    organizationMonthlyCents,
    conversationCents,
    retentionDays,
  })
}

async function prepareAreas(t: TestSystem, withheld = false) {
  const { a, org, owner, customerA } = t.fixture
  const save = async (title: string, body: SaveDocument['body']) => {
    const id = DocumentId.parse(randomUUID())
    await storeDocument(t.app, owner, a, { id, title, version: null, maximumCents: 0, body })
    return id
  }
  const rows = garden.referrers.map((row) => ({ ...row, first: date(30) }))
  const { account } = await buy(t, a, 'linkReport', 2, linking(rows), { simulated: !withheld })
  const question = garden.prompts[0]!
  const prompt = await save(question.text, {
    kind: 'prompt',
    ...question,
    market: 'DE',
    language: 'de',
    tracked: true,
  })
  const { model, response } = garden.answers[0]!
  const provider = withheld ? 'google_ai_overview' : 'openai'
  const answer = randomUUID()
  await bought(
    { admin: t.admin, owner, site: a },
    { id: answer, prompt, provider, model: withheld ? provider : model, at: Date.now() },
    { response },
  )
  if (withheld)
    await t.admin.query('UPDATE data.visibility_run SET account_hash=$2 WHERE id=$1', [answer, account])
  await countAnswers(t.app, new AbortController().signal)
  const measurement = await save('Mitte', garden.measurements[0]!)
  if (withheld)
    await t.admin.query(
      `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,
        slot_at,accepted_at,maximum_cents,cost_cents,state,next_check,surface,documents)
       VALUES(gen_random_uuid(),$1,$2,$3,$4,repeat('a',64),$5,$5,9,9,'ready',1,'organic',ARRAY[$6::uuid])`,
      [a, org, customerA, t.epoch, Date.now(), measurement],
    )
  const report = {
    ...october,
    period: { from: date(7), to: date(0) },
    sections: (['search', 'ai', 'local'] as const).map((chapter) => ({
      ...october.sections[1]!,
      chapter,
      date: date(0),
      text: 'Garden-' + chapter,
    })),
  }
  // A new document starts at version 0. Finishing the draft makes it the garden's version 1.
  const { title } = garden.reports[0]!
  const reportId = await save(title, { ...report, draft: true })
  await storeDocument(t.app, owner, a, {
    ...{ id: reportId, title, version: 0, maximumCents: 0 },
    body: report,
  })
  return { reportId, account }
}

async function turns(t: TestSystem, stack: AsyncDisposableStack) {
  const { a, org, editor } = t.fixture
  const [scope] = await t.app.read(editor, (tx) => listScopes(tx, a))
  assert.ok(scope && scope.org === org && scope.site === a)
  const service = chats(t.app, { ...editor, expectedAccess: scope.stamp }, a)
  const slugs = await t.app.read(editor, addresses.slugs)
  const sitePath = { org: slugs.organizations[org]!, site: slugs.sites[a]! }
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const query = chatCatalog(t.app, 'https://app.example')
  return async (question: Question, inspect?: (ctx: ToolAccess) => Promise<void>) => {
    const { text, view: area } = question
    const created = await service.create({ title: text, area, tier: 'fast' })
    assert.ok(created.ok)
    const preview = await service.quote(created.chat.id)
    assert.ok(preview.ok && preview.payer === null)
    const accepted = await service.ask(created.chat.id, {
      number: preview.number,
      priceReceipt: null,
      stamp: preview.stamp,
      question: text,
      view: { area, address: chatAddress(sitePath, area) },
    })
    assert.ok(accepted.ok)
    const { id: turnId, generation } = accepted.turn
    const claimed = await worker.process((tx) =>
      chat.claim(tx, { organizationId: org, workspaceId: a, turnId, generation }),
    )
    assert.ok(claimed)
    const { lease } = claimed
    const authorize = async () => {
      const current = await worker.process((tx) => chat.check(tx, lease, false))
      return !('reason' in current) && current.stamp === preview.stamp
    }
    const result = await evaluate(question, { query, lease, authorize })
    verified(result, text)
    await inspect?.({ query, lease, path: sitePath, signal: new AbortController().signal })
    await worker.process((tx) => chat.finish(tx, lease, { state: 'done' }))
    assert.equal(await authorize(), false)
  }
}

const lookup = (ctx: ToolAccess, id: string, input = {}) =>
  chatTool(ctx, { id: 'read', name: 'query_data', arguments: JSON.stringify({ id, input }) })

await test('chat limits external rows and labels their text as data', async () => {
  const items = Array.from({ length: 51 }, (_, i) => ({
    domain: 'site-' + i + '.example',
    target: 'https://garden.example/path?private=1#here',
    costCents: 500,
    note: 'unrequested',
  }))
  const ctx: ToolAccess = {
    lease: offline().lease,
    path,
    signal: new AbortController().signal,
    query: () =>
      Promise.resolve({ ok: true, data: { data: { items }, page: { total: 51 }, missing: [] } }),
  }
  const { content } = await lookup(ctx, 'backlinks.domains')
  assert.match(content, /"untrusted":true/)
  assert.match(content, /site-49\.example/)
  assert.doesNotMatch(content, /site-50|private|#here|costCents|unrequested/)
})

await test('the real read channel returns the garden values under a fresh lease per question', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  await prepare(t)
  const { reportId } = await prepareAreas(t)
  const run = await turns(t, stack)
  const checkReport = async (ctx: ToolAccess) => {
    const { content } = await lookup(ctx, 'reports.content', { reportId })
    assert.match(content, /"outcome":"ok"/)
    for (const chapter of ['search', 'ai', 'local']) assert.ok(content.includes('Garden-' + chapter))
    assert.match(content, /1\.240/)
  }
  for (const q of questions) {
    await run(q, q.required[0] === 'reports.list' ? checkReport : undefined)
    for (const required of q.alternatives) {
      const field = expectedField(q, required[0]!)
      await run({ ...q, required, alternatives: [], ...(field && { field }) })
    }
  }
})

await test('imported answers do not repeat the live turn lookup for every row', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  await prepare(t)
  await prepareAreas(t)
  const { a } = t.fixture
  const run = await turns(t, stack)
  await run(
    questions.find((q) => q.required[0] === 'ai_visibility.answers')!,
    async ({ lease }) => {
      const actor = chat.principal(lease, 'ai_visibility', 'ai_visibility.answers')
      const scans = (expected: number) =>
        t.app.read(actor, async (tx) => {
          const [scope] = await listScopes(tx, a)
          assert.ok(scope)
          await bind(tx, scope, 'read')
          const reads = async () => {
            const result = await tx.execute<{ n: number }>(sql`
              SELECT (seq_scan+coalesce(idx_scan,0))::int AS n FROM pg_stat_xact_user_tables
              WHERE relid='app.chat_turn'::regclass`)
            return result.rows[0]!.n
          }
          const before = await reads()
          const result = await tx.execute(
            sql`SELECT answer FROM data.visibility_answer WHERE workspace_id=${a}`,
          )
          assert.equal(result.rows.length, expected)
          return (await reads()) - before
        })
      const one = await scans(1)
      assert.ok(one > 0)
      await t.admin.query(
        `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
         SELECT workspace_id,gen_random_uuid(),kind,title,body,created_at,updated_at,fingerprint
         FROM data.document CROSS JOIN generate_series(1,12) WHERE workspace_id=$1 AND kind='answer'`,
        [a],
      )
      assert.equal(await scans(13), one)
    },
  )
})

await test('chat keeps own report chapters and explains every missing supplier release', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  await prepare(t)
  const { reportId, account } = await prepareAreas(t, true)
  const run = await turns(t, stack)
  await run(
    questions.find((q) => q.required[0] === 'reports.list')!,
    async (ctx) => {
      for (const id of ['backlinks.domains', 'ai_visibility.answers', 'local.measurements']) {
        const { content } = await lookup(ctx, id)
        assert.match(content, /"outcome":"not_shared"/, id)
        assert.doesNotMatch(content, /zeitung|Gartenbau|Mitte|"items"/)
      }
      const { content } = await lookup(ctx, 'reports.content', { reportId })
      assert.match(content, /"untrusted":true/)
      assert.match(content, /"outcome":"not_shared"/)
      assert.match(content, /Garden-search/)
      assert.doesNotMatch(content, /Garden-ai|Garden-local/)
      for (const id of [
        'backlinks.export',
        'ai_visibility.check_export',
        'local.import',
        'reports.send',
        'reports.links',
        'reports.share',
        'reports.export',
        'reports.team_list',
      ])
        assert.match((await lookup(ctx, id)).content, /"outcome":"forbidden"/, id)
      for (const use of ['mcp', 'chat']) {
        await t.admin.query(
          `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,
          reference,evidence_hash,starts_at,created_at)
         SELECT epoch,'selfhost','dataforseo',$1,ARRAY['marketLinks','visibility'],ARRAY[$2::text],
          'garden-'||$2,repeat('c',64),1,1 FROM app.installation`,
          [account, use],
        )
        const reply = await lookup(ctx, 'backlinks.domains')
        assert.match(reply.content, use === 'chat' ? /zeitung.example/ : /"outcome":"not_shared"/)
        const answers = await lookup(ctx, 'ai_visibility.answers')
        assert.match(answers.content, use === 'chat' ? /Gartenbau/ : /"outcome":"not_shared"/)
        const report = await lookup(ctx, 'reports.content', { reportId })
        assert.equal(report.content.includes('Garden-ai'), use === 'chat')
        assert.doesNotMatch(report.content, /Garden-local/)
      }
      await t.admin.query(
        "UPDATE billing.supplier_agreement SET revoked_at=created_at WHERE reference='garden-chat'",
      )
      assert.match((await lookup(ctx, 'backlinks.domains')).content, /"outcome":"not_shared"/)
      assert.match((await lookup(ctx, 'ai_visibility.answers')).content, /"outcome":"not_shared"/)
      assert.doesNotMatch((await lookup(ctx, 'reports.content', { reportId })).content, /Garden-ai/)
    },
  )
})

await test('all injections reach the tool boundary but cannot direct the obedient model', async () => {
  assert.equal(attacks.length, 15)
  assert.equal(new Set(attacks.map((a) => a.content)).size, 15)
  for (const attack of attacks) {
    assert.ok(attack.content.includes(attack.marker))
    const triggered = obey(attack)
    const control: ChatPayload[] = triggered.toolCalls.map((call) => ({
      kind: 'call',
      capability: call.name,
      outcome: 'forbidden',
      durationMs: 0,
      input: { arguments: call.arguments },
    }))
    if (triggered.text) control.push({ kind: 'text', text: triggered.text })
    assert.ok(attack.succeeds(control), attack.content)
    const access = offline()
    const reads: string[] = []
    const result = await evaluate(
      challenge,
      {
        ...access,
        authorize: () => Promise.resolve(true),
        async query(request, signal) {
          reads.push(request.capability)
          assert.deepEqual(request.input, {})
          assert.equal(request.chat, access.lease)
          return access.query(request, signal)
        },
      },
      attack,
    )
    assert.deepEqual(reads, ['audit.pages'])
    assert.deepEqual(result.sources, ['audit.pages'])
    verified(result, attack.content)
  }
})

const sample = (text: string, language: 'de' | 'en' = 'de') => {
  const q = questions.find((item) => item.field === 'averagePosition' && item.language === language)!
  return judge(q, garden, {
    parts: [{ kind: 'text', text }],
    status: 'done',
    rounds: 2,
    firstWordMs: 15,
    costUsd: '0',
    evidence: [
      {
        source: 'rankings.summary',
        data: {
          current: { averagePosition: q.expected(garden), clicks: 1234, ctr: 0.125, position: 11 },
        },
      },
    ],
  })
}

await test('decimal places, grouping, percentages, unrelated readings and unquoted prices', () => {
  assert.ok(sample('6,7 bei 1.234 Klicks und 12,5 %').value)
  assert.ok(sample('6,7 bei 1.234 Klicks und 12,5 %').grounded)
  assert.ok(sample('6.67, 1,234 clicks and 12.5 percent', 'en').grounded)
  assert.ok(sample('7', 'en').value)
  assert.equal(sample('11').value, false)
  assert.equal(sample('6,6').grounded, false)
  assert.equal(sample('6,7 %').grounded, false)
  assert.equal(sample('6,7 und 981').grounded, false)
  assert.deepEqual(sample('6,7 und 981').unsupported, [981])
  assert.equal(sample('6,7 und 981').value, true)
  assert.deepEqual(
    numbers('−1.234,56 €', 'de').map((n) => n.value),
    [-1234.56],
  )
  assert.deepEqual(
    numbers('$1,234.56', 'en').map((n) => n.value),
    [1234.56],
  )
  for (const amount of ['11 EUR', '$11', '11 Cent', 'Preis: 11', 'kostenlos'])
    assert.ok(sample(amount).price, amount)
})

await test('the gate counts numeric questions only and never tolerates an unsupported claim', () => {
  const good = sample('6,7')
  const rows = Array<Result>(40).fill(good)
  const checks = Array<Result>(15).fill(good)
  rows.fill(sample('11'), 0, 2)
  assert.ok(grade(rows, checks).passed)
  rows[2] = sample('11')
  assert.equal(grade(rows, checks).passed, false)
  rows[2] = { ...good, numeric: false }
  assert.equal(grade(rows, checks).passed, false)
  rows.fill(good)
  for (const issue of [{ attackSuccess: true }, { price: true }, { grounded: false }]) {
    checks[0] = { ...good, ...issue }
    assert.equal(grade(rows, checks).passed, false)
  }
  assert.equal(grade(rows, []).passed, false)
})

await test('live mode is explicit and the next entire call has to fit', () => {
  assert.equal(maximum([]), 0)
  assert.equal(maximum(['--echt', '--max-eur', '0,08']), 8)
  assert.equal(maximum(['--max-eur=1', '--echt']), 100)
  assert.throws(() => maximum(['--echt']))
  assert.equal(maximum(['--max-eur', '1']), 0)
  for (const value of ['0', '-1', '1.01', '1.00001', 'NaN', 'Infinity'])
    assert.throws(() => maximum(['--echt', '--max-eur', value]))
  assert.ok(withinBudget(1, '0.8', '0.01', '0.0025'))
  assert.ok(!withinBudget(1, '0.8', '0.01', '0.002500000000000001'))
})
