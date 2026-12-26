// Ways around a budget: two websites at once, rights that end between preview and purchase, and the
// pages on which people decide.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { agentConnections } from '@crawlfoundry/core'
import { without, type Program } from '../agent.ts'
import { buying, hosted } from '../purchases.ts'

type World = Awaited<ReturnType<typeof world>>
async function world(resources: AsyncDisposableStack) {
  const t = await buying(resources, (await hosted(resources)).installation)
  const { org, customerA } = t.fixture
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
    [sibling, org, customerA],
  )
  return { ...t, sibling, sites: [t.fixture.a, sibling] }
}
let word = 0
async function offer(t: World, program: Program, site: WorkspaceId = t.fixture.a) {
  const keywordIds = await t.add(['wort ' + String(++word), 'wort ' + String(++word)], site)
  const { status, body, text } = await t.send(program, '/keywords/data/preview', { keywordIds }, site)
  assert.equal(status, 200, text)
  return body.data as { previewId: string; state: string; maximumCents: number }
}
const reserved = async (t: World) => (await t.wallet())?.reserved ?? assert.fail()

await test('one budget for all websites of a connection, also at the same moment', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await world(resources)
  const program = await t.server.connect('api', { sites: t.sites })
  const price = (await offer(t, program)).maximumCents
  const limit = 2 * price + 1
  await t.agree(program, { perPurchaseCents: limit, perPeriodCents: limit, totalCents: limit })
  const offers = []
  for (const site of [...t.sites, ...t.sites, ...t.sites])
    offers.push({ site, ...(await offer(t, program, site)) })
  assert.ok(offers.every(({ state }) => state === 'ready'))
  const before = await reserved(t)
  const answers = await Promise.all(
    offers.map(({ previewId, site }) => t.send(program, '/purchases', { previewId }, site)),
  )
  const states = answers.map(({ body }) => (body.data as { state?: string } | undefined)?.state)
  assert.equal(states.filter((state) => state === 'accepted').length, 2, states.join())
  assert.equal(await reserved(t), before + 2 * price)
})

await test('whatever ends between preview and purchase counts', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await world(resources)
  const { owner, org } = t.fixture
  const change = (program: Program, input: Parameters<typeof agentConnections.changeConnection>[4]) =>
    agentConnections.changeConnection(t.app, owner, org, program.connection.id, input)
  const cases: Record<string, (program: Program) => Promise<unknown>> = {
    'the right to buy': (program) => change(program, { rights: without('purchases', 'buy') }),
    'the right in this area': (program) => change(program, { rights: without('keywords', 'buy') }),
    'the website': (program) => change(program, { sites: [t.sibling] }),
    'the connection': (program) => t.server.end(program),
    'the budget': (program) => t.setBudget(program, 'end'),
    'a paused budget': (program) => t.setBudget(program, 'pause'),
    // Last, because the owner agrees to every budget above.
    'the role of the person': () =>
      t.admin.query("UPDATE app.membership SET role='member',level='read' WHERE user_id=$1", [
        owner.subject,
      ]),
  }
  for (const [name, happens] of Object.entries(cases))
    await suite.test(name, async () => {
      const program = await t.server.connect('api', { sites: t.sites })
      await t.agree(program)
      const { previewId, state } = await offer(t, program)
      assert.equal(state, 'ready')
      const before = await reserved(t)
      await happens(program)
      const { status, body } = await t.send(program, '/purchases', { previewId })
      const answer = body.data as { state?: string } | undefined
      assert.notEqual(answer?.state, 'accepted', name)
      assert.ok(status >= 400 || answer?.state === 'waiting_approval', `${name}: ${status}`)
      assert.equal(await reserved(t), before, name)
    })
})
