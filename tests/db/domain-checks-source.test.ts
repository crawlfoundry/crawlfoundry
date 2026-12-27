// An offer belongs to the account that priced it. The operator changes the source of all
// SEO data between the price and the click.
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { domainCheckService } from '@crawlfoundry/core/domain-checks'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { organizations } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { key, role } from './connect-link-fixture.ts'

await test('an own account keeps its offers through edits, and a changed source ends them', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ price: 1 }))
  const { owner: operator, org } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
  const installation = randomBytes(32)
  const hub = providerHub(t.app, installation)
  const settings = providerSettingsService(t.app, installation, hub, modelProbe)
  const save = async (version: number, dailyLimitCents: number) =>
    assert.ok(
      (
        await settings.save(operator, {
          kind: 'dataforseo',
          version,
          secret: randomUUID(),
          settings: {
            login: 'test@studio.example',
            eurPerUsd: '1',
            keywords: true,
            domainRows: 100,
            linkRows: 100,
            aiSearch: false,
            dailyLimitCents,
            monthlyLimitCents: 1000,
          },
        })
      ).ok,
    )
  await save(0, 500)
  const app = await role(resources, t.urls.app, t.epoch)
  await app(operator, 'billing.connect_local_store($1,$2)', [
    {
      id: randomUUID(),
      installation: randomUUID(),
      ...key('link'),
      monthlyLimit: 5000,
      payer: 'Studio Nord',
      origin: 'https://app.crawlfoundry.com',
    },
    's'.repeat(80),
  ])
  const choose = async (source: 'connect' | 'own_key') => {
    const { rows } = await t.admin.query<{ revision: number }>(
      `SELECT coalesce(max(revision),0)::int AS revision FROM app.supply_setting WHERE area='data'`,
    )
    assert.equal(
      await app(operator, 'app.set_supply_source($1,$2,$3)', ['data', source, rows[0]!.revision]),
      'changed',
    )
    await hub.refresh()
  }
  const info = await t.app.read(operator, (tx) => organizations.info(tx, org))
  assert.ok(operator.kind === 'session' && info)
  const owner = { ...operator, expectedAccess: info.accessRevision }
  const checks = domainCheckService(t.app, hub.checkAccount)
  const quote = async (fresh = false) => {
    const offer = await checks.quote(owner, org, {
      fresh,
      check: {
        kind: 'links',
        domain: 'fremd.example',
        modules: [{ module: 'linkTotals', rows: 1 }],
      },
    })
    assert.ok(offer.state === 'offer')
    assert.equal(offer.payer, 'operator')
    const { id, maximumCents, priceVersion } = offer.quote
    return { id, maximumCents, priceVersion }
  }
  const buy = (offer: Awaited<ReturnType<typeof quote>>) => checks.buy(owner, org, offer)
  // Everything a purchase leaves behind.
  const booked = async () =>
    (
      await t.admin.query<{ orders: number; holds: number; checks: number }>(
        `SELECT (SELECT count(*)::int FROM jobs.check_order WHERE state<>'quoted') AS orders,
          (SELECT count(*)::int FROM billing.check_hold) AS holds,
          (SELECT count(*)::int FROM data.domain_check) AS checks`,
      )
    ).rows[0]
  const nothing = { orders: 0, holds: 0, checks: 0 }

  const scope = hub.checkAccount(org)?.scope
  assert.ok(scope)
  const [first, second, late] = [await quote(), await quote(true), await quote()]
  await choose('connect')
  assert.equal(hub.checkAccount(org), undefined)
  await assert.rejects(buy(first), { code: 'conflict' })
  assert.deepEqual(await booked(), nothing)

  // The account comes back as the same one. The offer was never touched.
  await choose('own_key')
  assert.equal(hub.checkAccount(org)?.scope, scope)
  const { number } = await buy(first)
  assert.ok(number)

  // Neither a new password and limit nor a restart makes it another account.
  await save(1, 400)
  assert.equal(hub.checkAccount(org)?.scope, scope)
  const restarted = providerHub(t.app, installation)
  await restarted.refresh()
  assert.equal(restarted.checkAccount(org)?.scope, scope)
  const again = await domainCheckService(t.app, restarted.checkAccount).buy(owner, org, second)
  assert.notEqual(again.number, number)

  // What was bought before still opens. What was only offered does not.
  await choose('connect')
  const before = await booked()
  assert.equal((await buy(first)).number, number)
  await assert.rejects(buy(late), { code: 'conflict' })
  assert.deepEqual(await booked(), before)
})
