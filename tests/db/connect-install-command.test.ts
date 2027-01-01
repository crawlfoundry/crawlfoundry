import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { connectLinks, openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import { connectService } from '@crawlfoundry/core/connect-installation'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { pairing } from '../../packages/core/src/connect-relay/client.ts'
import { identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { connectCloud, value } from './connect-link-fixture.ts'
import { relaySettings, secret } from './connect-linked-fixture.ts'

const cloudOrigin = relaySettings.cloud
const config = relayConfig(relaySettings)

await test('Connect: the code of the install command works once', async () => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { org, owner, other } = cloud.fixture
  const cloudDb = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => cloudDb.close())
  const relay = createRelay({
    config,
    db: cloudDb,
    store: connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, () => Promise.resolve(priceReply(1000))),
    patience: 400,
  })
  const access = {
    keys: [secret.publicKey],
    cloud: cloudOrigin,
    post: async (path: string, body: unknown) => {
      const reply = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
      return { status: reply.status, body: (await reply.json()) as unknown }
    },
  }
  const payer = connectCloudService(cloudDb)
  await assert.rejects(payer.ticket(other, org, { monthlyLimit: 2500 }))
  const { code } = await payer.ticket(owner, org, { monthlyLimit: 2500 })
  assert.match(code, /^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}$/)
  assert.equal(
    await value<number>(cloud.admin, 'count(*)::int FROM billing.connect_ticket WHERE code_hash=$1', [
      code,
    ]),
    0,
    'only the hash is stored',
  )
  const fresh = async () => {
    const own = stack.use(await setup())
    const operator = own.fixture.owner
    await own.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
    return connectService(
      own.app,
      randomBytes(32),
      'https://' + randomUUID() + '.example',
      () => Promise.resolve(undefined),
      {
        access,
        ticket: code,
      },
    ).view(operator)
  }
  const first = await fresh()
  assert.deepEqual([first.link?.state, first.link?.monthlyLimit], ['active', 2500])
  const second = await fresh()
  assert.deepEqual([second.link, second.attempt], [null, null], 'a used code connects nobody')
  assert.equal((await payer.list(owner, org)).items.length, 1)
  const open = async (ticket?: string) => {
    const pair = pairing(
      access.post,
      [{ publicKey: secret.publicKey }],
      {
        installation: randomUUID(),
        epoch: randomUUID(),
        origin: 'https://studio.example',
        ...(ticket && { ticket }),
      },
      identity(),
    )
    assert.equal((await pair.open()).state, 'open')
    return pair
  }
  const decision = { approve: true, label: 'Studio', monthlyLimit: 2500, dailyLimit: null }
  for (let n = 1; n < 10; n++) {
    const pair = await open()
    assert.equal((await payer.decide(owner, org, pair.id, decision)).state, 'approved')
    assert.equal((await pair.collect()).state, 'approved')
  }
  const extra = await open((await payer.ticket(owner, org, { monthlyLimit: 2500 })).code)
  assert.equal((await extra.collect()).state, 'open')
  await assert.rejects(payer.decide(owner, org, extra.id, decision), { code: 'limit_reached' })
  assert.equal((await payer.list(owner, org)).items.length, 10)
})
