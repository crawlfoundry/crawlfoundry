import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyze } from '../../packages/core/src/rules.ts'
const measure = (input: string) => analyze(input, 'https://garten.example', '/').facts.content

await test('content counters prefer main text, join inline fragments and retain no content or navigation', () => {
  const found = measure(`<html><title>Seite</title><nav>Über uns</nav><div>Cookie</div>
 <main><h1>Rosen</h1><h2>Im Mai</h2><p>Rosen <em>schnei</em>den. Jetzt düngen!</p>
 <p hidden>ausblenden</p><p aria-hidden="true">internal</p><p>Kurz.</p>
 <ol><li>Handschuhe anziehen</li><li>Knospen prüfen</li></ol><h3> </h3>
 <button>absenden</button><script>hidden</script><form>geheim</form></main>
 <aside>Anderes Thema</aside></html>`)
  assert.deepEqual(found, {
    words: 12,
    sentences: 7,
    paragraphs: 2,
    paragraphWords: 5,
    longestParagraph: 4,
    subheadings: 1,
    lists: 1,
    main: true,
  })
})
await test('a hard line break keeps one paragraph and excludes other blocks from its word count', () => {
  const found = measure(
    '<main><h1>Titel</h1><p>Im Garten<br>Bäume pflanzen.</p><p>Wie schön!</p><ul><li>Eintrag</li></ul></main>',
  )
  assert.ok(found)
  assert.equal(found.words, 8)
  assert.equal(found.paragraphs, 2)
  assert.equal(found.paragraphWords, 6)
  assert.equal(found.longestParagraph, 4)
})
await test('an empty main and missing content measurements are different from body fallback', () => {
  assert.equal(measure('<main></main><p>Layout</p>')?.words, 0)
  assert.equal(measure('<main></main><p>Layout</p>')?.main, true)
  assert.equal(measure('<div><p>Layout</p></div>')?.main, undefined)
  assert.equal(
    measure('<div role="navigation">Kontakt</div><article><p>Ein Haus.</p></article>')?.words,
    2,
  )
  assert.equal(measure('<main hidden>Unsichtbar</main><p>Nur der Hauptinhalt.</p>')?.words, 3)
})
