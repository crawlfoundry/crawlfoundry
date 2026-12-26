import { comparisonSample } from '@crawlfoundry/contracts/agent/site-comparison'
import { trashService } from '@crawlfoundry/core'
import type { PlainTexts, Prepared } from './prepared.ts'

const origin = 'the host of the website or of a confirmed competitor'
const license = 'a line this server writes'
const file = {
  'file.address': 'an address this server builds',
  'file.content': 'the key this server made',
}
export const plainTexts: PlainTexts = {
  'audit.chrome_speed': { address: origin, license },
  'audit.chrome_speed_compare': { 'items.address': origin, 'items.domain': origin, license },
  'audit.chrome_speed_pages': { license },
  'audit.chrome_speed_update': { 'devices.address': origin, 'items.domain': origin },
  'audit.site_comparison': { 'items.domain': origin },
  'audit.index_now': file,
  'audit.index_now_check': file,
}
// One course of phones, as if it had been fetched, and three finished comparisons of the start page.
// The update runs without a key.
export async function prepare({ admin, app, owner, site }: Prepared) {
  await admin.query(
    `WITH s AS (INSERT INTO data.chrome_speed(workspace_id,host,device,origin,checked_at)
      SELECT id,domain,'phone','https://'||domain,$2 FROM app.workspace WHERE id=$1 RETURNING id)
    INSERT INTO data.chrome_speed_week SELECT s.id,current_date-30-7*v,current_date-3-7*v,'{"lcp":[2400,800,50]}'
    FROM s,generate_series(0,2) v`,
    [site, Date.now()],
  )
  const { deleted } = comparisonSample
  await admin.query(
    `WITH c AS (INSERT INTO data.site_comparison(id,workspace_id,epoch,actor,state,created_at,finished_at)
      SELECT v,$1,gen_random_uuid(),'fixture','complete',$3,$3 FROM unnest($2::uuid[]) v RETURNING id)
    INSERT INTO data.site_comparison_page(comparison_id,place,host,url,source,state,status,facts,due_at,checked_at)
    SELECT c.id,0,s.domain,'https://'||s.domain||'/','home','read',200,$4,$3,$3 FROM c,app.workspace s WHERE s.id=$1`,
    [
      ...[site, Object.values(comparisonSample), Date.now() - 60_000],
      JSON.stringify({
        ...{ ms: 240, bytes: 18_000, scripts: 3, styles: 1, images: 5, missingAlt: 1, titles: 1 },
        ...{ descriptions: 0, headings: 1, structured: 1, noindex: false },
        rules: ['alt_missing', 'description_missing'],
      }),
    ],
  )
  await trashService(app).put(owner, site, { kind: 'audit.comparison', items: [deleted] })
}
