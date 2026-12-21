import assert from 'node:assert/strict'
import { appendFileSync, cpSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { z } from 'zod'
import { sourceDigest } from '../../deploy/hash.ts'
import { Release } from '../../deploy/manifest.ts'
import {
  copyRepositoryTemplates,
  repositoryCheckDefine,
  repositoryCheckInputs,
  repositorySource,
  repositoryTemplates,
} from '../../deploy/sandbox/check-inputs.ts'
import { signedBundle } from './signed-bundle.ts'

await test('the local repository probe and signed release bind the same templates and release manifest', (t) => {
  const { bundle, root, key, manifest } = signedBundle(t, undefined, undefined, undefined, {}, (dir) => {
    cpSync('deploy/templates', join(dir, 'templates'), { recursive: true })
    const staged = copyRepositoryTemplates(dir)
    assert.equal(sourceDigest(staged), sourceDigest('deploy/templates', repositoryTemplates()))
  })
  const templates = join(bundle, 'templates')
  assert.throws(() => sourceDigest(templates, repositoryTemplates()))
  const seal = repositoryCheckDefine(bundle).CF_REPOSITORY_CHECK
  const inspect = () => repositoryCheckInputs(templates, z.string().parse(JSON.parse(seal)))
  const release = Release.parse(manifest)
  const ref = (name: string) => 'example.test/' + name + '@sha256:' + release.images.worker
  const images = {
    CF_APP_IMAGE: ref('app'),
    CF_WORKER_IMAGE: ref('worker'),
    CF_BROWSER_IMAGE: ref('browser'),
    CF_POSTGRES_IMAGE: ref('postgres'),
    CF_VALKEY_IMAGE: ref('valkey'),
    CF_CADDY_IMAGE: ref('proxy'),
  }
  const signed = () => repositorySource(templates, release, images, root, key)
  assert.equal(signed(), 'signed')
  assert.throws(() => repositorySource(templates, release, images, undefined, undefined), /evidence/)
  assert.throws(() => repositorySource(templates, release, images, root, undefined), /public key/)
  assert.throws(
    () => repositorySource(templates, release, { ...images, CF_APP_IMAGE: ref('other') }, root, key),
    /matching/,
  )
  const local = Object.fromEntries(
    Object.keys(images).map((field) => [
      field,
      'crawlfoundry.local/' +
        field.split('_')[1]?.toLowerCase() +
        ':' +
        release.images.worker.slice(0, 20),
    ]),
  ) as typeof images
  assert.equal(repositorySource(templates, release, local, undefined, undefined), 'local')
  assert.throws(() => repositorySource(templates, release, local, root, key), /matching/)
  const inputs = inspect()
  assert.equal(inputs.repository, readFileSync('deploy/sandbox/repository-lab.yaml', 'utf8'))
  assert.equal(readFileSync(inputs.agent, 'utf8'), readFileSync('deploy/sandbox/agent-lab.yaml', 'utf8'))
  assert.throws(() => repositoryCheckInputs(templates, ''))
  for (const path of [
    inputs.agent,
    join(templates, 'repository-lab.yaml'),
    join(templates, 'cf-sandboxd.service'),
    join(templates, 'agent.yaml'),
    join(templates, 'images.json'),
    join(bundle, 'images/release.json'),
  ]) {
    const bytes = readFileSync(path)
    appendFileSync(path, ' ')
    assert.throws(inspect, /templates and release manifest/)
    assert.throws(signed, /Release identity mismatch/)
    unlinkSync(path)
    assert.throws(inspect, /templates and release manifest/)
    writeFileSync(path, bytes)
    assert.deepEqual(inspect(), inputs)
  }
  assert.equal(signed(), 'signed')
  appendFileSync(join(bundle, 'cf.mjs'), ' ')
  assert.throws(signed, /Release identity mismatch/)
})
