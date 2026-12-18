// Customer reports (docs/reports.md): chapters reach the public link, branding obeys the
// contrast rule, delivery mails go only to a loopback relay, and every route answers a
// foreign organization exactly like an unknown target.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  BrandState,
  CreatedPublicLink,
  PublicReportResult,
  ReportActivity,
  ReportPlan,
  SentReport,
} from '@crawlfoundry/contracts/shared-reports'
import { Client as Postgres } from 'pg'
import { local, type Local } from '../../tools/local.ts'
import { ok } from '../features.ts'
import { expectProblem, login } from '../client.ts'
import { fakeSmtp } from '../smtp.ts'

async function member(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1'
  const data = Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie } })).json())
  return (site: string, path: string, body?: unknown, stamp?: string) =>
    fetch(root + '/workspaces/' + site + '/' + path, {
      headers: {
        cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access':
          stamp ??
          data.sites.find((row) => row.workspaceId === site)?.accessRevision ??
          data.sites[0]?.accessRevision ??
          'missing',
        'Idempotency-Key': randomUUID(),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
}

const brand = {
  agency: 'Studio Nord',
  initials: 'SN',
  contact: 'hallo@studio-nord.example',
  footer: 'Studio Nord · Kiel',
  primary: '#1f4e5f',
  accent: '#f5d76e',
  font: 'modern',
  logoLight: null,
  logoDark: null,
}
const report = {
  kind: 'report',
  language: 'de',
  theme: 'seo',
  depth: 'full',
  layout: 'cards',
  period: { from: '2026-11-01', to: '2026-11-30' },
  intro: 'Monatsbericht November',
  brand,
  sections: [
    {
      chapter: 'search',
      part: 'search',
      heading: 'Google-Suche',
      text: 'Mehr Klicks als im Oktober.',
      date: '2026-11-30',
      source: 'Search Console',
      metrics: [{ label: 'Klicks', value: '9.870', previous: '8.430', change: '+17 %' }],
      chart: {
        kind: 'area',
        labels: ['2026-11-01', '2026-11-15'],
        series: [{ name: 'Klicks', values: [300, 340] }],
      },
      table: { columns: ['Suchanfrage', 'Klicks'], numeric: [1], rows: [['hochbeet bauen', '1.120']] },
    },
  ],
}

await test('chaptered reports reach the public link, branding checks contrast and delivery stays in its workspace', async () => {
  await using smtp = await fakeSmtp()
  await using t = await local({
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 },
  })
  const { a, foreign } = { a: t.fixture.a, foreign: t.fixture.c }
  const owner = await member(t, 'owner')
  const other = await member(t, 'other')
  const reader = await member(t, 'reader')
  const reportId = randomUUID()
  await ok(
    await owner(a, 'documents/save', {
      id: reportId,
      title: 'November',
      version: null,
      maximumCents: 0,
      body: report,
    }),
  )

  // Contrast rule on the server: a main color too light for text is rejected.
  await expectProblem(
    await owner(a, 'report-delivery/brand', {
      scope: 'org',
      version: 0,
      brand: { ...brand, primary: '#f5d76e' },
      senderName: null,
      replyTo: null,
    }),
    400,
  )
  const saved = BrandState.parse(
    await ok(
      await owner(a, 'report-delivery/brand', {
        scope: 'org',
        version: 0,
        brand,
        senderName: 'Studio Nord',
        replyTo: 'hallo@studio-nord.example',
      }),
    ),
  )
  assert.equal(saved.organization?.brand.agency, 'Studio Nord')
  assert.equal(saved.site, null)

  // Link only: the frozen projection carries chapter, table, chart and branding.
  const link = CreatedPublicLink.parse(
    await ok(await owner(a, 'report-links/' + reportId, { expiry: '90d', confirmed: true })),
  )
  const open = (body: unknown) =>
    fetch(t.origin + '/api/v1/public/reports', {
      method: 'POST',
      headers: { origin: t.origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const opened = PublicReportResult.parse(await ok(await open({ id: link.id, secret: link.secret })))
  assert.equal(opened.state, 'ready')
  assert.ok(opened.state === 'ready')
  const [section] = opened.report.sections
  assert.equal(section?.chapter, 'search')
  assert.deepEqual(section?.table?.rows, [['hochbeet bauen', '1.120']])
  assert.deepEqual(section?.chart?.series[0]?.values, [300, 340])
  assert.equal(opened.report.brand?.agency, 'Studio Nord')
  await expectProblem(await open({ id: link.id, secret: 'x'.repeat(43) }), 404)

  // Without a mail server nothing is stored or sent.
  await expectProblem(
    await owner(a, 'report-delivery/send/' + reportId, {
      recipients: ['kunde@garten.example'],
      expiry: '90d',
      confirmed: true,
    }),
    503,
  )
  const admin = new Postgres({ connectionString: t.urls.migrate })
  await admin.connect()
  await admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.test',$1,'starttls','berichte@studio.example',1,$2)`,
    [smtp.port, Date.now()],
  )
  await admin.end()
  const sent = SentReport.parse(
    await ok(
      await owner(a, 'report-delivery/send/' + reportId, {
        recipients: ['kunde@garten.example', 'chef@garten.example'],
        note: 'Hier der Bericht für November.',
        expiry: '90d',
        confirmed: true,
      }),
    ),
  )
  assert.equal(sent.queued, 2)
  for (let i = 0; i < 100 && smtp.messages.length < 2; i++) await delay(100)
  assert.equal(smtp.messages.length, 2)
  const body = (m: string) =>
    Buffer.from(m.split('\r\n\r\n').slice(1).join(''), 'base64').toString('utf8')
  assert.ok(smtp.messages.every((m) => body(m).includes('/r/' + sent.link.id + '#' + sent.link.secret)))
  assert.match(body(smtp.messages[0] ?? ''), /Hier der Bericht für November/)
  // Sender name and reply-to address come from the branding.
  assert.match(smtp.messages[0] ?? '', /^From: "Studio Nord" <berichte@studio\.example>$/m)
  assert.match(smtp.messages[0] ?? '', /^Reply-To: <hallo@studio-nord\.example>$/m)
  await ok(await open({ id: sent.link.id, secret: sent.link.secret }))
  const activity = ReportActivity.parse(
    await ok(await owner(a, 'report-delivery/activity', { ids: [reportId] })),
  )
  const row = activity.items[0]
  assert.ok(row?.sentAt && row.firstViewedAt)
  assert.deepEqual(
    row.recipients.map((r) => r.address),
    ['kunde@garten.example', 'chef@garten.example'],
  )
  assert.deepEqual(((await ok(await owner(a, 'report-delivery/recipients'))) as string[]).toSorted(), [
    'chef@garten.example',
    'kunde@garten.example',
  ])

  // Recipients of scheduled editions are stored per report.
  const plan = ReportPlan.parse(
    await ok(
      await owner(a, 'report-delivery/plan/' + reportId, {
        version: 0,
        recipients: ['kunde@garten.example'],
        note: null,
      }),
    ),
  )
  assert.deepEqual([plan.recipients, plan.version, plan.canManage], [['kunde@garten.example'], 1, true])

  // Readers see an empty delivery state and plan instead of an error.
  const seen = await reader(a, 'report-delivery/activity', { ids: [reportId] })
  assert.deepEqual(ReportActivity.parse(await ok(seen)).items, [])
  assert.deepEqual(await ok(await reader(a, 'report-delivery/recipients')), [])
  const hidden = ReportPlan.parse(await ok(await reader(a, 'report-delivery/plan/' + reportId)))
  assert.deepEqual([hidden.recipients, hidden.canManage], [[], false])

  // A foreign organization: every route answers like an unknown workspace or report.
  for (const [path, body] of [
    ['report-delivery/brand', undefined],
    ['report-delivery/recipients', undefined],
    ['report-delivery/activity', { ids: [reportId] }],
    [
      'report-delivery/send/' + reportId,
      { recipients: ['x@y.example'], expiry: '30d', confirmed: true },
    ],
    ['report-delivery/brand', { scope: 'site', version: 0, brand, senderName: null, replyTo: null }],
    ['report-delivery/plan/' + reportId, undefined],
    ['report-delivery/plan/' + reportId, { version: 0, recipients: [], note: null }],
  ] as const) {
    const [x, y] = [await other(a, path, body), await other(randomUUID(), path, body)]
    assert.ok([403, 404].includes(x.status), path + ' ' + x.status)
    assert.equal(x.status, y.status, path)
  }
  // The foreign organization's own workspace never sees the report either.
  const own = await other(foreign, 'report-delivery/activity', { ids: [reportId] })
  if (own.ok) assert.deepEqual(ReportActivity.parse(await own.json()).items, [])
  else assert.ok([403, 404].includes(own.status))
  assert.equal(smtp.messages.length, 2)
})
