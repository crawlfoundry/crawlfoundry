import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  indexExport,
  matchPages,
  prepareExport,
  recheckProblem,
} from '../../apps/web/src/first-audit-files.ts'

function file(path: string, data: BlobPart = '<h1>Page</h1>') {
  const page = new File([data], path.split('/').at(-1) ?? '')
  Object.defineProperty(page, 'webkitRelativePath', { value: 'public/' + path })
  return page
}
const folder = (files: File[], pageLimit = 25) => prepareExport(files, true, { pageLimit })

await test('the local preview lists only approved public paths and never includes raw markup or skipped filenames', async () => {
  const home = file('index.html', '<script>secret()</script>')
  const css = file('.private.css')
  const sub = file('frühling/index.html')
  const article = file('about.html')
  const result = await folder([sub, css, article, home])
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.preview, {
    status: 'ready',
    bytes: home.size + sub.size + article.size,
    ignored: 1,
    pages: [
      { path: '/', bytes: home.size },
      { path: '/about.html', bytes: article.size },
      { path: '/frühling/', bytes: sub.size },
    ],
  })
  assert.deepEqual(
    result.files.map((entry) => entry.path),
    ['/', '/about.html', '/fr%C3%BChling/'],
  )
  assert.equal(result.files[0]?.html, '<script>secret()</script>')
  const single = await prepareExport([article], false, { pageLimit: 1 })
  assert.equal(single.status, 'ready')
  assert.equal(single.files[0]?.path, '/')
})

await test('specific folder and page errors never expose rejected path segments or partial selections', async () => {
  const home = file('index.html')
  const cases: [File[], string][] = [
    [[file('app.js'), file('index.htm')], 'faNoHtml'],
    [[file('build/index.html')], 'faNoHome'],
    [[home, file('account/index.html')], 'faPath'],
    [[new File(['a'], 'index.html')], 'faNoFolder'],
    [[home, file('file name.html')], 'faSpaces'],
    [[home, file('private.html')], 'faPath'],
    [[home, file('key/hidden.html')], 'faPath'],
    [[home, file('.local/index.html')], 'faHidden'],
    [[home, file('.draft.html')], 'faHidden'],
    [[home, file('index.html')], 'faDuplicate'],
  ]
  for (const [files, code] of cases) assert.deepEqual(await folder(files), { status: 'invalid', code })
  assert.deepEqual(await folder([home, file('about.html')], 1), {
    status: 'invalid',
    code: 'faTooMany',
    args: { count: 2, limit: 1 },
  })
  assert.deepEqual(await prepareExport([home, home], false, { pageLimit: 1 }), {
    status: 'invalid',
    code: 'faSingle',
  })
})

await test('local validation distinguishes read failures, empty pages, encoding, file size and escaped transport size', async () => {
  const home = file('index.html')
  const unreadable = file('news/index.html')
  unreadable.arrayBuffer = () => Promise.reject(new Error('private disk location'))
  const cases: [File, string][] = [
    [unreadable, 'faRead'],
    [file('news/index.html', ''), 'faEmpty'],
    [file('news/index.html', '\uFEFF'), 'faEmpty'],
    [file('news/index.html', new Uint8Array([0xff, 0x80])), 'faEncoding'],
    [file('news/index.html', 'bad\0text'), 'faEncoding'],
    [file('news/index.html', 'a'.repeat(524289)), 'faLarge'],
  ]
  for (const [page, code] of cases)
    assert.deepEqual(await folder([home, page]), { status: 'invalid', code, args: { path: '/news/' } })
  const max = '"'.repeat(524288)
  assert.equal((await folder([file('index.html', max)])).status, 'ready')
  assert.deepEqual(await folder(['index', 'a', 'b', 'c'].map((name) => file(name + '.html', max))), {
    status: 'invalid',
    code: 'faTotal',
  })
})

await test('closing the dialog stops reading the rest of the folder', async () => {
  const controller = new AbortController()
  const home = file('index.html')
  const later = file('later.html')
  let reads = 0
  home.arrayBuffer = () => {
    reads++
    controller.abort()
    return Promise.resolve(new ArrayBuffer(16))
  }
  later.arrayBuffer = () => {
    reads++
    return Promise.resolve(new ArrayBuffer(16))
  }
  await assert.rejects(prepareExport([later, home], true, { pageLimit: 2 }, controller.signal), {
    name: 'AbortError',
  })
  assert.equal(reads, 1)
})

await test('choosing paths in a large folder cannot read or transmit excluded HTML', async () => {
  const included = Array.from({ length: 9 }, (_, i) => file('shop/blüte-' + i + '/index.html'))
  const excluded = [
    file('shop/archiv/index.html', ''),
    file('shop/archiv/alt.html', 'x'.repeat(524289)),
    ...Array.from({ length: 28 }, (_, i) => file('sonstiges/' + i + '.html')),
  ]
  let opened = 0
  for (const entry of excluded)
    entry.arrayBuffer = () => {
      opened++
      throw new Error('not selected')
    }
  const index = indexExport([file('index.html'), ...included, ...excluded], true)
  assert.equal(index.status, 'indexed')
  assert.equal(index.pages.length, 40)
  assert.equal(matchPages(index, '/shop/*', '/shop/*')?.length, 1)
  assert.equal(matchPages(index, '/shop/blüte-2/, /shop/blüte-4/', '')?.length, 3)
  assert.equal(matchPages(index, '/shop/*', '/shop/archiv/*, /shop/blüte-4/')?.length, 9)
  assert.equal(matchPages(index, '/SHOP/*', '')?.length, 1)
  for (const invalid of ['*', 'shop/', '//', '/shop/**', '/foo/?id=abc', '/(.)+', '/shop/*/alt'])
    assert.equal(matchPages(index, invalid, ''), undefined)
  const paths = new Set(matchPages(index, '/shop/*', '/shop/archiv/*')?.map(([path]) => path))
  const result = await prepareExport(index, true, { pageLimit: 10 }, undefined, paths)
  assert.equal(result.status, 'ready')
  assert.equal(result.subset, true)
  assert.equal(recheckProblem(result, { path: '/sonstiges/1.html', coverage: 'partial' }), 'faWrongPath')
  assert.equal(
    recheckProblem(result, { path: '/shop/bl%C3%BCte-0/', coverage: 'complete' }),
    'faCompleteRequired',
  )
  assert.equal(recheckProblem(result, { path: '/shop/bl%C3%BCte-0/', coverage: 'partial' }), undefined)
  assert.equal(result.preview.pages.length, 10)
  assert.equal(result.files[0]?.path, '/')
  assert.equal(result.files[1]?.path, '/shop/bl%C3%BCte-0/')
  assert.doesNotMatch(JSON.stringify(result), /archiv|sonstiges|public|index.html/)
  assert.deepEqual(await prepareExport(index, true, { pageLimit: 10 }, undefined, new Set(['/'])), {
    status: 'ready',
    subset: true,
    preview: { status: 'ready', bytes: 13, pages: [{ path: '/', bytes: 13 }], ignored: 0 },
    files: [{ path: '/', html: '<h1>Page</h1>' }],
  })
  assert.deepEqual(await prepareExport(index, true, { pageLimit: 10 }, undefined, new Set()), {
    status: 'invalid',
    code: 'faNoHome',
  })
  assert.deepEqual(
    await prepareExport(index, true, { pageLimit: 10 }, undefined, new Set(['/', '/other/'])),
    { status: 'invalid', code: 'faPath' },
  )
  assert.equal(opened, 0)
})
