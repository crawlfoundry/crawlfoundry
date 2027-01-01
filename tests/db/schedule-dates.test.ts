// A day no calendar has, such as 31 February, is a wrong entry and named as such. It never fails
// in the database and never moves quietly to another day.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { local } from '../../tools/local.ts'
import { agentServer } from '../agent.ts'
import { featureClient, ok } from '../features.ts'
import { setup } from '../setup.ts'

const wrong = [
  { endDate: '2027-02-31' },
  { endDate: '2027-13-01' },
  { startDate: '2027-02-30' },
  { frequency: 'monthly', monthDay: 31, startDate: '2027-04-31' },
  { frequency: 'once', startDate: '2027-02-30' },
]

await test('the pages save and plan schedules only for days that exist', async () => {
  await using t = await local({ worker: false })
  const owner = await featureClient(t, 'owner')
  const usual = { frequency: 'weekly', timeOfDay: '06:00', timezone: 'Europe/Berlin' }
  const draft = (rhythm: object) => ({
    toolKind: 'audit',
    name: 'Crawl',
    scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
    rhythm: { ...usual, startDate: '2027-01-04', ...rhythm },
  })
  for (const rhythm of wrong) {
    const reply = await owner.call('automation/schedules', draft(rhythm))
    assert.equal(reply.status, 400, JSON.stringify(rhythm))
  }
  const calendar = (day: string) => owner.call('automation/calendar?startDate=' + day)
  assert.equal((await calendar('2027-99-99')).status, 400)
  await ok(await calendar('2028-02-29'))
  // A leap day and a far end are fine.
  for (const endDate of ['2028-02-29', '9999-12-31']) {
    const reply = await owner.call('automation/schedules', draft({ endDate }))
    assert.ok(reply.ok, endDate + ': ' + (await reply.text()).slice(0, 300))
  }
})

await test('a program learns which day is wrong', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  for (const rhythm of wrong) {
    const reply = await server.call(program, 'schedules_save', {
      ...{ action: 'create', kind: 'audit', name: 'Crawl', rhythm },
    })
    assert.equal(reply.status, 400, JSON.stringify(rhythm))
    const field = 'endDate' in rhythm ? 'rhythm.endDate' : 'rhythm.startDate'
    assert.ok(JSON.stringify(reply.body.fields).includes(field), JSON.stringify(reply.body))
  }
})
