import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import { ScheduleList } from '@crawlfoundry/contracts/agent/automation'
import { thresholdMetrics } from '@crawlfoundry/contracts/automation'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import { automationService, scheduleService } from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'

await test('schedule fields', async (suite) => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  const program = await server.connect('mcp')
  const ask = (tool: string, args: object) => server.call(program, tool, args)

  await suite.test('schedules_save names the submitted date and alert', async () => {
    const once = await ask('schedules_save', {
      action: 'create',
      kind: 'audit',
      name: 'Once',
      rhythm: { frequency: 'once', timeOfDay: '06:00', startDate: '2020-01-01' },
    })
    assert.equal(once.status, 400)
    assert.deepEqual(once.body.fields, [{ path: 'rhythm.startDate', issue: 'too_small' }])
    const watch = await ask('schedules_save', {
      action: 'create',
      kind: 'watch',
      alerts: [{ on: 'rank_drop', value: 3 }],
    })
    assert.equal(watch.status, 400)
    assert.deepEqual(watch.body.fields, [
      { path: 'alerts.0.on', issue: 'invalid_value', allowed: thresholdMetrics.watch },
    ])
  })

  await suite.test('deleted keywords leave no current estimate with or without rates', async () => {
    const { owner, a } = t.fixture
    const added = await ask('rankings_track', {
      action: 'add',
      market: 'DE',
      language: 'de',
      devices: ['desktop'],
      phrases: ['hochbeet', 'rasen'],
    })
    const { ids } = added.body.data as { ids: KeywordId[] }
    assert.equal(ids.length, 2)
    const day = 86_400_000
    const rates = exampleRates({ validUntil: Date.now() + 30 * day })
    const automation = automationService(t.app, () => rates)
    const { id } = await automation.createSchedule(owner, a, {
      toolKind: 'tracking',
      name: 'Rankings',
      scope: {
        kind: 'tracking',
        depth: 10,
        filter: 'selected',
        keywordIds: ids,
        fresh: true,
        protect: true,
      },
      rhythm: {
        frequency: 'weekly',
        weekdays: [1],
        timeOfDay: '06:00',
        timezone: 'Europe/Berlin',
        startDate: new Date().toISOString().slice(0, 10),
        endDate: new Date(Date.now() + 200 * day).toISOString().slice(0, 10),
      },
      capPerRunCents: Cents.parse(100),
      capPerMonthCents: Cents.parse(500),
      rules: [],
    })
    const list = async () => ScheduleList.parse((await ask('schedules_list', {})).body.data)
    const before = (await list()).items.find((row) => row.id === id)
    assert.ok(before?.expectedRunCents && before.expectedRunCents > 0)
    assert.equal((await ask('items_delete', { kind: 'keywords.keyword', ids })).status, 200)
    const priced = scheduleService(t.app, { automation, getRates: () => rates })
    for (const page of [
      await list(),
      await priced.list(owner, a),
      await automation.listWorkspaceSchedules(owner, a),
    ]) {
      const row = page.items.find((item) => item.id === id)
      assert.equal(row?.expectedRunCents, null)
      assert.deepEqual(row?.missing, [
        {
          fields: ['expectedRunCents'],
          reason: 'not_found',
          next: 'All keywords of this schedule were deleted. Choose new ones with schedules_save or delete the schedule.',
        },
      ])
    }
  })
})
