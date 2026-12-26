import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Prompts } from '@crawlfoundry/contracts/agent/ai-visibility'
import { Compared, sample } from '@crawlfoundry/contracts/agent/keywords'
import { agentServer } from '../agent.ts'
import { prepare } from '../capabilities/keywords.ts'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

await test('prompt search folds uppercase umlauts in the database', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const id = await visibilityRows(t).question(t.fixture.a, 'Ärztin in Berlin für Kinder?')
  const program = await server.connect('mcp')
  const reply = await server.call(program, 'ai_prompts_list', { view: 'list', search: 'ärztin' })
  assert.equal(reply.status, 200, reply.text)
  assert.deepEqual(
    Prompts.parse(reply.body.data).items.map((item) => item.id),
    [id],
  )
})

await test('keyword comparisons and saved target pages', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner, org, customerA } = t.fixture
  await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  const program = await server.connect('mcp')

  await suite.test('comparison counts a rival once and identifies the own domain', async () => {
    const compare = (domains: string[]) =>
      server.call(program, 'keywords_list', { view: 'compare', market: 'DE', language: 'de', domains })
    const reply = await compare(['rival.example', 'RIVAL.example'])
    assert.equal(reply.status, 200, reply.text)
    const row = Compared.parse(reply.body.data).items.find((item) => item.id === sample.measured)
    assert.deepEqual(
      row?.ranks.map((rank) => rank.domain),
      ['garten.example', 'rival.example'],
    )
    const own = await compare(['garten.example'])
    assert.equal(own.status, 400)
    assert.deepEqual(own.body.fields, [{ path: 'domains', issue: 'own_domain' }])
  })

  await suite.test('target pages keep path case and compare equal after a reload', async () => {
    const save = (targetPage: string) =>
      server.call(program, 'keywords_save', {
        action: 'bulk',
        keywordIds: [sample.keyword],
        change: { type: 'targetPage', targetPage },
      })
    const first = await save('HTTPS://GARTEN.EXAMPLE/Schuhe')
    assert.equal(first.status, 200, first.text)
    const stored = await t.admin.query(
      'SELECT target_page FROM data.keyword WHERE workspace_id=$1 AND id=$2',
      [a, sample.keyword],
    )
    assert.deepEqual(stored.rows, [{ target_page: 'https://garten.example/Schuhe' }])
    const again = await save('https://garten.example/Schuhe')
    assert.equal(again.status, 200, again.text)
    assert.partialDeepStrictEqual(again.body.data, { changed: 0 })
  })
})
