import { sample } from '@crawlfoundry/contracts/agent/competitors'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { buy, gap, keyword, openActions, ranked } from '../db/market-lists-fixture.ts'
import type { Prepared } from './prepared.ts'

// Texts of an answer that no website and no stranger writes, by capability and path
// (untrusted.test.ts).
const host = 'a host name, which holds no sentence'
export const plainTexts: Record<string, Record<string, string>> = {
  'competitors.topics': { 'items.top10': host },
  'competitors.keywords': { 'items.rivals': host },
  'competitors.duel': { a: host, b: host },
  'competitors.keyword_gaps': { unknown: host, note: 'a sentence this server writes' },
  'competitors.link_gaps': { unknown: host, 'items.rivals': host },
}

export async function prepare({ admin, app, owner, site }: Prepared) {
  const t = { admin }
  await openActions(t)
  const pool = competitorPoolService(app)
  for (const [domain, label] of [
    [sample.rival, 'Radhaus'],
    [sample.removable, 'Alter Laden'],
  ] as const)
    await pool.change(owner, site, { domain, state: 'confirmed', label })
  const now = Date.now()
  await admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,keywords,shared,top10,overlap,visibility,seen_day,created_at,updated_at)
     VALUES($1,$2,'suggested','{tracking}',3,2,1,20,12,$3,$4,$4)`,
    [site, sample.suggested, Math.floor(now / 86400000), now],
  )
  await buy(
    ...([t, site, 'domainReport', 4] as const),
    gap(sample.rival, [
      [sample.gap, 4, 900],
      ['hochbeet bauen', 7, 400],
    ]),
  )
  await buy(t, site, 'domainSnapshot', 4, {
    ...ranked([
      keyword('gartenmöbel kaufen', 3, 300, { host: sample.rival }),
      keyword('rasen säen', 15, 10, { host: sample.rival }),
    ]),
    domain: sample.rival,
  })
  await buy(t, site, 'linkReport', 4, {
    delivery: 'purchase',
    report: {
      ...{ type: 'linkGap', rival: sample.rival },
      rows: [
        { domain: sample.linkGap, links: 4, rank: 420, spam: 3 },
        { domain: 'verzeichnis.example', links: 90, rank: 130 },
      ],
    },
  })
}
