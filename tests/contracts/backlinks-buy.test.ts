import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import { Client } from 'pg'
import { quietPurchaseHeader } from '@crawlfoundry/contracts/account'
import {
  type BacklinkConsent,
  BacklinkOffer,
  BacklinkPurchased,
} from '@crawlfoundry/contracts/agent/market-data'
import { account } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

type Sent = Pick<z.input<typeof BacklinkConsent>, 'maximumCents' | 'orders'>

await test('one confirmation buys every list or none, and a start without a question obeys the account', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { a, b, owner } = site.fixture
  const { call, data } = await featureClient(site, 'owner')
  const domain = data.sites.find((row) => row.workspaceId === a)?.domain
  assert.ok(domain)
  const rate = site.marketSupplier?.marketLinks
  assert.ok(rate)
  rate.maximumCents = 3
  const preview = async (input: object) =>
    BacklinkOffer.parse(await ok(await call('backlinks/preview', { domain, ...input })))
  const buy = ({ orders, maximumCents }: Sent, quiet?: string | number, where: string = a) =>
    call(
      'backlinks/buy',
      { confirmed: true, maximumCents, orders },
      where,
      quiet === undefined ? {} : { [quietPurchaseHeader]: String(quiet) },
    )
  const ordered = async () =>
    (
      await db.query<{ id: string }>(
        "SELECT id FROM jobs.market_order WHERE state<>'quoted' ORDER BY id",
      )
    ).rows.map(({ id }) => id)
  const save = (quiet: boolean, limitCents: number) =>
    account.update(site.db, owner, { action: 'purchases', purchases: { quiet, limitCents } })
  const refused = async (response: Response, status = 409, code = 'conflict') => {
    const before = await ordered()
    await expectProblem(response, status, code)
    assert.deepEqual(await ordered(), before)
  }

  // The links of one domain, as the button in its row buys them.
  const single = await preview({ packages: ['links'], referrer: 'rosen.example' })
  assert.equal(single.state, 'ready')
  assert.equal(single.orders.length, 1)
  const cents = single.maximumCents
  assert.ok(cents > 0 && cents < 10)
  await save(true, 10)
  await refused(await buy(single, cents + '.0'), 400, 'invalid_request')
  // The price shown before the click was lower.
  if (cents > 1) await refused(await buy(single, cents - 1))
  await refused(await buy(single, 10))
  await save(true, cents)
  await refused(await buy(single, cents))
  await save(false, 10)
  await refused(await buy(single, cents))
  await save(true, 10)
  const answer = BacklinkPurchased.parse(await ok(await buy(single, cents)))
  assert.deepEqual(answer.orders, [single.orders[0]?.id])
  assert.deepEqual(await ordered(), answer.orders)
  // The same confirmation once more, after a lost reply: nothing is ordered twice.
  assert.deepEqual(BacklinkPurchased.parse(await ok(await buy(single))), answer)
  assert.deepEqual(await ordered(), answer.orders)

  // Several lists: one of them with another price refuses all of them.
  const several = await preview({ packages: ['overview', 'links'] })
  assert.equal(several.state, 'ready')
  assert.ok(several.orders.length > 1)
  const last = several.orders.length - 1
  await refused(
    await buy({
      ...several,
      maximumCents: several.maximumCents + 1,
      orders: several.orders.map((order, i) =>
        i === last ? { ...order, maximumCents: order.maximumCents + 1 } : order,
      ),
    }),
  )
  // The sum has to be the one a person saw, and another website cannot use the offer.
  await refused(
    await buy({ ...several, maximumCents: several.maximumCents + 1 }),
    400,
    'invalid_request',
  )
  const foreign = await buy(several, undefined, b)
  assert.notEqual(foreign.status, 200)
  // An amount that covers each list alone, but not all of them.
  const dearest = Math.max(...several.orders.map((order) => order.maximumCents))
  assert.ok(dearest < 10 && dearest < several.maximumCents)
  await refused(await buy(several, dearest))
  assert.equal((await ordered()).length, 1)
  await ok(await buy(several))
  assert.equal((await ordered()).length, 1 + several.orders.length)
})
