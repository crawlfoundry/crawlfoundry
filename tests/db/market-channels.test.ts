import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, SaveDocument } from '@crawlfoundry/contracts/documents'
import { periodLabel, reportText, reportTitle } from '@crawlfoundry/contracts/shared-reports'
import {
  digest,
  issueReader,
  marketCatalogue,
  marketEvidence,
  reportDelivery,
  reportLinks,
  sharedReports,
  storeDocument,
} from '@crawlfoundry/core'
import { printReport } from '@crawlfoundry/core/worker'
import { agentServer } from '../agent.ts'
import { listScopes, mail, organizations } from '@crawlfoundry/database'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { setup } from '../setup.ts'
import { marketReceipt } from './market-channel-fixture.ts'

await test('supplier evidence is checked for each market channel, source, grant and recipient', async (suite) => {
  await using t = await setup()
  const { owner, a, b, org, customerA } = t.fixture
  const profile = domainProfileService(t.app)
  const sibling = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garden-shop.example')",
    [sibling, org, customerA],
  )
  const domain = 'shop.example'
  const date = '2026-01-19'
  const kind = 'marketLinks'
  const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }
  const snapshot = (from: string, day = date) => ({
    kind,
    domain,
    date: day,
    market,
    partial: false,
    origin: 'snapshot',
    source: 'Fixture',
    links: [
      {
        from: 'https://' + from + '/',
        to: 'https://shop.example/',
        anchor: null,
        follow: null,
        first: null,
        lost: null,
      },
    ],
  })
  const imported = await storeDocument(
    t.app,
    owner,
    a,
    SaveDocument.parse({
      id: randomUUID(),
      title: 'Import',
      version: null,
      maximumCents: 0,
      body: snapshot('free.example', '2026-01-01'),
    }),
  )
  const paid = DocumentId.parse(randomUUID())
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
  try {
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
    VALUES($1,$2,'marketLinks','Synthetic receipt',$3,$4,$5,$5)`,
      [a, paid, { ...snapshot('paid.example'), delivery: 'purchase' }, digest(paid), Date.now()],
    )
  } finally {
    await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
  }
  const reader = async (kind: 'api' | 'mcp') => {
    const grant = await issueReader(
      t.app,
      owner,
      a,
      {
        requestId: randomUUID(),
        client: 'market-reader',
        kind,
        domain: 'garten.example',
        scope: 'audit:read market:read',
        confirmed: true,
      },
      'http://127.0.0.1:3100',
    )
    const actor = { kind, client: grant.client, resource: grant.resource, digest: digest(grant.token) }
    return { actor, id: grant.id }
  }
  const api = await reader('api')
  const mcp = await reader('mcp')
  const page = async (key: typeof api) =>
    (await marketCatalogue(t.app, key.actor, { workspaceId: a, kind, limit: 1 })).items.map(
      (item) => item.id,
    )
  const details = (key: typeof api) =>
    marketEvidence(t.app, key.actor, { workspaceId: a, kind, id: paid })
  const exported = (revision = 0) =>
    profile.exportDecision(owner, a, { kind: 'links', id: paid, revision })
  const list = (site: typeof a) => profile.entities(owner, site, { domain, kind: 'link' })
  const initial = await list(sibling)
  assert.equal(initial.rows.length, 1)
  assert.doesNotMatch(JSON.stringify(initial), /paid\.example/)
  assert.deepEqual(await page(api), [imported.id])
  assert.deepEqual(await page(mcp), [imported.id])
  assert.equal((await exported()).allowed, true)
  assert.equal(
    (
      await profile.exportDecision(owner, a, {
        kind: 'links',
        id: imported.id,
        revision: imported.version,
      })
    ).allowed,
    true,
  )
  const account = await marketReceipt(t, a, paid, false)
  const contract = async (channel: string, recipient: string, scope = account) => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,reference,evidence_hash,expires_at)
  VALUES($1,$2,'selfhost',$3,$4,'dataforseo',$5,$6,'marketLinks',$7,'synthetic-test',$8,$9)`,
      [id, t.epoch, org, a, scope, channel, recipient, digest(id), Date.now() + 60000],
    )
    return id
  }
  const revoke = (id: string) =>
    t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at WHERE id=$1', [id])
  await suite.test(
    'the original selfhost app can read and export its own paid measurement but not share it via API or MCP',
    async () => {
      assert.match(JSON.stringify(await list(a)), /paid\.example/)
      assert.equal((await exported()).allowed, true)
      assert.equal(
        (await profile.exportDecision(owner, a, { kind: 'backlinks', table: 'links', domain, date }))
          .allowed,
        true,
      )
      assert.equal(
        (await profile.exportDecision(owner, b, { kind: 'links', id: paid, revision: 0 })).allowed,
        false,
      )
      await assert.rejects(details(api), { code: 'not_found' })
      await assert.rejects(details(mcp), { code: 'not_found' })
    },
  )
  await suite.test(
    'approval for the wrong account, recipient, or channel discloses nothing',
    async () => {
      await contract('api', api.id, digest(randomUUID()))
      await contract('api', mcp.id)
      assert.deepEqual(await page(api), [imported.id])
      const id = await contract('api', api.id)
      assert.deepEqual(await page(api), [paid])
      assert.equal((await details(api)).entry.id, paid)
      assert.deepEqual(await page(mcp), [imported.id])
      const other = await contract('mcp', mcp.id)
      assert.equal((await details(mcp)).entry.id, paid)
      await revoke(id)
      await assert.rejects(details(api), { code: 'not_found' })
      assert.equal((await details(mcp)).entry.id, paid)
      await revoke(other)
      await assert.rejects(details(mcp), { code: 'not_found' })
    },
  )
  await suite.test(
    'withdrawal during a delayed read defeats the old repeatable-read snapshot',
    async () => {
      const approval = await contract('api', api.id)
      await t.admin.query('BEGIN')
      try {
        await t.admin.query('LOCK TABLE data.document IN ACCESS EXCLUSIVE MODE')
        const pending = details(api)
        for (let n = 0; n < 200; n++) {
          const waiting = await t.admin.query(
            'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
          )
          if (waiting.rowCount) {
            await revoke(approval)
            await t.admin.query('COMMIT')
            await assert.rejects(pending, { code: 'forbidden' })
            return
          }
          await wait(10)
        }
        assert.fail('market reader did not reach the locked document')
      } finally {
        await t.admin.query('ROLLBACK')
      }
    },
  )
  await suite.test(
    'mixed profiles keep free imports, not revoked sources or their derived rows',
    async () => {
      await contract('reuse', b)
      assert.deepEqual(await list(sibling), initial)
      const id = await contract('reuse', sibling)
      assert.match(JSON.stringify(await list(sibling)), /paid\.example/)
      assert.equal((await exported()).allowed, true)
      const csv = (day: string) =>
        profile.exportDecision(owner, sibling, { kind: 'backlinks', table: 'links', domain, date: day })
      assert.equal((await csv(date)).allowed, true)
      const download = await contract('export', customerA)
      assert.equal((await csv(date)).allowed, true)
      await revoke(id)
      assert.equal((await csv(date)).allowed, false)
      assert.equal((await csv('2026-01-01')).allowed, true)
      await revoke(download)
      assert.deepEqual(await list(sibling), initial)
    },
  )
  await suite.test(
    'only a new customer link or assigned recipient can use the report agreement',
    async (linksSuite) => {
      const body = {
        kind: 'report',
        language: 'en',
        period: { from: date, to: date },
        intro: 'Links',
        sections: [
          {
            heading: 'Links',
            chapter: 'links',
            source: 'Links',
            date,
            text: 'paid.example',
          },
        ],
      }
      const report = await storeDocument(
        t.app,
        owner,
        a,
        SaveDocument.parse({ id: randomUUID(), title: 'Links', version: null, maximumCents: 0, body }),
      )
      const download = () =>
        profile.exportDecision(owner, a, { kind: 'report', id: report.id, revision: report.version })
      const link = 'abcdefghijkl'
      await t.admin.query(
        `INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,content,created_by,created_at,epoch)
    SELECT $1,d.workspace_id,d.id,$2,$3,app.report_projection(d.title,d.body)||jsonb_build_object('domain','garten.example'),'fixture',$4,$5
    FROM data.document d WHERE d.workspace_id=$6 AND d.id=$7`,
        [link, org, digest(link), Date.now(), t.epoch, a, report.id],
      )
      const frozen = (key = link) =>
        t.app.read(
          owner,
          async (tx) =>
            (await tx.execute(sql`SELECT app.public_report_lookup(${key}) AS content`)).rows[0]?.content,
        )
      assert.equal((await download()).allowed, true)
      assert.equal(await frozen(), null)
      const { reader } = t.fixture
      await t.admin.query(
        "UPDATE app.membership SET level='customer',billing=false WHERE user_id=$1 AND organization_id=$2",
        [reader.subject, org],
      )
      const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
      const manager = { ...owner, expectedAccess: scope!.stamp }
      const standard = reportText('en')('rpDefaultIntro', { domain: scope!.domain })
      const search = { ...body.sections[0], chapter: 'search', text: 'Search', heading: 'Search' }
      const saveText = (intro: string, section: object, day = date) =>
        storeDocument(
          t.app,
          manager,
          a,
          SaveDocument.parse({
            id: randomUUID(),
            title: 'Search',
            version: null,
            maximumCents: 0,
            body: {
              ...body,
              period: { from: day, to: day },
              intro,
              generatedText: true,
              sections: [{ ...section, date: day }],
            },
          }),
        )
      const own = { heading: 'Notes', source: 'Own text', text: '42 links' }
      const create = (id: DocumentId) =>
        reportLinks.createLink(t.app, manager, a, id, { expiry: '30d', confirmed: true })
      const free = await saveText('42 links', own, '2026-01-01')
      assert.ok(await frozen((await create(free.id)).id))
      const prose = [
        await saveText('42 links', search),
        await saveText(standard, { ...search, text: '42 links' }),
        await saveText(standard, own),
      ]
      for (const item of prose) await assert.rejects(create(item.id), { code: 'not_shared' })
      const issue = () =>
        reportLinks.createLink(t.app, manager, a, report.id, { expiry: '30d', confirmed: true })
      await assert.rejects(issue(), { code: 'not_shared' })
      const textPermission = await contract('report', customerA)
      const customerLinks: string[] = []
      for (const item of prose) {
        const { id } = await create(item.id)
        assert.ok(await frozen(id))
        await t.admin.query(
          'UPDATE app.public_report_link SET issued_to=NULL,issued_revision=NULL WHERE id=$1',
          [id],
        )
        assert.equal(await frozen(id), null)
        customerLinks.push((await create(item.id)).id)
      }
      const notes = prose.at(-1)!
      const { version, siteRevision } = await sharedReports.state(t.app, manager, a, notes.id)
      await sharedReports.change(t.app, manager, a, {
        id: notes.id,
        version,
        siteRevision,
        action: 'release',
        confirmed: true,
      })
      const membership = await t.app.read(reader, (tx) => organizations.info(tx, org))
      assert.ok(membership)
      const customer = { ...reader, expectedAccess: membership.accessRevision }
      const [entry] = (await sharedReports.list(t.app, customer, org, 1)).items
      assert.ok(entry)
      const signedIn = await sharedReports.detail(t.app, customer, org, entry.key)
      assert.equal(signedIn.sections[0]?.text, own.text)
      for (const id of customerLinks) assert.ok(await frozen(id))
      await revoke(textPermission)
      for (const id of customerLinks) assert.equal(await frozen(id), null)
      const edited = prose[1]!
      const state = await sharedReports.state(t.app, manager, a, edited.id)
      assert.equal(state.eligible, true)
      assert.equal(state.restricted, true)
      await sharedReports.change(t.app, manager, a, {
        id: edited.id,
        version: state.version,
        siteRevision: state.siteRevision,
        action: 'release',
        confirmed: true,
      })
      assert.equal((await sharedReports.list(t.app, customer, org, 1)).items.length, 1)
      const permission = await contract('report', customerA)
      assert.equal(await frozen(), null)
      const issued = await issue()
      assert.ok(await frozen(issued.id))
      await t.admin.query(
        `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
         VALUES('smtp.test',587,'starttls','reports@studio.example',1,$1)`,
        [Date.now()],
      )
      const send = (...recipients: string[]) =>
        reportDelivery.send(t.app, manager, 'https://app.example', a, report.id, {
          recipients,
          expiry: '30d',
          confirmed: true,
        })
      const links = async () =>
        (
          await t.admin.query<{ id: string }>(
            'SELECT id FROM app.public_report_link WHERE workspace_id=$1 AND document_id=$2 ORDER BY id',
            [a, report.id],
          )
        ).rows
      const before = await links()
      await assert.rejects(send('other@demo.example'), {
        code: 'not_shared',
        details: { reason: 'report_private' },
      })
      const history = await reportDelivery.deliveries(t.app, manager, a, report.id)
      assert.equal(history.items.length, 1)
      assert.partialDeepStrictEqual(history.items[0], {
        state: 'failed',
        failure: 'not_shared',
        linkId: null,
        recipients: [{ address: 'other@demo.example' }],
      })
      await assert.rejects(send('reader@demo.example', 'other@demo.example'), { code: 'not_shared' })
      assert.deepEqual(await links(), before)
      assert.equal((await t.admin.query('SELECT FROM app.mail_outbox')).rowCount, 0)
      const sent = await send('reader@demo.example')
      assert.equal(sent.queued, 1)
      assert.ok(await frozen(sent.link.id))
      await linksSuite.test(
        'PDF admission binds purchased links to the live REST or MCP reader',
        async () => {
          await using server = await agentServer(t)
          const worker = await t.worker()
          const previous = process.env.CF_RENDER_ENABLED
          const exportGrant = await contract('export', customerA)
          try {
            process.env.CF_RENDER_ENABLED = '1'
            for (const channel of ['api', 'mcp'] as const) {
              const program = await server.connect(channel)
              const grant = program.connection.id
              const permission = await contract(channel, grant)
              const submit = async (action: 'editions' | 'send', confirm?: string) => {
                const args = { recipients: ['reader@demo.example'], pdf: true, confirm }
                const path = `/api/v1/sites/${a}/reports/${report.id}/`
                const result =
                  channel === 'mcp'
                    ? await server.call(program, 'reports_send', {
                        action,
                        reportId: report.id,
                        ...args,
                      })
                    : action === 'editions'
                      ? await server.rest(program, 'PUT', path + 'editions', args)
                      : await server.rest(program, 'POST', path + 'deliveries', args)
                assert.equal(result.status, 200, result.text)
                return result.body.data as { confirm: string; state: string; deliveryId: string }
              }
              const plan = await submit('editions')
              assert.equal((await submit('editions', plan.confirm)).state, 'saved')
              const saved = await t.admin.query(
                `SELECT pdf_grant FROM app.report_plan WHERE workspace_id=$1 AND document_id=$2
               AND pdf AND pdf_channel=$3 AND NOT ('unknownLinks'=ANY(pdf_hidden))`,
                [a, report.id, channel],
              )
              assert.deepEqual(saved.rows, [{ pdf_grant: grant }])
              for (const withdrawn of [false, true]) {
                const preview = await submit('send')
                const delivery = await submit('send', preview.confirm)
                const task = await t.admin.query<{ job: string; id: string }>(
                  `SELECT p.job,m.id FROM app.report_print p JOIN app.mail_outbox m ON m.report_id=p.delivery
                 WHERE p.delivery=$1 AND p.grant_id=$2 AND p.channel=$3 AND NOT ('unknownLinks'=ANY(p.hidden))`,
                  [delivery.deliveryId, grant, channel],
                )
                const { job, id } = task.rows[0] ?? assert.fail()
                await printReport(
                  worker,
                  job,
                  () => Promise.resolve({ ok: true, pdf: Buffer.from('%PDF-1.7') }),
                  (page) => Promise.resolve(page.title),
                )
                if (withdrawn) await revoke(permission)
                const claim = await mail.claim(worker, id)
                assert.ok(claim && 'attachment' in claim)
                assert.equal(claim.attachment?.name, withdrawn ? undefined : 'report.pdf')
                assert.match(claim.text, /\/r\//)
              }
            }
          } finally {
            if (previous === undefined) delete process.env.CF_RENDER_ENABLED
            else process.env.CF_RENDER_ENABLED = previous
            await revoke(exportGrant)
            await worker.close()
          }
        },
      )
      // Only the note needs the agreement. The same report without it stays public.
      const searchOnly = await saveText(standard, {
        ...search,
        heading: reportText('en')('rpHeadSearch'),
        source: 'Google Search Console · ' + periodLabel(body.period, 'en'),
        text: reportText('en')('rpSearchNext'),
        metrics: [
          { label: 'Clicks', value: '0' },
          { label: 'Impressions', value: '0' },
        ],
      })
      await t.admin.query(
        "UPDATE data.document SET title=$3,body=body-'generatedText' WHERE workspace_id=$1 AND id=$2",
        [a, searchOnly.id, reportTitle('en', 'seo', body.period)],
      )
      const plain = await create(searchOnly.id)
      const withNote = (recipient: string) =>
        reportDelivery.send(t.app, manager, 'https://app.example', a, searchOnly.id, {
          recipients: [recipient],
          note: '42 links',
          expiry: '30d',
          confirmed: true,
        })
      await assert.rejects(withNote('other@demo.example'), { code: 'not_shared' })
      const noted = await withNote('reader@demo.example')
      assert.ok(await frozen(noted.link.id))
      const later = (recipients: string[]) =>
        reportDelivery.deliver(t.app, manager, 'https://app.example', a, report.id, {
          recipients,
          expiry: '30d',
          confirmed: true,
          at: Date.now() + 600000,
        })
      assert.equal((await later(['reader@demo.example'])).state, 'planned')
      await assert.rejects(later(['other@demo.example']), { code: 'not_shared' })
      await t.admin.query(
        'DELETE FROM app.assignment WHERE user_id=$1 AND organization_id=$2 AND target=$3',
        [reader.subject, org, a],
      )
      assert.equal(await frozen(sent.link.id), null)
      assert.equal(await frozen(noted.link.id), null)
      assert.ok(await frozen(plain.id))
      assert.ok(await frozen(issued.id))
      // Returning to the original customer cannot reactivate a former assignment.
      await t.admin.query('UPDATE app.workspace SET access_revision=access_revision+1 WHERE id=$1', [a])
      assert.equal(await frozen(issued.id), null)
      const [current] = await t.app.read(owner, (tx) => listScopes(tx, a))
      const replacement = await reportLinks.createLink(
        t.app,
        { ...owner, expectedAccess: current!.stamp },
        a,
        report.id,
        { expiry: '30d', confirmed: true },
      )
      assert.ok(await frozen(replacement.id))
      await revoke(permission)
      assert.equal(await frozen(replacement.id), null)
      assert.equal(await frozen(issued.id), null)
      assert.equal((await exported()).allowed, true)
      const id = await contract('export', customerA)
      assert.equal((await download()).allowed, true)
      assert.equal((await exported()).allowed, true)
      assert.equal((await exported(1)).allowed, false)
      await revoke(id)
      assert.equal((await download()).allowed, true)
      assert.equal((await exported()).allowed, true)
      assert.equal(await frozen(), null)
    },
  )
})
