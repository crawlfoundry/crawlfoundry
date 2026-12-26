import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import type { Database, Principal } from '@crawlfoundry/database'
import type { KeywordId, SerpType } from '@crawlfoundry/contracts/keywords'
import { importKeywords } from '@crawlfoundry/core'
import { at, iso, today } from './db/rankings-fixture.ts'

// Stored website checks, Search Console rows and measurements around losses, written directly.
export type LossSystem = {
  admin: Client
  epoch: string
  fixture: { a: string; org: string; customerA: string }
}

export type CheckedPage = {
  path: string
  status?: number
  facts?: object
  issues?: string[]
  incoming?: number
}
let number = 900
// A finished website check.
export async function check(t: LossSystem, day: number, pages: CheckedPage[], coverage = 'complete') {
  const { a } = t.fixture
  const [op, audit] = [randomUUID(), randomUUID()]
  const tables = ['jobs.operation', 'data.audit', 'data.url_ref', 'data.audit_page']
  for (const name of tables) await t.admin.query(`ALTER TABLE ${name} DISABLE TRIGGER USER`)
  await t.admin.query(
    `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,result_id,price_version,access_revision,number)
     SELECT $1,organization_id,id,customer_id,'test','{}',1,'completed',$2,1,'stamp',$4 FROM app.workspace WHERE id=$3`,
    [op, audit, a, ++number],
  )
  await t.admin.query(
    `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,coverage,source,next_action,number)
     SELECT $1,id,$2,$4,domain,$7,500,$5,0,$6,'http','repeat_audit',$7 FROM app.workspace WHERE id=$3`,
    [audit, op, a, at(day), pages.length, coverage, number],
  )
  for (const [n, { path, status = 200, facts = {}, issues = [], incoming = 0 }] of pages.entries()) {
    await t.admin.query(
      `INSERT INTO data.url_ref(workspace_id,id,normalization,path,host)
       SELECT $1,$2,1,$3,0 WHERE NOT EXISTS(SELECT FROM data.url_ref WHERE workspace_id=$1 AND path=$3)`,
      [a, randomUUID(), path],
    )
    await t.admin.query(
      `INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       SELECT $1,$2,id,$4,$5,$6,$7,$8,0 FROM data.url_ref WHERE workspace_id=$1 AND path=$3`,
      [a, audit, path, n, status, JSON.stringify(facts), issues, incoming],
    )
  }
  for (const name of tables) await t.admin.query(`ALTER TABLE ${name} ENABLE TRIGGER USER`)
  return audit
}

type SearchRow = {
  dimension: 'page' | 'query'
  key: string
  impressions: [before: number, after: number]
  clicks?: [before: number, after: number]
}
// Search Console as it is stored after the first read: a report, but not the rows of every query.
export async function searchReport(t: LossSystem, from: number, rows: SearchRow[]) {
  const { a, org, customerA } = t.fixture
  const value = (clicks: number, impressions: number, position: number | null) => ({
    ...{ clicks, impressions, position },
  })
  const group = (dimension: SearchRow['dimension']) =>
    rows
      .filter((row) => row.dimension === dimension)
      .map(({ key, impressions, clicks = [9, 1] }) => ({
        ...{ name: key, ...value(clicks[1], impressions[1], 12.5) },
        previous: value(clicks[0], impressions[0], 3.5),
      }))
  const part = (first: number) => ({
    ...{ period: { from: iso(first), to: iso(first + 27) }, values: value(0, 0, null), days: [] },
  })
  const report = {
    ...{ kind: 'search', current: part(from), previous: part(from - 28) },
    groups: { query: group('query'), page: group('page') },
  }
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
      provider,target,label,sealed,fingerprint,created_at,fetched_at,snapshot)
     VALUES($1,$2,$3,'googleSearch',$4,$5,'gsc','sc-domain:x','Search Console',repeat('x',48),repeat('a',64),1,$6,$7)`,
    [a, org, customerA, id, t.epoch, Date.now(), report],
  )
  return id
}
// Two periods of 28 days, the later one from this day.
export async function searchRows(t: LossSystem, from: number, rows: SearchRow[]) {
  const { a, org, customerA } = t.fixture
  const [source, set] = [randomUUID(), randomUUID()]
  await t.admin.query(
    `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
      provider,target,label,sealed,fingerprint,created_at,fetched_at,snapshot)
     VALUES($1,$2,$3,'googleSearch',$4,$5,'gsc','sc-domain:x','Search Console',repeat('x',48),repeat('a',64),1,$6,'{}')`,
    [a, org, customerA, source, t.epoch, Date.now()],
  )
  await t.admin.query(
    `INSERT INTO data.search_row_set(id,workspace_id,organization_id,source_id,span,period_from,period_to,previous_from,previous_to,fetched_at,state)
     VALUES($1,$2,$3,$4,28,$5,$6,$7,$8,$9,'active')`,
    [set, a, org, source, iso(from), iso(from + 27), iso(from - 28), iso(from - 1), Date.now()],
  )
  for (const { dimension, key, impressions, clicks = [9, 1] } of rows)
    await t.admin.query(
      `INSERT INTO data.search_row(run_id,workspace_id,dimension,key,page,clicks,impressions,position,prev_clicks,prev_impressions,prev_position)
       VALUES($1,$2,$3,$4,'',$5,$6,12.5,$7,$8,3.5)`,
      [set, a, dimension, key, clicks[1], impressions[1], clicks[0], impressions[0]],
    )
}

type Measured = {
  id: string
  day: number
  position: number | null
  page: string
  // Other websites by place. The rest of the list is filled up.
  rivals?: Record<number, string>
  types?: SerpType[]
  // No result list is stored, only the own place.
  bare?: boolean
}
const depth = 20
const fillers = [
  ...['gartenfreund', 'gruenwerk', 'beetplan', 'naturgarten', 'saatgut-info', 'erdreich', 'gartenlust'],
  ...['blattwerk', 'pflanzwelt', 'gartenrat', 'landleben', 'hofgarten', 'gartenpost', 'wurzelwerk'],
]
// The own website leaves its place to the ones below it, as in a real list.
function websites(own: number | null, rivals: Record<number, string>) {
  let next = 0
  return Array.from({ length: depth }, (_, i) =>
    i + 1 === own ? null : (rivals[i + 1] ?? `${fillers[next++] ?? 'seite-' + next}.example`),
  )
}
async function measurements(t: LossSystem, list: Measured[], site = t.fixture.a) {
  const rows = list.map(({ id, day, position, page, rivals = {}, types = ['images'], bare }) => ({
    ...{ keyword: id, at: at(day), position, page },
    value: {
      ...{ depth, types },
      results: (bare ? [] : websites(position, rivals)).map((host, i) => ({
        ...{ absolute: i + 1, organic: i + 1, title: null },
        url: host ? `https://${host}/` : page,
      })),
    },
  }))
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute,landing)
     SELECT $1,r.keyword,'serp','manual',r.at,r.value,$3,r.position,r.position,CASE WHEN r.position IS NOT NULL THEN r.page END
     FROM jsonb_to_recordset($2) r(keyword uuid,at bigint,value jsonb,position int,page text) ORDER BY r.at`,
    [site, JSON.stringify(rows), depth],
  )
}

const names = [
  ...['regentonne 300 l', 'komposter kaufen', 'rasen vertikutieren', 'obstbaum pflanzen'],
  ...['tomaten vorziehen', 'kräuterspirale bauen', 'gartenhaus streichen', 'teich winterfest machen'],
  ...['laub kompostieren', 'erdbeeren pflanzen', 'zaun setzen anleitung', 'unkraut fugen entfernen'],
  ...['lavendel schneiden', 'hortensien düngen', 'beet umranden ideen', 'gartenweg anlegen'],
  ...['vogeltränke selber bauen', 'zwiebeln stecken', 'rasensamen nachsäen', 'gemüsebeet planen'],
]
// Keywords that kept their place, so the losses are no matter of the whole website.
const stable = Array.from({ length: 62 }, (_, i) => `gartentipp ${i + 1}`)
const imported = (app: Database, owner: Principal, site: string, phrases: readonly string[]) =>
  importKeywords(app, owner, site as never, {
    entries: phrases.map((phrase) => ({ phrase, topic: null })),
    ...{ tracked: true, maximumCents: 0, source: 'manual', list: 'Kern', market: 'DE' },
    ...{ language: 'de', engine: 'google', device: 'desktop', location: null },
  })
// Two keywords on the same place on these days.
export async function seedSteady(
  t: LossSystem & { fixture: { b: string } },
  app: Database,
  owner: Principal,
) {
  const { ids } = await imported(app, owner, t.fixture.b, ['stadtrad kaufen', 'fahrradkorb'])
  return (days: number[]) =>
    measurements(
      t,
      ids.flatMap((id) =>
        days.map((back) => ({
          ...{ id, day: today - back, position: 4, page: 'https://radhaus.example/rad/' },
        })),
      ),
      t.fixture.b,
    )
}
export const story = 'hochbeet bepflanzen'
// A website whose keywords fell for different reasons, one told in full. More losses than one page.
export async function seedLosses(t: LossSystem, app: Database, owner: Principal, origin: string) {
  const { a } = t.fixture
  const phrases = [
    ...[
      story,
      'pflanzerde torffrei',
      'rosen schneiden herbst',
      'hecke immergrün',
      'gießkanne',
      ...names,
    ],
  ]
  const { ids } = await imported(app, owner, a, [...phrases, ...stable])
  const id = (phrase: string): KeywordId => ids[phrases.indexOf(phrase)]!
  const volumes = [14800, 1900, 6600, 880, null, ...names.map((_, i) => 90 + ((i * 370) % 2900))]
  for (const [i, volume] of volumes.entries())
    if (volume !== null)
      await t.admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value)
         VALUES($1,$2,'metrics','manual',$3,$4)`,
        [
          ...[a, ids[i], at(today - 30)],
          JSON.stringify({
            ...{ volume, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
          }),
        ],
      )
  const page = (path: string) => origin + path
  const list: Measured[] = []
  for (let back = 99; back >= 0; back -= 3) {
    const day = today - back
    const wobble = [0, 1, 0, 0, -1][Math.floor(back / 3) % 5]!
    const late = back <= 6
    list.push({
      ...{ id: id(story), day, page: page('/ratgeber/hochbeet-bepflanzen/') },
      position: late ? 11 : 4 + wobble,
      rivals: late
        ? { 3: 'pflanzenhof.example', 5: 'beetundbalkon.example', 7: 'hortus24.example' }
        : { 8: 'pflanzenhof.example', 9: 'beetundbalkon.example', 12: 'hortus24.example' },
      types: late ? ['images', 'ai_overview', 'people_also_ask'] : ['images'],
    })
    list.push({
      ...{ id: id('pflanzerde torffrei'), day, position: back <= 12 ? 11 : 5 + wobble },
      page: page(back <= 12 ? '/blog/torf/' : '/shop/pflanzerde/'),
    })
    list.push({
      ...{ id: id('rosen schneiden herbst'), day, position: back <= 9 ? 6 : 3 },
      page: page('/ratgeber/rosen/'),
    })
    list.push({
      ...{ id: id('hecke immergrün'), day, position: back <= 15 ? 7 : 4, bare: true },
      ...{ page: page('/ratgeber/hecke/'), types: [] },
    })
    list.push({
      ...{ id: id('gießkanne'), day, position: back <= 6 ? null : 14 + wobble },
      page: page('/shop/giesskanne/'),
    })
    for (const [i, name] of names.entries())
      list.push({
        ...{ id: id(name), day, page: page('/seite-' + i + '/') },
        position: 2 + (i % 6) + (back <= 6 + (i % 3) * 3 ? 1 + (i % 9) : 0),
      })
  }
  for (const [i] of stable.entries())
    for (let back = 99; back >= 0; back -= 9)
      list.push({
        ...{ id: ids[phrases.length + i]!, day: today - back, position: 1 + (i % 9) },
        page: page('/tipps/' + (i % 12) + '/'),
      })
  await measurements(t, list)
  const facts = (title: string, words: number) => ({ title, noindex: false, content: { words } })
  const pages = (title: string, words: number): CheckedPage[] => [
    { path: '/ratgeber/hochbeet-bepflanzen/', facts: facts(title, words), incoming: 9 },
    { path: '/shop/pflanzerde/', facts: facts('Pflanzerde ohne Torf', 640), incoming: 12 },
    { path: '/ratgeber/rosen/', facts: facts('Rosen im Herbst schneiden', 920), incoming: 6 },
  ]
  for (const back of [92, 64, 36])
    await check(t, today - back, pages('Hochbeet bepflanzen: Plan für jeden Monat', 1840))
  await check(t, today - 2, pages('Unsere Tipps rund ums Hochbeet', 1120))
  await searchRows(t, today - 31, [
    { dimension: 'query', key: story, impressions: [1240, 1210], clicks: [219, 212] },
    { dimension: 'query', key: 'rosen schneiden herbst', impressions: [820, 310], clicks: [64, 22] },
  ])
  return { ids, phrases, id }
}
