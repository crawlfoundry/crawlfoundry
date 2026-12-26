// AI answers count in the days of the organization. One of the two zones is always on another day
// than UTC, so this does not depend on the hour of the run.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automationSchedule, readVisibilitySummary } from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

type Read = { data: Record<string, unknown>; period: { from: string; to: string } | null }
await test('programs and the app end a period of AI answers on the same day', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, org, owner } = t.fixture
  const program = await server.connect('mcp')
  const read = async (tool: string, input: object) => {
    const { body, text } = await server.call(program, tool, { site: a, ...input })
    assert.ok(body.data, text)
    return body as Read
  }
  const rows = visibilityRows(t)
  const asked = await rows.question(a, 'Wer bietet Hochbeete an?')
  const move = (zone: string) =>
    t.admin.query('UPDATE app.organization SET time_zone=$2 WHERE id=$1', [org, zone])
  const shown = async () =>
    (await readVisibilitySummary(t.app, owner, a, { period: { days: 1 } })).period.to
  const utc = () => automationSchedule.dayIn('UTC', Date.now())
  const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago']

  for (const zone of zones)
    await suite.test(`without an answer a period ends today in ${zone}`, async () => {
      await move(zone)
      assert.equal((await read('ai_visibility_get', { period: '7d' })).period?.to, await shown())
    })

  const at = Date.now()
  await rows.answer(a, asked, 'openai', at, {
    response: 'GartenHaus.',
    citations: ['https://garten.example/a'],
  })
  await rows.count()
  for (const zone of zones)
    await suite.test(`a fresh answer counts in ${zone}`, async () => {
      await move(zone)
      const day = automationSchedule.dayIn(zone, at)
      for (const input of [{ period: '7d' }, { from: day, to: day }]) {
        const { data, period } = await read('ai_visibility_get', { view: 'results', ...input })
        assert.equal(period?.to, day)
        assert.equal((data.items as unknown[]).length, 1)
        const cited = await read('ai_answers', {
          view: 'cited_questions',
          ...input,
          item: 'garten.example',
        })
        assert.equal((cited.data.questions as unknown[]).length, 1)
      }
      const areas = ['ai_visibility', 'rankings']
      const { data } = await read('sites_overview', { areas })
      type Area = { period: { to: string }; figures: { name: string; value: number | null }[] }
      const [answers, rankings] = data.areas as Area[]
      assert.equal(answers?.period.to, day)
      assert.equal(answers.figures.find(({ name }) => name === 'answers_naming_brand')?.value, 100)
      // Rankings are stored by the day in UTC and stay there.
      assert.equal(rankings?.period.to, utc())
      const file = await read('exports_create', { kind: 'ai_visibility.results', format: 'json' })
      assert.equal(file.data.rows, 1)
    })
})
