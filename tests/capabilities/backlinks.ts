import assert from 'node:assert/strict'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { sample } from '@crawlfoundry/contracts/agent/backlinks'
import { trashService } from '@crawlfoundry/core'
import { buy, date, linkCheck, linking, openActions } from '../db/market-lists-fixture.ts'
import type { Prepared } from './prepared.ts'

const report = (type: string, rows: object[]) => ({
  ...{ delivery: 'purchase', total: rows.length },
  report: { type, rows },
})
const link = (from: string, rank: number, extra: object = {}) => ({
  ...{ from, to: sample.to, anchor: 'Gartenmöbel', follow: true, first: date(300), lost: null },
  authority: { name: 'Page rank', value: rank, max: 1000 },
  ...extra,
})

// Texts of an answer that no website and no stranger writes, by capability and path
// (untrusted.test.ts).
const host = 'a host name, which holds no sentence'
const counts = 'the names of the filters in this server'
const label = 'the domain and the day of the list'
const imported = 'the words Search Console and a day'
const note = 'a sentence of this server around numbers'
const groups = {
  'groups.linkKinds': 'one of the fixed kinds of links',
  'groups.places': 'one of the fixed places on a page',
}

export const plainTexts: Record<string, Record<string, string>> = {
  'backlinks.composition': {
    'origin.tlds.name': 'the end of a host name',
    'origin.countries.name': 'a country code',
  },
  'backlinks.domains': { counts, note, ...groups, 'groups.origins': 'one of the three sources' },
  'backlinks.links': { counts, note, ...groups, 'items.country': 'a country code' },
  'backlinks.anchors': { counts, note },
  'backlinks.pages': { counts, note },
  'backlinks.sources': { counts },
  'backlinks.packages': { 'packages.parts.rival': host },
  'backlinks.link_gaps': { unknown: host, 'items.rivals': host },
  'backlinks.checks': { 'items.rival': host },
  'backlinks.check': { 'snapshot.rival': host },
  'backlinks.delete_check': { label },
  'backlinks.restore_check': { label },
  'backlinks.delete_import': { label: imported },
  'backlinks.restore_import': { label: imported },
  'backlinks.export_domain_check': {
    name: 'the file name this server builds',
    url: 'an address this server builds',
  },
  'backlinks.delete_domain_check': { label },
  'backlinks.restore_domain_check': { label },
  'backlinks.organization_delete_domain_check': { label },
  'backlinks.organization_restore_domain_check': { label },
}

export async function prepare({ admin, app, owner, site, org, customer }: Prepared) {
  assert.ok(owner.kind === 'session')
  const t = { admin }
  await openActions(t)
  const actor = owner.subject
  const links = [
    link(sample.from, 420),
    link('https://zeitung.example/a', 510, { follow: false }),
    link('https://verein.example/partner', 120, { anchor: 'garten.example' }),
  ]
  await buy(
    ...([t, site, 'linkReport', 80] as const),
    linking([
      { domain: 'zeitung.example', links: 3, rank: 510, first: date(400) },
      { domain: 'alt.example', links: 1, rank: 90, first: date(500) },
    ]),
  )
  await buy(
    ...([t, site, 'linkReport', 2] as const),
    linking([
      { domain: 'zeitung.example', links: 3, rank: 510, first: date(400), nofollow: 3 },
      { domain: sample.linking, links: 2, rank: 420, first: date(40), spam: 4 },
      { domain: 'verein.example', links: 1, rank: 120, first: date(200) },
    ]),
    { id: sample.fetched },
  )
  await buy(t, site, 'marketLinks', 2, { delivery: 'purchase', total: links.length, links })
  await buy(
    ...([t, site, 'linkReport', 2] as const),
    report('linkTotals', [
      {
        ...{ links: 6, rank: 340, domains: 3, nofollowDomains: 1, nofollow: 3, broken: 0, spam: 6 },
        ...{
          brokenPages: 0,
          countries: [{ name: 'DE', count: 3 }],
          types: [{ name: 'anchor', count: 6 }],
        },
      },
    ]),
  )
  await buy(
    ...([t, site, 'linkReport', 2] as const),
    report('anchors', [
      { anchor: 'Gartenmöbel', links: 5, domains: 2, rank: 400 },
      { anchor: 'garten.example', links: 1, domains: 1, rank: 120 },
    ]),
  )
  await buy(
    ...([t, site, 'linkReport', 2] as const),
    report('linkPages', [{ url: sample.to, links: 6, domains: 3, rank: 300, status: 200 }]),
  )
  const other = (name: string) =>
    linking([{ domain: name, links: 1, rank: 80 }], { partial: true, total: 9 })
  await buy(t, site, 'linkReport', 120, other('weg.example'), { id: sample.removable })
  await buy(t, site, 'linkReport', 150, other('alt.example'), { id: sample.trashed })
  for (const day of [sample.imported, sample.importTrashed, sample.importRemovable])
    await admin.query(
      `INSERT INTO data.search_link_import(workspace_id,day,body,domains,created_at,created_by)
       VALUES($1,$2,$3,1,$4,$5)`,
      [
        ...[site, day],
        {
          sites: [{ domain: 'verein.example', pages: 2, targets: 1 }],
          links: [{ from: 'https://verein.example/partner', seen: '2025-12-20' }],
          pages: [{ url: sample.to, links: 2, domains: 1 }],
        },
        ...[Date.now(), actor],
      ],
    )
  // The crawler of the installation, which reads the pages of a link check.
  await admin.query(
    `INSERT INTO app.service_check(name,seen,ready) VALUES('site_crawl',$1,true)
     ON CONFLICT(name) DO UPDATE SET seen=EXCLUDED.seen,ready=true`,
    [Date.now() + 600000],
  )
  const at = Date.now() - 3600000
  await admin.query(
    `INSERT INTO data.link_check(id,workspace_id,epoch,actor,domain,day,state,created_at,finished_at)
     SELECT $1,$2,epoch,$3,$4,$5,'complete',$6,$6 FROM app.installation`,
    [sample.verification, site, actor, sample.domain, date(2), at],
  )
  await admin.query(
    `INSERT INTO data.link_check_row(check_id,place,host,source,target,anchor,follow,state,reason,status,due_at,checked_at)
     VALUES($1,1,'magazin.example',$2,$3,'Gartenmöbel',true,'present',NULL,200,$4,$4),
       ($1,2,'zeitung.example','https://zeitung.example/a',$3,'Gartenmöbel',false,'unreachable','incomplete',200,$4,$4)`,
    [sample.verification, sample.from, sample.to, at],
  )
  for (const number of [sample.check, sample.running, sample.checkTrashed, sample.checkRemovable])
    await linkCheck(t, {
      ...{ org, customer, actor, number },
      state: number === sample.running ? 'running' : 'complete',
    })
  const trash = trashService(app)
  await trash.put(owner, site, { kind: 'backlinks.snapshot', items: [sample.trashed] })
  await trash.put(owner, site, { kind: 'backlinks.import', items: [sample.importTrashed] })
  await trash.organization.put(owner, OrganizationId.parse(org), {
    kind: 'backlinks.check',
    items: [String(sample.checkTrashed)],
  })
}
