import { SuggestionList } from '@crawlfoundry/contracts/agent/actions'
import { previousRank } from '@crawlfoundry/contracts/content-signals'
import { Position } from '@crawlfoundry/contracts/keywords'
import { gardenAudit } from './content-fixture.ts'
import { savedStudy } from '../capabilities/competitors.ts'
import { studyService } from '@crawlfoundry/core/competitor-study'
import { createTask, readTask, updateTask, taskSuggestions } from '@crawlfoundry/core/task-work'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  decideSuggestion,
  exportService,
  exportSources,
  reviewSuggestions,
  suggestionArchive,
  suggestionCount,
  storeDocument,
  actionList,
  changeDataWork,
  createDataWork,
  dataWorkList,
} from '@crawlfoundry/core'
import type { DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { ReviewArchive, ReviewList, ReviewResult } from '@crawlfoundry/contracts/task-work'
import { agentServer, without } from '../agent.ts'
import { boughtKeyword } from './bought-fixture.ts'
import { answerLab, keywordOrders, LabDelivery } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup, type TestSystem } from '../setup.ts'

const day = 86400000
const date = (ago: number) => new Date(Date.now() - ago * day).toISOString().slice(0, 10)
const market = { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' }

async function keyword(t: TestSystem, phrase: string, tracked: boolean) {
  const id = randomUUID()
  const at = Date.now() - 30 * day
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
     VALUES ($1,$2,$3,lower($3),'DE','de','desktop','google','','manual',$4,'{}',$5,$5)`,
    [t.fixture.a, id, phrase, tracked, at],
  )
  return id
}
async function reading(
  t: TestSystem,
  id: string,
  at: number,
  position: number | null,
  landing: string | null,
  depth = 100,
) {
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
     VALUES ($1,$2,'serp',$3,'manual','{}'::jsonb,$6,$4,$5)`,
    [t.fixture.a, id, at, position, landing, depth],
  )
}
async function report(t: TestSystem, kind: 'domainReport' | 'linkReport', ago: number, body: object) {
  const id = randomUUID()
  const at = Date.now() - ago * day
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Report',$4,$5,$6,$6)`,
    [
      t.fixture.a,
      id,
      kind,
      JSON.stringify({
        kind,
        domain: 'garten.example',
        date: date(ago),
        market,
        partial: false,
        source: 'Fixture',
        delivery: 'purchase',
        ...body,
      }),
      randomUUID().replaceAll('-', '').repeat(2),
      at,
    ],
  )
  return id
}
const gap = (rows: object[]) => ({ report: { type: 'gap', rival: 'rival.example', rows } })
const linked = (rows: object[]) => ({ report: { type: 'linkPages', rows } })
function bySource(list: DataWorkPackage[], source: DataWorkPackage['source']) {
  const task = list.find((item) => item.source === source)
  assert.ok(task, source)
  return task
}

await test('stored rankings, gaps and linked pages become work with evidence and a recheck', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor, reader, other } = t.fixture

  await suite.test('a workspace without stored data gets no package', async () => {
    const run = await createDataWork(t.app, owner, b, {})
    assert.equal(run.created, 0)
    assert.deepEqual(run.packages, [])
    assert.deepEqual((await createDataWork(t.app, owner, a, {})).packages, [])
  })

  // Only the worker stores purchased reports. Simulate stored deliveries directly.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    title: 'Profil',
    maximumCents: 0,
    body: {
      kind: 'profile',
      brand: 'Garten Beispiel',
      audience: 'Gärtner',
      tone: null,
      offer: 'Wir zeigen dir, wie du Kletterrosen düngen kannst.',
      words: [],
    },
  })
  await t.admin.query(
    "INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at) VALUES($1,'rival.example','confirmed',ARRAY['manual'],1,1,1)",
    [a],
  )
  const rose = await keyword(t, 'Rosen schneiden', true)
  const untracked = await keyword(t, 'Rosen kaufen', false)
  const top = await keyword(t, 'Rosen', true)
  const observed = Date.now() - 2 * day
  await reading(t, rose, observed, 7, 'https://garten.example/rosen')
  await reading(t, untracked, observed, 5, 'https://garten.example/kaufen')
  await reading(t, top, observed, 2, 'https://garten.example/')
  const gapReport = await report(
    t,
    'domainReport',
    5,
    gap([
      {
        phrase: 'Kletterrosen düngen',
        position: 3,
        url: 'https://rival.example/duengen',
        traffic: 40,
        stats: { volume: 60 },
      },
      { phrase: 'Rosenarten', position: 40, url: 'https://rival.example/arten' },
    ]),
  )
  await report(
    t,
    'linkReport',
    5,
    linked([
      { url: 'https://garten.example/alt', status: 404, links: 12 },
      { url: 'https://garten.example/ok', status: 200, links: 30 },
    ]),
  )

  let packages: DataWorkPackage[] = []
  await suite.test('each source yields one package with source, time and value', async () => {
    const preview = await createDataWork(t.app, editor, a, {})
    assert.equal(preview.created, 0)
    assert.deepEqual(preview.packages, [])
    assert.deepEqual((await dataWorkList(t.app, owner, a)).packages, [])
    const refs = preview.suggestions?.map((row) => {
      assert.ok(row.action && row.rationale && row.benefit && row.checkedAt && row.finding)
      return row.ref
    })
    assert.ok(refs && refs.length === 3)
    await assert.rejects(createDataWork(t.app, owner, b, { refs }), { code: 'conflict' })
    await assert.rejects(createDataWork(t.app, owner, a, { refs: ['f'.repeat(64)] }), {
      code: 'conflict',
    })
    const run = await createDataWork(t.app, editor, a, { refs })
    await assert.rejects(createDataWork(t.app, editor, a, { refs }), { code: 'conflict' })
    assert.equal(run.created, 3)
    packages = run.packages
    assert.deepEqual(packages.map((task) => task.source).sort(), ['gap', 'link', 'ranking'])
    for (const task of packages) {
      assert.equal(task.kind, 'data')
      assert.equal(task.state, 'open')
      assert.ok(task.before.state === 'retained' && task.before.outcome === 'baseline')
    }
    const ranking = bySource(packages, 'ranking').before
    assert.ok(ranking.state === 'retained')
    assert.equal(ranking.checkedAt, observed)
    assert.deepEqual(ranking.snapshot, {
      source: 'ranking',
      keyword: 'Rosen schneiden',
      url: 'https://garten.example/rosen',
      position: 7,
    })
    const rival = bySource(packages, 'gap').before
    assert.ok(rival.state === 'retained' && rival.snapshot.source === 'gap')
    assert.equal(rival.snapshot.keyword, 'Kletterrosen düngen')
    assert.equal(rival.snapshot.position, 3)
    assert.equal(rival.checkedAt, Date.parse(date(5)))
    const link = bySource(packages, 'link').before
    assert.ok(link.state === 'retained')
    assert.deepEqual(link.snapshot, {
      source: 'link',
      url: 'https://garten.example/alt',
      status: 404,
      links: 12,
    })
    // Audit and search packages keep their own list and contract.
    assert.deepEqual((await actionList(t.app, owner, a)).packages, [])
  })

  await suite.test('a repeated run adds no duplicate', async () => {
    const again = await createDataWork(t.app, owner, a, {})
    assert.equal(again.created, 0)
    assert.deepEqual(again.suggestions, [])
    assert.deepEqual(
      again.packages.map((task) => task.packageId).sort(),
      packages.map((task) => task.packageId).sort(),
    )
    const stored = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.work_package WHERE workspace_id=$1',
      [a],
    )
    assert.equal(stored.rows[0]?.n, 3)
  })

  await suite.test('another workspace and read-only members are refused', async () => {
    const task = bySource(packages, 'ranking')
    const target = { workspaceId: a, packageId: task.packageId }
    const change = { action: 'applied', revision: task.revision } as const
    await assert.rejects(createDataWork(t.app, other, a, {}), { code: 'not_found' })
    await assert.rejects(dataWorkList(t.app, other, a), { code: 'not_found' })
    await assert.rejects(changeDataWork(t.app, other, target, change), { code: 'not_found' })
    await assert.rejects(
      changeDataWork(t.app, owner, { workspaceId: b, packageId: task.packageId }, change),
      { code: 'not_found' },
    )
    await assert.rejects(createDataWork(t.app, reader, a, {}), { code: 'forbidden' })
    await assert.rejects(changeDataWork(t.app, reader, target, change), { code: 'forbidden' })
    assert.equal((await dataWorkList(t.app, reader, a)).packages.length, 3)
    assert.deepEqual((await dataWorkList(t.app, owner, b)).packages, [])
  })

  await suite.test('a recheck reads only a newer stored observation', async () => {
    const task = bySource(packages, 'ranking')
    const target = { workspaceId: a, packageId: task.packageId }
    await assert.rejects(
      changeDataWork(t.app, owner, target, { action: 'measure', revision: task.revision }),
      {
        code: 'conflict',
      },
    )
    const applied = await changeDataWork(t.app, owner, target, {
      action: 'applied',
      revision: task.revision,
    })
    assert.equal(applied.state, 'waiting')
    const measure = { action: 'measure', revision: applied.revision } as const
    await assert.rejects(changeDataWork(t.app, owner, target, measure), { code: 'conflict' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await reading(t, rose, Date.now() - 5, 3, 'https://garten.example/rosen')
    const checked = await changeDataWork(t.app, owner, target, measure)
    assert.equal(checked.state, 'improved')
    assert.ok(checked.after?.state === 'retained' && checked.after.snapshot.source === 'ranking')
    assert.equal(checked.after.snapshot.position, 3)
    assert.deepEqual(checked.before, task.before)
  })

  await suite.test('a linked page that answers again counts as improved', async () => {
    const task = bySource(packages, 'link')
    const target = { workspaceId: a, packageId: task.packageId }
    const revision = (await dataWorkList(t.app, owner, a)).revision
    const applied = await changeDataWork(t.app, owner, target, { action: 'applied', revision })
    // Same calendar day as the decision: not yet a later observation.
    await report(
      t,
      'linkReport',
      0,
      linked([{ url: 'https://garten.example/alt', status: 404, links: 12 }]),
    )
    await assert.rejects(
      changeDataWork(t.app, owner, target, { action: 'measure', revision: applied.revision }),
      { code: 'conflict' },
    )
    await t.admin.query(`UPDATE data.work_package SET decided_at=decided_at-2*86400000 WHERE id=$1`, [
      task.packageId,
    ])
    await report(
      t,
      'linkReport',
      0,
      linked([{ url: 'https://garten.example/alt', status: 200, links: 12 }]),
    )
    const revisionNow = (await dataWorkList(t.app, owner, a)).revision
    const checked = await changeDataWork(t.app, owner, target, {
      action: 'measure',
      revision: revisionNow,
    })
    assert.ok(checked.after?.state === 'retained' && checked.after.snapshot.source === 'link')
    assert.equal(checked.after.snapshot.status, 200)
    assert.equal(checked.state, 'improved')
  })

  await suite.test('removing the stored source removes its package', async () => {
    await t.admin.query('DELETE FROM data.document WHERE id=$1', [gapReport])
    const list = await dataWorkList(t.app, owner, a)
    assert.deepEqual(list.packages.map((task) => task.source).sort(), ['link', 'ranking'])
    const left = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.work_package WHERE workspace_id=$1',
      [a],
    )
    assert.equal(left.rows[0]?.n, 2)
  })

  await suite.test('a disabled module hides its packages and adds none', async () => {
    await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['backlinks'] WHERE id=$1", [
      t.fixture.org,
    ])
    const run = await createDataWork(t.app, owner, a, {})
    assert.equal(run.created, 0)
    assert.deepEqual(
      run.packages.map((task) => task.source),
      ['ranking'],
    )
  })
})

await test('two matching purchases count only under the active supplier account', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const account = await boughtKeyword(t, a, 'https://garten.example/rosen', true)
  const preview = (key: string) =>
    createDataWork(keywordOrders.withProfile(t.app, key, 'selfhost'), owner, a, {})
  assert.deepEqual(
    (await preview(account)).suggestions?.map((row) => row.finding.source),
    ['ranking'],
  )
  assert.deepEqual((await preview('b'.repeat(64))).suggestions, [])
  assert.deepEqual((await dataWorkList(t.app, owner, a)).packages, [])
})

await test('both lists must reach both measured positions, a shallower miss remains open', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const url = 'https://garten.example/erde'
  const id = await keyword(t, 'Erde lockern', true)
  const other = await keyword(t, 'Erde sieben', true)
  const now = Date.now()
  const measure = async (key: string, ago: number, organic: number, depth: number) => {
    const observedAt = now - ago * day
    await reading(t, key, observedAt, organic, url, depth)
    return Position.parse({ observedAt, organic, absolute: organic, url, depth, source: 'manual' })
  }
  const previous = await measure(id, 4, 8, 30)
  const position = await measure(id, 3, 9, 20)
  assert.equal(previousRank({ position, previous }), 8)
  const earlier = await measure(other, 4, 11, 20)
  const latest = await measure(other, 3, 10, 10)
  assert.equal(previousRank({ position: latest, previous: earlier }), null)
  const suggestions = await taskSuggestions(t.app, owner, a)
  assert.equal(suggestions.length, 1)
  const [item] = suggestions
  assert.ok(item && item.finding.source === 'ranking')
  assert.equal(item.finding.keyword, 'Erde lockern')
  assert.equal(item.support, undefined)
  await createDataWork(t.app, owner, a, { refs: [item.ref] })
  await reading(t, id, now - day, null, null, 10)
  assert.equal((await dataWorkList(t.app, owner, a)).packages[0]?.state, 'open')
  const result = await t.admin.query('SELECT * FROM data.action_rank($1,$2)', [a, id])
  assert.equal(result.rowCount, 0)
})

await test('a gap keeps the rival as proof and gives the own page to both channels and the task', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const url = 'https://garten.example/rosen-pflege'
  await gardenAudit(t)
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await t.admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
     VALUES($1,'rival.example','confirmed',ARRAY['manual'],1,1,1)`,
    [a],
  )
  const rival = 'https://rival.example/rosen'
  await report(t, 'domainReport', 2, {
    delivery: 'library',
    ...gap([
      { phrase: 'Rosen pflegen', position: 4, url: rival, stats: { volume: 80 } },
      { phrase: 'Pflegen Rosen', position: 3, url: rival, stats: { volume: 40 } },
    ]),
  })
  await using server = await agentServer(t)
  for (const channel of ['api', 'mcp'] as const) {
    const program = await server.connect(channel)
    const result =
      channel === 'api'
        ? await server.rest(program, 'GET', `/api/v1/sites/${a}/suggestions`)
        : await server.call(program, 'actions_list', { view: 'review' })
    const cards = ReviewList.parse(result.body.data).items.filter(
      (x) => x.statement.code === 'reviewGap',
    )
    assert.equal(cards.length, 1)
    assert.equal(cards[0]?.action, 'improve')
    assert.deepEqual(cards[0]?.pages, [url])
    assert.equal(cards[0]?.steps[0]?.code, 'reviewImprove')
    assert.equal(cards[0]?.evidence.length, 2)
    const list = async (client: typeof program) => {
      const reply =
        channel === 'api'
          ? await server.rest(client, 'GET', `/api/v1/sites/${a}/tasks/suggestions`)
          : await server.call(client, 'actions_list', { view: 'suggestions' })
      return SuggestionList.parse(reply.body.data).items.find((row) => row.source === 'gap')
    }
    const shown = await list(program)
    assert.equal(shown?.facts.targetPage, url)
    assert.equal(shown?.facts.url, rival)
    assert.match(shown?.action ?? '', /Ergänze|Improve/)
    const limited = await server.connect(channel, { rights: without('content', 'read') })
    assert.equal((await list(limited))?.facts.targetPage, undefined)
  }
  const [item] = await taskSuggestions(t.app, owner, a)
  assert.ok(item && item.finding.source === 'gap')
  assert.equal(item.finding.url, rival)
  assert.equal(item.targetPage, url)
  const { packages } = await createDataWork(t.app, owner, a, { refs: [item.ref] })
  const task = await readTask(t.app, owner, a, bySource(packages, 'gap').packageId)
  assert.deepEqual(task.item.pages, [url])
  assert.ok(task.evidence.some((row) => row.url === url))
  assert.match(task.fix ?? '', /Ergänze|Improve/)
})

await test('a new reading retires untouched tasks and preserves a human decision', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const tracked = await Promise.all(
    ['Gartenpflege', 'Wiesenpflege'].map((word) => keyword(t, word, true)),
  )
  for (const [i, id] of tracked.entries())
    await reading(t, id, Date.now() - 3 * day, 7, 'https://garten.example/pflege-' + i)
  const { suggestions } = await createDataWork(t.app, owner, a, {})
  assert.ok(suggestions && suggestions.length === 2)
  const { packages } = await createDataWork(t.app, owner, a, {
    refs: suggestions.map((item) => item.ref),
  })
  const kept = packages[0]
  assert.ok(kept)
  await t.admin.query("UPDATE data.work_package SET priority='high' WHERE workspace_id=$1 AND id=$2", [
    a,
    kept.packageId,
  ])
  for (const [i, id] of tracked.entries())
    await reading(t, id, Date.now() - day, 2, 'https://garten.example/pflege-' + i)
  const list = await dataWorkList(t.app, owner, a)
  assert.equal(list.packages.length, 2)
  for (const task of list.packages) {
    assert.equal(task.before.state, 'retained')
    assert.equal(task.after, null)
    assert.deepEqual(
      [task.review, task.state],
      task.packageId === kept.packageId ? ['changed', 'open'] : ['obsolete', 'declined'],
    )
  }
  assert.deepEqual((await createDataWork(t.app, owner, a, {})).suggestions, [])
  const { items } = await suggestionArchive(t.app, owner, a)
  assert.ok(items.some((row) => row.reason === 'obsolete' && row.detail === 'rank_changed'))
  assert.ok(!items.some((row) => row.packageId === kept.packageId))
  assert.match(items[0]?.subject?.path ?? '', /^\/pflege-[01]$/)
  assert.match(items[0]?.subject?.term ?? '', /^(Gartenpflege|Wiesenpflege)$/)
})

await test('a lab gap with no target cannot be turned into a data task', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const row = await moduleCommand('visibility', t.app, owner, a, (tx, s, q) =>
    answerLab.start(tx, s, q, {
      request: randomUUID(),
      question: { text: 'Lieferzeit?' },
      own: { kind: 'text', text: 'Wir liefern.' },
    }),
  )
  const worker = await t.worker()
  try {
    const { rows } = await t.admin.query<{ job: unknown }>(
      'SELECT jobs.answer_lab_delivery(j) job FROM jobs.answer_lab j WHERE run_id=$1',
      [row.id],
    )
    const lease = await answerLab.claim(worker, LabDelivery.parse(rows[0]?.job))
    assert.ok(lease)
    await answerLab.prepared(worker, lease, {
      found: row.found,
      fit: [],
      proof: [],
      skipped: [],
      gaps: [
        {
          kind: 'duration',
          search: 0,
          here: { passage: 'own', page: 'draft', text: 'Wir liefern.', from: 0, to: 12 },
          there: null,
        },
      ],
    })
    // The lab answers this with the reason lab_gap_missing, see answer-lab.test.ts.
    assert.equal(
      await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
        answerLab.suggestion(tx, s, { id: row.id, revision: row.revision, gap: 0 }),
      ),
      null,
    )
    assert.equal((await createDataWork(t.app, owner, a, {})).created, 0)
  } finally {
    await worker.close()
  }
})

await test('a study task waits for fresh own measurements after implementation', async () => {
  await using t = await setup()
  const { owner, a, org } = t.fixture
  const { run } = await savedStudy({ ...t, owner, site: a, org })
  const study = studyService(t.app)
  const { ref } = await study.target(owner, a, { id: run.id, idea: 'feature:tables', page: '/' })
  assert.ok(ref)
  const { packageId } = await createTask(t.app, owner, a, { from: 'suggestion', ref })
  const target = { workspaceId: a, packageId }
  const task = bySource((await dataWorkList(t.app, owner, a)).packages, 'study')
  const applied = await changeDataWork(t.app, owner, target, {
    action: 'applied',
    revision: task.revision,
  })
  assert.equal(applied.state, 'waiting')
  await assert.rejects(
    changeDataWork(t.app, owner, target, {
      action: 'measure',
      revision: applied.revision,
    }),
    { code: 'conflict' },
  )
  const pending = bySource((await dataWorkList(t.app, owner, a)).packages, 'study')
  assert.equal(pending.state, 'waiting')
  assert.equal(pending.after, null)
})

await test('review on an empty website, no Search Console and no implied work', async () => {
  await using t = await setup()
  const { a, reader, other } = t.fixture
  assert.deepEqual(await suggestionCount(t.app, reader, a), { count: null, asOf: null })
  const empty = await reviewSuggestions(t.app, reader, a)
  assert.deepEqual(empty.items, [])
  assert.equal(new Set(empty.sources.map((row) => row.source)).size, 6)
  assert.deepEqual(
    empty.sources.find((row) => row.source === 'search'),
    {
      source: 'search',
      connected: false,
      quantity: 0,
      checkedAt: null,
    },
  )
  assert.equal((await suggestionCount(t.app, reader, a)).count, 0)
  assert.deepEqual((await suggestionArchive(t.app, reader, a)).items, [])
  for (const load of [reviewSuggestions, suggestionCount, suggestionArchive])
    await assert.rejects(load(t.app, other, a), { code: 'not_found' })
})

await test('review, archive and undo require the source right on both channels', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const word = await keyword(t, 'Rosen pflegen', true)
  await reading(t, word, Date.now() - day, 7, 'https://garten.example/rosen')
  const [card] = (await reviewSuggestions(t.app, owner, a)).items
  assert.ok(card)
  await using server = await agentServer(t)
  const path = `/api/v1/sites/${a}/suggestions`
  for (const channel of ['api', 'mcp'] as const) {
    const limited = await server.connect(channel, { rights: without('rankings', 'read') })
    const allowed = await server.connect(channel)
    const list = async (program: typeof limited, view: 'review' | 'archive') => {
      const reply =
        channel === 'api'
          ? await server.rest(program, 'GET', view === 'review' ? path : path + '/archive')
          : await server.call(program, 'actions_list', { view })
      assert.equal(reply.status, 200, reply.text)
      return reply.body.data
    }
    const hidden = ReviewList.parse(await list(limited, 'review'))
    assert.deepEqual(hidden.items, [])
    assert.deepEqual(
      hidden.sources.find((row) => row.source === 'rankings'),
      {
        source: 'rankings',
        connected: false,
        quantity: 0,
        checkedAt: null,
      },
    )
    const visible = ReviewList.parse(await list(allowed, 'review'))
    assert.equal(visible.items[0]?.ref, card.ref)
    assert.equal(visible.sources.find((row) => row.source === 'rankings')?.quantity, 1)
    const saved = await decideSuggestion(t.app, owner, a, {
      kind: 'reject',
      reason: 'later',
      ref: card.ref,
    })
    const decisionId = saved.items[0]?.decisionId
    assert.ok(decisionId)
    assert.equal(ReviewArchive.parse(await list(limited, 'archive')).total, 0)
    const [entry] = ReviewArchive.parse(await list(allowed, 'archive')).items
    assert.equal(entry?.decisionId, decisionId)
    assert.deepEqual(entry?.subject, { path: '/rosen', term: 'Rosen pflegen' })
    const choice = { kind: 'undo', decisionId } as const
    const reply =
      channel === 'api'
        ? await server.rest(limited, 'POST', path + '/decision', { choice })
        : await server.call(limited, 'actions_save', { action: 'decide', choice })
    assert.equal(reply.status, 200, reply.text)
    assert.deepEqual(ReviewResult.parse(reply.body.data), { status: 'current', items: [] })
    assert.equal((await decideSuggestion(t.app, owner, a, choice)).status, 'undone')
  }
})

await test('review decisions stay on their site and only one person wins', async () => {
  await using t = await setup()
  const { a, b, editor, owner, reader, other, org } = t.fixture
  const word = await keyword(t, 'Rosen pflegen', true)
  const url = 'https://garten.example/rosen'
  await reading(t, word, Date.now() - 3 * day, 7, url)
  const [card] = (await reviewSuggestions(t.app, owner, a)).items
  assert.ok(card)
  assert.equal(card.statement.code, 'reviewPosition')
  assert.deepEqual(card.pages, [url])
  assert.equal(card.chart?.weeks?.[0]?.position, 7)
  const [legacy] = await taskSuggestions(t.app, owner, a)
  assert.ok(legacy)
  const choice = { kind: 'reject', ref: card.ref, reason: 'not_relevant' } as const
  await assert.rejects(decideSuggestion(t.app, reader, a, choice), { code: 'forbidden' })
  await assert.rejects(decideSuggestion(t.app, other, a, choice), { code: 'not_found' })
  assert.deepEqual(await decideSuggestion(t.app, owner, b, choice), { status: 'current', items: [] })
  const results = await Promise.all(
    [editor, owner].map((actor) => decideSuggestion(t.app, actor, a, choice)),
  )
  assert.deepEqual(results.map((result) => result.status).sort(), ['current', 'saved'])
  assert.deepEqual(results[0]?.items, results[1]?.items)
  const saved = results[0]?.items[0]
  assert.ok(saved?.decisionId && saved.actor && saved.at)
  assert.equal((await suggestionCount(t.app, owner, a)).count, 0)
  assert.equal((await suggestionArchive(t.app, editor, a)).items[0]?.reason, 'not_relevant')
  assert.equal((await suggestionArchive(t.app, owner, b)).total, 0)
  assert.deepEqual(await taskSuggestions(t.app, owner, a), [])
  await assert.rejects(createDataWork(t.app, owner, a, { refs: [legacy.ref] }), { code: 'conflict' })
  const files = exportService(t.app, exportSources(t.app))
  const query = { kind: 'actions.suggestions', format: 'json', filter: { sites: [a] } } as const
  const file = await files.organization.create(owner, org, query)
  assert.equal(file.rows, 1)
  const another = await keyword(t, 'Rosen im Winter', true)
  await reading(t, another, Date.now() - day, 6, url)
  assert.deepEqual(await taskSuggestions(t.app, owner, a), [])
  const undo = { kind: 'undo', decisionId: saved.decisionId } as const
  assert.equal((await decideSuggestion(t.app, owner, b, undo)).status, 'current')
  assert.equal((await decideSuggestion(t.app, editor, a, undo)).status, 'undone')
  assert.equal((await taskSuggestions(t.app, owner, a)).length, 1)
})

await test('the archive uses the saved subject and still reads decisions without it', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const word = await keyword(t, 'Rosen pflegen', true)
  await reading(t, word, Date.now() - 3 * day, 7, 'https://garten.example/rosen')
  const [card] = (await reviewSuggestions(t.app, owner, a)).items
  assert.ok(card)
  const { items } = await decideSuggestion(t.app, owner, a, {
    kind: 'reject',
    ref: card.ref,
    reason: 'not_relevant',
  })
  const [saved] = items
  assert.ok(saved?.decisionId)
  await reading(t, word, Date.now() - day, 6, 'https://garten.example/neue-seite')
  await t.admin.query(
    `UPDATE data.suggestion_review SET context=jsonb_set(context,'{subject,private}','"hidden"')
     WHERE workspace_id=$1 AND id=$2`,
    [a, saved.decisionId],
  )
  const archived = async () => (await suggestionArchive(t.app, owner, a)).items[0]
  assert.deepEqual((await archived())?.subject, { path: '/rosen', term: 'Rosen pflegen' })
  await t.admin.query('UPDATE data.suggestion_review SET context=NULL WHERE workspace_id=$1 AND id=$2', [
    a,
    saved.decisionId,
  ])
  const old = await archived()
  assert.equal(old?.reason, 'not_relevant')
  assert.equal(old?.subject, undefined)
  assert.equal(old?.decisionId, saved.decisionId)
})

await test('four weeks, a changed finding, planning, and undo only before work', async () => {
  await using t = await setup()
  const { a, owner, editor } = t.fixture
  const word = await keyword(t, 'Rosen pflegen', true)
  const url = 'https://garten.example/rosen'
  await reading(t, word, Date.now() - 4 * day, 7, url)
  const review = () => reviewSuggestions(t.app, owner, a)
  const [first] = (await review()).items
  assert.ok(first)
  const delay = await decideSuggestion(t.app, editor, a, {
    kind: 'reject',
    ref: first.ref,
    reason: 'later',
  })
  const [later] = delay.items
  assert.ok(later?.until)
  assert.equal(later.until - later.at, 28 * day)
  assert.deepEqual((await review()).items, [])
  await t.admin.query(
    'UPDATE data.suggestion_review SET at=at-$2,until=until-$2 WHERE workspace_id=$1 AND id=$3',
    [a, 28 * day, later.decisionId],
  )
  assert.equal((await review()).items[0]?.ref, first.ref)
  const wrong = await decideSuggestion(t.app, owner, a, {
    kind: 'reject',
    ref: first.ref,
    reason: 'wrong_finding',
  })
  assert.equal(wrong.status, 'saved')
  await reading(t, word, Date.now() - 2 * day, 7, url)
  assert.deepEqual((await review()).items, [])
  await t.admin.query(
    'UPDATE data.keyword_reading SET landing=$2 WHERE workspace_id=$1 AND keyword_id=$3',
    [a, url + '-neu', word],
  )
  const [changed] = (await review()).items
  assert.ok(changed)
  const plan = { kind: 'plan' as const, refs: [changed.ref] }
  const stale = await decideSuggestion(t.app, owner, a, { kind: 'plan', refs: [changed.ref, first.ref] })
  assert.equal(stale.status, 'current')
  assert.deepEqual((await dataWorkList(t.app, owner, a)).packages, [])
  const race = await Promise.all([editor, owner].map((actor) => decideSuggestion(t.app, actor, a, plan)))
  assert.deepEqual(race.map((result) => result.status).sort(), ['current', 'saved'])
  assert.deepEqual(race[0]?.items, race[1]?.items)
  const entry = race[0]?.items[0]
  assert.ok(entry?.packageId && entry.decisionId)
  const task = await readTask(t.app, owner, a, entry.packageId)
  assert.equal(task.item.lane, 'planned')
  assert.equal(task.item.source, 'ranking')
  assert.ok(task.evidence.length)
  assert.equal(
    (await decideSuggestion(t.app, editor, a, { kind: 'undo', decisionId: entry.decisionId })).status,
    'undone',
  )
  const [again] = (await decideSuggestion(t.app, editor, a, plan)).items
  assert.ok(again?.packageId && again.decisionId)
  await updateTask(t.app, owner, a, again.packageId, { priority: 'high' })
  await updateTask(t.app, owner, a, again.packageId, { priority: 'normal' })
  assert.equal(
    (await decideSuggestion(t.app, editor, a, { kind: 'undo', decisionId: again.decisionId })).status,
    'worked',
  )
  assert.equal((await readTask(t.app, owner, a, again.packageId)).item.lane, 'planned')
})

await test('withdrawn suggestions are archived once, newest first, without a task', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const words = await Promise.all(['Garten', 'Rosen'].map((term) => keyword(t, term, true)))
  for (const [i, id] of words.entries())
    await reading(t, id, Date.now() - 4 * day, 6, 'https://garten.example/' + i)
  assert.equal((await reviewSuggestions(t.app, owner, a)).items.length, 2)
  for (const [i, id] of words.entries()) {
    await reading(t, id, Date.now() - day, 3, 'https://garten.example/' + i)
    assert.equal((await reviewSuggestions(t.app, owner, a)).items.length, 1 - i)
  }
  const first = await suggestionArchive(t.app, owner, a, 0, 1)
  const second = await suggestionArchive(t.app, owner, a, 1, 1)
  assert.equal(first.total, 2)
  const [latest] = first.items
  const [older] = second.items
  assert.ok(latest && older && latest.at >= older.at)
  assert.equal(latest.reason, 'obsolete')
  assert.notEqual(latest.ref, older.ref)
  assert.deepEqual(latest.subject, { path: '/1', term: 'Rosen' })
  assert.deepEqual(older.subject, { path: '/0', term: 'Garten' })
  assert.deepEqual((await dataWorkList(t.app, owner, a)).packages, [])
})
