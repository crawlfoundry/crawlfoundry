import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  RepositoryFiles,
  RepositoryPath,
  fileLimit,
} from '../../packages/contracts/src/repository-source.ts'

const allowed = (path: string) => RepositoryPath.safeParse(path).success
const accepts = (path: string, content: string) =>
  RepositoryFiles.safeParse([{ path, mode: '100644', type: 'blob', content }]).success
const file = 'apps/web/content/pages/home.json'

await test('JSON counts as a website text only in a folder below content', () => {
  for (const path of [file, 'content/globals/footer/index.json', 'src/content/blog/block.json'])
    assert.ok(allowed(path), path)
  for (const path of [
    'package.json',
    'packages/content/package.json',
    'packages/content/tsconfig.json',
    'content/pages/package.json',
    'content/pages/tsconfig.build.json',
    'content/pages/package-lock.json',
    'content/pages/vercel.json',
    'content/site.config.json',
    'content/auth/users.json',
    'content/../package.json',
    'contents/pages/home.json',
    'apps/web/src/data/home.json',
    'content/pages/home.JSON',
    'content/pages/home.yaml',
  ])
    assert.ok(!allowed(path), path)
})

await test('a content file stays valid JSON within its own fixed limit', () => {
  assert.ok(accepts(file, '{"title":"Neu"}\n'))
  for (const text of ['{"title":"Neu"', '{"a":1,}', '// x\n{}', '"text"', '1', 'null', ''])
    assert.ok(!accepts(file, text), text)
  const filled = (bytes: number) => '["' + 'a'.repeat(bytes - 4) + '"]'
  assert.ok(accepts(file, filled(fileLimit(file))))
  assert.ok(!accepts(file, filled(fileLimit(file) + 1)))
  assert.ok(!accepts(file, '["' + 'ä'.repeat(fileLimit(file) / 2) + '"]'), 'bytes, not characters')
  // The larger limit is for content only. All files together stay below 64 KB.
  assert.ok(accepts('web/index.html', 'a'.repeat(16_384)))
  assert.ok(!accepts('web/index.html', 'a'.repeat(16_385)))
  const two = ['a', 'b'].map((name) => ({
    path: `content/pages/${name}.json`,
    mode: '100644',
    type: 'blob',
    content: filled(40_000),
  }))
  assert.ok(!RepositoryFiles.safeParse(two).success)
})

await test('structured data and plain words are no credentials, real ones still are', () => {
  const data = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Service', '@id': '#a' })
  assert.ok(accepts(file, data))
  assert.ok(accepts(file, JSON.stringify({ jsonLd: data })))
  assert.ok(accepts(file, JSON.stringify({ slug: 'low-risk-civil-drones' })))
  assert.ok(!accepts(file, JSON.stringify({ note: 'sk-abcdefghijkl' })))
  for (const url of ['https://user:geheim@example.com/x', "https://user:ge'heim@example.com"])
    assert.ok(!accepts(file, JSON.stringify({ url })), url)
  assert.ok(!accepts(file, JSON.stringify({ apiKey: 'abcabc123123' })))
})
