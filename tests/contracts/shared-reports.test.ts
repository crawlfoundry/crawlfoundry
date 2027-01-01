import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { sql } from 'drizzle-orm'
import { Index } from '@crawlfoundry/contracts/documents'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Organization } from '@crawlfoundry/contracts/organization'
import {
  ReleaseState,
  SharedReportIndex,
  SharedReport,
  ReportAnswers,
} from '@crawlfoundry/contracts/shared-reports'
import { sharedReports } from '@crawlfoundry/core'
import type { Database } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem, login } from '../client.ts'

await test('only an explicitly released report version is available to an assigned customer session', async () => {
  await using t = await local({ worker: false })
  const { a, b, org, foreignOrg, reader, editor, owner, customerA, customerB } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => admin.end())
  const manager = await featureClient(t, 'owner')
  const writer = await featureClient(t, 'editor')
  const viewer = await featureClient(t, 'reader')
  const id = crypto.randomUUID()
  const notes = crypto.randomUUID()
  const report = {
    kind: 'report',
    language: 'de',
    period: { from: '2026-03-01', to: '2026-03-31' },
    intro: 'Monatsbericht',
    layout: 'ledger',
    sections: [
      {
        heading: 'Sichtbarkeit',
        text: 'Mehr Seiten gefunden.',
        date: '2026-03-31',
        source: 'private-source',
        metrics: [{ label: 'Klicks', value: '13', previous: '10', change: '+30 %' }],
      },
    ],
  }
  const draft = { id, title: 'Frühjahr', version: null, maximumCents: 0, body: report }
  const action = 'report-release'
  const state = async (workspace: string = a, document: string = id) =>
    ReleaseState.parse(await ok(await manager.call(action + '/' + document, undefined, workspace)))
  const command = ({ id, version, siteRevision, releasedAt }: ReleaseState) => ({
    id,
    version,
    siteRevision,
    action: releasedAt === null ? 'release' : 'withdraw',
    confirmed: true,
  })
  const change = async (value: ReleaseState, workspace: string = a) =>
    ReleaseState.parse(await ok(await manager.call(action, command(value), workspace)))
  await ok(await manager.call('documents/save', draft))
  await ok(await manager.call('documents/save', { ...draft, title: 'Other site' }, b))
  await ok(
    await manager.call('documents/save', {
      ...draft,
      id: notes,
      title: 'Internal',
      body: { kind: 'note', content: 'private-note', reviewed: false, origin: null, tags: [] },
    }),
  )
  const privateReport = {
    ...draft,
    id: crypto.randomUUID(),
    title: 'Budget',
    body: { ...report, intro: '45,20 €' },
  }
  await ok(await manager.call('documents/save', privateReport))
  const adjacent = { ...privateReport, id: crypto.randomUUID(), body: { ...report, intro: '45EUR' } }
  await ok(await manager.call('documents/save', adjacent))
  assert.equal((await state(a, adjacent.id)).eligible, false)
  const hiddenChange = {
    ...draft,
    id: crypto.randomUUID(),
    body: {
      ...report,
      sections: [
        { ...report.sections[0], metrics: [{ label: 'Klicks', value: '7', change: 'Internal memo' }] },
      ],
    },
  }
  await expectProblem(await manager.call('documents/save', hiddenChange), 400)
  const legacy = await admin.query<{ published: unknown }>(
    'SELECT app.report_projection($1,$2::jsonb) AS published',
    [hiddenChange.title, JSON.stringify(hiddenChange.body)],
  )
  assert.ok(
    legacy.rows[0]?.published && !JSON.stringify(legacy.rows[0]?.published).includes('Internal memo'),
  )
  for (const amount of ['42 PLN', '12 Franken', '25 CHF', '10.00 USD']) {
    const result = await admin.query<{ published: unknown }>(
      'SELECT app.report_projection($1,$2::jsonb) AS published',
      [draft.title, JSON.stringify({ ...report, intro: amount })],
    )
    assert.equal(result.rows[0]?.published, null)
  }
  const blocked = await state(a, privateReport.id)
  assert.equal(blocked.eligible, false)
  await expectProblem(await manager.call(action, command(blocked)), 400)
  await expectProblem(await manager.call(action + '/' + notes), 404)
  const preview = action + '/' + id + '/preview'
  await expectProblem(await manager.call(preview), 404)
  await expectProblem(await writer.call(preview), 403)
  const initial = await state()
  const request = command(initial)
  await expectProblem(await manager.call(action, { ...request, confirmed: false }), 400)
  await expectProblem(await manager.call(action, { ...request, id: notes }), 404)
  await expectProblem(await manager.call(action, request, a, { 'X-Crawl-Access': 'invalid' }), 403)
  await expectProblem(await writer.call(action, request), 403)
  await expectProblem(await viewer.call(action, request), 403)
  await expectProblem(await writer.call(action + '/' + id), 403)
  await admin.query(
    "UPDATE app.membership SET level='customer' WHERE user_id=$1 AND organization_id=$2",
    [reader.subject, org],
  )

  const cookie = await login(t, 'reader')
  const root = t.origin + '/api/v1'
  const dashboard = Dashboard.parse(await ok(await fetch(root + '/dashboard', { headers: { cookie } })))
  assert.deepEqual(dashboard.sites, [])
  const access = async () =>
    t.db.read(
      reader,
      async (tx) =>
        Organization.parse((await tx.execute(sql`SELECT app.org_info(${org}) AS info`)).rows[0]?.info)
          .accessRevision,
    )
  let stamp = await access()
  const customer = (key?: string, team: string = org, expected = stamp, reply?: object) =>
    fetch(root + '/organizations/' + team + '/shared-reports/' + (key ?? 'browse'), {
      headers: {
        cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': dashboard.identity.session,
        'X-Crawl-Access': expected,
      },
      ...(key && !reply ? {} : { method: 'POST', body: JSON.stringify(reply ?? { page: 1 }) }),
    })
  const list = async () => SharedReportIndex.parse(await ok(await customer()))
  assert.deepEqual(await list(), { items: [], more: false })
  await expectProblem(await customer(undefined, foreignOrg), 403)
  await expectProblem(await customer(undefined, org, '0'.repeat(64)), 403)
  await expectProblem(await viewer.call('documents/report/' + id), 404)
  await assert.rejects(
    t.db.read(reader, (tx) => tx.execute(sql`SELECT actor FROM app.report_release`)),
    { code: 'forbidden' },
  )
  await assert.rejects(sharedReports.list(t.db, t.fixture.grant.identity, org, 1), { code: 'forbidden' })
  await assert.rejects(sharedReports.list(t.db, { ...owner, expectedAccess: stamp }, org, 1), {
    code: 'forbidden',
  })

  await change(await state(b), b)
  assert.equal((await list()).items.length, 0)
  const released = await change(initial)
  assert.ok(released.releasedAt)
  assert.equal(released.recipients, 1)
  const catalogFor = async (client: typeof manager) =>
    Index.parse(
      await ok(
        await client.call('documents/browse', {
          kind: 'report',
          page: 1,
          reportStatus: 'ready',
          text: 'FRÜHJAHR',
        }),
      ),
    )
  const own = (await catalogFor(manager)).items.find((item) => item.id === id)
  assert.ok(own)
  assert.equal(own.author, manager.data.identity.name)
  assert.equal(own.releasedAt, released.releasedAt)
  const memberEntry = (await catalogFor(writer)).items.find((item) => item.id === id)
  assert.ok(memberEntry && !('author' in memberEntry) && !('releasedAt' in memberEntry))
  assert.doesNotMatch(JSON.stringify(own), /incarnation|accessRevision|subject|email|recipients/)
  await expectProblem(
    await manager.call('documents/browse', { kind: 'note', page: 1, reportStatus: 'draft' }),
    400,
  )
  const legacyIndex = Index.parse(
    await ok(await manager.call('documents/browse', { kind: 'report', page: 1 })),
  )
  assert.ok(legacyIndex.items.every((item) => !('author' in item) && !('releasedAt' in item)))
  await assert.rejects(
    t.db.read(owner, (tx) => tx.execute(sql`SELECT author_incarnation FROM data.document`)),
    { code: 'forbidden' },
  )
  await assert.rejects(
    t.db.read(owner, (tx) => tx.execute(sql`SELECT data.report_listing(${b},ARRAY[${id}::uuid])`)),
    { code: 'forbidden' },
  )
  await expectProblem(await manager.call(action, request), 409)
  const catalog = await list()
  assert.equal(catalog.items.length, 1)
  const entry = catalog.items[0]
  assert.ok(entry)
  assert.equal(entry.domain, 'garten.example')
  assert.equal(entry.title, draft.title)
  const address = root + '/organizations/' + org + '/shared-reports/' + entry.key
  await expectProblem(await fetch(address), 403)
  await expectProblem(
    await fetch(address, {
      headers: { cookie, 'X-Crawl-Session': '0'.repeat(64), 'X-Crawl-Access': stamp },
    }),
    403,
  )
  await expectProblem(
    await fetch(address, { headers: { cookie, 'X-Crawl-Session': dashboard.identity.session } }),
    403,
  )
  const detail = SharedReport.parse(await ok(await customer(entry.key)))
  assert.equal(detail.sections[0]?.text, report.sections[0]?.text)
  assert.equal(detail.layout, 'ledger')
  const { key, ...printable } = detail
  assert.equal(key, entry.key)
  assert.deepEqual(await ok(await manager.call(preview)), printable)
  await expectProblem(await viewer.call(preview), 404)
  await expectProblem(await writer.call(preview), 403)
  assert.deepEqual(detail.sections[0]?.metrics, report.sections[0]?.metrics)
  assert.doesNotMatch(
    JSON.stringify(detail),
    /private|actor|workspaceId|customerId|version|cost|note|source|raw/,
  )
  assert.ok(!JSON.stringify(detail).includes(id))
  await expectProblem(await customer('f'.repeat(64)), 404)

  const reply = (value: object, team: string = org) => customer(entry.key + '/reply', team, stamp, value)
  const approve = { kind: 'approve' }
  const question = { kind: 'question', text: '<b>Warum?</b>' }
  await expectProblem(await reply(question, foreignOrg), 403)
  await expectProblem(await reply({ ...approve, text: 'No' }), 400)
  await expectProblem(await reply({ ...question, text: 'a'.repeat(1001) }), 400)
  await assert.rejects(
    sharedReports.reply(t.db, t.fixture.grant.identity, org, entry.key, { kind: 'approve' }),
    { code: 'forbidden' },
  )
  await Promise.all([approve, approve, question, question].map(async (value) => ok(await reply(value))))
  assert.deepEqual(SharedReport.parse(await ok(await customer(entry.key))).answer, {
    approved: true,
    questions: 1,
  })
  const answering: Database = {
    ...t.db,
    read: async (actor, run) => {
      const value = await t.db.read(actor, run)
      await ok(await reply({ ...question, text: 'Wann?' }))
      return value
    },
  }
  const concurrent = await sharedReports.detail(
    answering,
    { ...reader, expectedAccess: stamp },
    org,
    entry.key,
  )
  assert.deepEqual(concurrent.answer, { approved: true, questions: 2 })
  await ok(await reply({ ...question, text: 'Wo?' }))
  await expectProblem(await reply({ ...question, text: 'Wie?' }), 409)
  assert.deepEqual(await ok(await reply(question)), { approved: true, questions: 3 })
  const answers = (workspace: string = a) =>
    manager.call('report-release/answers', { ids: [id] }, workspace)
  assert.deepEqual(await ok(await answers(b)), [])
  await expectProblem(await viewer.call('report-release/answers', { ids: [id] }), 404)
  await assert.rejects(
    t.db.read(reader, (tx) => tx.execute(sql`SELECT question FROM app.report_answer`)),
    { code: 'forbidden' },
  )

  // Remove access after the first repeatable-read snapshot and before the independent confirmation.
  let pending = true
  const race: Database = {
    ...t.db,
    read: async (actor, run) => {
      const value = await t.db.read(actor, run)
      if (pending) {
        pending = false
        await change(released)
      }
      return value
    },
  }
  await assert.rejects(
    sharedReports.detail(race, { ...reader, expectedAccess: stamp }, org, entry.key),
    { code: 'not_found' },
  )
  await expectProblem(await manager.call(action, request), 409)
  assert.equal((await list()).items.length, 0)
  await expectProblem(await customer(entry.key), 404)
  await expectProblem(await reply(approve), 404)
  const remaining = ReportAnswers.parse(await ok(await answers()))
  assert.equal(remaining.length, 4)
  assert.equal(remaining.filter((row) => row.kind === 'approve').length, 1)
  assert.ok(remaining.some((row) => row.text === question.text))
  await change(await state())
  await ok(await manager.call('documents/save', { ...draft, version: 0, title: 'Unreviewed revision' }))
  assert.equal((await list()).items.length, 0)
  assert.equal((await state()).releasedAt, null)
  const changed = Index.parse(
    await ok(await manager.call('documents/browse', { kind: 'report', page: 1, reportStatus: 'all' })),
  )
  const updated = changed.items.find((item) => item.id === id)
  assert.ok(updated && !updated.releasedAt && updated.author === manager.data.identity.name)
  await expectProblem(await manager.call(preview), 404)
  await expectProblem(await customer(entry.key), 404)

  await admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1 AND organization_id=$2", [
    editor.subject,
    org,
  ])
  const lead = await featureClient(t, 'editor')
  const next = await state()
  const current = ReleaseState.parse(await ok(await lead.call(action, command(next))))
  assert.ok(current.releasedAt)
  assert.equal((await list()).items[0]?.title, 'Unreviewed revision')
  await admin.query("UPDATE app.membership SET scope='all' WHERE user_id=$1 AND organization_id=$2", [
    reader.subject,
    org,
  ])
  await expectProblem(await customer(), 403)
  stamp = await access()
  const both = await list()
  assert.equal(both.items.length, 2)
  const other = both.items.find((row) => row.domain === 'radhaus.example')
  assert.ok(other)
  await admin.query(
    "UPDATE app.membership SET scope='customer' WHERE user_id=$1 AND organization_id=$2",
    [reader.subject, org],
  )
  await admin.query('DELETE FROM app.assignment WHERE user_id=$1 AND organization_id=$2', [
    reader.subject,
    org,
  ])
  await admin.query('INSERT INTO app.assignment(user_id,organization_id,target) VALUES($1,$2,$3)', [
    reader.subject,
    org,
    customerA,
  ])
  stamp = await access()
  assert.equal((await list()).items.length, 1)
  await expectProblem(await customer(other.key), 404)
  await admin.query(
    "UPDATE app.membership SET role='admin',level='manage',scope='all',billing=true WHERE user_id=$1 AND organization_id=$2",
    [editor.subject, org],
  )
  const administrator = await featureClient(t, 'editor')
  const withdrawn = ReleaseState.parse(
    await ok(await administrator.call(action, command(await state(b)), b)),
  )
  assert.equal(withdrawn.releasedAt, null)
  await expectProblem(await manager.call(preview, undefined, b), 404)
  assert.equal(
    SharedReport.omit({ key: true }).parse(await ok(await manager.call(preview))).title,
    'Unreviewed revision',
  )
  await ok(await administrator.call(action, command(withdrawn), b))
  await ok(
    await administrator.call('documents/remove', { kind: 'report', id, version: 0, confirmed: true }, b),
  )
  assert.equal(
    (await admin.query('SELECT document_id FROM app.report_release WHERE workspace_id=$1', [b]))
      .rowCount,
    0,
  )
  assert.equal((await list()).items.length, 1)
  const toggle = { feature: 'reports', level: 'organization', enabled: false, version: 0 }
  await ok(await manager.call('settings/modules', toggle))
  assert.equal((await list()).items.length, 0)
  await expectProblem(await manager.call(action + '/' + id), 403)
  await ok(await manager.call('settings/modules', { ...toggle, version: 1, enabled: true }))
  assert.equal((await list()).items.length, 1)

  // Moving away and back to the same group never resurrects a release.
  await admin.query("UPDATE app.customer SET name='Group '||id::text WHERE organization_id=$1", [org])
  for (const customerId of [customerB, customerA]) {
    await t.db.write(owner, async (tx) => {
      const move =
        await tx.execute(sql`SELECT app.move_customer(${org}, app.org_info(${org})->>'accessRevision',
        (app.org_info(${org})->>'revision')::int,${a},${customerId},${customerId},'{}'::jsonb) AS result`)
      assert.deepEqual(move.rows[0]?.result, { organizationId: org, workspaceId: a })
    })
    assert.equal((await list()).items.length, 0)
  }
  await expectProblem(await manager.call(action, command(current)), 403)
  await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1 AND organization_id=$2', [
    reader.subject,
    org,
  ])
  await expectProblem(await customer(), 403)
  const audit = await admin.query<{ action: string; target: string }>(
    "SELECT action,target FROM app.organization_event WHERE organization_id=$1 AND action IN ('releaseReport','withdrawReport')",
    [org],
  )
  assert.equal(
    audit.rows.filter((v) => v.action === 'withdrawReport' && v.target === 'garten.example').length,
    1,
  )
  assert.equal(audit.rows.filter((v) => v.action === 'releaseReport').length, 5)
  assert.equal(
    (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM billing.journal')).rows[0]?.n,
    0,
  )
})

await test('report authors require an active matching membership with access to this website', async () => {
  await using t = await local({ worker: false })
  const { editor, org, a } = t.fixture
  const writer = await featureClient(t, 'editor'),
    manager = await featureClient(t, 'owner')
  const template = {
    version: null,
    maximumCents: 0,
    body: {
      kind: 'report',
      period: { from: '2026-03-01', to: '2026-03-02' },
      intro: 'Team',
      sections: [{ heading: 'Audit', date: '2026-03-02', text: 'Prüfung', source: 'Report' }],
    },
  }
  const report = {
    ...template,
    id: crypto.randomUUID(),
    title: 'Mülvox',
    body: { ...template.body, draft: true },
  }
  await ok(await writer.call('documents/save', report))
  await ok(await manager.call('documents/save', { ...report, title: 'Mülvox im März', version: 0 }))
  const browse = async (client: typeof writer = manager) =>
    Index.parse(
      await ok(
        await client.call('documents/browse', {
          kind: 'report',
          page: 1,
          reportStatus: 'draft',
          text: 'MÜLVOX',
        }),
      ),
    )
  const first = await browse(writer)
  assert.equal(first.total, 1)
  assert.equal(first.items[0]?.author, writer.data.identity.name)
  const ready = Index.parse(
    await ok(await manager.call('documents/browse', { kind: 'report', page: 1, reportStatus: 'ready' })),
  )
  assert.equal(ready.total, 0)
  assert.equal((await browse()).items[0]?.author, writer.data.identity.name)
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  try {
    const otherConnection = new Client({ connectionString: t.urls.migrate })
    await otherConnection.connect()
    try {
      await otherConnection.query('BEGIN')
      await otherConnection.query('SELECT id FROM app.workspace WHERE id=$1 FOR NO KEY UPDATE', [a])
      await admin.query("SET lock_timeout='2s'")
      await assert.rejects(
        admin.query("UPDATE app.membership SET scope='none' WHERE user_id=$1 AND organization_id=$2", [
          editor.subject,
          org,
        ]),
        { code: '40001' },
      )
      assert.equal((await browse()).items[0]?.author, writer.data.identity.name)
    } finally {
      await otherConnection.query('ROLLBACK')
      await otherConnection.end()
    }
    await admin.query("UPDATE app.membership SET scope='none' WHERE user_id=$1 AND organization_id=$2", [
      editor.subject,
      org,
    ])
    assert.equal((await browse()).items[0]?.author, undefined)
    await expectProblem(
      await writer.call('documents/browse', { kind: 'report', page: 1, reportStatus: 'draft' }, a),
      404,
    )
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1 AND organization_id=$2', [
      editor.subject,
      org,
    ])
    await admin.query(
      "UPDATE app.membership SET scope='all', active=true WHERE user_id=$1 AND organization_id=$2",
      [editor.subject, org],
    )
    const rejoined = await featureClient(t, 'editor')
    assert.equal((await browse(rejoined)).items[0]?.author, undefined)
    assert.equal((await browse()).items[0]?.author, undefined)
  } finally {
    await admin.end()
  }
})
