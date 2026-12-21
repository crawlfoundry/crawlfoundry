import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { keywordOrders as orders, openDatabase } from '@crawlfoundry/database'
import { migrate } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { hashPassword } from '@crawlfoundry/server/auth'
import { rateScope } from '../packages/core/src/keyword-quote.ts'
import { recordSupplierContract } from '../packages/database/src/supplier-contract.ts'
import { disposablePostgres } from '../tools/postgres.ts'
import { cloudBank } from './cloud-funding.ts'
import { metrics, clock, posted } from './keyword-supplier.ts'
import { priceReply } from './dataforseo-rates.ts'
export const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex')

export async function cloudFixture(resources: AsyncDisposableStack, password?: string) {
  const pg = resources.use(await disposablePostgres())
  const urls = await pg.developer(true)
  const epoch = randomUUID()
  const serviceMode = 'cloud'
  await migrate(urls.migrate, epoch, policy, { serviceMode })
  const { org, a, owner, foreignOrg } = await seed(
    urls.migrate,
    epoch,
    password ? { passwordHash: await hashPassword(password) } : {},
  )
  const cash = new Client({ connectionString: urls.migrate })
  await cash.connect()
  resources.defer(() => cash.end())
  await cash.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const app = await openDatabase({ url: urls.app, role: 'app', policy, epoch, serviceMode })
  resources.defer(() => app.close())
  const worker = await openDatabase({ url: urls.worker, role: 'worker', policy, epoch, serviceMode })
  resources.defer(() => worker.close())
  const origin = 'https://cloud.example.org'
  const account = { login: 'measure@example.org', password: randomUUID() }
  const card = {
    origin,
    epoch,
    approvedLoginHash: fingerprint(account.login),
    connectLoginHash: fingerprint('relay@example.org'),
    priceVersion: 2,
    riskLimitCents: 100,
    validUntil: Date.now() + 3600000,
    eurPerUsd: '1',
  }
  const secret = { card, account }
  const rates = cloudCard(card, origin, epoch)
  const { accountId } = rates
  const profile = rateScope(rates)
  const db = orders.withProfile(app, profile, 'cloud')
  const bank = cloudBank(urls.migrate, {
    organization: org,
    workspace: a,
    epoch,
    accountId,
    priceVersion: 2,
  })
  await bank.approve()
  const payment = bank.payment()
  await bank.credit(payment)
  const issue = (channel: 'wallet' | 'app', recipient = channel === 'wallet' ? org : a) =>
    recordSupplierContract(
      cash,
      {
        mode: 'cloud',
        epoch,
        organizationId: org,
        workspaceId: a,
        accountHash: profile,
        recipient,
        channel,
        product: 'keywordMetrics',
        supplier: 'dataforseo',
        reference: randomUUID(),
        expiresAt: Date.now() + 3600000,
      },
      fingerprint(randomUUID()),
    )
  return {
    urls,
    payment,
    app,
    worker,
    db,
    cash,
    rates,
    org,
    owner,
    a,
    foreignOrg,
    epoch,
    profile,
    bank,
    issue,
    secret,
    origin,
  }
}

export function simulatedSupplier(requests: string[], crash: () => void) {
  let receipt = ''
  const send: Transport = (req) => {
    const path = new URL(req.url).pathname
    requests.push(path)
    if (path.endsWith('/user_data')) return Promise.resolve(priceReply())
    if (path.endsWith('/id_list')) return Promise.resolve(receipt)
    const [item] = posted(req)
    if (
      item?.keywords?.some((k) => k === 'verlust' || k === 'verlust nach widerruf') ||
      item?.keywords?.includes('abbruch')
    ) {
      const ok = { status_code: 20000, cost: 0 }
      const row = {
        id: randomUUID(),
        url: path.slice(1),
        status: '20000',
        cost: 0.01212,
        datetime_posted: clock(),
        metadata: { api: 'dataforseo_labs', function: 'keyword_overview', se_type: 'google', ...item },
      }
      receipt = JSON.stringify({
        ...ok,
        tasks_count: 1,
        tasks_error: 0,
        tasks: [
          {
            ...ok,
            path: ['v3', 'dataforseo_labs', 'id_list'],
            result_count: 1,
            result: [row],
          },
        ],
      })
      if (item.keywords.includes('abbruch')) {
        crash()
        return Promise.resolve(metrics(req, { cost: 0.01212 }))
      }
      return Promise.reject(new Error('Lost supplier response'))
    }
    return Promise.resolve(
      metrics(req, item?.keywords?.length === 20 ? { cost: 0.01428, omit: 0 } : { cost: 0.01212 }),
    )
  }
  return send
}

// Advance only the disposable local lease and retry clock. Preserve the
// original sent timestamp, order ID, tags and acceptance state.
export async function expireLease(db: Client, id: string) {
  const result = await db.query(
    "UPDATE jobs.keyword_order SET lease_until=1,next_check_at=1 WHERE id=$1 AND sent_at IS NOT NULL AND state='acceptance_unknown' AND settled_at IS NULL RETURNING generation",
    [id],
  )
  assert.deepEqual(result.rows, [{ generation: 1 }])
}
