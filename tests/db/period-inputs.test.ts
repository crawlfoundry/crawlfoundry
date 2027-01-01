// What a program may ask for: days, IDs, pages and lengths. A wrong value names its field, the
// reason and the bound, and never looks like an empty result.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sample as places } from '@crawlfoundry/contracts/agent/local'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { setup } from '../setup.ts'
import type { Reply } from '../agent.ts'
import { brake } from '../endless.ts'
import { filledProgram, uses } from './program-fixture.ts'

type Row = Record<string, unknown>
const today = new Date().toISOString().slice(0, 10)
const back = (days: number) => shiftDay(today, -days)
const fieldsOf = ({ body }: Reply) => (body.fields ?? []) as Row[]
const itemsOf = ({ body }: Reply) => (body.data as { items: Row[] }).items
const pageOf = ({ body }: Reply) =>
  body.page as { next: string | null; total: number | null; note?: string }
const said = ({ text }: Reply) =>
  (JSON.parse(text) as { content: { text: string }[] }).content[0]?.text ?? ''
function refused(reply: Reply, field: Row, about: string, error = 'invalid_request') {
  assert.equal(reply.body.error, error, `${about}: ${reply.text.slice(0, 300)}`)
  assert.partialDeepStrictEqual(fieldsOf(reply), [field], about)
}

// Two days of a comparison and a calendar of what is planned follow rules of their own.
const others = ['research.serp_changes', 'automation.schedules.calendar']
// Lists where either end may be left out.
const loose = [
  'local.reviews',
  'local.reviews.export',
  'reports.list',
  'reports.team_list',
  'actions.runs',
  'actions.team_runs',
]
const periodic = uses.filter(({ use }) => {
  const { from, to } = use.input.mcp.shape
  return use.right === 'read' && from && to && !others.includes(use.id)
})
// A file takes the filters of its list. The examples here export lists without dates.
const datedFiles: Record<string, string> = {
  'domains.export': 'history',
  'backlinks.export': 'changes',
  'competitors.export': 'market',
}

await test('inputs of programs', async (suite) => {
  await using t = await setup()
  await using lab = await filledProgram(t)
  const { a, b } = t.fixture
  const { call, ask } = lab
  const read = (name: string, args: object) => call(name, { site: a, ...args })
  // Without what the example says about the period.
  const dates = ['period', 'from', 'to', 'changeDate']
  const plain = (example: Row) =>
    Object.fromEntries(Object.entries(example).filter(([name]) => !dates.includes(name)))
  const every = async (check: (use: (typeof periodic)[number], base: Row) => Promise<void>) => {
    for (const entry of periodic) {
      const type = datedFiles[entry.use.id]
      await check(entry, type ? { type, format: 'csv' } : plain(entry.use.example))
    }
  }

  await suite.test(
    'files without dates reject both ends and suggest only their own filters',
    async () => {
      for (const id of Object.keys(datedFiles)) {
        const entry = periodic.find(({ use }) => use.id === id) ?? assert.fail(id)
        const reply = await ask(entry, { ...entry.use.example, from: back(5), to: back(20) })
        assert.equal(reply.body.error, 'invalid_request', id)
        const fields = fieldsOf(reply)
        assert.deepEqual(fields.map(({ path }) => path).sort(), ['from', 'to'], id)
        for (const { issue, allowed } of fields) {
          assert.equal(issue, 'unrecognized_keys', id)
          assert.ok(Array.isArray(allowed) && allowed.length > 0 && allowed.length <= 20, id)
          assert.ok(!allowed.some((name: unknown) => dates.some((date) => date === name)), id)
        }
      }
    },
  )

  await suite.test('no view counts days without an end', async (st) => {
    assert.ok(periodic.length > 40)
    const again = brake(st)
    await every(async (entry, base) => {
      again()
      const reply = await ask(entry, { ...base, from: '9999-12-01', to: '9999-12-31' })
      refused(reply, { path: 'from', issue: 'too_big', maximum: '2099-12-31' }, entry.use.id)
    })
  })

  await suite.test('a period that ends before it begins names from, also in a list', () =>
    every(async (entry, base) => {
      const reply = await ask(entry, { ...base, from: back(5), to: back(20) })
      refused(reply, { path: 'from', issue: 'after_to', maximum: back(20) }, entry.use.id)
    }),
  )

  await suite.test('one end alone asks for the other', () =>
    every(async (entry, base) => {
      if (loose.includes(entry.use.id)) return
      refused(
        await ask(entry, { ...base, from: back(5) }),
        { path: 'to', issue: 'required' },
        entry.use.id,
      )
      refused(
        await ask(entry, { ...base, to: back(5) }),
        { path: 'from', issue: 'required' },
        entry.use.id,
      )
    }),
  )

  await suite.test('nobody measured tomorrow', async () => {
    await every(async (entry, base) => {
      if (loose.includes(entry.use.id)) return
      // The organization may already live in the next day.
      const reply = await ask(entry, { ...base, from: back(-3), to: back(-30) })
      refused(reply, { path: 'from', issue: 'in_the_future' }, entry.use.id)
    })
    for (const [name, args] of [
      ['rankings_get', { view: 'summary' }],
      ['search_performance', {}],
      ['local_get', { view: 'summary' }],
      ['actions_get', { view: 'impact_website' }],
    ] as const) {
      const reply = await read(name, { ...args, from: back(9), to: back(-60) })
      assert.equal(reply.status, 200, reply.text)
      assert.partialDeepStrictEqual(reply.body.period, { from: back(9), to: today }, name)
    }
    const comparison = await read('rankings_get', {
      ...{ view: 'summary', from: back(9), to: back(-60) },
    })
    assert.partialDeepStrictEqual(comparison.body.period, {
      compare: { from: back(19), to: back(10) },
    })
  })

  await suite.test('AI answers end today where the organization lives', async () => {
    // One of the two always has another day than UTC.
    const zone = new Date().getUTCHours() < 11 ? 'Pacific/Pago_Pago' : 'Pacific/Kiritimati'
    const there = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format()
    assert.notEqual(there, today)
    const { rows } = await t.admin.query<{ time_zone: string }>(
      'SELECT time_zone FROM app.organization WHERE id=$1',
      [t.fixture.org],
    )
    const live = (value: string | undefined) =>
      t.admin.query('UPDATE app.organization SET time_zone=$2 WHERE id=$1', [t.fixture.org, value])
    await live(zone)
    const span = { from: back(9), to: back(-9) }
    const { body } = await read('ai_visibility_get', { view: 'summary', ...span })
    assert.partialDeepStrictEqual(body.period, { from: back(9), to: there })
    const parts = await read('sites_overview', { areas: ['ai_visibility', 'rankings'], ...span })
    assert.partialDeepStrictEqual(parts.body.data, {
      areas: [{ period: { to: there } }, { period: { to: today } }],
    })
    await live(rows[0]?.time_zone)
  })

  await suite.test('a period that is too long names the most days of its view', async () => {
    const long = { from: back(899), to: today }
    const most = async (name: string, args: object) => {
      const reply = await read(name, { ...args, ...long })
      refused(reply, { path: 'from', issue: 'too_long', unit: 'days' }, name)
      const days = Number(fieldsOf(reply)[0]?.maximum)
      assert.match(said(reply), new RegExp(`from \\(too_long, at most ${days} days\\)`))
      // Exactly that many are answered.
      const whole = await read(name, { ...args, from: back(days - 1), to: today })
      assert.equal(whole.status, 200, name + whole.text)
      return days
    }
    assert.equal(await most('rankings_get', { view: 'summary' }), 732)
    assert.equal(await most('rankings_get', { view: 'timeline', interval: 'month' }), 732)
    assert.equal(await most('search_performance', {}), 541)
    assert.equal(await most('ai_visibility_get', { view: 'summary' }), 541)
    assert.equal(await most('actions_get', { view: 'impact_website' }), 490)
    for (const [name, args] of [
      ['team_spending', { view: 'spending' }],
      ['team_activity', { view: 'timeline' }],
      ['team_activity', { view: 'days' }],
    ] as const) {
      const reply = await call(name, { ...args, ...long })
      refused(reply, { path: 'from', issue: 'too_long', maximum: 490, unit: 'days' }, name)
    }
    // Every other view either answers or names its bound.
    await every(async (entry, base) => {
      const reply = await ask(entry, { ...base, ...long })
      if (reply.status !== 200)
        refused(reply, { path: 'from', issue: 'too_long', unit: 'days' }, entry.use.id)
    })
    // These read any time.
    for (const id of [
      ...['keywords.get', 'keywords.history', 'research.serp_history', 'team.purchases'],
      ...['local.summary', 'local.timeline', 'domains.trends', 'domains.changes', 'backlinks.changes'],
    ]) {
      const entry = periodic.find(({ use }) => use.id === id) ?? assert.fail(id)
      const reply = await ask(entry, { ...plain(entry.use.example), ...long })
      assert.equal(reply.status, 200, `${id}: ${reply.text.slice(0, 300)}`)
    }
  })

  await suite.test('the period of a file follows the same rules', async () => {
    const file = (period: object) =>
      read('exports_create', { kind: 'rankings.keywords', format: 'csv', filter: { period } })
    refused(
      await file({ from: back(5), to: back(20) }),
      { path: 'filter.period.from', issue: 'after_to' },
      'file',
    )
    refused(
      await file({ from: back(-3), to: back(-9) }),
      { path: 'filter.period.from', issue: 'in_the_future' },
      'file',
    )
    assert.equal((await file({ from: back(9), to: back(-9) })).status, 200)
    const course = (days: number) =>
      read('exports_create', {
        kind: 'rankings.history',
        format: 'csv',
        filter: { period: { from: back(days - 1), to: today } },
      })
    assert.equal((await course(732)).status, 200)
    refused(await course(733), { path: 'filter.period.from', issue: 'too_long' }, 'course')
  })

  await suite.test('an ID that names nothing here is not an empty result', async () => {
    const add = async (name: string) => {
      const made = await read('keyword_groups_save', { action: 'list_add', name })
      return (made.body.data as { list: { id: string } }).list.id
    }
    const [empty, deleted, foreign] = [await add('Leer'), await add('Weg'), randomUUID()]
    await t.admin.query(
      `INSERT INTO data.keyword_list(workspace_id,id,name,created_at,updated_at) VALUES($1,$2,'Fremd',1,1)`,
      [b, foreign],
    )
    await read('items_delete', { kind: 'keywords.list', ids: [deleted] })
    // A list that exists has no keywords yet.
    assert.deepEqual(itemsOf(await read('keywords_list', { filter: { listId: empty } })), [])
    const answers = new Set<string>()
    for (const listId of [deleted, foreign, randomUUID()]) {
      const reply = await read('keywords_list', { filter: { listId } })
      refused(reply, { path: 'filter.listId', issue: 'unknown' }, 'list', 'not_found')
      answers.add(said(reply).replace(/Reference .*/, ''))
    }
    assert.equal(answers.size, 1)

    const id = randomUUID()
    const ways: [string, object, string][] = [
      ['keywords_list', { view: 'summary', filter: { listId: id } }, 'filter.listId'],
      ['rankings_get', { view: 'summary', filter: { keywordIds: [id] } }, 'filter.keywordIds'],
      ['rankings_keywords', { view: 'table', filter: { keywordIds: [id] } }, 'filter.keywordIds'],
      ['local_get', { view: 'summary', businessId: id }, 'businessId'],
      ['local_get', { view: 'timeline', measurementId: id }, 'measurementId'],
      ['ai_answers', { view: 'list', promptId: id }, 'promptId'],
      ['actions_list', { view: 'tasks', agent: id }, 'agent'],
      ['actions_list', { view: 'tasks', assignee: id }, 'assignee'],
      ['runs_get', { view: 'list', scheduleId: id }, 'scheduleId'],
      ['serp_get', { view: 'benchmarks', lookupId: id }, 'lookupId'],
    ]
    for (const [name, args, path] of ways) {
      const reply = await read(name, args)
      refused(reply, { path, issue: 'unknown' }, `${name} ${path}`, 'not_found')
    }
    const people = await call('team_activity', { view: 'members' })
    const member = itemsOf(people)[0]?.id
    for (const [name, args] of [
      ['local_get', { view: 'summary', businessId: places.business, from: back(1), to: today }],
      ['actions_list', { view: 'tasks', assignee: member, search: 'gibt es nicht' }],
      ['actions_list', { view: 'tasks', assignee: 'none', search: 'gibt es nicht' }],
    ] as const) {
      const reply = await read(name, args)
      assert.equal(reply.status, 200, reply.text)
    }
  })

  await suite.test('a list that changed between two pages says so', async () => {
    const phrases = Array.from({ length: 60 }, (_, i) => `teichfolie ${String(i).padStart(2, '0')}`)
    await read('keywords_save', {
      ...{ action: 'add', market: 'DE', language: 'de' },
      keywords: phrases.map((phrase) => ({ phrase })),
    })
    const page = (cursor?: string | null) =>
      read('keywords_list', { search: 'teichfolie', limit: 20, ...(cursor && { cursor }) })
    const first = await page()
    assert.equal(pageOf(first).total, 60)
    const second = await page(pageOf(first).next)
    assert.equal(pageOf(second).note, undefined)
    // A cursor from before the update still goes on, it only cannot tell.
    const [mark, after] = JSON.parse(
      Buffer.from(pageOf(first).next ?? '', 'base64url').toString(),
    ) as string[]
    const old = Buffer.from(JSON.stringify([mark, after])).toString('base64url')
    assert.deepEqual(itemsOf(await page(old)), itemsOf(second))

    const ids = itemsOf(first).map((row) => row.id)
    assert.equal((await read('items_delete', { kind: 'keywords.keyword', ids })).status, 200)
    const later = await page(pageOf(first).next)
    assert.match(pageOf(later).note ?? '', /had 60 rows .* now has 40\. .* without cursor/)
    assert.equal(pageOf(await page()).note, undefined)
  })

  await suite.test('a length that does not fit names the bound', async () => {
    const search = (length: number) => read('keywords_list', { search: 'a'.repeat(length) })
    const long = await search(1000)
    refused(long, { path: 'search', issue: 'too_big', unit: 'characters' }, 'search')
    const most = Number(fieldsOf(long)[0]?.maximum)
    assert.match(said(long), new RegExp(`search \\(too_big, at most ${most} characters\\)`))
    assert.equal((await search(most)).status, 200)
    const many = await read('keywords_list', { limit: 101 })
    refused(many, { path: 'limit', issue: 'too_big', maximum: 100 }, 'limit')
    assert.equal('unit' in (fieldsOf(many)[0] ?? {}), false)
    const none = await read('rankings_get', { view: 'summary', filter: { keywordIds: [] } })
    refused(none, { path: 'filter.keywordIds', issue: 'too_small', minimum: 1, unit: 'entries' }, 'ids')
    const early = await read('rankings_get', { view: 'summary', from: '1980-01-01', to: today })
    refused(early, { path: 'from', issue: 'too_small', minimum: '1990-01-01' }, 'from')
  })
})
