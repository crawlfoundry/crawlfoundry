// New questions are stored by the purchase of the run that asks them, or not at all.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { VisibilityAction } from '@crawlfoundry/contracts/visibility'
import { setup } from '../setup.ts'
import { appRuns, consent } from './visibility-app-runs.ts'

const draft = (text: string) => ({
  prompt: randomUUID(),
  draft: { text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
})
type Entry = { prompt: string; version?: number; draft?: object }
const order = (...prompts: Entry[]) => ({
  ...{ action: 'run-batch', prompts, providers: ['chatgpt_app'] },
})

await test('new questions and their first run are one purchase', async (suite) => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const { ai, a, owner, signal, rows, settle, pass, later, question } = await appRuns(t, cleanup)
  const { b } = t.fixture
  const call = (raw: unknown, site = a) => ai.change(owner, site, VisibilityAction.parse(raw), signal)
  const priced = async (target: object) => {
    const quote = (await call({ action: 'quote', target }))?.quote
    assert.ok(quote && quote.approval.externalMaximumCents > 0)
    return { quote, agreed: consent(target, quote) }
  }
  const saved = async () =>
    (
      await rows<{ id: string }>(
        "SELECT id FROM data.document WHERE workspace_id=$1 AND kind='prompt' ORDER BY id",
        [a],
      )
    ).map(({ id }) => id)
  const runs = async () =>
    (await rows('SELECT id FROM jobs.visibility_batch WHERE workspace_id=$1', [a])).length
  const target = order(draft('Wer liefert Hochbeete?'), draft('Wer baut Hochbeete?'))
  const { quote, agreed } = await priced(target)
  const cheaper = {
    ...agreed,
    approval: { ...quote.approval, externalMaximumCents: 0 },
  }

  await suite.test('a price above the consent stores nothing and shows the new price', async () => {
    const changed = await call(cheaper)
    assert.equal(changed?.priceChanged, true)
    assert.equal(changed?.quote?.approval.externalMaximumCents, quote.approval.externalMaximumCents)
    assert.deepEqual([await saved(), await runs()], [[], 0])
  })
  await suite.test('a reached limit stores nothing either, and the consent stays usable', async () => {
    const budget = randomUUID()
    await t.admin.query("INSERT INTO billing.budget VALUES($1,'workspace',$2,'cents','lifetime',0)", [
      budget,
      a,
    ])
    const refused = await call(agreed)
    assert.equal(refused?.issue, 'limit')
    assert.deepEqual([await saved(), await runs()], [[], 0])
    await t.admin.query('DELETE FROM billing.budget WHERE id=$1', [budget])
  })
  await suite.test('confirmed twice at the same time it starts once', async () => {
    const states = await Promise.all([call(agreed), call(agreed)])
    for (const state of states) assert.equal(state?.issue, undefined)
    assert.deepEqual(await saved(), target.prompts.map((entry) => entry.prompt).sort())
    assert.equal(await runs(), 1)
  })
  await suite.test('a repeated consent finds its run whatever changed since', async () => {
    // It must never read that nothing started because the price rose or the consent ran out.
    const again = await call(cheaper)
    assert.deepEqual(
      [again?.priceChanged, again?.quote, again?.issue],
      [undefined, undefined, undefined],
    )
    const expired = { ...agreed, approval: { ...quote.approval, expiresAt: 1 } }
    assert.equal((await call(expired))?.issue, undefined)
    await settle()
    for (let i = 0; i < 3; i++) {
      await pass()
      await later()
    }
    await settle()
    await t.admin.query('DELETE FROM data.document WHERE workspace_id=$1', [a])
    assert.ok(await call(agreed))
    assert.deepEqual([await saved(), await runs()], [[], 1])
  })
  await suite.test('the same request for another website or from somebody else is refused', async () => {
    await assert.rejects(call(agreed, b), { code: 'conflict' })
    await t.admin.query("UPDATE jobs.visibility_batch SET actor='somebody' WHERE workspace_id=$1", [a])
    await assert.rejects(call(agreed), { code: 'conflict' })
    assert.equal(await runs(), 1)
  })
  await suite.test('a question that exists already is named before anything is agreed', async () => {
    const known = await question('Wer liefert Erde?')
    const twin = draft('  wer liefert erde? ')
    const quoted = (...prompts: Entry[]) => call({ action: 'quote', target: order(...prompts) })
    const named = (id: string) => ({
      ...{ code: 'duplicate', details: { fields: [{ path: id, issue: 'duplicate' }] } },
    })
    await assert.rejects(quoted(twin), named(twin.prompt))
    const [one, two] = [draft('Wer liefert Kies?'), draft('Wer liefert Kies?')]
    await assert.rejects(quoted(one, two), named(two.prompt))
    // Saved and new ones go together.
    const mixed = await priced(order(known, one))
    assert.equal(mixed.quote.quantity, 2)
    // Somebody adds the same question after the preview.
    await question('Wer liefert Kies?')
    await assert.rejects(call(mixed.agreed), named(one.prompt))
    assert.deepEqual([(await saved()).length, await runs()], [2, 1])
    const last = await priced(order(known, draft('Wer liefert Sand?')))
    assert.equal((await call(last.agreed))?.issue, undefined)
    assert.deepEqual([(await saved()).length, await runs()], [3, 2])
  })
})
