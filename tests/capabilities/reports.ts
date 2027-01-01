import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sample } from '@crawlfoundry/contracts/agent/reports'
import type { ReportChapter } from '@crawlfoundry/contracts/documents'
import { defaultReportSettings, TemplateId } from '@crawlfoundry/contracts/shared-reports'
import { DocumentId, type Report } from '@crawlfoundry/contracts/documents'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  addReading,
  importKeywords,
  reportDelivery,
  reportLinks,
  reportTemplates,
  sharedReports,
  storeDocument,
  trashService,
} from '@crawlfoundry/core'
import { listScopes, organizations } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'
import type { Connected, Prepared } from './prepared.ts'

const day = 86400000
const step = 'a sentence of this server'
const address = 'an address this server builds'
// Free texts of the answers that nobody outside can write (untrusted.test.ts).
export const plainTexts: Record<string, Record<string, string>> = {
  'reports.options': { 'steps.text': step },
  'reports.preview': { 'steps.text': step },
  'reports.create': { 'steps.text': step },
  'reports.share': { url: address },
}

const section = (chapter: ReportChapter, heading: string) => ({
  ...{ chapter, heading, date: '2026-10-31', source: 'Search Console', text: 'Mehr Klicks als zuvor.' },
  metrics: [{ label: 'Klicks', value: '1.240', previous: '1.100', change: '+13 %' }],
})
export const october: Report = {
  kind: 'report',
  language: 'de',
  layout: 'cards',
  theme: 'seo',
  depth: 'full',
  period: { from: '2026-10-01', to: '2026-10-31' },
  intro: 'Der Oktober im Überblick.',
  sections: [section('summary', 'Das Wichtigste'), section('search', 'Google-Suche')],
}
export async function answeredReport({
  admin,
  app,
  fixture,
}: Pick<TestSystem, 'admin' | 'app' | 'fixture'>) {
  const { a, org, owner, reader } = fixture
  await admin.query(
    "UPDATE app.membership SET level='customer',billing=false WHERE organization_id=$1 AND user_id=$2",
    [org, reader.subject],
  )
  const [scope] = await app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const manager = { ...owner, expectedAccess: scope.stamp }
  const id = DocumentId.parse(randomUUID())
  const title = 'Oktober im Garten'
  await storeDocument(app, manager, a, { id, title, version: null, maximumCents: 0, body: october })
  const { version, siteRevision } = await sharedReports.state(app, manager, a, id)
  await sharedReports.change(app, manager, a, {
    id,
    version,
    siteRevision,
    action: 'release',
    confirmed: true,
  })
  const info = await app.read(reader, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const customer = { ...reader, expectedAccess: info.accessRevision }
  const entry = (await sharedReports.list(app, customer, org, 1)).items.find(
    (item) => item.title === title,
  )
  assert.ok(entry)
  const question = 'Welche Seiten gewinnen Klicks?'
  await sharedReports.reply(app, customer, org, entry.key, { kind: 'approve' })
  await sharedReports.reply(app, customer, org, entry.key, { kind: 'question', text: question })
  return { id, title, question, key: entry.key, customer }
}

// A keyword with a place on the first page, entered by hand and therefore free to leave the app.
export async function ranked({ app, owner, site }: Pick<Prepared, 'app' | 'owner' | 'site'>) {
  const [id] = (
    await importKeywords(app, owner, site, {
      ...{ market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' },
      ...{ source: 'manual', list: null, tracked: true, maximumCents: 0 },
      entries: [{ phrase: 'gartenmöbel aus holz', topic: null }],
    })
  ).ids
  if (!id) throw new Error('The keyword is missing')
  for (const [age, place] of [
    [40, 14],
    [2, 6],
  ] as const)
    await addReading(app, owner, site, {
      id,
      reading: {
        ...{ kind: 'serp', source: 'manual', costCents: 0, observedAt: Date.now() - age * day },
        value: {
          depth: 100,
          results: Array.from({ length: 100 }, (_, i) => ({
            absolute: i + 1,
            organic: i + 1,
            url: i + 1 === place ? 'https://garten.example/moebel' : `https://r${i}.example/`,
            title: null,
          })),
          features: { ai: 'unknown', snippet: 'unknown', local: 'unknown' },
        },
      },
    })
}
export async function prepare({ admin, app, owner, site, org }: Prepared) {
  await ranked({ app, owner, site })
  const [scope] = await app.read(owner, (tx) => listScopes(tx, site))
  if (!scope || owner.kind !== 'session') throw new Error('The website is missing')
  const person = { ...owner, expectedAccess: scope.stamp }
  for (const [id, title, draft] of [
    [sample.report, 'Monatsbericht Oktober', false],
    [sample.draft, 'Entwurf', true],
    [sample.spare, 'Zu viel', false],
    [sample.trashed, 'Gelöscht', false],
  ] as const)
    await storeDocument(app, person, site, {
      ...{ id: DocumentId.parse(id), title, version: null, maximumCents: 0 },
      body: { ...october, draft },
    })
  const trash = trashService(app)
  await trash.put(person, site, { kind: 'reports.report', items: [sample.trashed] })
  const team = OrganizationId.parse(org)
  for (const [id, name] of [
    [sample.template, 'Monatsbericht'],
    [sample.otherTemplate, 'Quartalsbericht alt'],
    [sample.spareTemplate, 'Überflüssig'],
    [sample.trashedTemplate, 'Alt'],
  ] as const)
    await reportTemplates.saveTemplate(app, person, team, {
      ...{ id: TemplateId.parse(id), name, version: null },
      settings: defaultReportSettings('de'),
    })
  await trash.organization.put(person, team, {
    kind: 'reports.template',
    items: [sample.trashedTemplate],
  })
  const report = DocumentId.parse(sample.report)
  const link = await reportLinks.createLink(app, person, site, report, {
    expiry: '30d',
    confirmed: true,
  })
  await admin.query('UPDATE app.public_report_link SET id=$1 WHERE id=$2', [sample.link, link.id])
  await reportDelivery.deliver(
    ...([app, person, 'https://app.example', site, report] as const),
    {
      ...{ recipients: ['leitung@kunde.example'], expiry: '30d', confirmed: true },
      at: Date.now() + day,
    },
    { delivery: sample.delivery },
  )
  await reportDelivery.addRecipients(app, person, site, ['former@kunde.example'])
}
// A connection changes only templates it wrote itself.
export const connected = ({ admin, programFor }: Connected) =>
  admin
    .query('UPDATE app.report_template SET grant_id=$1 WHERE id=ANY($2::uuid[])', [
      programFor('reports').connection.id,
      [sample.template, sample.otherTemplate, sample.spareTemplate, sample.trashedTemplate],
    ])
    .then(() => undefined)
