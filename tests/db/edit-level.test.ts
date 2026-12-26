// What the edit level may do with money and stored research: buy single data
// requests, but neither plan repeated purchases nor delete a run.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import { getSettings, storeDocument } from '@crawlfoundry/core'
import { visibilityRuns, type Principal } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { code, world } from './keyword-discovery-fixture.ts'

const offer = VisibilityOffer.parse({
  provider: 'openai',
  label: 'OpenAI',
  model: 'test-model',
  profile: 'a'.repeat(64),
  maximumCents: 0,
  payer: 'operator',
  externalMaximumCents: 5,
  paid: true,
  webSearch: false,
  estimatedUsd: '0.01',
  maximumUsd: '0.05',
  eurPerUsd: '1',
  unitFeeUsd: null,
  priceVersion: 1,
  outputTokens: 100,
})

await test('the edit level buys one AI answer, repeated ones need the manage level', async () => {
  await using t = await setup()
  const { owner, editor, reader, a } = t.fixture
  const rights = async (who: Principal) => {
    const { canBuy, canManage } = await getSettings(t.app, who, a)
    return { canBuy, canManage }
  }
  assert.deepEqual(await rights(owner), { canBuy: true, canManage: true })
  assert.deepEqual(await rights(editor), { canBuy: true, canManage: false })
  assert.deepEqual(await rights(reader), { canBuy: false, canManage: false })

  const question = async (text: string) => {
    const doc = await storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: 'Räder',
      body: {
        kind: 'prompt',
        tracked: true,
        text,
        brand: 'RadHaus',
        market: 'DE',
        language: 'de',
      },
    })
    return {
      prompt: doc.id,
      version: doc.version,
      profile: offer.profile,
      maximumCents: 0,
      priceVersion: 1,
      confirmed: true,
    } as const
  }
  const once = await question('Welche Fahrräder bietet RadHaus an?')
  const weekly = await question('Wo kaufe ich ein Lastenrad?')
  const plan = (who: Principal, previous: DocumentId | null = null) =>
    moduleCommand('visibility', t.app, who, a, (tx, s) =>
      visibilityRuns.schedule(
        tx,
        s,
        { ...weekly, action: 'schedule', days: 7, runs: 4, previous },
        'openai',
        offer,
      ),
    )
  const run = (who: Principal) =>
    moduleCommand('visibility', t.app, who, a, (tx, scope) =>
      visibilityRuns.claim(tx, [], {
        scope,
        offer,
        input: { ...once, action: 'run', request: randomUUID() },
      }),
    )
  assert.equal(await code(() => plan(editor)), 'forbidden')
  assert.equal(await code(() => run(reader)), 'forbidden')
  const ticket = await run(editor)
  assert.ok(ticket && typeof ticket !== 'string')
  assert.equal(
    await moduleCommand('visibility', t.app, editor, a, (tx) =>
      visibilityRuns.markSent(tx, ticket.id, offer.profile),
    ),
    true,
  )

  // A plan ends with the manage level of the person who approved it.
  const level = (name: 'edit' | 'manage') =>
    t.admin.query('UPDATE app.membership SET level=$2 WHERE user_id=$1', [editor.subject, name])
  const due = async () => {
    await t.admin.query('UPDATE data.visibility_plan SET next_at=1 WHERE prompt=$1', [weekly.prompt])
    return t.app.entry((tx) => visibilityRuns.claim(tx, [offer]))
  }
  await level('manage')
  assert.equal(await plan(editor), 'ok')
  await level('edit')
  assert.equal(await due(), null)
  await level('manage')
  const stored = await t.admin.query<{ version: DocumentId }>(
    'SELECT version FROM data.visibility_plan WHERE prompt=$1',
    [weekly.prompt],
  )
  assert.equal(await plan(editor, stored.rows[0]!.version), 'ok')
  const planned = await due()
  assert.ok(planned && typeof planned !== 'string')
})

await test('the edit level buys in a research run, deleting the run needs the manage level', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, editor, reader, a } = t.fixture
  const { number } = await w.start(a, editor)
  const quote = await w.discovery.quote(editor, a, number, { kind: 'metrics' })
  assert.equal((await w.confirm(editor, a, number, quote)).state, 'queued')
  await w.drain()
  assert.ok(w.posts() > 0)
  for (const who of [editor, reader])
    assert.equal(await code(() => w.discovery.remove(who, a, number)), 'forbidden')
  const removed = await w.discovery.remove(owner, a, number)
  assert.equal(removed.deleted, true)
  assert.match(String(removed.trash), /^[0-9a-f-]{36}$/)
})
