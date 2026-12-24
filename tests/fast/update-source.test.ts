import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { UpdateFiles } from '../../deploy/update-index.ts'
import { readUpdateSource } from '../../deploy/update-source.ts'
import { prepareUpdate } from '../../tools/release-update.ts'
import { signedBundle, signedSuccessor } from './signed-bundle.ts'

function offer(t: TestContext) {
  const keys = generateKeyPairSync('ed25519')
  const previous = signedBundle(t, '1.0.9', '1.0.8', keys)
  const target = signedSuccessor(t, '1.0.10', '1.0.9', keys, { automation: 'manual' })
  const { home, root, key, bundle } = target
  const { index, archive } = prepareUpdate({
    bundle,
    evidence: root,
    publicKey: key,
    sequence: 20,
    expiresAt: Date.now() + 3600000,
    predecessor: { bundle: previous.bundle, evidence: previous.root },
  })
  const source = join(root, 'mirror')
  mkdirSync(source)
  function publish(change = {}, file = archive) {
    const bytes = Buffer.from(
      JSON.stringify({
        ...index,
        archive: {
          ...index.archive,
          bytes: file.length,
          sha256: createHash('sha256').update(file).digest('hex'),
        },
        ...change,
      }),
    )
    writeFileSync(join(source, 'stable.json'), bytes)
    writeFileSync(join(source, 'stable.sig'), sign(null, bytes, keys.privateKey))
    writeFileSync(join(source, index.archive.name), file)
  }
  function publishEarlier(notes: object) {
    const old = signedSuccessor(t, index.version, '1.0.9', keys, { automation: 'manual', ...notes })
    // Reproduce the old file set with its own valid package and image proofs.
    const files = UpdateFiles.parse(JSON.parse(gunzipSync(archive).toString('utf8')))
    for (const file of files)
      file.data = readFileSync(join(old.root, file.path.replace(/^evidence\//, '')), 'base64')
    publish({}, gzipSync(JSON.stringify(files)))
  }
  publish()
  return {
    options: { home, source, publicKey: key, offline: true },
    publish,
    publishEarlier,
    index,
    archive,
    keys,
  }
}

await test('the offline reader still accepts earlier complete but empty release notes', async (t) => {
  const { options, publishEarlier, index } = offer(t)
  const lists = { features: [], fixes: [], security: [], breaking: [], steps: [] }
  publishEarlier({ de: lists, en: lists })
  assert.equal((await readUpdateSource(options)).index.version, index.version)
})

await test('even a signed older channel cannot publish incomplete manual release notes', async (t) => {
  const { options, publishEarlier, index } = offer(t)
  publishEarlier({ de: { features: [], steps: [] } })
  await assert.rejects(readUpdateSource(options), /release notes/)
  assert.equal(existsSync(join(options.home, 'updates', index.version)), false)
})

await test('the acceptance record rejects expired, conflicting and replayed offers and a silent key change', async (t) => {
  const { options, publish, index } = offer(t)
  const read = () => readUpdateSource(options)
  publish({ expiresAt: Date.now() - 1 })
  await assert.rejects(read(), /Expired/)
  publish()
  const first = await read()
  assert.deepEqual(await read(), first)
  for (const change of [{ sequence: 19 }, { expiresAt: index.expiresAt + 1 }]) {
    publish(change)
    await assert.rejects(read(), /conflicting/)
  }
  publish({ sequence: 21 })
  await assert.rejects(readUpdateSource({ ...options, confirmedSequence: 20 }), /Preview/)
  await assert.rejects(readUpdateSource({ ...options, current: '2.0.0' }), /older/)
  await read()
  const rotated = offer(t)
  rotated.publish({ sequence: 22 })
  await assert.rejects(readUpdateSource({ ...rotated.options, home: options.home }), /signing key/)
  writeFileSync(join(first.bundle, 'cf.mjs'), 'changed')
  await assert.rejects(read(), /changed local/)
})

await test('an invalid signature, archive traversal or signed metadata mismatch cannot publish a controller', async (t) => {
  const { options, publish, index } = offer(t)
  writeFileSync(join(options.source, 'stable.sig'), Buffer.alloc(64))
  await assert.rejects(readUpdateSource(options), /signature/)
  assert.equal(existsSync(join(options.home, 'stable-state.json')), false)
  publish({ schema: 2 })
  await assert.rejects(readUpdateSource(options), /disagree/)
  assert.equal(existsSync(join(options.home, 'updates', index.version)), false)
  for (const path of ['dist/../../bad', 'dist/..\\bad', '/dist/bad', 'dist/C:/bad', 'evidence//bad']) {
    const f = offer(t)
    f.publish({}, gzipSync(JSON.stringify([{ path, data: 'eA==' }])))
    await assert.rejects(readUpdateSource(f.options))
    assert.equal(existsSync(join(f.options.home, 'updates', 'bad')), false)
  }
})

await test('the chosen HTTPS mirror and GitHub asset redirects never fall back or send installation data', async (t) => {
  const { options, index } = offer(t)
  const requests: string[] = []
  const github = 'https://github.com/example/crawl/releases/latest/download'
  const mirror = 'https://updates.example/stable'
  const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/'
  let redirect = false
  t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    requests.push(url.href)
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.headers, undefined)
    assert.equal(init.body, undefined)
    const name = basename(url.pathname)
    if (redirect) return Response.redirect('https://different.example/blocked')
    if (url.href.startsWith(github))
      return Response.redirect(github.replace('latest/download', 'download/v1') + '/' + name)
    if (url.hostname === 'github.com') return Response.redirect(cdn + name)
    return new Response(new Uint8Array(readFileSync(join(options.source, name))))
  })
  await assert.rejects(readUpdateSource({ ...options, source: github }), /offline/)
  await assert.rejects(
    readUpdateSource({ ...options, source: 'http://updates.example', offline: false }),
  )
  assert.equal(requests.length, 0)
  await readUpdateSource({ ...options, source: mirror, offline: false })
  const names = ['stable.json', 'stable.sig', index.archive.name]
  assert.deepEqual(
    requests,
    names.map((name) => mirror + '/' + name),
  )
  requests.length = 0
  await readUpdateSource({ ...options, source: github, offline: false })
  assert.deepEqual(
    requests,
    names.flatMap((name) => [
      github + '/' + name,
      github.replace('latest/download', 'download/v1') + '/' + name,
      cdn + name,
    ]),
  )
  requests.length = 0
  redirect = true
  for (const source of [mirror, github])
    await assert.rejects(readUpdateSource({ ...options, source, offline: false }), /redirected/)
  assert.deepEqual(requests, [mirror + '/stable.json', github + '/stable.json'])
})
