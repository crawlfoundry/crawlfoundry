// Templates, the trash, known recipients and mails for later (docs/reports.md,
// report_library.sql and report_recipients.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, type Report } from '@crawlfoundry/contracts/documents'
import { defaultReportSettings, TemplateId } from '@crawlfoundry/contracts/shared-reports'
import {
  browseDocuments,
  exportService,
  exportSources,
  readDocument,
  reportDelivery,
  reportLinks,
  reports,
  reportTemplates,
  sharedReports,
  storeDocument,
  trashService,
  updateService,
} from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import {
  accessRequests,
  exportFiles,
  listScopes,
  organizations,
  type Principal,
} from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { answeredReport } from '../capabilities/reports.ts'
import { setup, type TestSystem } from '../setup.ts'
import { handovers } from './handover.ts'

const day = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const fails = (code: string) => (error: unknown) => (error as { code?: string }).code === code
const origin = 'https://app.example'
const trashed = 'reports.report'

async function stamp(t: TestSystem, who: Principal & { kind: 'session' }, site: typeof t.fixture.a) {
  const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
  assert.ok(scope)
  return { ...who, expectedAccess: scope.stamp }
}
const body: Report = {
  kind: 'report',
  language: 'en',
  layout: 'ledger',
  theme: 'seo',
  depth: 'changes',
  period: { from: '2026-10-01', to: '2026-10-31' },
  intro: 'Every month.',
  sections: [
    {
      chapter: 'search',
      heading: 'Search',
      date: '2026-10-31',
      source: 'Google',
      text: 'Clicks',
      metrics: [{ label: 'Clicks', value: '120' }],
    },
    { chapter: 'visitors', heading: 'Visitors', date: '2026-10-31', source: 'Tracking', text: 'Visits' },
  ],
}
async function save(t: TestSystem, who: Principal, site: typeof t.fixture.a, draft = false) {
  const id = DocumentId.parse(randomUUID())
  const saved = { id, title: 'October', version: null, maximumCents: 0 as const }
  await storeDocument(t.app, who, site, { ...saved, body: { ...body, draft } })
  return id
}

async function waitForBlock(t: TestSystem) {
  const until = Date.now() + 10_000
  while (
    !(
      await t.admin.query(
        'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
      )
    ).rowCount
  ) {
    assert.ok(Date.now() < until, 'Expected a waiting transaction')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

await test('only the customer answers, readers get a notice and MCP never gets the question', async () => {
  await using t = await setup()
  const { a, c, owner, reader, editor, org, foreignOrg, other } = t.fixture
  const manager = await stamp(t, owner, a)
  const viewer = await stamp(t, reader, a)
  const id = await save(t, manager, a)
  await t.admin.query(
    "UPDATE app.membership SET level='customer',scope='all',billing=false WHERE organization_id=$1 AND user_id=$2",
    [org, editor.subject],
  )
  const info = await t.app.read(editor, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const client = { ...editor, expectedAccess: info.accessRevision }
  async function release(action: 'release' | 'withdraw') {
    const { version, siteRevision } = await sharedReports.state(t.app, manager, a, id)
    await sharedReports.change(t.app, manager, a, { id, version, siteRevision, action, confirmed: true })
  }
  await release('release')
  const entry = (await sharedReports.list(t.app, client, org, 1)).items.find(
    (item) => item.title === 'October',
  )
  assert.ok(entry)
  const question = { kind: 'question', text: 'Why did these numbers change?' } as const
  await assert.rejects(sharedReports.reply(t.app, viewer, org, entry.key, question), fails('forbidden'))
  await assert.rejects(
    sharedReports.reply(t.app, client, foreignOrg, entry.key, question),
    fails('forbidden'),
  )
  await sharedReports.reply(t.app, client, org, entry.key, question)
  await release('withdraw')
  await assert.rejects(sharedReports.reply(t.app, client, org, entry.key, question), fails('not_found'))
  assert.equal((await sharedReports.answers(t.app, viewer, a, [id]))[0]?.text, question.text)
  const foreign = await stamp(t, other, c)
  assert.deepEqual(await sharedReports.answers(t.app, foreign, c, [id]), [])
  const notices = await t.app.read(viewer, accessRequests.notices)
  assert.equal(notices.reportsUnread, 1)
  const notice = notices.reports?.find((item) => item.reportId === id)
  assert.ok(notice && !notice.read)
  assert.ok(!JSON.stringify(notices).includes(question.text))
  assert.equal(await t.app.write(foreign, (tx) => accessRequests.markRead(tx, [notice.id])), 0)
  assert.equal(await t.app.write(viewer, (tx) => accessRequests.markRead(tx, [notice.id])), 1)
  assert.equal((await t.app.read(manager, accessRequests.notices)).reportsUnread, 1)
  await release('release')
  const next = (await sharedReports.list(t.app, client, org, 1)).items.find(
    (item) => item.title === 'October',
  )
  assert.ok(next)
  await sharedReports.reply(t.app, client, org, next.key, question)
  // Account closure can end the session while a reply waits for the organization.
  await t.admin.query('BEGIN')
  await t.admin.query('SELECT FROM app.organization WHERE id=$1 FOR UPDATE', [org])
  const pending = sharedReports.reply(t.app, client, org, next.key, { kind: 'approve' })
  try {
    await waitForBlock(t)
    await t.admin.query('SELECT FROM auth.session WHERE "userId"=$1 FOR UPDATE NOWAIT', [editor.subject])
    await t.admin.query('UPDATE auth.session SET "expiresAt"=clock_timestamp() WHERE "userId"=$1', [
      editor.subject,
    ])
    await t.admin.query('COMMIT')
  } catch (error) {
    await t.admin.query('ROLLBACK')
    await pending.catch(() => undefined)
    throw error
  }
  await assert.rejects(pending, fails('forbidden'))
  assert.equal((await sharedReports.answers(t.app, manager, a, [id])).length, 1)
  const files = exportService(t.app, exportSources(t.app)).organization
  const file = await files.create(owner, org, { kind: 'reports.list', format: 'json' })
  const chunks: Uint8Array[] = []
  for await (const part of (await files.open(owner, org, file.id)).body) chunks.push(part)
  assert.ok(Buffer.concat(chunks).toString().includes(question.text))
  await using server = await agentServer(t)
  const mcp = await server.connect('mcp')
  const result = await server.call(mcp, 'reports_get', { view: 'answers', reportId: id })
  assert.equal(result.status, 200)
  assert.ok(result.text.includes('question') && !result.text.includes(question.text))
  const api = await server.connect('api')
  const response = await server.rest(api, 'GET', '/api/v1/sites/' + a + '/reports/' + id + '/answers')
  assert.equal(response.status, 200)
  assert.ok(response.text.includes(question.text))
  const log = await t.admin.query('SELECT to_jsonb(g)::text AS row FROM app.grant_call g')
  assert.ok(!JSON.stringify(log.rows).includes(question.text))
  const writing = await t.app.write(owner, (tx) =>
    exportFiles.open(tx, { org }, { kind: 'reports.list', format: 'json', name: 'reports.json' }),
  )
  const add = (part: number) =>
    t.app.write(owner, (tx) => exportFiles.add(tx, writing, part, Buffer.from(question.text)))
  await add(1)
  await t.admin.query('BEGIN')
  await t.admin.query('DELETE FROM app.report_answer WHERE workspace_id=$1 AND document_id=$2', [a, id])
  const during = files.create(owner, org, { kind: 'reports.list', format: 'json' })
  try {
    await waitForBlock(t)
  } finally {
    await t.admin.query('COMMIT')
  }
  const fresh: Uint8Array[] = []
  for await (const part of (await files.open(owner, org, (await during).id)).body) fresh.push(part)
  assert.ok(!Buffer.concat(fresh).toString().includes(question.text))
  await assert.rejects(add(2), fails('forbidden'))
  await assert.rejects(
    t.app.write(owner, (tx) => exportFiles.close(tx, writing, 1)),
    fails('forbidden'),
  )
  assert.equal(
    (await t.admin.query('SELECT FROM app.export_part WHERE file_id=$1', [writing])).rowCount,
    0,
  )
  await assert.rejects(files.open(owner, org, file.id), fails('not_found'))
  assert.equal((await t.app.read(manager, accessRequests.notices)).reportsUnread, 0)
})

await test('two different questions racing for the last slot keep exactly one answer', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const { id, customer, key, question } = await answeredReport(t)
  const ask = (text: string) =>
    sharedReports.reply(t.app, customer, org, key, { kind: 'question', text })
  await ask('Wann?')
  const choices = ['Wo?', 'Wie?']
  const results = await Promise.allSettled(choices.map(ask))
  const accepted = results.findIndex((r) => r.status === 'fulfilled')
  const refused = results.find((r) => r.status === 'rejected')
  assert.ok(accepted >= 0 && refused)
  assert.ok(fails('limit_reached')(refused.reason))
  const winner = choices[accepted]!
  assert.deepEqual(await ask(winner), { approved: true, questions: 3 })
  const rows = await sharedReports.answers(t.app, await stamp(t, owner, a), a, [id])
  assert.deepEqual(
    rows.flatMap((r) => (r.text ? [r.text] : [])).sort(),
    [question, 'Wann?', winner].sort(),
  )
})

await test('a handover ends customer access and leaves answers with the original team', async () => {
  await using t = await setup()
  const { a, org, owner, other, foreignOrg, reader } = t.fixture
  const { id, key, question } = await answeredReport(t)
  const moved = await handovers(t).move([owner, org], [other, foreignOrg], a)
  const info = await t.app.read(reader, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const customer = { ...reader, expectedAccess: info.accessRevision }
  await assert.rejects(sharedReports.detail(t.app, customer, org, key), fails('not_found'))
  await assert.rejects(
    sharedReports.reply(t.app, customer, org, key, { kind: 'question', text: 'Noch da?' }),
    fails('not_found'),
  )
  const kept = await sharedReports.answers(t.app, await stamp(t, owner, a), a, [id])
  assert.equal(kept.length, 2)
  assert.ok(kept.some((row) => row.text === question))
  const recipient = await stamp(t, other, moved)
  assert.deepEqual(await sharedReports.answers(t.app, recipient, moved, [id]), [])
  assert.equal((await t.app.read(other, accessRequests.notices)).reportsUnread, 0)
  assert.deepEqual((await reportTemplates.directory(t.app, recipient, foreignOrg)).items, [])
})

await test('templates belong to the organization and start reports', async () => {
  await using t = await setup()
  const { a, c, org, foreignOrg, owner, reader, other } = t.fixture
  const manager = await stamp(t, owner, a)
  const id = TemplateId.parse(randomUUID())
  const content = {
    settings: {
      ...defaultReportSettings('en'),
      layout: 'letter' as const,
      chapters: ['search' as const],
    },
    intro: 'Hello from the agency.',
  }
  const first = await reportTemplates.saveTemplate(t.app, manager, org, {
    id,
    version: null,
    name: 'Monthly',
    ...content,
  })
  assert.equal(first.version, 1)
  // The same request can repeat, another content needs the current version.
  const again = { id, version: null, name: 'Monthly', ...content }
  assert.equal((await reportTemplates.saveTemplate(t.app, manager, org, again)).version, 1)
  await assert.rejects(
    reportTemplates.saveTemplate(t.app, manager, org, { ...again, intro: 'New' }),
    fails('conflict'),
  )
  await assert.rejects(
    reportTemplates.saveTemplate(t.app, manager, org, {
      ...again,
      id: TemplateId.parse(randomUUID()),
      name: 'monthly',
    }),
    fails('duplicate'),
  )
  const renamed = { ...again, version: 1, name: 'Each month' }
  assert.equal((await reportTemplates.saveTemplate(t.app, manager, org, renamed)).version, 2)

  // Readers of a website use templates, only managers change them, strangers see nothing.
  const viewer = await stamp(t, reader, a)
  const seen = await reportTemplates.templates(t.app, viewer, org)
  assert.deepEqual([seen.canChange, seen.items.map((x) => x.name)], [false, ['Each month']])
  await assert.rejects(
    reportTemplates.saveTemplate(t.app, viewer, org, { ...renamed, version: 2, name: 'Mine' }),
    fails('forbidden'),
  )
  const stranger = await stamp(t, other, c)
  await assert.rejects(reportTemplates.templates(t.app, stranger, org), fails('forbidden'))
  await assert.rejects(
    reportTemplates.saveTemplate(t.app, stranger, foreignOrg, { ...renamed, version: 2 }),
    fails('not_found'),
  )

  // From a saved report: look, chapters and introduction, never its figures or comments.
  const report = DocumentId.parse(randomUUID())
  await storeDocument(t.app, manager, a, {
    id: report,
    title: 'October',
    version: null,
    maximumCents: 0,
    body: { ...body, draft: false, compare: 'year' },
  })
  const copy = await reportTemplates.templateFromReport(t.app, manager, a, {
    id: TemplateId.parse(randomUUID()),
    name: 'From October',
    report,
  })
  assert.deepEqual(copy.settings.chapters, ['search', 'visitors'])
  assert.equal(copy.settings.compare, 'year')
  assert.deepEqual(
    [copy.settings.layout, copy.settings.depth, copy.intro],
    ['ledger', 'changes', 'Every month.'],
  )
  assert.equal(copy.texts, undefined)

  // A deleted template waits in the trash with its name and can come back.
  const trash = trashService(t.app)
  const [entry] = await trash.organization.put(manager, org, { kind: 'reports.template', items: [id] })
  assert.ok(entry)
  const left = await reportTemplates.templates(t.app, manager, org)
  assert.deepEqual(
    left.items.map((x) => x.name),
    ['From October'],
  )
  await assert.rejects(
    reportTemplates.saveTemplate(t.app, manager, org, {
      ...again,
      id: TemplateId.parse(randomUUID()),
      name: 'Each month',
    }),
    fails('duplicate'),
  )
  await assert.rejects(
    reports.preview(t.app, manager, a, { period: body.period, template: id }),
    fails('not_found'),
  )
  await trash.organization.restore(manager, org, { ids: [entry.id] })
  const preview = await reports.preview(t.app, manager, a, { period: body.period, template: id })
  assert.ok(preview)
})

await test('a draft changes its words, a finished report only as a copy', async () => {
  await using t = await setup()
  const { a, b, owner, reader } = t.fixture
  const manager = await stamp(t, owner, a)
  const id = await save(t, manager, a, true)
  const changed = await reports.update(t.app, manager, a, {
    id,
    version: 0,
    title: 'October in short',
    layout: 'letter',
    sections: [
      { heading: 'Our advice', text: 'Write about roses.' },
      { from: 0, text: 'More clicks than before.', next: 'Keep going.' },
    ],
  })
  assert.ok(changed.body.kind === 'report')
  assert.deepEqual(
    changed.body.sections.map((x) => [x.heading, x.text, x.metrics?.[0]?.value, x.source, x.next]),
    [
      ['Our advice', 'Write about roses.', undefined, 'Own text', undefined],
      ['Search', 'More clicks than before.', '120', 'Google', 'Keep going.'],
    ],
  )
  await assert.rejects(reports.update(t.app, manager, a, { id, version: 0 }), fails('conflict'))
  await assert.rejects(
    reports.update(t.app, manager, a, { id, version: 1, sections: [{ from: 9 }] }),
    fails('invalid_request'),
  )
  const viewer = await stamp(t, reader, a)
  await assert.rejects(reports.update(t.app, viewer, a, { id, version: 1 }), fails('forbidden'))
  const done = await reports.update(t.app, manager, a, { id, version: 1, draft: false })
  assert.ok(done.body.kind === 'report' && done.body.draft === false)
  await assert.rejects(
    reports.update(t.app, manager, a, { id, version: 2, title: 'Late' }),
    fails('conflict'),
  )
  const next = DocumentId.parse(randomUUID())
  const copy = await reports.copy(t.app, manager, a, { from: id, id: next })
  assert.ok(copy.body.kind === 'report' && copy.body.draft)
  assert.deepEqual(copy.body.sections, done.body.sections)
  // Another website does not find it.
  await assert.rejects(
    reports.copy(t.app, await stamp(t, owner, b), b, { from: id, id: next }),
    fails('not_found'),
  )
})

await test('a report in the trash is gone everywhere and comes back with a paused schedule', async () => {
  await using t = await setup()
  const { a, b, org, owner, reader } = t.fixture
  const worker = await t.worker()
  try {
    const manager = await stamp(t, owner, a)
    const id = await save(t, manager, a)
    const kept = await save(t, manager, a)
    const link = await reportLinks.createLink(t.app, manager, a, id, { expiry: '30d', confirmed: true })
    const open = () => reportLinks.openReport(t.app, { id: link.id, secret: link.secret }, randomUUID())
    assert.equal((await open()).state, 'ready')
    const plan = { id, version: null, action: 'save', cadence: 'weekly', day: 1 } as const
    await sharedReports.changeSchedule(t.app, manager, a, plan)

    const trash = trashService(t.app)
    const viewer = await stamp(t, reader, a)
    await assert.rejects(trash.put(viewer, a, { kind: trashed, items: [id] }), fails('forbidden'))
    await assert.rejects(
      trash.put(await stamp(t, owner, b), b, { kind: trashed, items: [id] }),
      fails('not_found'),
    )
    const [entry] = await trash.put(manager, a, { kind: trashed, items: [id] })
    assert.ok(entry)
    assert.equal(entry.label, 'October')

    const listed = await browseDocuments(t.app, manager, a, { kind: 'report', page: 1 })
    assert.deepEqual(
      listed.items.map((x) => x.id),
      [kept],
    )
    await assert.rejects(readDocument(t.app, manager, a, 'report', id), fails('not_found'))
    await assert.rejects(open(), fails('not_found'))
    await assert.rejects(reportLinks.listLinks(t.app, manager, a, id), fails('not_found'))
    await assert.rejects(sharedReports.schedule(t.app, manager, a, id), fails('not_found'))
    await assert.rejects(reportDelivery.plan(t.app, manager, a, id), fails('not_found'))
    await assert.rejects(sharedReports.state(t.app, manager, a, id), fails('not_found'))
    const directory = await reportTemplates.directory(t.app, manager, org)
    assert.deepEqual(
      directory.items.map((x) => x.id),
      [kept],
    )
    // An open editor cannot bring it back.
    await assert.rejects(
      storeDocument(t.app, manager, a, { id, title: 'Late', version: 1, maximumCents: 0, body }),
      fails('conflict'),
    )
    // Nor does its schedule run.
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=1')
    await runAutomationPlannerTick(worker)
    await sharedReports.issueEditions(worker)
    const editions = await t.admin.query('SELECT 1 FROM app.report_edition')
    assert.equal(editions.rowCount, 0)

    await trash.restore(manager, a, { ids: [entry.id] })
    assert.equal((await open()).state, 'ready')
    const back = await sharedReports.schedule(t.app, manager, a, id)
    assert.equal(back.schedule?.state, 'paused')

    // After its time the worker removes the report and everything that belongs to it.
    await trash.put(manager, a, { kind: trashed, items: [id] })
    await t.admin.query('UPDATE app.trash_entry SET expires_at=1')
    await worker.process((tx) => tx.execute('SELECT app.empty_trash(10)'))
    const rest = await t.admin.query(
      `SELECT (SELECT count(*) FROM data.document WHERE id=$1)::int AS documents,
        (SELECT count(*) FROM jobs.automation_schedule)::int AS plans,
        (SELECT count(*) FROM app.public_report_link)::int AS links,
        (SELECT count(*) FROM app.trash_entry)::int AS entries`,
      [id],
    )
    assert.deepEqual(rest.rows, [{ documents: 0, plans: 0, links: 0, entries: 0 }])
    await assert.rejects(
      storeDocument(t.app, manager, a, { id, title: 'Late', version: null, maximumCents: 0, body }),
      fails('conflict'),
    )
  } finally {
    await worker.close()
  }
})

// Connections write reports from the next stage on. Until then the test gives the open session
// what such a connection will have: the right to write, but no person behind it.
async function asConnection(t: TestSystem, run: () => Promise<void>) {
  const names = [
    'app.identity()',
    'app.permits(uuid,boolean)',
    'app.pin_site_for_work(uuid,text)',
    'app.module_site(text,boolean)',
    'app.preferences(uuid)',
  ]
  const before: string[] = []
  for (const name of names) {
    const { rows } = await t.admin.query<{ def: string }>(
      'SELECT pg_get_functiondef($1::regprocedure) AS def',
      [name],
    )
    before.push(rows[0]?.def ?? '')
  }
  const head = 'LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS'
  await t.admin.query(
    `CREATE OR REPLACE FUNCTION app.identity() RETURNS TABLE(actor text,granted_site uuid,granted_org uuid,binding text) ${head}
      $$SELECT s."userId",app.config('site')::uuid,app.config('org')::uuid,'grant:00000000-0000-4000-8000-000000000001'
        FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId'$$;
     CREATE OR REPLACE FUNCTION app.permits(target uuid,writing boolean) RETURNS boolean ${head}
      $$SELECT target::text=app.config('site')$$;
     CREATE OR REPLACE FUNCTION app.preferences(w uuid) RETURNS jsonb ${head} $$SELECT '{"canManage":true}'::jsonb$$;
     CREATE OR REPLACE FUNCTION app.pin_site_for_work(w uuid,expected text) RETURNS void ${head} $$SELECT$$;
     CREATE OR REPLACE FUNCTION app.module_site(feature text,writing boolean) RETURNS uuid ${head}
      $$SELECT app.config('site')::uuid$$`,
  )
  try {
    await run()
  } finally {
    for (const def of before) await t.admin.query(def)
  }
}

await test('a new recipient of a connection waits for one confirmation by a person', async () => {
  await using t = await setup()
  const { a, b, org, owner, reader, other } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','reports@studio.example',1,$1)`,
      [Date.now()],
    )
    const manager = await stamp(t, owner, a)
    const id = await save(t, manager, a)
    const mail = (address: string, at?: number) => ({
      recipients: [address],
      expiry: '90d' as const,
      confirmed: true as const,
      ...(at && { at }),
    })
    const deliver = (address: string, at?: number) =>
      reportDelivery.deliver(t.app, manager, origin, a, id, mail(address, at))
    const outbox = async () =>
      (
        await t.admin.query<{ recipient: string }>(
          'SELECT recipient FROM app.mail_outbox ORDER BY recipient',
        )
      ).rows.map((row) => row.recipient)

    // What a person enters goes out at once, as before.
    assert.equal((await deliver('anna@kunde.example')).state, 'sent')
    assert.deepEqual(await outbox(), ['anna@kunde.example'])

    await asConnection(t, async () => {
      assert.equal((await deliver('Anna@kunde.example')).state, 'sent')
      for (const at of [undefined, Date.now() + day]) {
        const result = await deliver('ben@kunde.example', at)
        assert.deepEqual(result, { state: 'waiting', recipients: ['ben@kunde.example'] })
      }
      // It cannot allow the address itself, and a mail past the service is refused in SQL.
      await assert.rejects(
        reportDelivery.decideRecipient(t.app, manager, a, {
          address: 'ben@kunde.example',
          decision: 'allow',
        }),
        fails('forbidden'),
      )
      const plan = { version: 0, recipients: ['anna@kunde.example', 'ben@kunde.example'], note: null }
      const saved = await reportDelivery.savePlan(t.app, manager, origin, a, id, plan)
      assert.deepEqual(saved.waiting, ['ben@kunde.example'])
    })
    assert.equal((await outbox()).length, 2)

    // Changing the note does not allow an address nobody has looked at.
    const kept = await reportDelivery.savePlan(t.app, manager, origin, a, id, {
      version: 1,
      recipients: ['anna@kunde.example', 'ben@kunde.example'],
      note: 'New note',
    })
    assert.deepEqual(kept.waiting, ['ben@kunde.example'])
    const list = await reportDelivery.recipients(t.app, manager, a)
    assert.deepEqual(
      list.items.map((x) => [x.address, x.state]),
      [
        ['ben@kunde.example', 'waiting'],
        ['anna@kunde.example', 'allowed'],
      ],
    )
    assert.equal(list.canDecide, true)
    assert.deepEqual(await reportDelivery.suggestions(t.app, manager, a), ['anna@kunde.example'])
    // Readers see nobody, another website has its own list.
    const viewer = await stamp(t, reader, a)
    const hidden = await reportDelivery.recipients(t.app, viewer, a)
    assert.deepEqual([hidden.canDecide, hidden.items], [false, []])
    const elsewhere = await reportDelivery.recipients(t.app, await stamp(t, owner, b), b)
    assert.deepEqual(elsewhere.items, [])
    // It stands in the shared list of open approvals until somebody decides.
    const approvals = async (who: Principal, sites?: (typeof a)[]) =>
      (await updateService(t.app).approvals(who, org, { kinds: ['recipient'], sites })).items
    const [open, ...more] = await approvals(owner)
    assert.equal(more.length, 0)
    assert.deepEqual(
      [open?.id, open?.title, open?.workspaceId, open?.decides, open?.mine],
      ['ben@kunde.example', 'ben@kunde.example', a, true, true],
    )
    assert.ok(open?.person)
    assert.deepEqual(await approvals(owner, [b]), [])
    assert.deepEqual(await approvals(reader), [])
    await assert.rejects(approvals(other), fails('not_found'))

    // The schedule mails only allowed addresses until a person decides.
    await sharedReports.changeSchedule(t.app, manager, a, {
      ...{ id, version: null, action: 'save', cadence: 'weekly', day: 1 },
    })
    const mailed = async () => {
      const { rows } = await t.admin.query<{ list: string[] }>(
        `SELECT array_agg(address ORDER BY address) AS list FROM app.report_delivery d
         JOIN app.report_delivery_recipient r ON r.delivery_id=d.id WHERE d.created_by='schedule'`,
      )
      return rows[0]?.list
    }
    const first = await sharedReports.issueNow(t.app, manager, a, id)
    assert.equal(first.state, 'pending')
    // Asking twice answers the same edition.
    assert.deepEqual(await sharedReports.issueNow(t.app, manager, a, id), first)
    const { rows } = await t.admin.query<{ delivery: string }>('SELECT delivery FROM app.report_edition')
    assert.equal(rows.length, 1)
    await t.admin.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,epoch,provider,target,label,
         fingerprint,created_at,fetched_at,snapshot)
       SELECT id,organization_id,customer_id,'monitoring',$2,'tracking','garten','Tracking',repeat('f',64),1,$3,$4
       FROM app.workspace WHERE id=$1`,
      [a, t.epoch, Date.now(), traffic()],
    )
    await sharedReports.processEdition(worker, rows[0]?.delivery ?? '')
    assert.deepEqual(await mailed(), ['anna@kunde.example'])
    await reconcileAutomationCompletions(worker)

    const allowed = await reportDelivery.decideRecipient(t.app, manager, a, {
      address: 'BEN@kunde.example',
      decision: 'allow',
    })
    assert.ok(allowed.items.every((x) => x.state === 'allowed'))
    assert.deepEqual(await approvals(owner), [])
    assert.deepEqual((await reportDelivery.plan(t.app, manager, a, id)).waiting, [])
    const removed = await reportDelivery.decideRecipient(t.app, manager, a, {
      address: 'ben@kunde.example',
      decision: 'remove',
    })
    assert.equal(removed.items.length, 1)
    assert.deepEqual((await reportDelivery.plan(t.app, manager, a, id)).recipients, [
      'anna@kunde.example',
    ])
  } finally {
    await worker.close()
  }
})
function traffic() {
  const today = Date.parse(iso(Date.now()))
  const days = Array.from({ length: 70 }, (_, i) => ({
    ...{ date: iso(today - (70 - i) * day), visitors: null, visits: 10 },
    ...{ views: 30, bounce: 50, duration: 60 },
  }))
  const values = { visitors: null, visits: 700, views: 2100, bounce: 50, duration: 60 }
  return {
    ...{ kind: 'traffic', previous: null, groups: {}, live: null, vitals: null, groupMetric: 'visits' },
    current: { period: { from: days[0]?.date, to: days.at(-1)?.date }, values, days },
  }
}

await test('a mail for later goes out once and checks everything again', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const manager = await stamp(t, owner, a)
    const id = await save(t, manager, a)
    const later = (address: string) =>
      reportDelivery.deliver(t.app, manager, origin, a, id, {
        ...{
          recipients: [address],
          expiry: '30d',
          confirmed: true,
          at: Date.now() + day,
          note: 'Hello',
        },
      })
    const plan = async (address: string) => {
      const result = await later(address)
      assert.ok(result.state === 'planned')
      return result.id
    }
    const list = async () =>
      (await reportDelivery.deliveries(t.app, manager, a, id)).items.map((x) => [
        x.recipients[0]?.address,
        x.state,
        x.failure,
      ])
    const due = (at = 1) =>
      t.admin.query('UPDATE app.report_send SET due_at=$1 WHERE state=$2', [at, 'planned'])
    const stopped = await plan('stop@kunde.example')
    await reportDelivery.cancelDelivery(t.app, manager, a, stopped)
    await reportDelivery.cancelDelivery(t.app, manager, a, stopped)
    await plan('anna@kunde.example')
    await assert.rejects(
      reportDelivery.deliver(t.app, manager, origin, a, id, {
        ...{ recipients: ['anna@kunde.example'], expiry: '30d', confirmed: true, at: 1000 },
      }),
      fails('invalid_request'),
    )

    // Not due yet, and without a mail server it waits a day before it gives up.
    await reportDelivery.sendDue(worker)
    await due(Date.now() - 1000)
    await reportDelivery.sendDue(worker)
    assert.deepEqual((await list()).map((x) => x[1]).sort(), ['cancelled', 'planned'])
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','reports@studio.example',1,$1)`,
      [Date.now()],
    )
    await reportDelivery.sendDue(worker)
    await reportDelivery.sendDue(worker)
    const outbox = await t.admin.query<{ recipient: string; text_body: string }>(
      'SELECT recipient,text_body FROM app.mail_outbox',
    )
    assert.equal(outbox.rowCount, 1)
    assert.equal(outbox.rows[0]?.recipient, 'anna@kunde.example')
    assert.match(outbox.rows[0].text_body, /Hello[\s\S]*https:\/\/app\.example\/r\//)

    // A denied address, a deleted report and a lost right end with a reason.
    await plan('ben@kunde.example')
    await reportDelivery.decideRecipient(t.app, manager, a, {
      address: 'ben@kunde.example',
      decision: 'deny',
    })
    await due()
    await reportDelivery.sendDue(worker)
    await plan('cleo@kunde.example')
    await trashService(t.app).put(manager, a, { kind: trashed, items: [id] })
    await due()
    await reportDelivery.sendDue(worker)
    const { rows } = await t.admin.query<{ failure: string }>(
      "SELECT failure FROM app.report_send WHERE state='failed' ORDER BY created_at",
    )
    assert.deepEqual(
      rows.map((row) => row.failure),
      ['recipients', 'report'],
    )
    assert.equal((await t.admin.query('SELECT 1 FROM app.mail_outbox')).rowCount, 1)
  } finally {
    await worker.close()
  }
})

await test('the organization sees all reports and schedules it may read', async () => {
  await using t = await setup()
  const { a, b, c, org, foreignOrg, owner, reader, other } = t.fixture
  const manager = await stamp(t, owner, a)
  const first = await save(t, manager, a)
  const draft = await save(t, manager, a, true)
  const second = await save(t, await stamp(t, owner, b), b)
  await save(t, await stamp(t, other, c), c)
  const plan = { id: first, version: null, action: 'save', cadence: 'monthly', day: 3 } as const
  await sharedReports.changeSchedule(t.app, manager, a, plan)
  const ids = async (who: Principal, query = {}) =>
    (await reportTemplates.directory(t.app, who, org, query)).items.map((x) => x.id)
  assert.deepEqual(new Set(await ids(manager)), new Set([first, draft, second]))
  assert.deepEqual(await ids(manager, { draft: true }), [draft])
  assert.deepEqual(await ids(manager, { site: b }), [second])
  const planned = await reportTemplates.directory(t.app, manager, org, { scheduled: true })
  assert.deepEqual(
    planned.items.map((x) => [x.id, x.schedule?.cadence, x.schedule?.day, x.schedule?.state]),
    [[first, 'monthly', 3, 'active']],
  )
  const page = await reportTemplates.directory(t.app, manager, org, { limit: 2 })
  assert.ok(page.nextCursor)
  const rest = await reportTemplates.directory(t.app, manager, org, {
    limit: 2,
    cursor: page.nextCursor,
  })
  assert.deepEqual([page.items.length, rest.items.length, rest.nextCursor], [2, 1, null])
  // Somebody with one website sees that one, another organization nothing.
  const viewer = await stamp(t, reader, a)
  assert.ok(!(await ids(viewer)).includes(second))
  assert.deepEqual(await ids(await stamp(t, other, c)), [])
  assert.equal(
    (await reportTemplates.directory(t.app, await stamp(t, other, c), foreignOrg)).items.length,
    1,
  )
})

await test('old active links stay visible and a public table retains its total', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const manager = await stamp(t, owner, a)
  const id = DocumentId.parse(randomUUID())
  const table = { columns: ['Page'], numeric: [], rows: [['/']], total: 237 }
  await storeDocument(t.app, manager, a, {
    id,
    title: 'Search',
    version: null,
    maximumCents: 0,
    body: { ...body, sections: [{ ...body.sections[0]!, table }] },
  })
  const link = await reportLinks.createLink(t.app, manager, a, id, { expiry: 'never', confirmed: true })
  const opened = await reportLinks.openReport(t.app, { id: link.id, secret: link.secret }, randomUUID())
  assert.ok(opened.state === 'ready')
  assert.deepEqual(opened.report.sections[0]?.table, table)
  await t.admin.query(
    `INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,
    content,created_by,created_at,revoked_at,epoch)
    SELECT left(md5(n::text),12),workspace_id,document_id,organization_id,repeat(md5(n::text),2),
    content,created_by,created_at+n,created_at+n,epoch
    FROM app.public_report_link CROSS JOIN generate_series(1,51) n WHERE id=$1`,
    [link.id],
  )
  const links = await reportLinks.listLinks(t.app, manager, a, id)
  assert.equal(links.items.length, 50)
  assert.equal(links.items[0]?.id, link.id)
})

await test('a browser confirmation cannot create a second delivery after a lost response', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const manager = await stamp(t, owner, a)
  const id = await save(t, manager, a)
  await t.admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
    VALUES('smtp.test',587,'starttls','reports@studio.example',1,$1)`,
    [Date.now()],
  )
  const input = {
    delivery: randomUUID(),
    recipients: ['report@kunde.example'],
    expiry: '90d',
    confirmed: true,
  } as const
  const send = () =>
    reportDelivery.send(t.app, manager, origin, a, id, { ...input, recipients: [...input.recipients] })
  await send()
  await assert.rejects(send(), fails('conflict'))
  assert.deepEqual(
    (await reportDelivery.deliveries(t.app, manager, a, id)).items.map((m) => m.id),
    [input.delivery],
  )
  assert.equal((await t.admin.query('SELECT 1 FROM app.mail_outbox')).rowCount, 1)
  assert.equal((await reportLinks.listLinks(t.app, manager, a, id)).items.length, 1)
})

await test('a full outbox leaves the whole delivery planned until both messages fit', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const manager = await stamp(t, owner, a)
  const id = await save(t, manager, a)
  const worker = await t.worker()
  try {
    const recipients = ['anna@kunde.example', 'ben@kunde.example']
    const planned = await reportDelivery.deliver(t.app, manager, origin, a, id, {
      recipients,
      expiry: '90d',
      confirmed: true,
      at: Date.now() + day,
    })
    assert.ok(planned.state === 'planned')
    await t.admin.query('UPDATE app.report_send SET due_at=1 WHERE id=$1', [planned.id])
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','reports@studio.example',1,1)`,
    )
    await t.admin.query(
      `INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at)
       SELECT 'fill:'||n,'message','other@kunde.example','Other','Body',$1 FROM generate_series(1,999) n`,
      [Date.now()],
    )
    const sent = async () =>
      (
        await t.admin.query<{ recipient: string }>(
          'SELECT recipient FROM app.mail_outbox WHERE recipient=ANY($1) ORDER BY recipient',
          [recipients],
        )
      ).rows.map((row) => row.recipient)
    await reportDelivery.sendDue(worker)
    const history = await reportDelivery.deliveries(t.app, manager, a, id)
    assert.deepEqual(
      history.items.map((m) => [m.id, m.state, m.failure]),
      [[planned.id, 'planned', null]],
    )
    assert.deepEqual(await sent(), [])
    assert.equal((await reportLinks.listLinks(t.app, manager, a, id)).items.length, 0)
    await t.admin.query(
      "UPDATE app.mail_outbox SET state='sent',finished_at=$1 WHERE idempotency='fill:1'",
      [Date.now()],
    )
    await reportDelivery.sendDue(worker)
    await reportDelivery.sendDue(worker)
    assert.deepEqual(await sent(), recipients)
    assert.equal((await reportLinks.listLinks(t.app, manager, a, id)).items.length, 1)
  } finally {
    await worker.close()
  }
})

await test('a refusal at link creation rolls back the queued mail and keeps the reason', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const manager = await stamp(t, owner, a)
  const id = await save(t, manager, a)
  const worker = await t.worker()
  try {
    const planned = await reportDelivery.deliver(t.app, manager, origin, a, id, {
      recipients: ['report@kunde.example'],
      expiry: '90d',
      confirmed: true,
      at: Date.now() + 3600000,
    })
    assert.ok(planned.state === 'planned')
    await t.admin.query('UPDATE app.report_send SET due_at=1 WHERE id=$1', [planned.id])
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','reports@studio.example',1,$1)`,
      [Date.now()],
    )
    // Revoke permission between enqueueing and the final recipient check.
    await t.admin.query(`
      CREATE FUNCTION app.deny_during_delivery() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
      BEGIN
        UPDATE app.report_recipient SET state='denied' WHERE key=lower(NEW.recipient) AND state='allowed';
        RETURN NEW;
      END $$;
      CREATE TRIGGER deny_during_delivery AFTER INSERT ON app.mail_outbox
        FOR EACH ROW EXECUTE FUNCTION app.deny_during_delivery()`)
    await reportDelivery.sendDue(worker)
    await reportDelivery.sendDue(worker)
    const history = await reportDelivery.deliveries(t.app, manager, a, id)
    assert.deepEqual(
      history.items.map((m) => [m.id, m.failure]),
      [[planned.id, 'recipients']],
    )
    assert.equal((await t.admin.query('SELECT 1 FROM app.mail_outbox')).rowCount, 0)
    assert.equal((await reportLinks.listLinks(t.app, manager, a, id)).items.length, 0)
  } finally {
    await worker.close()
  }
})
