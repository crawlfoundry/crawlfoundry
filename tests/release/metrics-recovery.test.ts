import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { revokeSupplierContract } from '../../packages/database/src/supplier-contract.ts'
import { secret } from '../../tools/postgres.ts'
import { expectProblem } from '../client.ts'
import { cloudFixture, expireLease } from '../cloud-metrics.ts'
import { fund } from '../connect-installation.ts'
import { ok } from '../features.ts'
import { purchase } from '../metrics-session.ts'
import { launch, loadAhead } from './metrics-process.ts'
import {
  connectApps,
  interruptedOrder,
  login,
  pair,
  recoverOrder,
  settled,
  supplier,
} from './metrics-recovery.ts'
import { httpsCall } from './metrics-tls.ts'

await test('paid orders survive killed processes over TLS', { concurrency: true }, (t) =>
  loadAhead(() =>
    Promise.all([
      t.test(
        'Connect over TLS recovers a paid order by signed status after both apps and the worker restart',
        async () => {
          await using resources = new AsyncDisposableStack()
          const { site, cloud, requests, provider, relay, password, payerPassword, apps } =
            await connectApps(resources)
          const initial = await apps()
          const { operator } = initial
          assert.ok(initial.remote.endpoint)
          await expectProblem(
            await httpsCall(initial.remote.endpoint, '/api/v1/login', {
              method: 'POST',
              headers: { origin: relay.origin, 'content-type': 'application/json' },
              body: JSON.stringify({ email: 'owner@demo.example', password }),
            }),
            401,
          )
          const buyer = await login(initial.remote.endpoint, cloud.fixture, payerPassword)
          const grant = await pair(buyer, operator, site.epoch)
          await fund(cloud.sql, cloud, grant, relay.agreement.reference)
          const { order, first } = await interruptedOrder(initial, 'Tulpen')
          assert.equal((await site.sql.query('SELECT FROM billing.connect_receipt')).rowCount, 0)
          const balance = { action: 'balance', id: grant } as const
          assert.deepEqual(await operator.manage(balance), { kind: 'balance', availableCents: 98 })
          await initial.local.stop()
          await initial.remote.stop()
          const restarted = await apps(true)
          const current = restarted.operator
          assert.equal((await order.replay(current)).state, 'acceptance_unknown')
          const next = await recoverOrder(restarted, site.sql, order.id)
          assert.equal(
            new Set(
              [initial.local, initial.remote, first, restarted.local, restarted.remote, next].map(
                ({ pid }) => pid,
              ),
            ).size,
            6,
          )
          assert.deepEqual(requests, [
            '/v3/appendix/user_data',
            '/v3/dataforseo_labs/google/keyword_overview/live',
          ])
          assert.equal((await order.detail(current)).metrics?.value.volume, 40)
          assert.equal((await order.cached(current)).maximumCents, 0)
          assert.deepEqual(await current.manage(balance), { kind: 'balance', availableCents: 98 })
          assert.equal((await site.sql.query('SELECT FROM billing.ledger_event')).rowCount, 0)
          const period = {
            organization: site.fixture.org,
            workspace: site.fixture.a,
            fromMs: Date.now() - 3_600_000,
            untilMs: Date.now() + 1_000,
          }
          const localInvoice = compareInvoice(
            Invoice.parse({ ...period, currency: 'USD', totalUsd: '0', items: [] }),
            await site.call({ action: 'check-invoice', email: 'owner@demo.example', ...period }),
          )
          assert.deepEqual(localInvoice.findings, [])
          assert.deepEqual(localInvoice.orders, [])
          await assert.rejects(
            site.call({ action: 'check-invoice', email: 'owner@demo.example', ...period, grant }),
            /Connect invoice scope mismatch/,
          )
          assert.deepEqual(
            (await site.sql.query('SELECT order_id,charged FROM billing.connect_receipt')).rows,
            [{ order_id: order.id, charged: 2 }],
          )
          assert.deepEqual(
            (
              await cloud.sql.query(
                "SELECT kind,cents FROM billing.ledger_event WHERE source='connect' ORDER BY kind",
              )
            ).rows,
            [
              { kind: 'capture', cents: 2 },
              { kind: 'reserve', cents: 2 },
            ],
          )

          // This time the supplier accepted the request but the relay lost its
          // response. Its minute timer has to observe the 90-second review delay.
          const interrupted = await purchase(current, 'abbruch', 'connect')
          const sender = await restarted.worker(false)
          await restarted.remote.crash()
          assert.equal(provider.recorded(), true)
          await sender.stop()
          assert.deepEqual(sender.actions, ['metrics'])
          assert.equal((await interrupted.replay()).state, 'acceptance_unknown')
          await restarted.local.stop()
          const pending = await cloud.sql.query(
            'SELECT state,maximum,next_review_at >= sent_at+90000 AS delayed FROM billing.connect_sale WHERE operation_id=$1 AND supplier_tag IS NOT NULL AND settled_at IS NULL',
            [interrupted.id],
          )
          assert.deepEqual(pending.rows, [{ state: 'sent', maximum: 2, delayed: true }])
          const recovery = await apps()
          const open =
            'SELECT FROM billing.connect_sale WHERE operation_id=$1 AND settled_at IS NULL AND next_review_at>=sent_at+90000'
          for (let i = 0; i < 5; i++) {
            recovery.remote.minute()
            await delay(100)
          }
          assert.equal((await cloud.sql.query(open, [interrupted.id])).rowCount, 1)
          assert.deepEqual(recovery.remote.actions, [])
          const passed = await cloud.sql.query(
            'UPDATE billing.connect_sale SET sent_at=sent_at-90000,next_review_at=next_review_at-90000 WHERE operation_id=$1 AND settled_at IS NULL',
            [interrupted.id],
          )
          assert.equal(passed.rowCount, 1)
          const deadline = AbortSignal.timeout(30000)
          for (;;) {
            recovery.remote.minute()
            const { rows } = await cloud.sql.query(
              "SELECT state,charged,receipt->>'costUsd' AS cost,settled_at >= sent_at+90000 AS delayed FROM billing.connect_sale WHERE operation_id=$1 AND settled_at IS NOT NULL",
              [interrupted.id],
            )
            if (rows.length) {
              assert.deepEqual(rows, [{ state: 'failed', charged: 0, cost: '0.01212', delayed: true }])
              break
            }
            await delay(100, undefined, { signal: deadline })
          }
          assert.deepEqual(recovery.remote.actions, ['/v3/dataforseo_labs/id_list'])
          await expireLease(site.sql, interrupted.id)
          const reconcile = await recovery.worker(false)
          await settled(site.sql, interrupted.id, 'failed', 2)
          await reconcile.stop()
          assert.deepEqual(reconcile.actions, ['status'])
          assert.equal((await interrupted.replay(recovery.operator)).chargedCents, 0)
          assert.equal((await interrupted.detail(recovery.operator)).metrics, null)
          assert.deepEqual(await recovery.operator.manage(balance), {
            kind: 'balance',
            availableCents: 98,
          })
          assert.deepEqual(requests.slice(2), [
            '/v3/appendix/user_data',
            '/v3/dataforseo_labs/google/keyword_overview/live',
            '/v3/dataforseo_labs/id_list',
          ])
        },
      ),
      t.test(
        'hosted Cloud over TLS releases a killed worker reservation after revocation and reconciles a refund',
        async () => {
          await using resources = new AsyncDisposableStack()
          const password = secret()
          const site = await cloudFixture(resources, password)
          const { cash, epoch, urls, bank, payment, org } = site
          const requests: string[] = []
          const provider = resources.use(await supplier(site.secret.account, requests))
          const app = await launch(resources, {
            role: 'app',
            serviceMode: 'cloud',
            epoch,
            config: site.secret.card,
            url: urls.app,
            auth: urls.auth,
          })
          const owner = await login(app.endpoint, site, password)
          await site.issue('wallet')
          assert.partialDeepStrictEqual(await ok(await owner.keywords('orders')), { enabled: false })
          const permission = await site.issue('app')
          assert.partialDeepStrictEqual(await ok(await owner.keywords('orders')), { enabled: true })
          const worker = (interrupt: boolean) =>
            launch(resources, {
              role: 'worker',
              serviceMode: 'cloud',
              epoch,
              config: site.secret,
              url: urls.worker,
              interrupt,
              target: provider.endpoint,
            })
          const wallet = async () =>
            (
              await cash.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
                org,
              ])
            ).rows[0] as unknown
          const done = await purchase(owner, 'Tulpen', 'cloud')
          const accepted = await worker(false)
          await settled(cash, done.id, 'completed', 1)
          await accepted.stop()
          assert.equal((await done.detail()).metrics?.value.volume, 40)
          assert.equal((await done.replay()).chargedCents, 2)
          assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
          const lost = await purchase(owner, 'abbruch', 'cloud')
          const aborted = await worker(true)
          await aborted.crash()
          assert.equal(provider.recorded(), true)
          assert.deepEqual(await wallet(), { balance: 998, reserved: 2 })
          assert.equal(await revokeSupplierContract(cash, epoch, permission), true)
          await expireLease(cash, lost.id)
          const review = await worker(false)
          await settled(cash, lost.id, 'blocked', 2)
          await review.stop()
          assert.equal(new Set([app.pid, accepted.pid, aborted.pid, review.pid]).size, 4)
          assert.deepEqual(review.actions, ['/v3/dataforseo_labs/id_list'])
          assert.equal(requests.filter((path) => path.endsWith('/live')).length, 2)
          assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
          assert.equal((await lost.replay()).chargedCents, 0)
          assert.equal((await lost.detail()).metrics, null)
          assert.equal((await done.detail()).metrics, null)
          assert.deepEqual(
            (
              await cash.query(
                "SELECT receipt->>'costUsd' AS cost FROM jobs.keyword_order WHERE id=$1",
                [lost.id],
              )
            ).rows,
            [{ cost: '0.01212' }],
          )

          const change = () => ({
            ...payment,
            id: randomUUID(),
            reference: randomUUID(),
            bookedAtMs: Date.now(),
            netCents: 500,
            grossCents: 595,
            taxCents: 95,
            feeCents: 0,
            basis: 'voluntary',
          })
          const hold = { ...change(), kind: 'hold' }
          await bank.record(hold)
          const refund = { ...change(), kind: 'refund', cumulativeGrossCents: 595, linked: hold.id }
          await assert.rejects(bank.record({ ...refund, linked: null }))
          await bank.record(refund)
          await bank.record(refund)
          assert.deepEqual(await wallet(), { balance: 498, reserved: 0 })
          const dispute = {
            ...change(),
            kind: 'chargeback',
            basis: 'dispute',
            cumulativeGrossCents: 1190,
          }
          await bank.record(dispute)
          assert.deepEqual(await wallet(), { balance: 0, reserved: 0 })
          type Entry = Pick<
            typeof payment,
            'kind' | 'reference' | 'grossCents' | 'feeCents' | 'bookedAtMs'
          >
          const statement = (entries: Entry[], closingCents: number) =>
            bank.statement({
              fromMs: payment.bookedAtMs,
              untilMs: Date.now() + 1,
              openingCents: 0,
              closingCents,
              entries: entries.map(({ kind, reference, grossCents, feeCents, bookedAtMs }) => ({
                kind,
                reference,
                grossCents,
                feeCents,
                bookedAtMs,
              })),
            })
          const changes = [payment, refund, dispute]
          const outstanding = await statement(changes, -23)
          assert.equal(outstanding.matched, true)
          assert.equal(outstanding.debtCents, 2)
          const restored = { ...change(), kind: 'reinstate', basis: 'dispute', linked: dispute.id }
          await bank.record(restored)
          assert.deepEqual(await wallet(), { balance: 498, reserved: 0 })
          const report = await statement([...changes, restored], 1190 - 23 - 595)
          assert.deepEqual(report.findings, [])
          assert.equal(report.matched, true)
          assert.equal(report.debtCents, 0)
        },
      ),
    ]),
  ),
)
