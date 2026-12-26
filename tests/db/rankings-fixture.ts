import { randomUUID } from 'node:crypto'
import type { ImportKeywords, KeywordId } from '@crawlfoundry/contracts/keywords'
import type { TestSystem } from '../setup.ts'

const day = 86400000
export const today = Math.floor(Date.now() / day)
export const iso = (n: number) => new Date(n * day).toISOString().slice(0, 10)
export const at = (n: number, hour = 6) => n * day + hour * 3600000
export const page = (path: string) => `https://garten.example/${path}`
export const keywords = (entries: ImportKeywords['entries'], list: ImportKeywords['list'] = 'Kern') =>
  ({
    entries,
    tracked: true,
    maximumCents: 0,
    source: 'manual',
    list,
    market: 'DE',
    language: 'de',
    engine: 'google',
    device: 'desktop',
    location: null,
  }) satisfies ImportKeywords

export async function partialTrackingOrder(
  t: Pick<TestSystem, 'fixture' | 'admin' | 'epoch'>,
  ids: KeywordId[],
  acceptedAt: number,
) {
  const { a, org, customerA, owner } = t.fixture
  const order = randomUUID()
  const items = ids.map((id) => ({ id, version: 0, unit: id, measuredAt: null }))
  await t.admin.query(
    `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,
        created_at,expires_at,accepted_at,generation,settled_at,charged)
       VALUES ($1,$2,$3,$4,$5,$6,repeat('a',64),repeat('b',64),repeat('c',64),repeat('d',64),$7,'partial',
        5,1,1,$8::bigint,$8::bigint+300000,$8::bigint,3,$8::bigint+600000,3)`,
    [
      order,
      a,
      org,
      customerA,
      t.epoch,
      owner.subject,
      { quote: { kind: 'tracking', depth: 100, items } },
      acceptedAt,
    ],
  )
  return { order, items }
}
