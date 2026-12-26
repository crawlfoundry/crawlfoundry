import type { PlainTexts, Prepared } from './prepared.ts'

const own = 'the address of the own website, checked against its host'
export const plainTexts: PlainTexts = {
  'search_console.bing': { 'connection.address': own },
  'search_console.bing_sync': { address: own },
}
// A connected website with two weeks at Bing. Nothing here can sign in, so a fetch says so.
export async function prepare({ admin, site }: Prepared) {
  await admin.query(
    `INSERT INTO data.bing_site(workspace_id,address,linked_at,attempted_at,fetched_at,links)
    VALUES($1,'https://garten.example/',$2,$2,$2,
      '[{"path":"/rosen","links":14,"from":[{"url":"https://verein.example/","anchor":"Rosen"}]}]')
    ON CONFLICT(workspace_id) DO NOTHING`,
    [site, Date.now() - 86400000],
  )
  await admin.query(
    `INSERT INTO data.bing_day(workspace_id,day,clicks,impressions,indexed,links,crawled,errors,blocked)
    SELECT $1,current_date-v,3,40,120,34,50,2,1 FROM generate_series(1,60) v ON CONFLICT DO NOTHING`,
    [site],
  )
  await admin.query(
    `INSERT INTO data.bing_row(workspace_id,kind,week,name,clicks,impressions,position)
    SELECT $1,k.kind,current_date-7*v,k.name,3,40,4 FROM generate_series(1,2) v,
      (VALUES('query','rosen schneiden'),('page','/rosen')) k(kind,name) ON CONFLICT DO NOTHING`,
    [site],
  )
}
