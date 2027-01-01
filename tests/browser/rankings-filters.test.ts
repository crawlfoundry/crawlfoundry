import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { keywords } from '../db/rankings-fixture.ts'
import { product } from './product.ts'

type Session = Awaited<ReturnType<typeof product>>

async function seed(
  { site }: Session,
  phrase: string,
  depth: number,
  fields: { list?: string; topic?: string; location?: string } = {},
) {
  const { owner, a } = site.fixture
  const { ids } = await importKeywords(site.db, owner, a, {
    ...keywords([{ phrase, topic: fields.topic ?? null }], fields.list ?? null),
    location: fields.location ?? null,
  })
  const [id] = ids
  assert.ok(id)
  if (!depth) return
  const results = Array.from({ length: depth }, (_, i) => ({
    absolute: i + 1,
    organic: i + 1,
    title: null,
    url: `https://rival${i}.example/`,
  }))
  await addReading(site.db, owner, a, {
    id,
    reading: {
      kind: 'serp',
      source: 'manual',
      costCents: 0,
      observedAt: Date.now(),
      value: { depth, results },
    },
  })
}

async function openRankings({ page, site }: Session) {
  await page.goto(site.origin + '/#/rankings?site=' + site.fixture.a)
  await page.locator('.rk-dist-bar').first().waitFor()
}

async function phrases({ page }: Session) {
  await page.locator('.rk-table .rk-phrase, .rk-table .rk-no-rows').first().waitFor()
  return (await page.locator('.rk-table .rk-phrase bdi').allTextContents()).sort()
}

for (const control of [true, false]) {
  for (const fields of [['Listen'], ['Thema', 'Ort']] as const) {
    const title = (control ? 'Ortsname' : 'Tilde') + ' als Filter für ' + fields.join(' und ')
    await test(title, async () => {
      await using p = await product(undefined, undefined, undefined, { open: false })
      const { page, dialog } = p
      const name = control ? 'Berlin,Germany' : '~'
      const attributes = (value: string) =>
        fields[0] === 'Listen' ? { list: value } : { topic: value, location: value }
      await seed(p, 'Aster', 10, attributes(name))
      await seed(p, 'Nelke', 10, attributes('Bonn,Germany'))
      await openRankings(p)
      await page
        .getByRole('navigation', { name: 'Bereiche der Rankings' })
        .getByRole('button', { name: 'Keywords' })
        .click()
      assert.deepEqual(await phrases(p), ['Aster', 'Nelke'])
      const unfiltered = page.url()
      const rows: { field: string; phrases: string[] }[] = []
      for (const field of fields) {
        if (rows.length) await page.goto(unfiltered)
        await page.getByRole('main').getByRole('button', { name: 'Filter', exact: true }).click()
        await dialog
          .getByRole('group', { name: field, exact: true })
          .getByText(name, { exact: true })
          .click()
        await dialog.getByRole('button', { name: 'Anwenden' }).click()
        await page.waitForURL((url) => url.href !== unfiltered)
        await page.reload()
        rows.push({ field, phrases: await phrases(p) })
      }
      assert.deepEqual(
        rows,
        fields.map((field) => ({ field, phrases: ['Aster'] })),
        `Der Filter „${name}“ muss nach dem Neuladen genau Aster auswählen`,
      )
    })
  }

  await test(
    control ? 'Verteilung mit voller Messtiefe' : 'Die Verteilung öffnet auch kurze Messungen',
    async () => {
      await using p = await product(undefined, undefined, undefined, { open: false })
      await seed(p, 'Aster', control ? 100 : 10)
      await seed(p, 'Nelke', 100)
      await seed(p, 'Dahlie', 0)
      await openRankings(p)
      const button = p.page.locator('.rk-dist-field', { hasText: 'nicht in der Messtiefe' })
      assert.equal(await button.locator('b.rk-num').innerText(), '2')
      await button.click()
      await p.page.waitForURL((url) => url.searchParams.get('view') === 'keywords')
      await p.page.reload()
      assert.deepEqual(
        await phrases(p),
        ['Aster', 'Nelke'],
        'Beide Messungen ohne Treffer gehören in die Tabelle, das ungemessene Keyword bleibt draußen',
      )
    },
  )
}
