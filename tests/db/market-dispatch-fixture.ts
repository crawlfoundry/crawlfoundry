// Purchases of a direct supplier account, answered by a synthetic supplier.
import { randomUUID } from 'node:crypto'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { OrderBundle } from '@crawlfoundry/contracts/market-orders'
import { buyMarket, keywordOrderService, quoteMarket } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import type { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import type { Transport } from '@crawlfoundry/core/providers'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { accountPace } from '../../packages/core/src/providers/dataforseo-client.ts'
import { priceReply } from '../dataforseo-rates.ts'
import type { TestSystem } from '../setup.ts'
import { market } from './market-channel-fixture.ts'

accountPace.sleep = () => Promise.resolve()
export const today = () => new Date().toISOString().slice(0, 10)
export const limited = JSON.stringify({ status_code: 40202, cost: 0, tasks: [] })
export const outage = JSON.stringify({ status_code: 50000, cost: 0, tasks: [] })

export async function order(
  t: Pick<TestSystem, 'app' | 'fixture'>,
  config: MarketSupplier,
  domain: string,
  bundle?: OrderBundle,
) {
  const { a, owner } = t.fixture
  const day = today()
  const selection = MarketSelection.parse({
    domain,
    kind: 'domainSnapshot',
    from: day,
    to: day,
    page: 1,
    market,
  })
  const q = await quoteMarket(t.app, owner, a, { selection, refresh: false }, config)
  await buyMarket(
    t.app,
    owner,
    a,
    {
      id: q.id,
      confirmed: true,
      maximumCents: q.maximumCents,
      priceVersion: q.priceVersion,
      externalUsd: q.pricing?.externalUsd,
      bundle,
    },
    config,
  )
  return q.id
}

export async function orderKeyword(
  t: Pick<TestSystem, 'admin' | 'app' | 'fixture'>,
  config: MarketSupplier,
  phrase: string,
) {
  const { a, owner } = t.fixture
  const id = KeywordId.parse(randomUUID())
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,
       source,tracked,lists,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'DE','de','mobile','google','','manual',true,'{}',$4,$4)`,
    [a, id, phrase, Date.now()],
  )
  const service = keywordOrderService(t.app, keywordSource(config)?.rates)
  const quote = await service.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    targets: [{ id, version: 0 }],
    fresh: true,
  })
  await service.admit(owner, a, randomUUID(), {
    id: quote.id,
    maximumCents: quote.maximumCents,
    externalUsd: quote.externalUsd,
    priceVersion: quote.priceVersion,
    confirmed: true,
  })
}

function answer(url: string, body = '[]') {
  const [task] = JSON.parse(body) as [Record<string, unknown> & { target: string }]
  const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
  const item = {
    se_type: 'google',
    keyword_data: { ...scope, keyword: 'Sportschuhe' },
    ranked_serp_element: {
      se_type: 'google',
      is_lost: false,
      serp_item: {
        se_type: 'google',
        type: 'organic',
        rank_group: 4,
        domain: task.target,
        url: 'https://' + task.target + '/shop',
      },
    },
  }
  return JSON.stringify({
    status_code: 20000,
    cost: 0.01212,
    tasks_count: 1,
    tasks_error: 0,
    tasks: [
      {
        id: randomUUID(),
        cost: 0.01212,
        status_code: 20000,
        path: new URL(url).pathname.slice(1).split('/'),
        data: { api: 'dataforseo_labs', function: 'ranked_keywords', se_type: 'google', ...task },
        result_count: 1,
        result: [{ target: task.target, total_count: 1, items_count: 1, ...scope, items: [item] }],
      },
    ],
  })
}
export function supplier(check: () => string = () => priceReply()) {
  const bought: string[] = []
  const send: Transport = ({ url, body }) => {
    if (url.endsWith('/appendix/user_data')) return Promise.resolve(check())
    bought.push((JSON.parse(body ?? '[]') as [{ target: string }])[0].target)
    return Promise.resolve(answer(url, body))
  }
  return { bought, send }
}
export const rows = async (t: Pick<TestSystem, 'admin'>) =>
  (
    await t.admin.query<{ id: string; state: string; failure: string | null; sent: boolean }>(
      `SELECT id,state,failure,sent_at IS NOT NULL AS sent FROM jobs.market_order
       WHERE accepted_at IS NOT NULL ORDER BY accepted_at,id`,
    )
  ).rows
export const row = async (t: Pick<TestSystem, 'admin'>, id: string) =>
  (await rows(t)).find((r) => r.id === id)
// Whoever ordered leaves the organization or comes back.
export const member = ({ admin, fixture }: Pick<TestSystem, 'admin' | 'fixture'>, active: boolean) =>
  admin.query('UPDATE app.membership SET active=$3 WHERE user_id=$1 AND organization_id=$2', [
    fixture.owner.subject,
    fixture.org,
    active,
  ])
// Lets time pass for every open order without waiting for it.
export const pass = (t: Pick<TestSystem, 'admin'>, ms: number) =>
  t.admin.query(
    `UPDATE jobs.market_order SET created_at=created_at-$1::bigint,accepted_at=accepted_at-$1::bigint,
       expires_at=expires_at-$1::bigint,next_check_at=1 WHERE settled_at IS NULL AND accepted_at IS NOT NULL`,
    [ms],
  )
// The next try of a supplier outage and every waiting order are due now.
export async function retry({ admin }: Pick<TestSystem, 'admin'>) {
  await admin.query('UPDATE jobs.supplier_pause SET until=1 WHERE ended_at IS NULL')
  await admin.query('UPDATE jobs.market_order SET next_check_at=1 WHERE settled_at IS NULL')
  await admin.query(
    'UPDATE jobs.keyword_order SET next_check_at=1 WHERE settled_at IS NULL AND accepted_at IS NOT NULL',
  )
}
export const run = (
  worker: Awaited<ReturnType<TestSystem['worker']>>,
  config: MarketSupplier,
  send: Transport,
  stop = new AbortController().signal,
) => marketProcessor(worker, stop, { config, send })
