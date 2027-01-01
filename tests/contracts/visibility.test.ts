import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Stored } from '@crawlfoundry/contracts/documents'
import { Visibility } from '@crawlfoundry/contracts/visibility'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

await test('answer evidence is scoped, immutable and distinguished from a brand mention', async () => {
  await using t = await local({
    worker: false,
    autocomplete: { direct: 'google-web' },
    discovery: { send: { autocomplete: () => assert.fail('No lookup before access checks') } },
  })
  const { a, b, c } = t.fixture
  const manager = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const reader = await featureClient(t, 'reader')
  const stranger = await featureClient(t, 'other')
  const site = manager.data.sites.find((s) => s.workspaceId === a)
  assert.ok(site)
  const suggestions = 'keyword-discovery/questions'
  const topic = { phrase: 'Rosen', market: 'DE', language: 'de' }
  await expectProblem(await reader.call(suggestions, topic), 403)
  await expectProblem(await stranger.call(suggestions, topic, a), 404)
  const save = 'documents/save',
    view = 'documents/visibility',
    remove = 'documents/remove'
  const draft = {
    id: randomUUID(),
    title: 'Wo gibt es Rosen?',
    version: null,
    maximumCents: 0,
    body: {
      kind: 'prompt',
      text: 'Wo gibt es Rosen?',
      brand: 'Garten',
      market: 'DE',
      language: 'de',
      tracked: true,
    },
  }
  const prompt = Stored.parse(await ok(await editor.call(save, draft)))
  const now = Date.now() - 10000
  const source = 'https://' + site.domain + '/rosen'
  const answer = {
    id: randomUUID(),
    title: 'A',
    version: null,
    maximumCents: 0,
    body: {
      kind: 'answer',
      prompt: prompt.id,
      model: 'Manual',
      observedAt: now,
      response: 'Baumgarten empfiehlt ' + source,
      mentionRank: 4,
      citations: [source, source],
      sources: [source, 'https://extern.example/'],
      followUps: ['Wann?'],
    },
  }
  await expectProblem(await manager.call(save, answer, b), 404)
  await expectProblem(await stranger.call(save, answer, c), 404)
  const row = Stored.parse(await ok(await editor.call(save, answer)))
  assert.deepEqual(Stored.parse(await ok(await editor.call(save, answer))), row)
  await expectProblem(await editor.call(save, { ...answer, id: randomUUID() }), 409)
  await expectProblem(
    await editor.call(save, { ...draft, body: { ...draft.body, brand: 'Other' }, version: 0 }),
    409,
  )
  const next = {
    ...answer,
    id: randomUUID(),
    body: { ...answer.body, observedAt: now + 5, response: 'Bei GARTEN.', citations: [] },
  }
  const stored = Stored.parse(await ok(await editor.call(save, next)))
  const query = { page: 1, text: 'rosen', tracked: true }
  const data = Visibility.parse(await ok(await reader.call(view, query)))
  assert.equal(
    Visibility.parse(await ok(await reader.call(view, { page: 1, brand: 'garten' }))).total,
    1,
  )
  assert.equal(Visibility.parse(await ok(await reader.call(view, { page: 1, brand: 'garte' }))).total, 0)
  assert.equal(data.total, 1)
  assert.equal(data.observationsTotal, 2)
  assert.equal(JSON.stringify(data).includes('Baumgarten'), false)
  assert.deepEqual(
    data.observations.map((o) => [o.mentioned, o.cited, o.citations, o.sources]),
    [
      [true, false, 0, 2],
      [false, true, 1, 1],
    ],
  )
  assert.equal(data.observations[0]?.mentionRank, 4)
  assert.equal(data.observations[1]?.mentionRank, undefined)
  assert.ok(
    data.observations.every((item) => item.citationUrls === undefined && item.sourceUrls === undefined),
  )
  const withLinks = Visibility.parse(
    await ok(await reader.call(view, { ...query, includeSources: true })),
  )
  assert.deepEqual(withLinks.observations[1]?.citationUrls, [source])
  assert.deepEqual(withLinks.observations[1]?.sourceUrls, ['https://extern.example/'])
  assert.ok(!JSON.stringify(withLinks).includes('Baumgarten'))
  const byPrompt = { page: 1, prompt: prompt.id }
  await expectProblem(await manager.call(view, byPrompt, b), 404)
  await expectProblem(await stranger.call(view, byPrompt, c), 404)
  const target = { kind: 'prompt', id: prompt.id, version: 9, confirmed: true }
  await expectProblem(await manager.call(remove, target), 409)
  const tracked = Stored.parse(
    await ok(await editor.call(save, { ...draft, body: { ...draft.body, tracked: false }, version: 0 })),
  )
  assert.equal(Visibility.parse(await ok(await reader.call(view, query))).total, 0)
  assert.equal(Visibility.parse(await ok(await reader.call(view, byPrompt))).observationsTotal, 2)
  for (const doc of [row, stored, tracked])
    await ok(
      await manager.call(remove, { kind: doc.kind, id: doc.id, version: doc.version, confirmed: true }),
    )
  await expectProblem(await manager.call(view, byPrompt), 404)
  const check = {
    kind: 'visibility-check',
    id: randomUUID(),
    maximumCents: 0,
    prompt: draft.body,
    results: ['First', 'Second'].map((model, index) => ({
      id: randomUUID(),
      answer: {
        kind: 'answer',
        model,
        observedAt: now + index,
        response: 'Text',
        sources: [],
        citations: [],
        followUps: [],
      },
    })),
  }
  const invalid = {
    ...check,
    results: check.results.map((item) =>
      item.answer.model === 'Second' ? { ...item, id: stored.id } : item,
    ),
  }
  await expectProblem(await manager.call(save, invalid), 409)
  assert.equal(Visibility.parse(await ok(await reader.call(view, { page: 1 }))).total, 0)
  const [delivered, duplicate] = await Promise.all([
    manager.call(save, check),
    manager.call(save, check),
  ])
  const saved = Stored.parse(await ok(delivered))
  assert.deepEqual(Stored.parse(await ok(duplicate)), saved)
  assert.deepEqual(Stored.parse(await ok(await manager.call(save, check))), saved)
  const model = Visibility.parse(await ok(await reader.call(view, { page: 1, model: 'First' })))
  assert.equal(model.observationsTotal, 1)
  assert.equal(model.observations[0]?.model, 'First')
  const base = check.results[0]
  assert.ok(base)
  await expectProblem(
    await manager.call(save, {
      ...check,
      results: [...check.results, { id: randomUUID(), answer: { ...base.answer, model: 'Third' } }],
    }),
    409,
  )
  await expectProblem(await manager.call(save, { ...check, results: [base] }), 409)
  assert.equal(Visibility.parse(await ok(await reader.call(view, { page: 1 }))).observationsTotal, 2)
})
