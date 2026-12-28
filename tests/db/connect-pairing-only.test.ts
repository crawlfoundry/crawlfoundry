import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import {
  exportKey,
  identity,
  linkClient,
  pairing,
  RelayUnavailable,
  type Post,
} from '@crawlfoundry/core/connect-relay'
import { connectLinks, openDatabase } from '@crawlfoundry/database'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { relayProfile } from '../../packages/core/src/connect-relay/config.ts'
import { access, connectCloud, role } from './connect-link-fixture.ts'

await test('pairing-only: signed owner approval without an account, quote or purchase', async () => {
  await using stack = new AsyncDisposableStack()
  const { admin, urls, epoch, fixture } = stack.use(await connectCloud())
  const db = await openDatabase({ url: urls.app, role: 'app', epoch, policy, serviceMode: 'cloud' })
  stack.defer(() => db.close())
  const account = await role(stack, urls.app, epoch)
  const signing = identity()
  const config = relayProfile({
    mode: 'pairing-only',
    cloud: 'https://cloud.example',
    key: exportKey(signing.privateKey),
    nextPublicKey: null,
  })
  const store = connectLinks.relayStore(db)
  const relay = createRelay({ config, db, store })
  const post: Post = async (path, body) => {
    const result = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
    return { status: result.status, body: await result.json() }
  }
  const pinned = [{ publicKey: signing.publicKey }]
  const local = { installation: randomUUID(), epoch: randomUUID(), origin: 'https://seo.example' }
  const key = identity()
  const pair = pairing(post, pinned, local, key)
  const opened = await pair.open()
  assert.ok(opened.state === 'open')
  assert.equal(opened.approveUrl, config.cloud + '/connect/' + pair.id)
  assert.equal((await pair.collect()).state, 'open')
  const { owner, org } = fixture
  const approved = await account(owner, 'billing.connect_pair_decide($1,$2,$3,$4,true,500,NULL,$5)', [
    ...(await access(admin, org, owner.subject)),
    pair.id,
    'test',
  ])
  assert.equal(approved, 'approved')
  const result = await pair.collect()
  assert.ok(result.state === 'approved')
  const link = { ...local, link: result.id, key }
  const client = linkClient(post, pinned, link)
  await assert.rejects(linkClient(post, pinned, { ...link, key: identity() }).status(), RelayUnavailable)
  await assert.rejects(linkClient(post, [identity()], link).status(), RelayUnavailable)
  const status = await client.status()
  assert.equal(status.state, 'active')
  assert.equal(status.monthlyLimit, 500)
  assert.equal(status.sellableCents, 0)
  assert.equal(status.tariff, null)
  assert.deepEqual(status.products, [])
  assert.deepEqual(status.rights, [])
  assert.deepEqual(await client.uses(), { uses: [] })
  assert.equal(await client.ranking(), null)
  assert.equal(await client.agentModels(), null)
  assert.equal(await client.mailReady(), false)
  assert.deepEqual(
    await client.mail({ action: 'mail', event: randomUUID(), template: 1, language: 'de' }),
    { state: 'refused', reason: 'mail_unavailable' },
  )
  const operation = randomUUID()
  const blocked = { state: 'refused', reason: 'blocked' }
  assert.deepEqual(await client.price(['0.01']), blocked)
  assert.deepEqual(
    await client.agentTurn({
      action: 'agent-turn',
      operation,
      round: 1,
      profile: {
        model: 'test',
        priceHash: 'a'.repeat(64),
        playbookVersion: '1',
        role: 'strategist',
        type: 'strategist',
        name: null,
        instructions: '',
        workTypes: [],
        knowledge: false,
        company: false,
        evidence: [],
      },
      messages: [{ role: 'user', content: 'Test' }],
    }),
    blocked,
  )
  assert.deepEqual(
    await client.open({
      operation,
      product: 'keywordMetrics',
      supplier: 'dataforseo',
      usd: '0.01',
      maximumCents: 2,
      priceVersion: 1,
    }),
    blocked,
  )
  assert.deepEqual(
    await client.part({ action: 'send', operation, part: 1, path: 'test', body: [] }),
    blocked,
  )
  assert.deepEqual(
    await client.part({ action: 'read', operation, part: 1, task: randomUUID() }),
    blocked,
  )
  assert.deepEqual(await client.part({ action: 'fetch', operation, part: 1 }), blocked)
  assert.deepEqual(await client.close(operation), blocked)
  await relay.sweep()
  assert.equal((await admin.query('SELECT FROM billing.connect_sale')).rowCount, 0)
  assert.equal((await client.status()).monthCents, 0)
})
