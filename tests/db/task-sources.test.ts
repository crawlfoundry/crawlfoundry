import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { addReading, createDataWork, importKeywords } from '@crawlfoundry/core'
import { createTask, listTasks, taskSuggestions } from '@crawlfoundry/core/task-work'
import { removeTask, taskDetail } from '@crawlfoundry/core/tasks'
import { setup, type TestSystem } from '../setup.ts'
import { at, keywords, page, today } from './rankings-fixture.ts'

function titleTask(t: TestSystem, path: string) {
  const { owner, a } = t.fixture
  return createTask(t.app, owner, a, {
    from: 'free',
    task: { goal: 'Titel prüfen', rationale: 'Der Titel ist zu kurz.', pages: [page(path)] },
  })
}

async function separateTasks(second: string) {
  await using t = await setup()
  const first = await titleTask(t, 'Rosen')
  const next = await titleTask(t, second)
  assert.notEqual(next.packageId, first.packageId, '/' + second + ' braucht eine eigene Aufgabe')
}

await test('Die Pfade /Rosen und /rosen erhalten je eine Aufgabe', () => separateTasks('rosen'))
await test('Unterschiedliche Pfade erhalten eigene Aufgaben', () => separateTasks('tulpen'))

async function unrelatedPage(path: string) {
  await using t = await setup()
  const { owner, a } = t.fixture
  const task = await titleTask(t, 'Rosen')
  const find = async (page: string) =>
    (await listTasks(t.app, owner, a, { page })).items.map((item) => item.packageId)
  assert.deepEqual(await find('/Rosen'), [task.packageId])
  assert.deepEqual(await find(path), [], 'Der Seitenfilter für ' + path + ' darf /Rosen nicht liefern')
}

await test('Der Seitenfilter beachtet die Schreibweise des Pfades', () => unrelatedPage('/rosen'))
await test('Der Seitenfilter schließt andere Pfade aus', () => unrelatedPage('/tulpen'))

async function rankingBrief(batch: boolean, repeat: boolean) {
  await using t = await setup()
  const { owner, a } = t.fixture
  const input = keywords([{ phrase: 'rosen schneiden', topic: null }])
  const { ids } = await importKeywords(t.app, owner, a, input)
  const id = ids[0] ?? assert.fail()
  async function measure(day: number, path: string) {
    const results = Array.from({ length: 5 }, (_, i) => ({
      absolute: i + 1,
      organic: i + 1,
      title: null,
      url: i === 4 ? page(path) : `https://www.rival${i + 1}.example/`,
    }))
    await addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'serp',
        source: 'manual',
        costCents: 0,
        observedAt: at(day),
        value: { depth: 5, results },
      },
    })
  }
  async function adopt() {
    const [suggestion] = await taskSuggestions(t.app, owner, a)
    assert.ok(suggestion && suggestion.finding.source === 'ranking')
    if (batch) {
      // Without a choice nothing is created.
      assert.equal((await createDataWork(t.app, owner, a, {})).created, 0)
      const { packages, created } = await createDataWork(t.app, owner, a, { refs: [suggestion.ref] })
      assert.equal(created, 1)
      const task = packages.find((item) => item.source === 'ranking' && item.state === 'open')
      assert.ok(task)
      return task.packageId
    }
    const task = await createTask(t.app, owner, a, { from: 'suggestion', ref: suggestion.ref })
    assert.equal(task.status, 'created')
    return task.packageId
  }
  if (repeat) {
    await measure(today - 3, 'alt')
    const first = await adopt()
    await removeTask(t.app, owner, a, first, {
      code: 'wrong_finding',
      note: 'Die alte Seite ist richtig.',
      key: randomUUID(),
    })
  }
  // A second reading confirms that another page ranks.
  await measure(today - 2, 'neu')
  await measure(today - 1, 'neu')
  const { summary, stated } = await taskDetail(t.app, owner, a, await adopt())
  assert.deepEqual(
    {
      reason: !!summary?.rationale,
      criteria: !!summary?.acceptance.length,
      page: stated.some(({ url }) => url === page('neu')),
      rank: stated.some(({ value }) => value === 5),
    },
    { reason: true, criteria: true, page: true, rank: true },
    'Die neue Ranking-Aufgabe braucht Begründung, Abnahmekriterien, /neu und Position 5',
  )
}

await test('Die zweite Ranking-Aufgabe erhält ihre Beschreibung', () => rankingBrief(false, true))
await test('Die erste Ranking-Aufgabe erhält ihre Beschreibung', () => rankingBrief(false, false))
await test('Auch die Sammelübernahme beschreibt die Folgeaufgabe', () => rankingBrief(true, true))
await test('Sammelübernahme beschreibt die erste Ranking-Aufgabe', () => rankingBrief(true, false))

await test('Eine alte Ablehnung gilt nur für die ursprüngliche Schreibweise', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const { packageId } = await titleTask(t, 'Rosen')
  const old = JSON.stringify(['titel prüfen', ['garten.example/rosen']])
  await t.admin.query('UPDATE data.work_package SET fingerprint=$3 WHERE workspace_id=$1 AND id=$2', [
    a,
    packageId,
    'free:' + createHash('sha256').update(old).digest('hex'),
  ])
  await removeTask(t.app, owner, a, packageId, { code: 'not_relevant', key: randomUUID() })
  const original = await titleTask(t, 'Rosen')
  assert.deepEqual([original.status, original.packageId], ['dismissed', packageId])
  const other = await titleTask(t, 'rosen')
  assert.equal(other.status, 'created')
  assert.equal((await titleTask(t, 'rosen')).packageId, other.packageId)
})

await test('Eine alte gekürzte Suchanfrage gehört nur zum belegten Begriff', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const prefix = '庭'.repeat(24)
  const task = { goal: 'Klicks zu „' + prefix + '東京“ zurückholen', rationale: 'Klicks prüfen' }
  const old = await createTask(t.app, owner, a, {
    from: 'free',
    task: { ...task, subject: 'gone:' + encodeURIComponent(prefix).slice(0, 200) },
  })
  const adopt = (city: string) =>
    createTask(t.app, owner, a, {
      from: 'free',
      task: {
        ...task,
        goal: 'Win back the clicks for “' + prefix + city + '”',
        gone: { by: 'query', name: prefix + city },
      },
    })
  assert.equal((await adopt('東京')).packageId, old.packageId)
  assert.notEqual((await adopt('大阪')).packageId, old.packageId)
})
