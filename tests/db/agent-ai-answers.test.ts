// What a program reads about AI answers: who named the brand, whom else, where from, and that a list was cut.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automationSchedule } from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

type Row = Record<string, unknown>
type Read = {
  data: { items: Row[] } & Row
  page: { next: string | null; note?: string }
  missing: Row[]
}
await test('AI answers name origin, competitors and sources', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = t.fixture
  const rows = visibilityRows(t)
  await rows.competitor(a, 'beet.example', 'Beetwelt')
  const asked = await rows.question(a, 'Wer bietet Hochbeete an?')
  const other = await rows.question(a, 'Wo gibt es Pflanzkübel?')
  const now = Date.now() - 60_000
  await rows.answer(a, asked, 'openai', now, {
    response: 'GartenHaus und Beetwelt.',
    citations: ['https://garten.example/a', 'https://lexikon.example/b'],
  })
  await rows.answer(a, asked, 'gemini', now, {
    response: 'Beetwelt.',
    citations: ['https://lexikon.example/c', 'https://lexikon.example/d'],
  })
  await rows.answer(a, other, 'gemini', now, { response: 'Niemand.' })
  await rows.count()
  const program = await server.connect('mcp')
  const read = async (tool: string, input: object) => {
    const { body, text } = await server.call(program, tool, { site: a, ...input })
    assert.ok(body.data, text)
    return body as Read
  }

  await suite.test('results tell whom an answer names and what it links to', async () => {
    const { data } = await read('ai_visibility_get', { view: 'results' })
    const row = data.items.find(({ promptId }) => promptId === asked)
    assert.partialDeepStrictEqual(row, {
      assistants: [{ competitors: ['beet.example'] }, { competitors: ['beet.example'] }],
      sources: [
        { domain: 'lexikon.example', answers: 2 },
        { domain: 'garten.example', answers: 1 },
      ],
      sourceCount: 2,
    })
  })

  await suite.test('a state chooses questions and never hides who names the brand', async () => {
    const { data } = await read('ai_visibility_get', { view: 'results', state: 'not_mentioned' })
    assert.equal(data.items.length, 2)
    const row = data.items.find(({ promptId }) => promptId === asked)
    assert.partialDeepStrictEqual(row, {
      ...{ answers: 2, mentioned: 1 },
      assistants: [
        { provider: 'gemini', mentioned: false },
        { provider: 'openai', mentioned: true },
      ],
    })
    const { data: gap } = await read('ai_visibility_get', { view: 'results', gap: true })
    assert.deepEqual(
      gap.items.map(({ promptId }) => promptId),
      [other],
    )
  })

  await suite.test('the sentence names a fall within the period', async () => {
    const earlier = now - 5 * 86400000
    for (const response of ['GartenHaus.', 'GartenHaus und Beetwelt.'])
      await rows.answer(a, asked, 'openai', earlier, { response })
    await rows.count()
    const { data } = await read('ai_visibility_get', {})
    // In the time zone of the organization, not in UTC.
    const day = (at: number) => automationSchedule.dayIn('Europe/Berlin', at)
    assert.match(
      String((data as { verdict?: string }).verdict),
      /Nothing was measured in the period before\./,
    )
    assert.ok(
      String((data as { verdict?: string }).verdict).includes(
        `named in 2 of 2 answers on ${day(earlier)} and in 1 of 3 on ${day(now)}.`,
      ),
    )
  })

  await suite.test('without access to an assistant the empty list has a reason', async () => {
    const { data, missing } = await read('ai_visibility_get', { view: 'providers' })
    assert.deepEqual(data, { assistants: [], notInLanguage: [] })
    assert.partialDeepStrictEqual(missing, [{ fields: ['assistants'], reason: 'not_configured' }])
  })

  await suite.test('without a source every paid way gives the same answer', async () => {
    const weekly = { rhythm: { frequency: 'weekly' } }
    for (const kind of ['ai_visibility', 'backlinks']) {
      const input = { site: a, kind, ...weekly }
      const { body, text } = await server.call(program, 'schedules_preview', input)
      assert.deepEqual([body.error, body.retry], ['not_configured', 'no'], text)
      assert.match(text, /settings under Operator, Providers/)
    }
    const { missing } = await read('schedules_list', { view: 'recommendations' })
    assert.partialDeepStrictEqual(missing, [{ fields: ['items'], reason: 'not_configured' }])
    assert.match(String(missing[0]?.next), /ai_visibility.*settings under Operator, Providers/)
  })

  await suite.test('the list names the origin and says when it was cut', async () => {
    const short = await read('ai_answers', { view: 'list' })
    assert.ok(short.data.items.every(({ origin }) => origin === 'api'))
    assert.deepEqual([short.page.next, short.page.note], [null, undefined])
    for (let n = 0; n < 20; n++)
      await rows.answer(a, asked, 'openai', now - n * 1000, { response: 'Wort '.repeat(80) })
    await rows.count()
    const long = await read('ai_answers', { view: 'list' })
    const { length } = long.data.items
    assert.ok(length < 20 && long.page.next)
    assert.equal(long.page.note, `Cut after ${length} rows to stay readable. next goes on.`)
    const asIs = await read('ai_answers', { view: 'list', limit: 3 })
    assert.deepEqual([asIs.data.items.length, asIs.page.note], [3, undefined])
  })

  await suite.test('an answered question keeps its wording and versions its topic', async () => {
    const api = await server.connect('api')
    const rival = await server.rest(api, 'POST', '/api/v1/sites/' + a + '/ai/competitors', {
      domains: ['unconfirmed.example'],
    })
    assert.partialDeepStrictEqual(rival.body, {
      error: 'conflict',
      reason: 'confirm_competitor',
      retry: 'no',
    })
    const change = (body: object) =>
      server.rest(api, 'PATCH', `/api/v1/sites/${a}/ai/prompts/${asked}`, body)
    const refused = await change({ version: 0, text: 'Wer verkauft Hochbeete?' })
    assert.partialDeepStrictEqual(refused.body, {
      error: 'conflict',
      reason: 'prompt_answered',
      retry: 'no',
    })
    for (const version of [0, 1]) {
      const updated = await change({ version, topic: 'Beete' })
      assert.partialDeepStrictEqual(updated.body.data, { prompt: { version: 1, topic: 'Beete' } })
    }
    const stale = await server.call(program, 'ai_visibility_save', {
      site: a,
      action: 'prompt_change',
      promptId: asked,
      version: 0,
      topic: 'Garten',
    })
    assert.partialDeepStrictEqual(stale.body, { error: 'conflict', reason: 'changed_since' })
  })
})
