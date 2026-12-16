import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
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
  serp10: '0.0119',
  serp100: '0.1',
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
      rates,
      worker,
      [Symbol.asyncDispose]: () => resources.disposeAsync(),
    }
  } catch (error) {
    await resources.disposeAsync()
    throw error
  }
}
