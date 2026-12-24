import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { AutomationRunRecord, AutomationSchedule } from '@crawlfoundry/contracts/automation'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import {
  KeywordQuote,
  type RateCard,
  type QuoteRequest,
  type KeywordQuote as Quote,
} from '@crawlfoundry/contracts/keyword-orders'
import { policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { local, type Local } from '../tools/local.ts'
import { featureClient, ok } from './features.ts'

export const exampleRates = (options: Partial<RateCard> = {}): RateCard => ({
  accountId: randomUUID(),
  channel: 'cloud',
  simulated: true,
  priceVersion: 1,
  validUntil: Date.now() + 3600000,
  riskLimitCents: 10000,
  eurPerUsd: '1',
  metricsBase: '0.01',
  metricsEach: '0.005',
  // With the protection of one page a Top 10 check costs 0.0119 and a Top 100 check 0.1.
  serp10: '0.00595',
  serp100: '0.09405',
  ...options,
})
export const confirmation = ({ id, priceVersion, maximumCents, externalUsd }: Quote) => ({
  id,
  priceVersion,
  maximumCents,
  externalUsd,
  confirmed: true as const,
})
export async function orderFixture(rates = exampleRates(), existingSite?: Local) {
  const resources = new AsyncDisposableStack()
  try {
    const site =
      existingSite ?? resources.use(await local({ worker: false, providers: { keywordRates: rates } }))
    const db = new Client({ connectionString: site.urls.migrate })
    await db.connect()
    resources.defer(() => db.end())
    if (!rates.connectTest && rates.channel !== 'selfhost')
      await db.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [
        site.fixture.org,
      ])
    const user = await featureClient(site, 'owner')
    const add = async (phrases: string[], device = 'mobile') => {
      const { ids } = MutationResult.parse(
        await ok(
          await user.call('keywords/import', {
            market: 'DE',
            language: 'de',
            device,
            engine: 'google',
            location: null,
            source: 'manual',
            list: null,
            maximumCents: 0,
            tracked: true,
            entries: phrases.map((phrase) => ({ phrase, topic: null })),
          }),
        ),
      )
      return ids.map((id) => ({ id, version: 0 }))
    }
    const offer = async (targets: QuoteRequest['targets'], config: Partial<QuoteRequest> = {}) =>
      KeywordQuote.parse(
        await ok(
          await user.call('keywords/quotes', {
            kind: 'metrics',
            depth: null,
            fresh: false,
            targets,
            ...config,
          }),
        ),
      )
    const order = (q: Quote, key = randomUUID()) =>
      user.call('keywords/orders', confirmation(q), site.fixture.a, { 'Idempotency-Key': key })
    // Repeated rankings: a shared schedule for chosen keywords, then one run started by hand.
    const schedule = async (keywordIds: string[], capPerRunCents: number, depth: 10 | 100 = 10) =>
      AutomationSchedule.parse(
        await ok(
          await user.call('automation/schedules', {
            toolKind: 'tracking',
            name: 'Rankings',
            scope: {
              kind: 'tracking',
              depth,
              filter: 'selected',
              keywordIds,
              fresh: true,
              protect: true,
            },
            rhythm: {
              frequency: 'weekly',
              weekdays: [1],
              timeOfDay: '07:00',
              timezone: 'UTC',
              startDate: new Date().toISOString().slice(0, 10),
            },
            capPerRunCents,
            capPerMonthCents: capPerRunCents * 5,
          }),
        ),
      )
    const runSchedule = async (id: string) =>
      AutomationRunRecord.parse(await ok(await user.call('automation/schedules/' + id + '/run', {})))
    const worker = async () => {
      const db = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
      resources.defer(() => db.close())
      return db
    }
    return {
      site,
      db,
      user,
      add,
      offer,
      order,
      schedule,
      runSchedule,
      rates,
      worker,
      [Symbol.asyncDispose]: () => resources.disposeAsync(),
    }
  } catch (error) {
    await resources.disposeAsync()
    throw error
  }
}
