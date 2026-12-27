import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { StatementKey } from '@crawlfoundry/contracts/website-knowledge'
import { readNote, storeDocument, saveProfile, startAudit } from '@crawlfoundry/core'
import {
  analysisService,
  analysisStatus,
  listStatements,
  processKnowledge,
  proposeStatements,
  readKnowledgePages,
  reviewStatements,
} from '@crawlfoundry/core/website-knowledge'
import { processAudit } from '@crawlfoundry/core/worker'
import { websiteKnowledge, work } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { setup, standard } from '../setup.ts'
import { briefSystem, usage } from './company-brief-fixture.ts'

const key = ({ id, version, field }: StatementKey) => ({ id, version, field })

await test('profile and notes stay authoritative, a batch needs a person and current versions', async () => {
  await using t = await setup()
  const { owner, reader, a, b } = t.fixture
  const db = t.app
  const list = async () => (await listStatements(db, owner, a, {})).items
  const profile = await saveProfile(db, owner, a, { brand: 'A', offer: 'Rosen', audience: 'Gärten' })
  const before = await list()
  assert.equal(before.length, 3)
  assert.ok(before.every((r) => r.id === profile.profile?.id && r.state === 'confirmed'))
  const items = [
    { area: 'offer' as const, text: 'Rosen und Tulpen', page: '/shop', quote: 'Tulpen' },
    { area: 'locations' as const, text: 'Berlin', page: '/alt', quote: 'Berlin' },
  ]
  assert.equal((await proposeStatements(db, owner, a, { items })).added, 2)
  const claims = (await list()).filter((r) => r.state === 'proposed')
  const offer = claims.find((r) => r.area === 'offer')!
  const place = claims.find((r) => r.area === 'locations')!
  // Another sentence about the offer is no change of the profile. A person may still choose it.
  assert.equal(offer.previous, null)
  const field = before.find((r) => r.field === 'offer')!
  const decisions = {
    items: [
      { ...key(offer), action: 'confirm' as const, text: 'Tulpen', replace: key(field) },
      { ...key(place), action: 'reject' as const },
    ],
  }
  await assert.rejects(reviewStatements(db, reader, a, decisions), { code: 'forbidden' })
  await assert.rejects(reviewStatements(db, owner, b, decisions))
  await assert.rejects(
    reviewStatements(db, owner, a, {
      items: [decisions.items[0]!, { ...decisions.items[1]!, version: 99 }],
    }),
    { code: 'conflict' },
  )
  assert.equal((await list()).find((r) => r.field === 'offer')?.text, 'Rosen')
  assert.equal((await reviewStatements(db, owner, a, decisions)).changed, 2)
  const after = await list()
  assert.equal(after.find((r) => r.field === 'offer')?.text, 'Tulpen')
  assert.equal(after.find((r) => r.field === 'offer')?.edit, 'mine')
  assert.equal(after.find((r) => r.id === place.id)?.edit, null)
  const shared = await listStatements(db, reader, a, {})
  assert.equal(shared.items.find((r) => r.field === 'offer')?.edit, 'other')
  assert.ok(shared.items.every((r) => !('editedBy' in r) && !('edited_by' in r)))
  assert.equal(after.filter((r) => r.state === 'confirmed').length, 3)
  assert.equal(after.find((r) => r.id === place.id)?.state, 'rejected')
  assert.equal((await proposeStatements(db, owner, a, { items: [items[1]!] })).added, 0)
  // A rejection can be taken back once, and only as an open proposal.
  const rejected = after.find((r) => r.id === place.id)!
  const reopen = { items: [{ ...key(rejected), action: 'reopen' as const }] }
  await assert.rejects(
    reviewStatements(db, owner, a, { items: [{ ...key(rejected), action: 'confirm' }] }),
    { code: 'conflict' },
  )
  await reviewStatements(db, owner, a, reopen)
  await assert.rejects(reviewStatements(db, owner, a, reopen), { code: 'conflict' })
  const open = (await listStatements(db, owner, a, { state: 'proposed' })).items
  assert.deepEqual(
    open.map(({ id, text }) => [id, text]),
    [[place.id, 'Berlin']],
  )
  // Confirming can move it. The notes page then finds it under the same subject.
  await reviewStatements(db, owner, a, {
    items: [{ ...key(open[0]!), action: 'confirm', area: 'taboos', text: 'Kein Versand nach Berlin' }],
  })
  const { items: taboos, counts } = await listStatements(db, owner, a, { area: 'taboos' })
  assert.deepEqual(
    taboos.map(({ text, state }) => [text, state]),
    [['Kein Versand nach Berlin', 'confirmed']],
  )
  assert.equal((await readNote(db, owner, a, taboos[0]!.id)).category, 'rule')
  const note = taboos[0]!
  await storeDocument(db, owner, a, {
    id: note.id,
    version: note.version,
    title: 'Versand',
    maximumCents: 0,
    body: {
      kind: 'note',
      category: 'rule',
      chamber: 'client',
      tags: [],
      reviewed: true,
      origin: '/aktuell',
      validUntil: '2021-01-01',
      content: note.text,
    },
  })
  const expired = await listStatements(db, owner, a, { area: 'taboos' })
  assert.equal(expired.items[0]?.validUntil, '2021-01-01')
  assert.equal(expired.counts.find((r) => r.area === 'taboos')?.expired, 1)
  assert.partialDeepStrictEqual(expired.items[0], { page: '/aktuell', quote: null })
  assert.ok((await listStatements(db, owner, a, { limit: 3 })).items.every((r) => r.field))
  assert.deepEqual(
    counts.map(({ area, state, count }) => [area, state, count]),
    [
      ['audience', 'confirmed', 1],
      ['brand', 'confirmed', 1],
      ['offer', 'confirmed', 1],
      ['taboos', 'confirmed', 1],
    ],
  )
})

await test('one reservation per click, one dispatch per changed group, cancellation and budget', async () => {
  await using t = await setup()
  const { app, admin } = t
  const { owner, a, b, org } = t.fixture
  await using stack = new AsyncDisposableStack()
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const { options, play, sent } = await briefSystem({ app, worker, admin, owner })
  const service = analysisService(app, options.hub)
  assert.equal((await service.preview(owner, a, {})).status, 'no_audit')
  const { operationId } = await startAudit(app, owner, a, randomUUID(), standard)
  await processAudit(worker, sampleSource, operationId)
  await admin.query("UPDATE app.workspace SET origin='https://garten.auditfixture' WHERE id=$1", [a])
  await work.markSiteCrawl(worker, true)
  const preview = async () => {
    const { offer, status } = await service.preview(owner, a, {})
    assert.equal(status, 'ready')
    assert.ok(offer && offer.pages <= 100 && offer.maximumCents > 0)
    return { previewId: offer.previewId, maximumCents: offer.maximumCents, confirmed: true as const }
  }
  const input = await preview()
  assert.equal((await usage(admin)).length, 0)
  await assert.rejects(service.start(owner, b, input))
  await assert.rejects(service.start(owner, a, { ...input, maximumCents: 0 }), { code: 'conflict' })
  const start = () => service.start(owner, a, input)
  const [first, repeated] = await Promise.all([start(), start()])
  assert.equal(first.run?.id, input.previewId)
  assert.deepEqual(first.run, repeated.run)
  assert.equal((await usage(admin)).length, 1)
  const stop = new AbortController()
  const pass = () => processKnowledge(app, options, stop.signal)
  const cancel = await service.cancel(owner, a, { id: input.previewId })
  assert.equal(cancel.run?.state, 'cancelling')
  await pass()
  assert.equal((await analysisStatus(app, owner, a, {})).run?.state, 'cancelled')
  assert.equal(sent.length, 0)
  assert.equal((await usage(admin))[0]?.cost, 0)

  let quote = 'Wir liefern Rosen.'
  play.reply = () =>
    Promise.resolve(
      JSON.stringify({
        id: 'gen-local',
        usage: { prompt_tokens: 32, completion_tokens: 10, cost: 0.001 },
        choices: [
          {
            message: {
              content: JSON.stringify({ items: [{ area: 'offer', page: 0, text: quote, quote }] }),
            },
          },
        ],
      }),
    )
  const run = async () => {
    await work.markSiteCrawl(worker, true)
    const input = await preview()
    const { run } = await service.start(owner, a, input)
    assert.ok(run)
    for (let i = 0; i < Math.ceil(run.pages / 10); i++) {
      const both = Promise.all([pass(), pass()])
      let fetched = false
      for (let wait = 0; wait < 100 && !fetched; wait++) {
        fetched = await readKnowledgePages(
          worker,
          async (job, _, permit) => {
            assert.equal(job.binding?.workspaceId, a)
            assert.equal(job.origin, 'https://garten.auditfixture')
            assert.ok(await permit?.())
            return { ok: true, path: job.path, status: 200, redirects: 0, html: '<p>' + quote + '</p>' }
          },
          stop.signal,
        )
        if (!fetched) await delay(20)
      }
      if (!fetched) stop.abort()
      await both
      assert.equal(fetched, true)
    }
    const result = await analysisStatus(app, owner, a, { id: input.previewId })
    assert.equal(result.run?.state, 'completed')
    return result.run
  }
  const analyzed = await run()
  assert.equal(analyzed.proposed, 1)
  assert.equal(sent.length, Math.ceil(analyzed.pages / 10))
  assert.doesNotMatch(sent[0]!, /"tools":/)
  const [claim] = (await listStatements(app, owner, a, { state: 'proposed' })).items
  assert.ok(claim && claim.origin === 'analysis')
  await reviewStatements(app, owner, a, { items: [{ ...key(claim), action: 'reject' }] })
  const count = sent.length
  const same = await run()
  assert.equal(same.reused, analyzed.pages)
  assert.equal(same.chargedCents, 0)
  assert.equal(sent.length, count)
  quote = 'Wir liefern jetzt Rosen.'
  assert.equal((await run()).proposed, 1)
  quote = 'Wir liefern Rosen.'
  assert.equal((await run()).proposed, 0)
  assert.equal(await websiteKnowledge.fetchGroup(worker), null)
  const last = await preview()
  await admin.query(
    "UPDATE billing.budget SET maximum=1 WHERE kind='organization' AND subject=$1 AND unit='cents'",
    [org],
  )
  await assert.rejects(service.start(owner, a, last), { code: 'limit_reached' })
  const reserved = await admin.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM billing.counter WHERE reserved>0',
  )
  assert.ok(reserved.rows[0])
  assert.equal(reserved.rows[0].n, 0)
})
