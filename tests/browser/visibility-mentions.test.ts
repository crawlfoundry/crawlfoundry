import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { QuestionBatchResult } from '@crawlfoundry/contracts/visibility-export'
import { countAnswers, readAnswerDetail, saveOwnBrand, storeDocument } from '@crawlfoundry/core'
import { product } from './product.ts'

async function marked(response: string) {
  await using p = await product()
  const { site, page, dialog, click, accept } = p
  const { a, owner } = site.fixture
  await page.goto(site.origin + '/#/ki/explorer?site=' + a)
  await click('Prompt hinzufügen')
  await dialog.getByRole('textbox', { name: 'Deine Fragen' }).fill('Welcher Händler liefert?')
  await dialog.getByLabel('Markenname').fill('Radhaus')
  await accept('Weiter')
  const saved = page.waitForResponse((reply) => reply.url().endsWith('/visibility-questions'))
  await accept('Speichern')
  const [prompt] = QuestionBatchResult.parse(await (await saved).json()).done
  assert.ok(prompt)
  const detail = page.locator('.kv-detail')
  await detail.getByText('Noch nicht gemessen').waitFor()
  await saveOwnBrand(site.db, owner, a, {
    version: null,
    names: ['Radhaus', 'Fahrradwelt'],
    excludes: ['Radhaus Nord'],
  })
  const id = DocumentId.parse(randomUUID())
  await storeDocument(site.db, owner, a, {
    id,
    title: 'ChatGPT',
    version: null,
    maximumCents: 0,
    body: {
      kind: 'answer',
      prompt,
      model: 'ChatGPT',
      observedAt: Date.now() - 1000,
      response,
      citations: [],
      sources: [],
      followUps: [],
    },
  })
  await countAnswers(site.db, new AbortController().signal)
  const answer = await readAnswerDetail(site.db, owner, a, id)
  assert.equal(answer.mentioned, true)
  await page.reload()
  const text = detail.locator('.kv-text')
  await text.waitFor()
  assert.equal(await text.textContent(), response)
  return await text.locator('mark.own').allTextContents()
}

await test('Die Antwort hebt nur die gezählte Schreibweise hervor', async () => {
  const marks = await marked('Radhaus Nord. Siehe https://radhaus.de/ oder Fahrradwelt.')
  assert.deepEqual(marks, ['Fahrradwelt'], 'Nur der Alias zählt, weder der Ausschluss noch die Adresse')
})

await test('Die Antwort hebt den Hauptnamen hervor', async () => {
  assert.deepEqual(await marked('Radhaus liefert.'), ['Radhaus'])
})
