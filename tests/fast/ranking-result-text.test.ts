import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bestOrganic } from '@crawlfoundry/core'
import { readResults } from '../../packages/core/src/providers/keyword-data-values.ts'

function delivery(
  field: 'title' | 'description',
  text: string,
  datetime = '2025-08-25 16:40:00 +00:00',
) {
  const target = { phrase: 'Nelke', device: 'desktop', language: 'de', locationCode: 2276 } as const
  const items = Array.from({ length: 10 }, (_, i) => ({
    type: 'organic',
    page: 1,
    rank_group: i + 1,
    rank_absolute: i + 1,
    url: i === 2 ? 'https://garten.example/beet' : `https://rival${i}.example/`,
    ...(i === 0 && { [field]: text }),
  }))
  return readResults(
    {
      type: 'organic',
      keyword: target.phrase,
      device: target.device,
      language_code: target.language,
      location_code: target.locationCode,
      datetime,
      pages_count: 1,
      items_count: items.length,
      items,
    },
    target,
    10,
    'garten.example',
  )
}

await test('a clock slightly behind the supplier loses no paid answer, a wrong date still does', () => {
  const ahead = (ms: number) =>
    new Date(Date.now() + ms).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
  for (const ms of [2_000, 240_000]) {
    const result = delivery('title', 'Nelke', ahead(ms))
    assert.ok('serp' in result && result.state === 'complete', String(ms))
    assert.ok(result.observedAt <= Date.now() && result.observedAt > Date.now() - 10_000)
  }
  assert.ok(!('serp' in delivery('title', 'Nelke', ahead(600_000))))
})

for (const control of [true, false]) {
  await test(control ? 'Emoji am Titelende' : 'Ein langer fremder Titel erhält Platz 3', () => {
    const result = delivery('title', 'a'.repeat(control ? 198 : 199) + '🌱')
    assert.ok(
      'serp' in result && result.state === 'complete',
      'Ein Emoji an der Titelgrenze darf die vollständige Messung nicht verwerfen',
    )
    const hit = bestOrganic('garten.example', { kind: 'serp', value: result.serp })
    assert.equal(hit?.organic, 3, 'Die eigene Seite muss auf Platz 3 stehen')
  })

  await test(control ? 'Emoji am Ende der Vorschau' : 'Der gekürzte Vorschautext bleibt gültig', () => {
    const result = delivery('description', 'a'.repeat(control ? 298 : 299) + '🌱')
    assert.ok('serp' in result && result.state === 'complete')
    const text = result.serp.page?.[0]?.text
    assert.ok(text?.isWellFormed(), 'Die Vorschau darf kein halbes Emoji an die Datenbank liefern')
  })
}
