import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RankingSummary } from '@crawlfoundry/contracts/rankings'
import { addReading } from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { ok } from '../features.ts'
import { doubtSuite } from '../rank-doubt.ts'
import { setup } from '../setup.ts'
import { at, iso, keywords, page, today } from './rankings-fixture.ts'

for (const control of [true, false]) {
  await test(
    control ? 'Bestätigte Gewinne zählen' : 'Offene Verluste zählen nicht als Gewinne',
    async () => {
      await using t = await doubtSuite()
      const { db, fixture } = t.site
      const [rise, fresh, other] = (await t.add(['Aster', 'Dahlie', 'Nelke'], 'desktop')).map(
        (k) => k.id,
      )
      assert.ok(rise && fresh && other)
      for (const id of [rise, fresh, other]) {
        const results = Array.from({ length: 20 }, (_, i) => ({
          absolute: i + 1,
          organic: i + 1,
          title: null,
          url: id !== fresh && i === 13 ? page('beet') : `https://rival${i}.example/`,
        }))
        await addReading(db, fixture.owner, fixture.a, {
          id,
          reading: {
            kind: 'serp',
            source: 'manual',
            costCents: 0,
            observedAt: at(today - 8),
            value: { depth: 20, results },
          },
        })
      }
      await t.measure([rise, fresh, other], { position: 9 })
      if (!control) {
        await t.measure([rise, fresh], { position: null, hits: 8 })
        for (const id of [rise, fresh]) assert.deepEqual(await t.doubts(id), [['open', 9]])
      }
      const query = { period: { from: iso(today - 6), to: iso(today) }, filter: { tracked: true } }
      const summary = RankingSummary.parse(await ok(await t.user.call('rankings/summary', query)))
      assert.equal(summary.current.ranked, 3, 'Alle drei bisherigen Plätze bleiben sichtbar')
      const expected = control ? { up: 2, new: 1 } : { up: 1, new: 0 }
      assert.partialDeepStrictEqual(
        summary,
        { sinceLast: expected, sinceStart: expected },
        'Beide Vergleiche dürfen nur eindeutige Aufstiege und neue Treffer zählen',
      )
    },
  )

  await test(control ? 'Vortag im Januar 2000' : 'Der erste erlaubte Tag hat einen Vortag', async () => {
    await using t = await setup()
    await using server = await agentServer(t)
    const api = await server.connect('api')
    const day = control ? '2000-01-02' : '2000-01-01'
    const before = control ? '2000-01-01' : '1999-12-31'
    const path = `/api/v1/sites/${t.fixture.a}/rankings/summary?from=${day}&to=${day}`
    const reply = await server.rest(api, 'GET', path)
    assert.equal(reply.status, 200, `Die Zusammenfassung für ${day} muss mit Vortag ${before} gelingen`)
    assert.partialDeepStrictEqual(reply.body, {
      period: { from: day, to: day, compare: { from: before, to: before } },
      data: { current: { measured: 0 }, previous: { measured: 0 } },
    })
  })

  await test(
    control ? 'Sichtbares Keyword speichern' : 'Kein unsichtbares Keyword speichern',
    async () => {
      await using t = await doubtSuite()
      const phrase = control ? 'Nelke' : '\u200b'
      const response = await t.user.call('keywords/import', keywords([{ phrase, topic: null }], null))
      if (control) {
        assert.partialDeepStrictEqual(await ok(response), { changed: 1 })
        return
      }
      assert.equal(response.status, 400, 'Ein einzelnes unsichtbares Leerzeichen ist kein Keyword')
      assert.partialDeepStrictEqual(await response.json(), { error: 'invalid_request' })
    },
  )
}
