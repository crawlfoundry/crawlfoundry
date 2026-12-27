// Reports for programs (docs/adr/0020-agent-access.md): purchased data stays in the application,
// nothing is mailed without a confirmation and an allowed address, and a link shows up once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { DocumentId, type Report, type ReportChapter } from '@crawlfoundry/contracts/documents'
import { digest, reportDelivery, reportLinks, sharedReports, storeDocument } from '@crawlfoundry/core'
import { printExport } from '@crawlfoundry/core/worker'
import { listScopes, type Principal } from '@crawlfoundry/database'
import { agentServer, origin, without, type Channel } from '../agent.ts'
import { october, ranked } from '../capabilities/reports.ts'
import { setSetupModules, setup, type TestSystem } from '../setup.ts'
import { marketReceipt } from './market-channel-fixture.ts'

const day = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
type Section = { index: number; chapter: string | null; text?: string; withheld?: true }
type Gap = { fields: string[]; reason: string }
const fails = (code: string) => (error: unknown) => (error as { code?: string }).code === code

async function person(t: TestSystem) {
  const { a, owner } = t.fixture
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  return { ...owner, expectedAccess: scope.stamp }
}
async function saved(t: TestSystem, body: Report) {
  const id = DocumentId.parse(randomUUID())
  await storeDocument(t.app, await person(t), t.fixture.a, {
    ...{ id, title: 'Monatsbericht', version: null, maximumCents: 0 },
    body,
  })
  return id
}
const mailServer = (t: TestSystem) =>
  t.admin.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
    VALUES('smtp.example',465,'tls','post@agentur.example',1,1)`)
const mails = async (t: TestSystem) =>
  (await t.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM app.mail_outbox')).rows[0]?.n

// One purchase of each kind inside the period, all without an agreement about programs.
function purchases(t: TestSystem, at: number) {
  const { a, org, customerA, owner } = t.fixture
  const guarded = async (table: string, text: string, values: unknown[]) => {
    await t.admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    try {
      await t.admin.query(text, values)
    } finally {
      await t.admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    }
  }
  const stored = async (kind: string, body: object) => {
    const id = randomUUID()
    await guarded(
      'data.document',
      `INSERT INTO data.document(workspace_id,id,number,kind,title,body,fingerprint,created_at,updated_at)
       SELECT $1,$2,1+(SELECT max(number) FROM data.document WHERE workspace_id=$1),$3,'Gekauft',$4,$5,$6,$6`,
      [a, id, kind, body, digest(id), at],
    )
    return id
  }
  const market = async (kind: 'marketLinks' | 'domainSnapshot') => {
    const id = await stored(kind, { kind, domain: 'shop.example', date: iso(at), delivery: 'purchase' })
    const account = await marketReceipt(t, a, id, false)
    const { rows } = await t.admin.query<{ id: string }>(
      `INSERT INTO data.domain_profile(organization_id,customer_id,domain,created_at,updated_at)
       VALUES($1,$2,'shop.example',1,1)
       ON CONFLICT(organization_id,customer_id,domain) DO UPDATE SET updated_at=2 RETURNING id`,
      [org, customerA],
    )
    await t.admin.query(
      `INSERT INTO data.domain_observation(profile_id,workspace_id,document_id,kind,module,market_key,
         observed_day,fetched_at,source,label,rows,total,partial,simulated)
       VALUES($1,$2,$3,$4,$5,'DE|de',$6,$7,'purchase','Bericht',1,1,false,false)`,
      [rows[0]?.id, a, id, kind, kind === 'marketLinks' ? 'links' : 'ranked', iso(at), at],
    )
    return account
  }
  return {
    rankings: async () => {
      const id = randomUUID()
      await guarded(
        'jobs.keyword_order',
        `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
           access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,
           accepted_at,sent_at,generation,settled_at,charged,tags)
         VALUES($1,$2,$3,$4,$5,$6,repeat('a',64),repeat('b',64),repeat('c',64),repeat('d',64),$7,'partial',
           5,1,1,$8::bigint,$8::bigint+300000,$8::bigint,$8::bigint,3,$8::bigint+1000,3,'[]')`,
        [
          ...[id, a, org, customerA, t.epoch, owner.subject],
          ...[{ quote: { kind: 'serp', simulated: false, items: [] } }, at],
        ],
      )
      return undefined
    },
    visibility: async () => {
      const id = await stored('answer', { kind: 'answer', observedAt: at, prompt: randomUUID() })
      const provider = 'google_ai_overview'
      await guarded(
        'data.visibility_run',
        `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,
           maximum_cents,started_at,sent_at,finished_at,receipt)
         VALUES($1,$2,gen_random_uuid(),gen_random_uuid(),$3,repeat('a',64),$4,repeat('b',64),$4,1,$5,$5,$5,$6)`,
        [id, a, owner.subject, provider, at, { provider, simulated: false }],
      )
      return undefined
    },
    local: async () => {
      await t.admin.query(
        `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,
           slot_at,accepted_at,maximum_cents,cost_cents,state,next_check,surface,documents)
         VALUES(gen_random_uuid(),$1,$2,$3,$4,repeat('a',64),$5,$5,9,9,'ready',1,'organic',ARRAY[gen_random_uuid()])`,
        [a, org, customerA, t.epoch, at],
      )
      return undefined
    },
    links: () => market('marketLinks'),
    rivals: () => market('domainSnapshot'),
  }
}

for (const channel of ['api', 'mcp'] satisfies Channel[])
  await test(`purchased data of a report stays in the application, as ${channel}`, async (suite) => {
    await using t = await setup()
    await using server = await agentServer(t)
    const { a, org } = t.fixture
    const at = Date.now() - 3 * day
    const period = { from: iso(at - 20 * day), to: iso(at + day) }
    const chapters: ReportChapter[] = [
      ...(['summary', 'search', 'rankShare', 'ai', 'local', 'links', 'rivals'] as const),
    ]
    const base = october.sections[0] ?? assert.fail()
    const secret = (chapter: string) => 'Geheim-' + chapter
    const id = await saved(t, {
      ...october,
      period,
      sections: chapters.map((chapter) => ({
        ...base,
        ...{ chapter, heading: 'Kapitel ' + chapter, date: period.to, text: secret(chapter) },
      })),
    })
    const program = await server.connect(channel)
    const site = '/api/v1/sites/' + a
    const get = (view: 'content' | 'links' = 'content') =>
      channel === 'mcp'
        ? server.call(program, 'reports_get', { reportId: id, view })
        : server.rest(program, 'GET', `${site}/reports/${id}${view === 'content' ? '' : '/' + view}`)
    async function withheld() {
      const { status, body, text } = await get()
      assert.equal(status, 200, text)
      const { sections } = body.data as { sections: Section[] }
      const shut = sections.flatMap((s) => (s.withheld ? [s.chapter ?? ''] : []))
      for (const chapter of chapters)
        assert.equal(text.includes(secret(chapter)), !shut.includes(chapter), chapter)
      const gaps = sections.flatMap((s) => (s.withheld ? [`sections.${s.index}`] : []))
      const missing = body.missing as (Gap & { next?: string })[]
      assert.deepEqual(
        missing.map(({ fields, reason }) => ({ fields, reason })),
        gaps.length ? [{ fields: gaps, reason: 'not_shared' }] : [],
      )
      // Nobody confirmed the contract on this installation, so the gap says who can and where.
      for (const { next } of missing)
        assert.match(next ?? '', /administrator.+settings, Operator, Providers/)
      return shut.sort()
    }
    assert.deepEqual(await withheld(), [])

    const buy = purchases(t, at)
    const expected = new Set<string>()
    const accounts: Record<string, string | undefined> = {}
    for (const [group, chapter] of [
      ['rankings', 'rankShare'],
      ['visibility', 'ai'],
      ['local', 'local'],
      ['links', 'links'],
      ['rivals', 'rivals'],
    ] as const)
      await suite.test(`${group} without an agreement`, async () => {
        accounts[group] = await buy[group]()
        // Rankings of competitors come from the same purchases, and the summary from all of them.
        for (const name of [chapter, 'summary', ...(group === 'rankings' ? ['rivals'] : [])])
          expected.add(name)
        assert.deepEqual(await withheld(), [...expected].sort())
      })
    await suite.test('a new report leaves the same chapters out and names them', async () => {
      const input = { ...period, chapters }
      const preview =
        channel === 'mcp'
          ? await server.call(program, 'reports_get', { view: 'preview', ...input })
          : await server.rest(program, 'POST', site + '/reports/preview', input)
      assert.equal(preview.status, 200, preview.text)
      const [gap] = preview.body.missing as Gap[]
      assert.equal(gap?.reason, 'not_shared')
      assert.deepEqual([...gap.fields].sort(), ['ai', 'links', 'local', 'rankShare', 'rivals'])
    })
    await suite.test('files hold the free chapters only, and nobody gets a link', async () => {
      const file =
        channel === 'mcp'
          ? await server.rest(
              await server.connect('api'),
              'GET',
              `${site}/reports/${id}/export?format=json`,
            )
          : await server.rest(program, 'GET', `${site}/reports/${id}/export?format=json`)
      assert.equal(file.status, 200, file.text)
      const [gap] = file.body.missing as Gap[]
      assert.equal(gap?.fields.length, 6)
      const share =
        channel === 'mcp'
          ? await server.call(program, 'reports_share', { action: 'link', reportId: id })
          : await server.rest(program, 'POST', `${site}/reports/${id}/links`, {})
      assert.deepEqual([share.status, share.body.error], [403, 'not_shared'])
      const list = await get('links')
      assert.deepEqual((list.body.data as { items: unknown[] }).items, [])
    })
    await suite.test('an agreement opens its own chapter on its own way only', async () => {
      const agree = (way: string) => {
        const agreement = randomUUID()
        return t.admin.query(
          `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,
             channel,product,recipient,reference,evidence_hash,expires_at)
           VALUES($1,$2,'selfhost',$3,$4,'dataforseo',$5,$6,'marketLinks',$7,'test',$8,$9)`,
          [
            ...[agreement, t.epoch, org, a, accounts.links, way, program.connection.id],
            ...[digest(agreement), Date.now() + 60000],
          ],
        )
      }
      await agree(channel === 'api' ? 'mcp' : 'api')
      assert.ok((await withheld()).includes('links'))
      await agree(channel)
      expected.delete('links')
      assert.deepEqual(await withheld(), [...expected].sort())
    })
    await suite.test(
      'without the right for an area its chapters are missing for that reason',
      async () => {
        const limited = await server.connect(channel, { rights: without('search_console', 'read') })
        const input = { ...period, chapters: ['search'] }
        const preview =
          channel === 'mcp'
            ? await server.call(limited, 'reports_get', { view: 'preview', ...input })
            : await server.rest(limited, 'POST', site + '/reports/preview', input)
        assert.equal(preview.status, 200, preview.text)
        assert.deepEqual(preview.body.missing, [{ fields: ['search'], reason: 'no_right' }])
      },
    )
    await suite.test('a chapter that stays empty is named with its reason', async () => {
      const ask = async (view: 'preview' | 'options', input: object) => {
        const { status, body, text } =
          channel === 'mcp'
            ? await server.call(program, 'reports_get', { view, ...period, ...input })
            : view === 'options'
              ? await server.rest(
                  program,
                  'GET',
                  `${site}/reports/options?${new URLSearchParams(period)}`,
                )
              : await server.rest(program, 'POST', site + '/reports/preview', { ...period, ...input })
        assert.equal(status, 200, text)
        const { missing } = body as { missing: (Gap & { next?: string })[] }
        return (chapter: string) => missing.find(({ fields }) => fields.includes(chapter))
      }
      const chosen = { chapters: ['health', 'searchPages', 'summary'], depth: 'changes' }
      const preview = await ask('preview', chosen)
      assert.equal(preview('health')?.reason, 'not_measured')
      assert.equal(preview('searchPages')?.reason, 'left_out')
      assert.match(preview('searchPages')?.next ?? '', /depth changes/)
      const options = await ask('options', {})
      assert.equal(options('health')?.reason, 'not_measured')
      assert.equal(options('visitors')?.reason, 'not_connected')
    })
  })

type Sending = {
  state: string
  confirm: string | null
  recipients: { address: string; state: string }[]
  subject: string
  deliveryId: string | null
}
await test('a report is mailed once, after a confirmation and to allowed addresses', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  await mailServer(t)
  const { a } = t.fixture
  const manager = await person(t)
  const id = await saved(t, october)
  const program = await server.connect('mcp')
  const send = (args: object = {}) =>
    server.call(program, 'reports_send', { action: 'send', reportId: id, ...args })
  const sending = async (args: object = {}) => {
    const { status, body, text } = await send(args)
    assert.equal(status, 200, text)
    assert.doesNotMatch(text, /\/r\/[\w-]{12}/)
    return { ...(body.data as Sending), link: String(body.link) }
  }
  const recipients = ['chefin@kunde.example']
  let code = ''

  await suite.test('without any known address the caller has to name one', async () => {
    const { status, body } = await send()
    assert.deepEqual([status, body.fields], [400, [{ path: 'recipients', issue: 'required' }]])
  })
  await suite.test('a new address waits for a person and gets nothing', async () => {
    const first = await sending({ recipients })
    assert.deepEqual([first.state, first.confirm], ['waiting', null])
    assert.deepEqual(first.recipients, [{ address: recipients[0], state: 'waiting' }])
    assert.match(first.link, /\/reports$/)
    const { items } = await reportDelivery.recipients(t.app, manager, a)
    assert.deepEqual(
      items.map((entry) => [entry.address, entry.state]),
      [[recipients[0], 'waiting']],
    )
    assert.equal(await mails(t), 0)
    // The program cannot decide for the person.
    const { digest: hash, resource } = {
      digest: digest(program.token),
      resource: origin + program.address,
    }
    const actor: Principal = {
      ...{ kind: 'mcp', digest: hash, resource, client: '', area: 'reports', right: 'write' },
    }
    await assert.rejects(
      reportDelivery.decideRecipient(t.app, actor, a, {
        address: String(recipients[0]),
        decision: 'allow',
      }),
      fails('forbidden'),
    )
  })
  await suite.test('then the first answer shows the mail and sends nothing', async () => {
    await reportDelivery.decideRecipient(t.app, manager, a, {
      address: String(recipients[0]),
      decision: 'allow',
    })
    const shown = await sending({ note: 'Der Oktober lief gut.' })
    assert.equal(shown.state, 'confirm')
    assert.deepEqual(shown.recipients, [{ address: recipients[0], state: 'allowed' }])
    assert.equal(shown.subject, 'Monatsbericht')
    assert.equal(await mails(t), 0)
    code = shown.confirm ?? assert.fail()
  })
  await suite.test('another mail than the confirmed one is refused', async () => {
    for (const args of [
      { note: 'Etwas anderes.' },
      {},
      { note: 'Der Oktober lief gut.', expiry: '1y' },
    ]) {
      const { status, body } = await send({ ...args, confirm: code })
      assert.deepEqual([status, (body.fields as { path: string }[])[0]?.path], [400, 'confirm'])
    }
    assert.equal(await mails(t), 0)
  })
  await suite.test('two confirmations at the same moment send one mail', async () => {
    const both = await Promise.all(
      [1, 2].map(() => send({ note: 'Der Oktober lief gut.', confirm: code })),
    )
    assert.deepEqual(both.map(({ status }) => (status === 200 ? 'sent' : 'refused')).sort(), [
      'refused',
      'sent',
    ])
    assert.equal(await mails(t), 1)
    const again = await send({ note: 'Der Oktober lief gut.', confirm: code })
    assert.deepEqual(
      [again.status, again.body.fields],
      [400, [{ path: 'confirm', issue: 'already_sent' }]],
    )
    assert.equal(await mails(t), 1)
    const { data } = (await server.call(program, 'reports_get', { reportId: id, view: 'deliveries' }))
      .body
    const { items } = data as { items: { state: string }[] }
    assert.deepEqual(
      items.map(({ state }) => state),
      ['sent'],
    )
  })
  await suite.test('a planned mail needs the same steps and can be called off', async () => {
    const at = new Date(Date.now() + day).toISOString()
    const shown = await sending({ at })
    const planned = await sending({ at, confirm: shown.confirm })
    assert.equal(planned.state, 'planned')
    assert.deepEqual((await send({ at, confirm: shown.confirm })).body.fields, [
      { path: 'confirm', issue: 'already_sent' },
    ])
    const cancel = (reportId: string) =>
      server.call(program, 'reports_send', {
        ...{ action: 'cancel', reportId, deliveryId: planned.deliveryId },
      })
    assert.equal((await cancel(await saved(t, october))).status, 404)
    assert.equal((await cancel(id)).status, 200)
    assert.equal(await mails(t), 1)
  })
  await suite.test('recipients of new editions are confirmed as well', async () => {
    const editions = (args: object) =>
      server.call(program, 'reports_send', { action: 'editions', reportId: id, recipients, ...args })
    const shown = (await editions({})).body.data as { state: string; confirm: string; repeats: boolean }
    assert.deepEqual([shown.state, shown.repeats], ['confirm', false])
    assert.deepEqual((await reportDelivery.plan(t.app, manager, a, id)).recipients, [])
    assert.equal((await editions({ confirm: shown.confirm })).status, 200)
    assert.deepEqual((await reportDelivery.plan(t.app, manager, a, id)).recipients, recipients)
  })
  await suite.test('a draft is not sent', async () => {
    const draft = await saved(t, { ...october, draft: true })
    const { status, body } = await send({ reportId: draft, recipients })
    assert.deepEqual([status, body.fields], [400, [{ path: 'reportId', issue: 'still_a_draft' }]])
  })
  await suite.test('repeating a refused confirmation returns the original refusal', async () => {
    await purchases(t, Date.parse(october.period.from) + day).rankings()
    const view = await server.call(program, 'reports_get', { reportId: id, view: 'content' })
    assert.equal(view.status, 200)
    assert.doesNotMatch(view.text, /Das Wichtigste/)
    const { confirm } = await sending({ recipients })
    assert.ok(confirm)
    const before = await mails(t)
    for (let attempt = 0; attempt < 2; attempt++) {
      const { status, body } = await send({ recipients, confirm })
      assert.deepEqual([status, body.error], [403, 'not_shared'])
    }
    const history = await reportDelivery.deliveries(t.app, manager, a, id)
    assert.equal(history.items.filter((item) => item.failure === 'not_shared').length, 1)
    assert.equal(await mails(t), before)
  })
})

await test('the address of a link is shown once and never recorded', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = t.fixture
  const id = await saved(t, october)
  const other = await saved(t, october)
  const program = await server.connect('mcp')
  const share = (args: object) => server.call(program, 'reports_share', args)
  const { status, body, text } = await share({ action: 'link', reportId: id })
  assert.equal(status, 200, text)
  const { url, linkId, expiresAt } = body.data as Record<'url' | 'linkId' | 'expiresAt', string>
  const secret = new URL(url).hash.slice(1)
  assert.ok(Math.abs(Date.parse(expiresAt) - Date.now() - 90 * day) < 60000)
  const opened = () => reportLinks.openReport(t.app, { id: linkId, secret }, '192.0.2.1')
  assert.equal((await opened()).state, 'ready')
  const links = await server.call(program, 'reports_get', { reportId: id, view: 'links' })
  assert.ok(!links.text.includes(secret))
  assert.equal((links.body.data as { items: { views: number }[] }).items[0]?.views, 1)
  await setSetupModules(t, t.fixture.owner, ['reports'])
  await assert.rejects(opened(), fails('not_found'))
  await setSetupModules(t, t.fixture.owner, [])
  assert.equal((await opened()).state, 'ready')
  const { rows } = await t.admin.query<{ row: string }>(
    'SELECT to_jsonb(g)::text AS row FROM app.grant_call g',
  )
  assert.ok(rows.length > 1)
  assert.ok(!rows.some(({ row }) => row.includes(secret) || row.includes(linkId)))
  // A link belongs to its report, and a link without an end is not offered.
  assert.equal((await share({ action: 'revoke', reportId: other, linkId })).status, 404)
  assert.equal((await share({ action: 'link', reportId: id, expiry: 'never' })).status, 400)
  assert.equal((await share({ action: 'revoke', reportId: id, linkId })).status, 200)
  await assert.rejects(opened(), fails('not_found'))

  // Only a person releases a report to the accounts of a client. The program may end it.
  const manager = await person(t)
  const state = await sharedReports.state(t.app, manager, a, id)
  const { version, siteRevision } = state
  const command = { id, version, siteRevision, action: 'release', confirmed: true } as const
  const actor: Principal = {
    ...{ kind: 'mcp', digest: digest(program.token), resource: origin + program.address, client: '' },
    ...{ area: 'reports', right: 'write' },
  }
  await assert.rejects(sharedReports.change(t.app, actor, a, command), fails('forbidden'))
  await sharedReports.change(t.app, manager, a, command)
  const seen = await server.call(program, 'reports_get', { reportId: id, view: 'release' })
  assert.equal((seen.body.data as { released: boolean }).released, true)
  const ended = await share({ action: 'end_client', reportId: id })
  assert.equal((ended.body.data as { released: boolean }).released, false)
  assert.equal((await sharedReports.state(t.app, manager, a, id)).releasedAt, null)
})

await test('a PDF without a print service is refused for good, a short outage may be tried again', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const worker = await t.worker()
  const id = await saved(t, october)
  const program = await server.connect('mcp')
  const pdf = () =>
    server.call(program, 'exports_create', {
      ...{ view: 'file', kind: 'reports.report', format: 'pdf', filter: { id } },
    })
  const kept = process.env.CF_RENDER_ENABLED
  try {
    delete process.env.CF_RENDER_ENABLED
    const missing = await pdf()
    assert.partialDeepStrictEqual(missing.body, {
      ...{ error: 'not_configured', retry: 'no' },
      fields: [{ path: 'format', issue: 'not_set_up', allowed: ['html', 'csv', 'xlsx', 'json'] }],
    })
    assert.match(missing.text, /allowed: html/)
    assert.doesNotMatch(missing.text, /Temporarily|Providers/)
    process.env.CF_RENDER_ENABLED = '1'
    const waiting = pdf()
    for (let tries = 0; tries < 100; tries++) {
      const { rows } = await t.admin.query<{ id: string }>('SELECT file_id AS id FROM app.export_print')
      if (rows[0]) {
        await printExport(worker, rows[0].id, () => Promise.reject(new Error('No answer')))
        break
      }
      await delay(50)
    }
    assert.partialDeepStrictEqual((await waiting).body, { error: 'unavailable', retry: 'later' })
  } finally {
    if (kept === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = kept
    await worker.close()
  }
})
await test('without a sign-in only the address of a link opens a report', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const id = await saved(t, october)
  const link = await reportLinks.createLink(t.app, await person(t), a, id, {
    expiry: '30d',
    confirmed: true,
  })
  const { rows: stored } = await t.admin.query<{ content: { sections: unknown[] } }>(
    'SELECT content FROM app.public_report_link WHERE id=$1',
    [link.id],
  )
  assert.equal(stored[0]?.content.sections.length, october.sections.length)
  const { rows: installed } = await t.admin.query<{ policy: string }>(
    'SELECT policy FROM app.installation',
  )
  const app = new Client({ connectionString: t.urls.app })
  await app.connect()
  try {
    await app.query('BEGIN')
    // Even with the settings of a request that names the website and its owner.
    for (const [name, value] of [
      ['site', a],
      ['org', org],
      ['actor', owner.subject],
      ['epoch', t.epoch],
      ['policy', installed[0]?.policy],
    ])
      await app.query(`SELECT set_config('cf.'||$1,$2,true)`, [name, value])
    for (const credential of [
      '',
      '{"kind":"schedule"}',
      '{"kind":"mcp"}',
      '{"kind":"api","right":"write"}',
    ]) {
      await app.query(`SELECT set_config('cf.credential',$1,true)`, [credential])
      assert.deepEqual(
        (await app.query(`SELECT app.public_report_lookup($1)->'content' AS content`, [link.id])).rows,
        stored,
      )
      const { rows } = await app.query(
        `SELECT app.report_view($1,$2) AS view,app.report_source($1,$2) AS source,
           app.report_shareable($1,$2) AS shareable`,
        [a, id],
      )
      assert.deepEqual(rows, [{ view: null, source: null, shareable: null }], credential)
      for (const [text, ...values] of [
        ['app.report_file($1,$2)', a, id],
        [`app.report_readings($1,'2026-10-01','2026-10-31',NULL)`, a],
        ['app.report_links($1,$2)', a, id],
        [`app.create_report_link($1,$2,'abcdefghijkl',repeat('a',64),NULL,NULL)`, a, id],
        ['app.report_brand_view($1)', a],
        [`app.report_directory($1,NULL,'{}',NULL,NULL,10)`, org],
      ]) {
        await app.query('SAVEPOINT refused')
        await assert.rejects(app.query('SELECT ' + text, values), { code: '42501' }, text)
        await app.query('ROLLBACK TO SAVEPOINT refused')
      }
    }
  } finally {
    await app.end()
  }
})

type Saved = {
  id: string
  version: number
  state: string
  sections: { index: number; chapter: string | null; heading: string }[]
  unusedTexts: string[]
}
await test('a program chooses chapters and words, never figures', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  await ranked({ app: t.app, owner, site: a })
  const program = await server.connect('mcp')
  const save = (args: object) => server.call(program, 'reports_save', args)
  const read = async (reportId: string) => {
    const { body, text } = await server.call(program, 'reports_get', {
      view: 'content',
      reportId,
      rows: 25,
      charts: true,
    })
    assert.ok(body.data, text)
    return body.data as { intro: string; sections: (Section & { metrics?: unknown; heading: string })[] }
  }
  const look = { agency: 'Agentur Grün', primary: '#1d3a8a', accent: '#f59e0b', font: 'classic' }
  const branded = await server.call(program, 'reports_save', { action: 'brand', ...look })
  assert.equal(branded.status, 200, branded.text)
  const made = await save({
    ...{ action: 'create', period: '1m', draft: true, chapters: ['movers', 'rankShare', 'summary'] },
    intro: 'Kurz gesagt: Es geht aufwärts.',
    texts: [
      { chapter: 'rankShare', text: 'Ein Suchbegriff kam auf die erste Seite.', next: 'Mehr davon.' },
      { chapter: 'links', text: 'Dazu gibt es keine Daten.' },
    ],
  })
  assert.equal(made.status, 200, made.text)
  const report = made.body.data as Saved
  const before = await read(report.id)

  await suite.test('the report keeps order and words and names words without a chapter', () => {
    assert.deepEqual(
      report.sections.map(({ chapter }) => chapter),
      ['summary', 'movers', 'rankShare'],
    )
    assert.deepEqual(report.unusedTexts, ['links'])
    assert.equal(before.intro, 'Kurz gesagt: Es geht aufwärts.')
    assert.equal(before.sections[2]?.text, 'Ein Suchbegriff kam auf die erste Seite.')
    // The look of the agency at that time, for whoever draws the report.
    assert.partialDeepStrictEqual(before, { ...look, logo: false })
  })
  await suite.test('a change moves sections and adds own ones, the figures stay', async () => {
    const { id: reportId, version } = report
    const changed = await save({
      ...{ action: 'update', reportId, version },
      sections: [
        { heading: 'Unsere Empfehlung', text: 'Mehr Seiten über Gartenmöbel.' },
        { from: 2, text: 'Neuer Text.' },
        { from: 0 },
      ],
    })
    assert.equal(changed.status, 200, changed.text)
    const after = await read(reportId)
    assert.deepEqual(
      after.sections.map(({ heading, metrics }) => [heading, metrics]),
      [
        ['Unsere Empfehlung', undefined],
        ...[2, 0].map((i) => [before.sections[i]?.heading, before.sections[i]?.metrics]),
      ],
    )
    // Nobody hands in figures, and an old version changes nothing.
    const forged = await save({
      ...{ action: 'update', reportId, version: version + 1 },
      sections: [{ from: 1, metrics: [{ label: 'Klicks', value: '9.999' }] }],
    })
    assert.equal(forged.status, 400)
    assert.equal((await save({ action: 'update', reportId, version, title: 'Alt' })).status, 409)
  })
  await suite.test('a finished report only changes as a copy', async () => {
    const { id: reportId, version } = report
    const words = [{ chapter: 'summary', text: 'Alles im Plan.' }]
    const done = await save({
      ...{ action: 'update', reportId, version: version + 1, texts: words, finish: true },
    })
    assert.equal((done.body.data as Saved).state, 'finished', done.text)
    const late = await save({ action: 'update', reportId, version: version + 2, title: 'Zu spät' })
    assert.deepEqual(late.body.fields, [{ path: 'reportId', issue: 'finished_make_a_copy' }])
    const copy = await save({ action: 'copy', reportId })
    assert.equal((copy.body.data as Saved).state, 'draft')
  })
  await suite.test('a period without any data makes no report', async () => {
    const { status, body } = await save({
      ...{ action: 'create', from: '2026-01-01', to: '2026-01-31', chapters: ['rankShare'] },
    })
    assert.deepEqual(
      [status, body.fields],
      [400, [{ path: 'chapters', issue: 'no_data_in_this_period' }]],
    )
  })
  await suite.test('the trash takes a report and gives it back', async () => {
    const api = await server.connect('api')
    const path = `/api/v1/sites/${a}/reports/${report.id}`
    const find = () => server.rest(api, 'GET', path)
    assert.equal((await server.rest(api, 'DELETE', path)).status, 200)
    assert.equal((await find()).status, 404)
    const elsewhere = `/api/v1/sites/${t.fixture.b}/reports/${report.id}/restore`
    assert.equal((await server.rest(api, 'POST', elsewhere, {})).status, 404)
    assert.equal((await server.rest(api, 'POST', path + '/restore', {})).status, 200)
    assert.equal((await find()).status, 200)
  })
})

await test('branding of one website leaves the default of the organization alone', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, org } = t.fixture
  const manager = await person(t)
  const logo = 'data:image/png;base64,iVBORw0KGgo='
  const program = await server.connect('mcp')
  const save = (args: object) => server.call(program, 'reports_save', args)
  const pale = await save({ action: 'brand', primary: '#ffee99' })
  assert.deepEqual(pale.body.fields, [{ path: 'primary', issue: 'too_light_on_white' }])
  const look = { primary: '#1d3a8a', accent: '#f59e0b', font: 'classic' }
  const own = await save({ action: 'brand', agency: 'Agentur Grün', logoLight: logo, ...look })
  assert.equal(own.status, 200, own.text)
  assert.ok(!own.text.includes('base64'))
  assert.equal((own.body.data as { brand: { logo: boolean } }).brand.logo, true)
  const state = await reportDelivery.brand(t.app, manager, a)
  assert.deepEqual([state.organization, state.site?.brand.logoLight], [null, logo])
  // A display draws the report in this look. The logo itself stays out of the answer.
  const { body: shown } = await server.call(program, 'reports_get', { view: 'preview' })
  assert.deepEqual((shown.data as { brand: unknown }).brand, {
    ...{ agency: 'Agentur Grün', logo: true, ...look },
  })
  assert.equal((await save({ action: 'reset_brand' })).status, 200)
  assert.equal((await reportDelivery.brand(t.app, manager, a)).site, null)

  // A template belongs to the organization of the connection and to no other.
  const made = await save({ action: 'create_template', name: 'Kurzbericht', depth: 'changes' })
  const { id: templateId } = made.body.data as { id: string }
  const api = await server.connect('api')
  const path = `/api/v1/organizations/${org}/report-templates/${templateId}`
  assert.equal((await server.rest(api, 'GET', path)).status, 200)
  // A template never had a version before its first.
  const early = await server.rest(api, 'PATCH', path, { version: 0, name: 'Quartal' })
  assert.deepEqual(early.body.fields, [{ path: 'version', issue: 'too_small', minimum: 1 }])
  const foreign = `/api/v1/organizations/${t.fixture.foreignOrg}/report-templates/${templateId}`
  assert.equal((await server.rest(api, 'GET', foreign)).status, 404)
  // Only the connection that wrote it deletes it (tests/db/angriff-vorlagen.test.ts).
  assert.equal((await server.rest(api, 'DELETE', path)).status, 403)
  const mine = await server.rest(api, 'POST', `/api/v1/organizations/${org}/report-templates`, {
    name: 'Eigene',
  })
  const written = path.replace(templateId, (mine.body.data as { id: string }).id)
  assert.equal((await server.rest(api, 'DELETE', written)).status, 200)
  assert.equal((await server.rest(api, 'GET', written)).status, 404)
  assert.equal((await server.rest(api, 'POST', written + '/restore', {})).status, 200)
  const back = await server.rest(api, 'GET', written)
  assert.equal((back.body.data as { name: string }).name, 'Eigene')
})
