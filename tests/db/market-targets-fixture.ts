// Saved lists of a folder, page or host name, stored the way the worker leaves them.
import { randomUUID } from 'node:crypto'
import type { MarketTarget } from '@crawlfoundry/contracts/market-target'
import { digest } from '@crawlfoundry/core'
import type { TestSystem } from '../setup.ts'
import { market, marketReceipt } from './market-channel-fixture.ts'

export const date = (ago = 0) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10)
export const folder = (path: string): MarketTarget => ({ scope: 'folder', path })
export type TargetType = 'targetKeywords' | 'targetPages' | 'targetReferrers' | 'targetLinks'
export const isLinks = (type: string) => type === 'targetReferrers' || type === 'targetLinks'

export async function saveBody(
  t: Pick<TestSystem, 'admin'>,
  site: string,
  kind: string,
  ago: number,
  body: object,
) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Fixture',$4,$5,$6,$6)`,
    [
      site,
      id,
      kind,
      JSON.stringify({
        kind,
        domain: 'garten.example',
        date: date(ago),
        market,
        partial: false,
        source: 'Fixture',
        ...body,
      }),
      digest(id),
      Date.now() - ago * 86400000,
    ],
  )
  return id
}
// An excerpt with one row inside the target. `simulated: false` is a purchase nobody else
// may read without a release.
export async function saveTarget(
  t: TestSystem,
  type: TargetType,
  target: MarketTarget,
  {
    ago = 0,
    site = t.fixture.a,
    simulated = true,
  }: { ago?: number; site?: string; simulated?: boolean } = {},
) {
  const url = 'https://garten.example' + (target.path === '/' ? '' : target.path) + '/a'
  const row = isLinks(type)
    ? { from: 'https://quelle.example/', to: url, follow: null, anchor: null, first: null, lost: null }
    : type === 'targetPages'
      ? { url, organic: { keywords: 1, traffic: 1 } }
      : { phrase: 'rosen', organic: [{ position: 4, url }] }
  const id = await saveBody(t, site, isLinks(type) ? 'targetLinkReport' : 'targetReport', ago, {
    delivery: 'purchase',
    partial: true,
    total: 90,
    report: { type, target, rows: [row] },
  })
  await marketReceipt(t, site, id, simulated)
  return id
}
// Only the worker stores purchased lists.
export async function openDocuments({ admin }: Pick<TestSystem, 'admin'>) {
  await admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
}
