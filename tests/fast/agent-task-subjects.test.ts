import assert from 'node:assert/strict'
import { test } from 'node:test'
import { taskFingerprint } from '@crawlfoundry/core/agent-loop'

await test('Verschiedene japanische Suchbegriffe bleiben eigene Aufgaben', () => {
  assert.notEqual(
    taskFingerprint('keywords', '東京'),
    taskFingerprint('keywords', '大阪'),
    'Die Aufgabe oder Ablehnung für Tokio darf Osaka nicht sperren',
  )
})

await test('Lateinische Suchbegriffe bleiben getrennt', () => {
  assert.notEqual(
    taskFingerprint('keywords', 'tokio'),
    taskFingerprint('keywords', 'osaka'),
    'Auch lateinische Suchbegriffe müssen getrennt bleiben',
  )
})

function comparePaths(prefix: string) {
  const key = (color: string) => taskFingerprint('content.title', prefix + color)
  assert.notEqual(key('rot'), key('blau'), 'Der letzte Pfadteil muss die Agentenaufgabe unterscheiden')
}

await test('Der Agent unterscheidet Seiten mit langem gemeinsamem Pfad', () => {
  comparePaths('https://garten.example/' + 'rosen-und-stauden/'.repeat(11))
})

await test('Kurze Seitenpfade bleiben getrennt', () => {
  comparePaths('https://garten.example/rosen/')
})

await test('URL host case is ignored, path case and keyword punctuation are preserved', () => {
  const page = (name: string) => taskFingerprint('content.title', name)
  assert.equal(page('https://www.Garten.example/Beet/'), page('http://garten.example/Beet'))
  assert.notEqual(page('https://garten.example/Beet'), page('https://garten.example/beet'))
  assert.notEqual(taskFingerprint('keywords', 'C#'), taskFingerprint('keywords', 'C++'))
})
