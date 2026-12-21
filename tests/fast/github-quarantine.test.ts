import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { mkdtempDisposableSync } from 'node:fs'
import { link, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { GithubQuarantineTarget } from '@crawlfoundry/core/github-forge'
import { collectGithubQuarantine } from '../../apps/server/src/github-quarantine-collect.ts'
import { githubQuarantine, quarantineSource } from '../../apps/server/src/github-quarantine.ts'
import { installationKey, record } from '../../apps/server/src/github-quarantine-files.ts'
import { prepare } from '../../packages/core/src/github-quarantine.ts'

const installation = { origin: 'https://app.example', epoch: randomUUID() }
const target = GithubQuarantineTarget.parse({
  connection: {
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    revision: 1,
    owner: 'demo',
    repo: 'site',
    installationId: 7,
    repositoryId: 9,
    root: '',
    baseBranch: 'main',
    access: 'merge',
  },
  runId: randomUUID(),
  proposal: { packageId: randomUUID(), proposalId: randomUUID(), digest: 'd'.repeat(64) },
})
const base = '1'.repeat(40)
const path = 'page.html'
const next = { path, type: 'blob', mode: '100644', content: '<title>About</title>' }
const evidence = { base, createdAt: Date.now(), checks: 'passed', files: [next] }
const report = {
  protocol: 'cf-github-checks-v1',
  ...installation,
  ref: 'refs/heads/cf/' + target.runId,
  target,
  evidence,
}
const newTemp = async () => {
  await mkdir('.agent-work/staging', { recursive: true })
  return mkdtempDisposableSync('.agent-work/staging/quarantine-')
}

async function fixture(dir: string) {
  const secrets = join(dir, 'secrets'),
    input = join(dir, 'input'),
    store = join(dir, 'store')
  for (const directory of [secrets, input, store]) await mkdir(directory)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = randomBytes(32)
  const mode = { mode: 0o600 }
  await writeFile(
    join(secrets, 'github-quarantine-checks'),
    publicKey.export({ format: 'der', type: 'spki' }),
    mode,
  )
  await writeFile(join(secrets, 'github-quarantine'), raw.toString('hex'), mode)
  const attest = async (data: unknown, key = privateKey) => {
    const bytes = Buffer.from(JSON.stringify(data))
    await writeFile(join(input, 'report.json'), bytes, mode)
    await writeFile(join(input, 'report.sig'), sign(null, bytes, key), mode)
  }
  const collect = () => collectGithubQuarantine(installation, secrets, input, store)
  const source = quarantineSource(await installationKey(secrets, installation), store)
  return { secrets, input, store, raw, attest, collect, source }
}

await test('collector is disabled by default and rejects reused credentials and unsigned reports', async () => {
  using dir = await newTemp()
  const { raw, secrets, input, attest, collect, store } = await fixture(dir.path)
  const config = { ...installation, connectionKey: raw }
  assert.equal(await githubQuarantine(config, { CF_GITHUB_APP: '1' }), undefined)
  await assert.rejects(githubQuarantine(config, { CF_GITHUB_QUARANTINE: '1' }))
  await assert.rejects(installationKey(secrets, installation, raw))
  await attest(report, generateKeyPairSync('ed25519').privateKey)
  await assert.rejects(collect())
  await attest(report)
  await writeFile(join(input, 'report.json'), JSON.stringify({ ...report, ref: 'refs/heads/main' }))
  await assert.rejects(collect())
  await attest(report)
  await link(join(input, 'report.json'), join(input, 'other'))
  await assert.rejects(collect())
  assert.deepEqual(await readdir(store), [])
})

await test('even a signed receipt cannot nominate a head, substitute an instruction, or exceed the trusted profile', async () => {
  using dir = await newTemp()
  const { attest, collect, store } = await fixture(dir.path)
  for (const change of [
    { origin: 'https://other.example' },
    { epoch: randomUUID() },
    { ref: 'refs/heads/cf/' + randomUUID() },
    { head: 'a'.repeat(40) },
    { instruction: 'Use an unrelated branch' },
    { target: { ...target, connection: { ...target.connection, access: 'pull_request' } } },
    ...[
      { createdAt: Date.now() + 60_000 },
      { createdAt: Date.now() - 3_600_000 },
      { checks: 'skipped' },
      { files: [] },
      { files: [{ ...next, path: 'build.js' }] },
      { files: [{ ...next, mode: '120000' }] },
      { files: [{ ...next, content: 'secret="example"' }] },
    ].map((part) => ({ evidence: { ...evidence, ...part } })),
  ]) {
    await attest({ ...report, ...change })
    await assert.rejects(collect(), /^Error: GitHub quarantine import refused$/)
  }
  assert.deepEqual(await readdir(store), [])
})

await test('one immutable report crosses into the forge, scoped to the current proposal and Git base', async () => {
  using dir = await newTemp()
  const { secrets, store, source, attest, collect } = await fixture(dir.path)
  await attest(report)
  const concurrent = await Promise.allSettled([collect(), collect()])
  assert.equal(concurrent.filter((r) => r.status === 'fulfilled').length, 1)
  await assert.rejects(collect())
  assert.equal((await readdir(store)).length, 1)
  for (const other of [
    { ...target, runId: randomUUID() },
    { ...target, connection: { ...target.connection, revision: 2 } },
    { ...target, proposal: { ...target.proposal, digest: 'b'.repeat(64) } },
  ])
    await assert.rejects(source.read(other))
  const rotated = await installationKey(secrets, { ...installation, epoch: randomUUID() })
  await assert.rejects(quarantineSource(rotated, store).read(target))
  const tree = '2'.repeat(40),
    blob = '3'.repeat(40)
  const api = (address: string) => {
    if (address === '/git/commits/' + base)
      return Promise.resolve({ sha: base, tree: { sha: tree }, parents: [] })
    if (address === '/git/trees/' + tree + '?recursive=1')
      return Promise.resolve({
        sha: tree,
        truncated: false,
        tree: [{ path, sha: blob, mode: '100644', type: 'blob', size: 3 }],
      })
    if (address === '/git/blobs/' + blob)
      return Promise.resolve({
        sha: blob,
        size: 3,
        encoding: 'base64',
        content: Buffer.from('old').toString('base64'),
      })
    if (address === '/git/ref/heads/main')
      return Promise.resolve({ ref: 'refs/heads/main', object: { type: 'commit', sha: base } })
    throw new Error('Unexpected forge call')
  }
  const plan = await prepare(api, source, target, base)
  assert.deepEqual(plan.update.tree, [next])
  assert.deepEqual(plan.commit.parents, [base])
  assert.equal((await prepare(api, source, target, base)).head, plan.head)
  await assert.rejects(prepare(api, source, target, '4'.repeat(40)))
  const file = record(store, source.key, target)
  const bytes = await readFile(file, 'utf8')
  assert.doesNotMatch(bytes, /refs\/heads|instruction|proposalId|workspaceId/)
  const changed = join(store, 'changed')
  await mkdir(changed)
  await writeFile(record(changed, source.key, target), bytes.replace('About', 'Tampered'), {
    mode: 0o440,
  })
  await assert.rejects(prepare(api, quarantineSource(source.key, changed), target, base))
  const stale = join(store, 'stale')
  await mkdir(stale)
  await writeFile(record(stale, source.key, target), bytes.replace(String(evidence.createdAt), '1'), {
    mode: 0o440,
  })
  await assert.rejects(quarantineSource(source.key, stale).read(target))
})
