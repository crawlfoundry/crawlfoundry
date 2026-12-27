import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Created, ImpactAnswer } from '@crawlfoundry/contracts/agent/actions'
import { AiSummary, Changes } from '@crawlfoundry/contracts/agent/ai-visibility'
import { LocalPlaces } from '@crawlfoundry/contracts/agent/local'
import { DocumentId, type SaveDocument } from '@crawlfoundry/contracts/documents'
import { countAnswers, storeDocument } from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { areaFixture } from '../area-fixture.ts'
import { bought } from '../capabilities/ai-visibility.ts'
import { goLive } from '../live-changes.ts'
import { setup } from '../setup.ts'
import { searchSource } from './content-fixture.ts'
import { openActions } from './market-lists-fixture.ts'

await test('measured answers', async (suite) => {
  await using t = await setup()
  const { admin, app } = t
  const { a: site, owner } = t.fixture
  await admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [site, 'garten.example'])
  await openActions(t)
  await searchSource(t)
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const ask = async (name: string, args: object = {}) => {
    const { status, body } = await server.call(program, name, { site, ...args })
    assert.equal(status, 200)
    return body.data
  }
  const store = async (title: string, body: SaveDocument['body']) => {
    const id = DocumentId.parse(randomUUID())
    await storeDocument(app, owner, site, { id, title, version: null, maximumCents: 0, body })
    return id
  }
  const now = Date.now()
  const ago = (days: number) => now - days * 86_400_000
  const text = 'Wo kaufe ich Rosen?'
  const brand = 'Gärtnerei Beispiel'
  const prompt = await store(text, {
    ...{ kind: 'prompt', text, brand, market: 'DE', language: 'de', tracked: true },
  })
  await admin.query('UPDATE data.document SET created_at=1,updated_at=1 WHERE id=$1', [prompt])
  const answer = (days: number, provider: string, model: string, response: string) =>
    bought(
      { admin, owner, site },
      { id: randomUUID(), prompt, provider, model, at: ago(days) },
      { response },
    )
  await answer(45, 'openai', 'gpt-5', 'Keine Ahnung.')
  await answer(10, 'openai', 'gpt-5', brand)
  await answer(2, 'openai', 'gpt-5', brand)
  await answer(2, 'perplexity', 'sonar', brand)
  await countAnswers(app, new AbortController().signal)
  const { verdict } = AiSummary.parse(await ask('ai_visibility_get'))

  await suite.test(
    'the suggested comparison uses the first day and reports unmatched answers',
    async () => {
      const base = new Date(ago(45)).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
      const call = /ai_visibility_get (\{[^}]+\})/.exec(verdict)
      assert.ok(call?.[1])
      const args = JSON.parse(call[1]) as { view: string; base: string }
      assert.equal(args.view, 'changes')
      assert.equal(args.base, base)
      const changes = Changes.parse(await ask('ai_visibility_get', args))
      assert.equal(changes.compared, 1)
      assert.equal(changes.unpaired, 1)
      assert.equal(changes.mentioned.won, 1)
    },
  )

  await suite.test('most often counts mentions across answers', () => {
    assert.match(verdict, /gpt-5 names it most often, in 2 of 3/)
  })

  await suite.test('a previous depth contributes no current points or comparison', async () => {
    const old = areaFixture(ago(20))
    await store('Mitte', {
      ...old,
      depth: 20,
      points: old.points.map((point) => ({
        ...point,
        urls: Array.from({ length: 20 }, (_, i) =>
          i === 14 ? 'https://garten.example/' : `https://beet${i}.example/`,
        ),
      })),
    })
    await store('Mitte', areaFixture(ago(4)))
    const { items } = LocalPlaces.parse(await ask('local_get'))
    assert.equal(items.length, 1)
    const [place] = items
    assert.ok(place)
    assert.equal(place.figures.planned, 10)
    assert.equal(place.figures.measured, 8)
    assert.equal(place.figures.found, 6)
    assert.equal(place.change, null)
  })

  const live = (goal: string, path: string, daysAgo: number, before: number, after: number, days = 28) =>
    goLive({ admin, db: app }, owner, site, {
      ...{ goal, pages: [path], ago: daysAgo, clicks: { before, after, days } },
    })
  await live('First change', '/a', 60, 100, 150)
  await live('Same page', '/a', 55, 100, 90)
  await live('Another page', '/c', 70, 0, 20)
  const ongoing = await live('Still measuring', '/d', 10, 40, 5, 7)
  const impact = ImpactAnswer.parse(
    await ask('actions_get', { view: 'impact_website', compare: 'previous', interval: 'month' }),
  )

  await suite.test('each change shows how many days its clicks cover', () => {
    const row = impact.items.find(({ id }) => id === ongoing.packageId)
    assert.ok(row)
    assert.equal(row.state, 'measuring')
    assert.deepEqual(row.days, { before: 28, after: 7 })
  })

  await suite.test('the totals count overlapping changes only once', () => {
    assert.equal(impact.current.measured, 3)
    assert.equal(impact.current.counted, 2)
    assert.equal(impact.current.clicksBefore, 100)
    assert.equal(impact.current.clicksAfter, 110)
    assert.equal(
      impact.series.reduce((sum, part) => sum + part.counted, 0),
      2,
    )
  })

  await suite.test('a missing repository points to website settings', async () => {
    const { task } = Created.parse(
      await ask('actions_save', { action: 'create', goal: 'Edit files', rationale: 'Update titles' }),
    )
    const reply = await server.call(program, 'actions_get', { site, view: 'files', taskId: task })
    assert.equal(reply.body.error, 'not_configured')
    assert.deepEqual(reply.body.fields, [{ path: 'repository', issue: 'not_connected' }])
    assert.match(reply.text, /settings of the website/)
  })
})
