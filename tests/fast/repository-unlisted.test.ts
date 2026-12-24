import assert from 'node:assert/strict'
import { test } from 'node:test'
import { unlisted } from '@crawlfoundry/core/repository-change'

const path = 'web/index.html'
const show = (old: string, next: string, pages: { before?: string; after?: string }[]) =>
  unlisted([{ path, content: old }], [{ path, content: next }], pages)
const pages = [{ before: 'Alt', after: 'Neu' }]

await test('a listed text change needs no further mention', () => {
  assert.deepEqual(show('<title>Alt</title>\n<p>a</p>', '<title>Neu</title>\n<p>a</p>', pages), [])
  // Replacement patterns in the new text stay literal.
  assert.deepEqual(show('x Alt', 'x $& 5 $', [{ before: 'Alt', after: '$& 5 $' }]), [])
})

await test('anything beyond the listed text is shown without the listed part', () => {
  assert.deepEqual(show('Alt\na\nb\nc', 'Neu\na\nB\nc', pages), [{ path, before: 'b', after: 'B' }])
  assert.deepEqual(show('Alt\na', 'Neu\na\n<script>', pages), [{ path, before: '', after: '<script>' }])
  assert.deepEqual(show('a\nb', 'a', []), [{ path, before: 'b', after: '' }])
})

await test('an ambiguous, missing or unapplied text hides nothing', () => {
  assert.equal(show('Alt Alt', 'Neu Neu', pages).length, 1)
  assert.equal(show('Alt', 'Neu', [{ after: 'Neu' }]).length, 1)
  assert.deepEqual(show('Alt', 'Anders', pages), [{ path, before: 'Alt', after: 'Anders' }])
  assert.throws(() => unlisted([], [{ path, content: 'x' }], pages), { code: 'conflict' })
})
