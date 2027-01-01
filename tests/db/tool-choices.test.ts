import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CreateInput } from '@crawlfoundry/contracts/agent/actions'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { buying, sampled } from '../purchases.ts'

await test('choosing a tool and its inputs', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await sampled(resources))
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const call = (name: string, input: object) =>
    t.server.call(program, name, { site: t.fixture.a, ...input })
  async function data(name: string, input: object) {
    const reply = await call(name, input)
    assert.equal(reply.status, 200, reply.text)
    return reply.body.data as Record<string, unknown>
  }
  const tool = (name: string) =>
    capabilities.tools.find((entry) => entry.name === name) ?? assert.fail(name)
  const { body } = await t.server.rpc(program, 'tools/list')
  type Field = { description: string }
  type Offer = { name: string; inputSchema: { properties: Record<string, Field> } }
  const { tools } = body.result as { tools: Offer[] }
  const field = (name: string, key: string) =>
    tools.find((entry) => entry.name === name)?.inputSchema.properties[key]?.description ??
    assert.fail(key)

  await suite.test('comparison tools keep separate rights and retire the lab', () => {
    for (const [name, right] of [
      ['content_comparisons', 'read'],
      ['content_comparison', 'read'],
      ['content_comparison_preview', 'buy'],
      ['content_comparison_start', 'buy'],
      ['content_comparison_retry', 'buy'],
      ['content_comparison_page', 'buy'],
      ['content_comparison_stop', 'write'],
      ['content_comparison_draft', 'write'],
      ['content_comparison_task', 'write'],
      ['content_comparison_remove', 'delete'],
    ] as const) {
      const use = tool(name)
      assert.equal(use.right, right)
      assert.equal(use.uses.get('')?.id, name.replace('_', '.'))
    }
    assert.ok(!capabilities.capabilities.some(({ id }) => id.startsWith('ai_visibility.lab_')))
    assert.ok(!tools.some(({ name }) => name.startsWith('ai_lab_')))
    assert.ok(!tool('ai_preview').uses.has('lab'))
  })

  await suite.test('A. managing recipients is separate from sending', () => {
    for (const action of ['propose_recipients', 'remove_recipient'])
      assert.equal(tool('reports_save').uses.get(action)?.id, 'reports.' + action)
    assert.deepEqual([...tool('reports_send').uses.keys()], ['send', 'editions', 'cancel'])
    for (const text of Object.values(tool('reports_send').text)) assert.match(text, /confirm/)
  })

  await suite.test('B. only alerts have a dedicated delete tool', async () => {
    assert.ok(!tools.some(({ name }) => name === 'schedules_delete'))
    assert.equal(tool('alerts_delete').uses.get('')?.id, 'automation.alerts.delete')
    assert.ok(capabilities.capabilities.some(({ id }) => id === 'automation.schedules.delete'))
    const { id } = await data('schedules_save', {
      action: 'create',
      kind: 'audit',
      name: 'Technik',
      rhythm: { frequency: 'monthly' },
    })
    const result = await data('items_delete', { kind: 'automation.schedule', ids: [id] })
    assert.partialDeepStrictEqual(result.items, [{ id, result: 'deleted', label: 'Technik' }])
  })

  await suite.test('C. a deferred task has no trash entry', async () => {
    const { task } = await data('actions_save', {
      action: 'create',
      goal: 'Repair the link to the grill page',
      rationale: 'The current link leads to a missing page.',
      subject: 'astra:grills-404',
    })
    await data('actions_save', { action: 'update', taskId: task, deferred: true })
    const back = await data('items_restore', { action: 'restore', kind: 'actions.task', ids: [task] })
    assert.partialDeepStrictEqual(back.items, [{ result: 'failed', error: 'not_in_trash' }])
    assert.equal((await data('actions_save', { action: 'restore', taskId: task })).task, task)
  })

  await suite.test('D. both languages point to the other choice', () => {
    for (const [left, right] of [
      ['rankings_preview', 'keyword_data_preview'],
      ['search_performance', 'search_opportunities'],
      ['domains_get', 'domains_history'],
      ['research_ideas', 'local_businesses'],
    ] as const)
      for (const lang of ['de', 'en'] as const) {
        assert.ok(tool(left).text[lang].includes(right))
        assert.ok(tool(right).text[lang].includes(left))
      }
  })

  await suite.test('E. a new list selects the same five keywords by ID and by name', async () => {
    const name = 'Hochbeete'
    const { list } = await data('keyword_groups_save', { action: 'list_add', name })
    const listId = (list as { id: string }).id
    assert.equal(typeof listId, 'string')
    const keywords = ['Holz', 'Metall', 'Balkon', 'Garten', 'Stein'].map((material) => ({
      phrase: 'Hochbeet ' + material,
    }))
    await data('keywords_save', { action: 'add', list: name, market: 'DE', language: 'de', keywords })
    const rows = async (filter: object) =>
      (await data('keywords_list', { filter, fields: ['id', 'phrase', 'topic', 'volume', 'tracked'] }))
        .items as object[]
    const found = await rows({ listId })
    assert.equal(found.length, 5)
    assert.deepEqual(found, await rows({ list: name }))
  })

  await t.add(['Rosen'])
  await suite.test('F. two weekly runs straddling a month count once per month', async () => {
    const now = new Date()
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 0))
    const rhythm = {
      frequency: 'weekly',
      weekdays: [first.getUTCDay() || 7],
      startDate: first.toISOString().slice(0, 10),
      endDate: new Date(first.getTime() + 7 * 86_400_000).toISOString().slice(0, 10),
      timezone: 'Europe/Berlin',
      timeOfDay: '09:00',
    }
    const { plan } = await data('schedules_preview', { kind: 'rankings', rhythm })
    assert.partialDeepStrictEqual(plan, { runs: 2, runsPerMonth: { planned: 1, covered: 1 } })
  })

  await suite.test('G. the subject example meets the advertised format', () => {
    assert.match(field('actions_save', 'subject'), /2–20.*1–200.*astra:grills-404/)
    assert.ok(CreateInput.shape.subject.safeParse('astra:grills-404').success)
    assert.ok(!CreateInput.shape.subject.safeParse('Repair the link').success)
  })

  await suite.test('H. fields name the columns of each ranking view', () => {
    const text = field('rankings_keywords', 'fields')
    assert.match(text, /suggestions:[^.]*\. One of [^.]*tracked/)
    assert.match(text, /table:/)
    assert.equal(tool('rankings_keywords').uses.get('table')?.columns.includes('tracked'), false)
  })

  await suite.test('I. ranking exports accept either spelling and reject duplicates', async () => {
    const kind = 'rankings.keywords'
    const rows = async (filter: object) => (await data('exports_create', { kind, filter })).rows
    assert.equal(await rows({ tracked: true }), 1)
    assert.equal(await rows({ filter: { tracked: true } }), 1)
    assert.equal(await rows({ tracked: false, search: 'Rosen' }), 0)
    const filter = { tracked: true, filter: { tracked: false } }
    const reply = await call('exports_create', { kind, filter })
    assert.equal(reply.status, 400)
    assert.partialDeepStrictEqual(reply.body.fields, [
      { path: 'filter.tracked', allowed: ['filter.filter.tracked'] },
    ])
  })
})
