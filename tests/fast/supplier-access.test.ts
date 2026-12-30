import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CompactEncrypt, importSPKI } from 'jose'
import { digest, exportKey, identity } from '@crawlfoundry/core/connect-relay'
import { prepareProfiles, receiveAccess } from '../../deploy/supplier-access.ts'

async function response(code: string, account: object, scope = code) {
  const key = await importSPKI(
    '-----BEGIN PUBLIC KEY-----\n' + code.split('.')[2] + '\n-----END PUBLIC KEY-----',
    'ECDH-ES',
  )
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify({ code: scope, account })))
    .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
    .encrypt(key)
}
await test('supplier changes require a private directory and never overwrite a profile', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cf-access-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const stage = (channel: string, supplier: string, account: object) =>
    receiveAccess({ channel, supplier, directory }, (code) => response(code, account))
  const cloud = { login: 'cloud@example.test', password: randomUUID() }
  const connect = { login: 'connect@example.test', password: randomUUID() }
  const ranking = { account: 'test-account', apiKey: randomUUID() }
  const file = (name: string) => join(directory, name)
  const put = (name: string, data: object) =>
    writeFileSync(file(name), JSON.stringify(data), { mode: 0o600 })
  const read = (name: string): unknown => JSON.parse(readFileSync(file(name), 'utf8'))
  if (process.platform === 'win32') {
    await assert.rejects(stage('cloud', 'dataforseo', cloud))
    return
  }
  const card = {
    origin: 'https://test.example.org',
    epoch: randomUUID(),
    priceVersion: 2,
    validUntil: Date.now() + 3600000,
    eurPerUsd: '1',
    riskLimitCents: 100,
    approvedLoginHash: digest(cloud.login),
    connectLoginHash: digest(connect.login),
  }
  put('cloud-card', card)
  chmodSync(directory, 0o755)
  await assert.rejects(stage('cloud', 'dataforseo', cloud))
  chmodSync(directory, 0o700)
  await assert.rejects(
    receiveAccess({ channel: 'cloud', supplier: 'dataforseo', directory }, (code) =>
      response(code, cloud, 'changed'),
    ),
  )
  await assert.rejects(stage('cloud', 'dataforseo', connect))
  const first = await stage('cloud', 'dataforseo', cloud)
  assert.equal(first, 'cloud-supplier.next')
  assert.equal(statSync(file(first)).mode & 0o777, 0o600)
  await assert.rejects(stage('cloud', 'dataforseo', { ...cloud, password: 'other' }))
  assert.deepEqual(read(first), { card, account: cloud })
  const terms = { account: ranking.account, basis: 'row', credits: 1, eurPer1000Units: '1' }
  put('cloud-ranking-terms', terms)
  await assert.rejects(stage('cloud', 'seranking', { ...ranking, account: 'other' }))
  assert.deepEqual(read(await stage('cloud', 'seranking', ranking)), { ...terms, ...ranking })
  const alternate = { account: 'connect-only', apiKey: randomUUID() }
  const relay = {
    seranking: alternate,
    cloud: card.origin,
    key: exportKey(identity().privateKey),
    nextPublicKey: null,
    priceVersion: 2,
    eurPerUsd: '1',
    rateValidUntil: '2099-12-31',
    dataforseo: connect,
    openrouter: null,
  }
  put('connect-relay', relay)
  await assert.rejects(stage('connect', 'dataforseo', cloud))
  await assert.rejects(stage('connect', 'seranking', ranking))
  const next = { ...alternate, apiKey: randomUUID() }
  const changed = await stage('connect', 'seranking', next)
  assert.deepEqual(read(changed), { ...relay, seranking: next })
  assert.deepEqual(read('connect-relay'), relay)

  await assert.rejects(stage('shared', 'seranking', ranking))
  const shared = await stage('shared', 'dataforseo', cloud)
  assert.equal(shared, 'dataforseo.next')
  assert.deepEqual(read(shared), cloud)
  assert.equal(statSync(file(shared)).mode & 0o777, 0o600)
  await assert.rejects(stage('shared', 'dataforseo', connect))
  const prepare = () => prepareProfiles({ directory })
  assert.throws(prepare)
  put('dataforseo', cloud)
  assert.throws(prepare)
  const common = { ...card, sharedLogin: true, connectLoginHash: card.approvedLoginHash }
  put('cloud-card', common)
  assert.throws(prepare)
  put('connect-relay', { ...relay, dataforseo: null, cloud: 'https://other.example.org' })
  assert.throws(prepare)
  put('connect-relay', { ...relay, dataforseo: null, rateValidUntil: '2020-01-01' })
  assert.throws(prepare)
  put('connect-relay', { mode: 'pairing-only', cloud: card.origin, key: relay.key, nextPublicKey: null })
  assert.throws(prepare)
  const previous = { ...relay, dataforseo: { ...cloud, password: randomUUID() } }
  put('connect-relay', previous)
  prepare()
  assert.deepEqual(read('profiles.next/cloud-card'), common)
  assert.deepEqual(read('profiles.next/cloud-supplier'), { card: common, account: cloud })
  assert.deepEqual(read('profiles.next/connect-relay'), { ...relay, dataforseo: cloud })
  assert.deepEqual(read('connect-relay'), previous)
  assert.throws(prepare)
})
