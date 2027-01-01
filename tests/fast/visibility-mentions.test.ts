import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Answer, DocumentId } from '@crawlfoundry/contracts/documents'
import { firstMention } from '@crawlfoundry/contracts/ai-tools-report'
import { answerFindings, nameMarks } from '@crawlfoundry/contracts/visibility'
import { appSupplier } from '../../packages/core/src/providers/visibility-app.ts'
import { appService } from '../visibility-apps.ts'

function answer(response: string) {
  return Answer.parse({
    kind: 'answer',
    prompt: DocumentId.parse(randomUUID()),
    model: 'ChatGPT',
    observedAt: 1,
    response,
    citations: [],
    sources: [],
    followUps: [],
  })
}

function mueller(response: string, excludes: string[]) {
  const spelling = { names: ['Müller'], excludes }
  return answerFindings(answer(response), { domain: 'mueller.de', brand: 'Müller', spelling }, [])
    .mentioned
}

const phrases = ['Dr. Müller', 'Müller & Müller']
await test('Die Reihenfolge überlappender Ausschlüsse darf nichts ändern', () => {
  const text = 'Dr. Müller & Müller'
  assert.deepEqual(
    [mueller(text, phrases), mueller(text, phrases.toReversed())],
    [false, false],
    'Beide Müller stehen in ausgeschlossenen Ausdrücken, unabhängig von deren Reihenfolge',
  )
})

await test('Ein weiterer Name außerhalb der Ausschlüsse zählt', () => {
  assert.equal(mueller('Dr. Müller und Müller liefern.', phrases), true)
})

await test('Ein Ausschluss kann sich selbst überlappen', () => {
  assert.equal(
    mueller('Müller & Müller & Müller', ['Müller & Müller']),
    false,
    'Auch das letzte Müller gehört zu einem vollständigen ausgeschlossenen Ausdruck',
  )
})

await test('Ein einzelner Ausschluss erfasst beide Namen', () => {
  assert.equal(mueller('Müller & Müller', ['Müller & Müller']), false)
})

function table(gap: string) {
  const text = [
    '|Quelle|Händler|',
    '|---|---|',
    `|[Liste](https://beispiel.de/liste)${gap}|Nordrad|`,
    'Radhaus liefert auch.',
  ].join('\n')
  const found = answerFindings(answer(text), { domain: 'radhaus.de', brand: 'Radhaus' }, [
    { domain: 'nordrad.de', brand: 'Nordrad' },
  ])
  const own = found.brands.find((row) => row.own)?.spot
  const rival = found.brands.find((row) => !row.own)?.spot
  assert.ok(
    typeof own === 'number' && typeof rival === 'number' && rival < own,
    'In der Nachbarzelle steht Nordrad vor Radhaus',
  )
}

await test('Die nächste Tabellenzelle gehört nicht zum Link', () => table(''))
await test('Ein Leerzeichen nach dem Link ändert die Reihenfolge nicht', () => table(' '))

await test('Linkziele mit Klammern und gefaltete Schreibweisen behalten ihre Textstellen', () => {
  const text = '[Liste](https://beispiel.de/(alt)/Müller)|Mu\u0308ller  Süd|Nordrad'
  assert.equal(firstMention(text, 'Müller'), text.indexOf('Mu\u0308ller'))
  const marks = nameMarks(text, { names: ['Müller Süd'] }, [{ names: ['Nordrad'] }])
  assert.deepEqual(
    marks.map(({ start, end, own }) => [text.slice(start, end), own]),
    [
      ['Mu\u0308ller  Süd', true],
      ['Nordrad', false],
    ],
  )
})

async function appReading(markdown: string) {
  const service = appService()
  service.state.answer = (row) => ({ ...row, markdown })
  const supplier = appSupplier({ login: 'test@example.org', password: randomUUID() }, service.send)
  const question = {
    answer: randomUUID(),
    text: 'Wer hat diese Lieder komponiert?',
    market: 'DE',
    language: 'de',
  } as const
  const order = await supplier.submit('chatgpt_app', 'standard', [question])
  assert.equal(order.state, 'receipt')
  const providerId = order.tasks[0]?.id
  assert.ok(providerId)
  return supplier.read('chatgpt_app', 'standard', { ...question, providerId }, () =>
    Promise.resolve(true),
  )
}

async function mozart(lines: number) {
  const result = await appReading('Ein Lied. '.repeat(lines) + 'Komponiert durch Mozart.')
  assert.ok(result.state === 'complete' && result.issue === null && result.answer.response)
  const found = answerFindings(answer(result.answer.response), { domain: 'moz.de', brand: 'Moz' }, [])
  assert.equal(found.mentioned, false, 'Die Kürzung von Mozart darf keine Nennung von Moz erzeugen')
}

await test('App-Antwort endet mitten in Mozart', () => mozart(4798))
await test('Mozart passt vollständig in die Antwort', () => mozart(4797))

await test('Ein vollständiger Name am Rand bleibt erhalten', async () => {
  const result = await appReading('Ein Lied. '.repeat(4799) + 'Nimm Marke.')
  assert.ok(result.state === 'complete' && result.issue === null)
  assert.deepEqual(result.answer.receipt.shortened, ['response'])
  assert.ok(result.answer.response?.endsWith('Nimm Marke'))
})

await test('Unsichtbare Zeichen innerhalb der Antwort bleiben erhalten', () => {
  const text = 'Rad\u200bhaus und 👩‍🔬'
  assert.equal(answer(text).response, text)
  assert.throws(() => answer(' \u200b\n'))
})

await test('Die App liefert nur ein unsichtbares Zeichen', async () => {
  const result = await appReading('\u200b')
  assert.partialDeepStrictEqual(
    result,
    { state: 'complete', issue: 'empty' },
    'Ein unsichtbarer Text muss wie eine leere App-Antwort behandelt werden',
  )
})

await test('Auch Leerraum gilt in der App als leere Antwort', async () => {
  assert.partialDeepStrictEqual(await appReading(' '), { state: 'complete', issue: 'empty' })
})
