import { randomUUID } from 'node:crypto'
import { bulkSample } from '@crawlfoundry/contracts/agent/bulk-checks'
import { sample } from '@crawlfoundry/contracts/agent/domains'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { trashService } from '@crawlfoundry/core'
import { buy, date, keyword, ranked } from '../db/market-lists-fixture.ts'
import type { Prepared } from './prepared.ts'

const months = (first: number, reportDay: string) =>
  Array.from({ length: 6 }, (_, i) => {
    const day = new Date(reportDay)
    day.setUTCDate(1)
    day.setUTCMonth(day.getUTCMonth() - 6 + i)
    const organic = { keywords: 40 + i * 5, traffic: first + i * 100, pos1: 2, pos2_3: 3, pos4_10: 9 }
    return { month: day.toISOString().slice(0, 10), organic }
  })
const report = (type: string, rows: object[]) => ({ delivery: 'purchase', report: { type, rows } })

// Texts of an answer that no website and no stranger writes, by capability and path
// (untrusted.test.ts).
const host = 'a host name, which holds no sentence'
const label = 'the domain and the day of the list'
const note = 'a sentence this server writes'
export const plainTexts: Record<string, Record<string, string>> = {
  'domains.status': { 'parts.rival': host },
  'domains.keywords': { 'items.rival': host, note },
  'domains.page_keywords': { 'items.rival': host, note },
  'domains.pages': { note },
  'domains.overview': { note },
  'domains.keyword_history': { phrase: 'what this call itself sent' },
  'domains.timeline': { 'items.rival': host },
  'domains.snapshots': { 'items.rival': host },
  'domains.snapshot': { 'snapshot.rival': host },
  'domains.compare': { unknown: host },
  'domains.list': { 'items.markets': 'a country and a language code' },
  'domains.delete_snapshot': { label },
  'domains.restore_snapshot': { label },
}

// Evaluations of many domains and pages with their current figures.
async function checks({ admin, app, owner, site }: Prepared) {
  const at = Date.now() - 3_600_000
  const order = randomUUID()
  const targets = [bulkSample.target, 'https://garten.auditfixture/ratgeber', 'holzhof.auditfixture']
  const { number, spare, deleted } = bulkSample
  for (const [n, name] of [
    [number, 'Linkpartner'],
    [spare, null],
    [deleted, 'Alte Liste'],
  ] as const)
    await admin.query(
      `INSERT INTO data.target_check(workspace_id,number,name,market,language,figures,targets,created_at)
       VALUES($1,$2,$3,'DE','de','{search,authority}',$4,$5)`,
      [site, n, name, targets, at + n],
    )
  for (const [i, target] of targets.entries())
    await admin.query(
      `INSERT INTO data.target_value(workspace_id,order_id,figure,target,market,language,measured_at,value,extra)
       VALUES($1,$2,'search',$3,'DE','de',$4,$5,$6),($1,$2,'authority',$3,'','',$4,$7,NULL)`,
      [site, order, target, at, 1200 - i * 400, 90 - i * 10, 40 - i],
    )
  await trashService(app).put(owner, site, { kind: 'domains.check', items: [String(deleted)] })
}
export async function prepare(prepared: Prepared) {
  await checks(prepared)
  const { admin, app, owner, site } = prepared
  const t = { admin }
  await domainProfileService(app).open(owner, site, { domain: sample.domain, surface: 'domainOverview' })
  const moebel = { path: '/moebel/' }
  await buy(
    ...([t, site, 'domainSnapshot', 80] as const),
    ranked([
      keyword(sample.phrase, 9, 80, moebel),
      keyword('gartenbank holz', 7, 60, moebel),
      keyword('sonnenschirm', 14, 5),
    ]),
  )
  await buy(
    ...([t, site, 'domainSnapshot', 2] as const),
    ranked([
      keyword(sample.phrase, 6, 140, moebel),
      keyword('gartenbank holz', 12, 20, moebel),
      keyword('rasen säen', 4, 90),
    ]),
    { id: sample.snapshot },
  )
  await buy(
    ...([t, site, 'domainReport', 2] as const),
    report('totals', [{ organic: { keywords: 65, traffic: 900, trafficValueUsd: 310, pos1: 2 } }]),
  )
  const age = 2
  await buy(t, site, 'domainReport', age, report('history', months(400, date(age))))
  await buy(
    ...([t, site, 'domainReport', 2] as const),
    report('pages', [
      { url: sample.page, organic: { keywords: 21, traffic: 420, pos4_10: 6 } },
      { url: 'https://garten.example/rasen', organic: { keywords: 8, traffic: 130, pos4_10: 2 } },
    ]),
  )
  await buy(
    ...([t, site, 'domainReport', 2] as const),
    report('rivals', [
      {
        ...{ domain: 'radhaus.example', intersections: 14, averagePosition: 12 },
        full: { organic: { keywords: 90, traffic: 1200 } },
      },
    ]),
  )
  const other = { ...ranked([keyword('gartenzaun', 8, 12)]), depth: 20 }
  await buy(t, site, 'domainSnapshot', 120, other, { id: sample.removable })
  await buy(t, site, 'domainSnapshot', 150, other, { id: sample.trashed })
  await trashService(app).put(owner, site, { kind: 'domains.snapshot', items: [sample.trashed] })
}
