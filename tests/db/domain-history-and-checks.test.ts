import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import type { CheckedView } from '@crawlfoundry/contracts/agent/bulk-checks'
import type { History } from '@crawlfoundry/contracts/agent/domains'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { evaluationService } from '@crawlfoundry/core/evaluations'
import { agentServer } from '../agent.ts'
import { storeCheck } from '../check-rows.ts'
import { evaluationShop, place, read } from '../evaluations.ts'
import { setup } from '../setup.ts'
import { buy, date } from './market-lists-fixture.ts'

async function preview(targets: string[]) {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  return await t.ask(program, 'check', { ...place, figures: ['search'], targets })
}

await test('Zeilenumbruch im zweiten Ziel', async () => {
  const { body } = await preview(['alpha.auditfixture', 'shop.de\nother.de'])
  assert.deepEqual(
    body.fields,
    [{ path: 'targets.1', issue: 'public_address' }],
    'Die Vorschau muss das zweite Ziel beanstanden, statt shop.deother.de anzubieten',
  )
})

await test('Getrennte Domains bleiben drei Ziele', async () => {
  const reply = await preview(['alpha.auditfixture', 'shop.de', 'other.de'])
  const offer = PurchasePreview.parse(reply.body.data)
  assert.equal(offer.items[0]?.quantity, 3, 'Drei getrennte Domains zählen als drei Ziele')
})

async function lists(name: string) {
  await using t = await setup()
  await using server = await agentServer(t)
  const site = t.fixture.a
  await storeCheck(t.admin, site, 1, null, [{ target: 'alpha.auditfixture', traffic: 10 }])
  await storeCheck(t.admin, site, 2, name, [{ target: 'beta.auditfixture', traffic: 20 }])
  const program = await server.connect('mcp')
  const reply = await server.call(program, 'domains_compare', { site, view: 'checked' })
  const result = read<z.infer<typeof CheckedView>>(reply)
  assert.equal(result.items.length, 2)
  if (name === '#1') {
    for (const list of result.lists) {
      const filtered = await server.call(program, 'domains_compare', {
        site,
        view: 'checked',
        list: list.name,
      })
      const data = read<z.infer<typeof CheckedView>>(filtered)
      assert.equal(data.items.length, 1)
      assert.deepEqual(data.items[0]?.lists, [list.name])
    }
  }
  return result.lists.map((list) => list.targets)
}

await test('Gespeicherter Name gleicht der Nummer einer namenlosen Prüfung', async () => {
  assert.deepEqual(await lists('#1'), [1, 1], 'Der Name #1 und die namenlose Prüfung 1 bleiben getrennt')
})

await test('Ein eigener Name bleibt getrennt von einer Prüfnummer', async () => {
  assert.deepEqual(await lists('Partner'), [1, 1], 'Partner und Prüfung 1 bleiben getrennt')
})

await test('Nur die gewählte Liste wandert in den Papierkorb und kommt zurück', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { owner, a } = t.fixture
  const service = evaluationService(t.app, t.research)
  const page = { page: 1, pageSize: 50 } as const
  const targets = async (list: string) =>
    (await service.checks(owner, a, { ...page, list })).rows.map((row) => row.target)
  const remove = (list: string) => service.remove(owner, a, { kind: 'domains.check', list })
  await storeCheck(t.admin, a, 1, null, [{ target: 'alpha.auditfixture', traffic: 10 }])
  assert.deepEqual(await targets('#1'), ['alpha.auditfixture'])
  await storeCheck(t.admin, a, 2, '#1', [{ target: 'beta.auditfixture', traffic: 20 }])
  await assert.rejects(targets('#1'), { code: 'invalid_request' })
  await assert.rejects(remove('#1'), { code: 'invalid_request' })
  const { lists } = await service.checks(owner, a, page)
  const [named, unnamed] = lists
  assert.ok(named && unnamed)
  assert.notEqual(named.name, unnamed.name)
  assert.deepEqual(await targets(named.name), ['beta.auditfixture'])
  assert.deepEqual(await targets(unnamed.name), ['alpha.auditfixture'])
  const { ids } = await remove(unnamed.name)
  assert.equal(ids.length, 1)
  assert.deepEqual(await targets('#1'), ['beta.auditfixture'])
  assert.deepEqual(await targets(unnamed.name), [])
  assert.deepEqual(await service.restore(owner, a, ids), { restored: 1 })
  assert.deepEqual(await targets(unnamed.name), ['alpha.auditfixture'])
  assert.equal((await remove(named.name)).ids.length, 1)
  assert.deepEqual(await targets('#1'), ['alpha.auditfixture'])
})

const domain = 'garten.example'

async function history(period: 'firstMonth' | 'allMonths' | 'firstDay' | 'lastDay') {
  await using t = await setup()
  await using server = await agentServer(t)
  const site = t.fixture.a
  const program = await server.connect('mcp')
  const ask = async (interval: string, from: string, to: string) => {
    const reply = await server.call(program, 'domains_get', {
      ...place,
      site,
      domain,
      view: 'history',
      interval,
      from,
      to,
    })
    return read<z.infer<typeof History>>(reply)
  }
  if (period === 'firstMonth' || period === 'allMonths') {
    const now = new Date()
    const month = (back: number, day = 1) =>
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, day)).toISOString().slice(0, 10)
    const rows = [4, 3, 2].map((back) => ({ month: month(back), organic: { traffic: back } }))
    await buy(t, site, 'domainReport', 1, { delivery: 'purchase', report: { type: 'history', rows } })
    const result = await ask('month', month(4), month(period === 'allMonths' ? 1 : 3, 0))
    return result.search.map((row) => row.traffic)
  }
  const days = [date(4), date(3)] as const
  await buy(t, site, 'linkReport', 1, {
    delivery: 'purchase',
    report: { type: 'linkDays', rows: days.map((date, i) => ({ date, links: 10 + i })) },
  })
  await buy(t, site, 'linkReport', 1, {
    delivery: 'purchase',
    report: {
      type: 'linkChanges',
      rows: days.map((date, i) => ({ date, newLinks: 2 + i, lostLinks: 1 })),
    },
  })
  const day = days[period === 'lastDay' ? 1 : 0]
  const result = await ask('day', day, day)
  return [result.links.map((row) => row.links), result.moves?.gained]
}

await test('Ein früherer abgeschlossener Monat', async () => {
  assert.deepEqual(await history('firstMonth'), [4], 'Nur der Monat mit Traffic 4 liegt im Zeitraum')
})

await test('Der ganze Zeitraum enthält alle drei Monate', async () => {
  assert.deepEqual(await history('allMonths'), [4, 3, 2], 'Der volle Zeitraum enthält alle drei Monate')
})

await test('Linkbestand und Zugänge an einem früheren Tag', async () => {
  assert.deepEqual(
    await history('firstDay'),
    [[10], 2],
    'Am ersten Tag gab es zehn Links und zwei Zugänge',
  )
})

await test('Am letzten Tag zählen nur dessen Links und Zugänge', async () => {
  assert.deepEqual(
    await history('lastDay'),
    [[11], 3],
    'Am letzten Tag gab es elf Links und drei Zugänge',
  )
})
