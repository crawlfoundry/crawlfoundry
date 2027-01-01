// Domains, competitors and backlinks through a connection: bought data leaves only on a way the
// stored agreement names, and what a program changes stays inside its website and its customer
// (market_opening.sql, docs/adr/0020-agent-access.md).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { sample as links } from '@crawlfoundry/contracts/agent/backlinks'
import { sample as pool } from '@crawlfoundry/contracts/agent/competitors'
import { sample as domains } from '@crawlfoundry/contracts/agent/domains'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { digest } from '@crawlfoundry/core'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { addStatement } from '@crawlfoundry/core/website-knowledge'
import {
  agentServer,
  everyRight,
  toQuery,
  without as withoutRight,
  type AgentServer,
  type Channel,
  type Program,
} from '../agent.ts'
import { prepare as prepareBacklinks } from '../capabilities/backlinks.ts'
import { connected as prepareStudy, prepare as prepareCompetitors } from '../capabilities/competitors.ts'
import { prepare as prepareDomains } from '../capabilities/domains.ts'
import { prepare as prepareKeywords } from '../capabilities/keywords.ts'
import { setup, type TestSystem } from '../setup.ts'
import { linkCheck } from './market-lists-fixture.ts'

const areas = ['domains', 'competitors', 'backlinks']
type Capability = (typeof capabilities.capabilities)[number]
async function filled(t: TestSystem) {
  const { a, org, customerA, owner } = t.fixture
  for (const prepare of [prepareKeywords, prepareDomains, prepareCompetitors, prepareBacklinks])
    await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
}
// A program only gets gaps that fit what the website offers.
const offer = ({ app, fixture: { a, owner } }: TestSystem) =>
  addStatement(app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    area: 'offer',
    text: 'Rasen mähen im Abo.',
  })
const ways = new Map(
  capabilities.tools.flatMap((tool) =>
    [...tool.uses].map(([way, use]) => [use.id, { tool, way }] as const),
  ),
)
// MCP uses the shared file tool for competitor exports.
function ask(
  t: TestSystem,
  server: AgentServer,
  program: Program,
  use: Capability,
  input: Record<string, unknown> = use.example,
  site: WorkspaceId = t.fixture.a,
) {
  if (program.channel === 'mcp') {
    if (use.id === 'competitors.export') {
      const { type, format, ...filter } = input
      assert.equal(type, 'keyword_gaps')
      return server.call(program, 'exports_create', {
        site,
        view: 'file',
        kind: 'competitors.keyword_gaps',
        format,
        filter,
      })
    }
    const { tool, way } = ways.get(use.id) ?? assert.fail(use.id)
    return server.call(program, tool.name, {
      ...(use.reach === 'site' && { site }),
      ...(tool.choice && { [tool.choice]: way }),
      ...input,
    })
  }
  const { method, params } = use.rest
  const rest = Object.fromEntries(Object.entries(input).filter(([name]) => !params.includes(name)))
  const base = use.reach === 'site' ? '/api/v1/sites/' + site : '/api/v1/organizations/' + t.fixture.org
  const path =
    base +
    use.rest.path.replaceAll(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(input[name])))
  return method === 'GET' || method === 'DELETE'
    ? server.rest(program, method, path + toQuery(rest))
    : server.rest(program, method, path, rest)
}
const named = (id: string) => capabilities.capabilities.find((use) => use.id === id) ?? assert.fail(id)

for (const channel of ['api', 'mcp'] satisfies Channel[])
  await test(`bought market data as ${channel} needs the agreement for this way`, async (suite) => {
    await using t = await setup()
    await using server = await agentServer(t)
    await filled(t)
    const { a, org, customerA: customer, owner } = t.fixture
    // A study of bought lists: what was worked out from them needs the same agreement.
    await prepareStudy({ ...t, site: a, org, customer, owner })
    const program = await server.connect(channel)
    const reads = capabilities.capabilities.filter(
      ({ id, area, right }) =>
        (areas.includes(area) || id === 'sites.overview') &&
        right === 'read' &&
        // The second supplier has a consent of its own (supplier-consent.test.ts).
        !id.endsWith('.second_source') &&
        (channel === 'api' || ways.has(id) || id === 'competitors.export'),
    )
    // The IDs of files and what changes with the clock.
    const stable = (body: Record<string, unknown>) =>
      JSON.stringify(body.data).replaceAll(/"(id|url|expiresAt|bytes)":("[^"]*"|\d+)/g, '')
    const released = new Map<string, string>()
    for (const use of reads) {
      const { status, body, text } = await ask(t, server, program, use)
      assert.equal(status, 200, use.id + text)
      released.set(use.id, stable(body))
    }

    // Now every list counts as really bought.
    await t.admin.query(
      `UPDATE jobs.market_order SET plan=plan||'{"simulated":false,"pricing":{}}'::jsonb`,
    )
    await t.admin.query('UPDATE jobs.check_order SET simulated=false')
    await t.admin.query('UPDATE data.domain_check SET simulated=false')
    const agree = async (way: string) => {
      const reference = randomUUID()
      const { rowCount } = await t.admin.query(
        `INSERT INTO billing.supplier_contract
           (id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,
            reference,evidence_hash,expires_at)
         SELECT gen_random_uuid(),$1,i.service_mode,$2,o.workspace_id,'dataforseo',o.scope_key,$3,o.product,$4,$5,$6,$7
         FROM app.installation i CROSS JOIN (
           SELECT workspace_id,scope_key,kind AS product FROM jobs.market_order
           UNION SELECT workspace_id,scope_key,'marketLinks' FROM jobs.check_order) o
         WHERE o.workspace_id IS NOT NULL`,
        [
          ...[t.epoch, org, way, program.connection.id, reference],
          ...[digest(reference), Date.now() + 600000],
        ],
      )
      assert.ok(rowCount)
      return () =>
        t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at+1 WHERE reference=$1', [
          reference,
        ])
    }
    // Words that only the bought lists contain.
    const secrets =
      /gartenbank|rasen s|rasen-\d|rasen pflegen|sonnenschirm|hochbeet|zeitung\.example|alt\.example|verzeichnis\.example|gartentipps/
    const closed = async (answering = server) => {
      const refused: string[] = []
      for (const use of reads) {
        const { status, body, text } = await ask(t, answering, program, use)
        assert.doesNotMatch(text, secrets, use.id)
        if (use.id === 'competitors.export') assert.equal(body.data, undefined)
        if (status !== 200) {
          // A list that is kept back is as unknown as its ID, and so is a study of such lists.
          const list = [
            'domains.snapshot',
            'backlinks.check',
            'competitors.study_detail',
            'competitors.study_pages',
          ].includes(use.id)
          assert.deepEqual(
            [status, body.error],
            list ? [404, 'not_found'] : [403, 'not_shared'],
            use.id + text,
          )
          refused.push(use.id)
        } else if (stable(body) !== released.get(use.id)) assert.match(text, /not_shared/, use.id)
      }
      assert.ok(refused.includes('competitors.export'))
      return refused
    }
    await suite.test('without an agreement nothing bought leaves', async () => {
      const refused = await closed()
      for (const id of [
        'domains.keywords',
        'domains.snapshot',
        'backlinks.overview',
        'backlinks.domains',
        'competitors.study_detail',
        'competitors.study_pages',
      ])
        assert.ok(refused.includes(id), id)
      if (channel === 'api')
        for (const id of ['domains', 'competitors', 'backlinks'])
          assert.ok(refused.includes(id + '.export'), id)
    })
    await suite.test('what cannot be read cannot be saved or checked either', async () => {
      const count = async () =>
        (
          await t.admin.query(
            'SELECT (SELECT count(*) FROM data.keyword) AS k,(SELECT count(*) FROM data.work_package) AS w,(SELECT count(*) FROM data.link_check) AS l',
          )
        ).rows[0] as unknown
      const before = await count()
      for (const [id, input] of [
        ['domains.save_keywords', { domain: domains.domain, filter: {} }],
        ['competitors.save_keyword_gaps', { change: 'save', filter: {} }],
        ['competitors.save_keyword_gaps', { change: 'task', phrases: [pool.gap] }],
        ['backlinks.verify', { strongest: 5 }],
      ] as const) {
        const { status, body, text } = await ask(t, server, program, named(id), input)
        assert.deepEqual([status, body.error], [403, 'not_shared'], id + text)
      }
      assert.deepEqual(await count(), before)
    })
    await suite.test('another way opens nothing', async () => {
      await agree(channel === 'api' ? 'mcp' : 'api')
      await closed()
    })
    await suite.test(
      'with the agreement every answer is whole, and only as long as it holds',
      async () => {
        const revoke = await agree(channel)
        for (const use of reads) {
          const { status, body, text } = await ask(t, server, program, use)
          // An agreement names a website. A check that belongs to none stays in the app.
          if (use.id.includes('domain_check')) continue
          assert.equal(status, 200, use.id + text)
          assert.equal(stable(body), released.get(use.id), use.id)
          if (use.id === 'competitors.export') {
            const file = FileReady.parse(body.data)
            assert.equal(file.rows, 2)
            assert.deepEqual(file.missingLists, [pool.removable, pool.studyHost])
          }
        }
        await revoke()
        // Another server counts the requests of this minute from the start.
        await using next = await agentServer(t)
        await closed(next)
      },
    )
    await suite.test('a disabled Action Center refuses gap tasks even with both rights', async () => {
      await using next = await agentServer(t)
      await agree(channel)
      await offer(t)
      const task = () =>
        ask(t, next, program, named('competitors.save_keyword_gaps'), {
          change: 'task',
          phrases: [pool.gap],
        })
      assert.deepEqual((await task()).body.data, { matched: 1, changed: 1, known: 0 })
      await t.admin.query(
        "UPDATE app.organization SET modules_version=modules_version+1,disabled_modules='{agents}' WHERE id=$1",
        [org],
      )
      const { status, body } = await task()
      assert.deepEqual([status, body.error], [403, 'forbidden'])
    })
  })

await test('checks of other domains belong to one customer', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, customerA, customerB, owner } = t.fixture
  assert.ok(owner.kind === 'session')
  const actor = owner.subject
  // Of this customer, of another one and of nobody yet.
  for (const [number, customer] of [
    [1, customerA],
    [2, customerB],
    [3, null],
  ] as const)
    await linkCheck(t, { org, actor, number, customer })
  const mine = await server.connect('api')
  const theirs = await server.connect('api', { customer: customerB, sites: [b], rights: everyRight })
  const seen = async (program: Program, site: WorkspaceId) => {
    const lists = await Promise.all(
      ['domain_checks', 'organization_domain_checks'].map((name) =>
        ask(t, server, program, named('backlinks.' + name), {}, site),
      ),
    )
    const [first, second] = lists.map(({ body }) =>
      (body.data as { items: { check: number }[] }).items.map(({ check }) => check),
    )
    assert.deepEqual(first, second)
    return first
  }
  await suite.test('a connection reads those of its own customer', async () => {
    assert.deepEqual([await seen(mine, a), await seen(theirs, b)], [[1], [2]])
  })
  await suite.test('it can do nothing with the others', async () => {
    for (const { id } of capabilities.capabilities) {
      if (!/domain_check(_rows)?$/.test(id)) continue
      for (const check of [2, 3]) {
        const { status, text } = await ask(t, server, mine, named(id), { check })
        assert.equal(status, 404, id + text)
      }
    }
    const { rows } = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.trash_entry WHERE organization_id=$1',
      [org],
    )
    assert.equal(rows[0]?.n, 0)
  })
  await suite.test('taking a check over gives it to the customer of the website', async () => {
    const { domainCheckService } = await import('../../packages/core/src/domain-checks.ts')
    await domainCheckService(t.app, () => undefined).adopt(owner, a, 3)
    assert.deepEqual([await seen(mine, a), await seen(theirs, b)], [[3, 1], [2]])
  })
})

await test('what a program changes stays in its website and can be sent twice', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  await filled(t)
  const { a, c, org, customerA } = t.fixture
  const program = await server.connect('mcp', { sites: [a] })
  const rest = await server.connect('api')
  const call = async (name: string, input: object) => (await server.call(program, name, input)).body
  const data = async (name: string, input: object) =>
    (await call(name, input)).data as Record<string, unknown>

  await suite.test('the same decision twice changes something once', async () => {
    const flag = { action: 'flag', domains: [links.linking, 'verein.example'], flag: 'ignored' }
    await data('backlinks_save', flag)
    assert.deepEqual(await data('backlinks_save', flag), { changed: 2 })
    const marks = await t.admin.query(
      `SELECT domain FROM data.link_mark WHERE workspace_id=$1 AND flag='ignored' AND domain=ANY($2)`,
      [a, flag.domains],
    )
    assert.equal(marks.rowCount, 2)
    const save = {
      ...{ action: 'keywords', domain: domains.domain },
      ...{ phrases: [domains.phrase, 'rasen säen'], list: 'Chancen' },
    }
    assert.equal((await data('domains_save', save)).saved, 2)
    await data('domains_save', save)
    const { rows } = await t.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM data.keyword WHERE workspace_id=$1 AND phrase=ANY($2)`,
      [a, save.phrases],
    )
    assert.equal(rows[0]?.n, 2)
    await offer(t)
    const task = { action: 'gap_keywords', change: 'task', phrases: [pool.gap] }
    assert.deepEqual(await data('competitors_save', task), { matched: 1, changed: 1, known: 0 })
    assert.deepEqual(await data('competitors_save', task), { matched: 1, changed: 0, known: 1 })
  })
  await suite.test('a missing and a lost link become one task each', async () => {
    type Opened = { tasks: { domain: string; taskId: string; status: string }[] }
    const open = async (name: string, input: object) => {
      const body = await call(name, input)
      assert.ok(body.data, name + JSON.stringify(body))
      return (body.data as Opened).tasks
    }
    // The other domain of the gaps is ignored since the case above.
    const gap = { action: 'gap_link_tasks', domains: ['verzeichnis.example'] }
    const lost = { action: 'lost_tasks', domains: [links.lost], period: '1m' }
    for (const [name, input] of [
      ['competitors_save', gap],
      ['backlinks_save', lost],
    ] as const) {
      const [first] = await open(name, input)
      assert.equal(first?.status, 'created', name)
      assert.deepEqual(await open(name, input), [{ ...first, status: 'same' }], name)
      const { rows } = await t.admin.query<{ brief: string }>(
        'SELECT to_jsonb(b)::text AS brief FROM data.work_brief b WHERE b.workspace_id=$1 AND b.package_id=$2',
        [a, first.taskId],
      )
      assert.ok(rows[0]?.brief.includes(input.domains[0] ?? ''), name)
    }
    // Only what the list names, all of them or none.
    for (const other of [pool.linkGap, 'fremd.example'])
      assert.deepEqual(
        (await call('competitors_save', { ...gap, domains: [...gap.domains, other] })).fields,
        [{ path: 'domains.1', issue: 'no_gap' }],
      )
    const kept = { ...lost, domains: ['zeitung.example'] }
    assert.deepEqual((await call('backlinks_save', kept)).fields, [
      { path: 'domains.0', issue: 'not_lost' },
    ])
    // Whoever may not write in the Action Center opens nothing there.
    const without = await server.connect('mcp', { rights: withoutRight('actions', 'write') })
    for (const [name, input] of [
      ['competitors_save', gap],
      ['competitors_save', { action: 'gap_keywords', change: 'task', phrases: [pool.gap] }],
      ['backlinks_save', lost],
    ] as const)
      assert.equal((await server.call(without, name, input)).body.error, 'forbidden', name)
  })
  await suite.test('without a crawler the check of links says where to set one up', async () => {
    const { rows } = await t.admin.query<{ service: object }>(
      'DELETE FROM app.service_check c RETURNING to_jsonb(c) AS service',
    )
    const { body, text } = await server.call(program, 'backlinks_verify', { site: a, strongest: 2 })
    await t.admin.query(
      'INSERT INTO app.service_check SELECT * FROM jsonb_populate_recordset(NULL::app.service_check,$1)',
      [JSON.stringify(rows.map(({ service }) => service))],
    )
    assert.deepEqual([body.error, body.retry], ['not_configured', 'no'], text)
    assert.match(text, /crawler, see the settings under Operator, System/)
  })
  await suite.test('a running link check is not started twice', async () => {
    const first = await data('backlinks_verify', { strongest: 2 })
    assert.equal(typeof first.runId, 'string')
    assert.equal((await call('backlinks_verify', { strongest: 2 })).error, 'conflict')
  })
  await suite.test('an import of the same day replaces the one before', async () => {
    const file = (domain: string) => ({
      ...{ action: 'import', day: '2026-05-01', preview: false },
      sites: [{ domain, pages: 1, targets: 1 }],
    })
    await data('backlinks_save', file('eins.example'))
    await data('backlinks_save', file('zwei.example'))
    const { rows } = await t.admin.query<{ domain: string }>(
      `SELECT s->>'domain' AS domain FROM data.search_link_import,jsonb_array_elements(body->'sites') s
       WHERE workspace_id=$1 AND day='2026-05-01'`,
      [a],
    )
    assert.deepEqual(rows, [{ domain: 'zwei.example' }])
  })
  await suite.test('lists, imports and checks go to the trash and come back whole', async () => {
    const path = `/api/v1/sites/${a}`
    for (const [thing, list, pick] of [
      ['/domain-snapshots/' + domains.snapshot, '/domain-snapshots', 'items'],
      ['/backlinks/checks/' + links.fetched, '/backlinks/checks', 'items'],
      ['/backlinks/imports/' + links.imported, '/backlinks/imports', 'imports'],
      ['/domain-checks/' + links.check, '/domain-checks', 'items'],
    ] as const) {
      const shown = async () => {
        const { body } = await server.rest(rest, 'GET', path + list)
        const rows = (body.data as Record<string, { id?: string; check?: number }[]>)[pick]
        return rows?.map((row) => String(row.id ?? row.check)) ?? []
      }
      const id = thing.split('/').at(-1)!
      assert.ok((await shown()).includes(id), thing)
      assert.equal((await server.rest(rest, 'DELETE', path + thing)).status, 200, thing)
      // Deleting again answers the same entry.
      assert.equal((await server.rest(rest, 'DELETE', path + thing)).status, 200, thing)
      assert.ok(!(await shown()).includes(id), thing)
      assert.equal((await server.rest(rest, 'POST', path + thing + '/restore', {})).status, 200, thing)
      assert.equal((await server.rest(rest, 'POST', path + thing + '/restore', {})).status, 404, thing)
      assert.ok((await shown()).includes(id), thing)
    }
  })
  await suite.test('the things of another website stay unknown', async () => {
    const sibling = randomUUID() as WorkspaceId
    await t.admin.query(
      `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
      [sibling, org, customerA],
    )
    const both = await server.connect('api', { sites: [a, sibling] })
    for (const thing of [
      '/domain-snapshots/' + domains.snapshot,
      '/backlinks/checks/' + links.fetched,
      '/backlinks/imports/' + links.imported,
    ])
      assert.equal(
        (await server.rest(both, 'DELETE', `/api/v1/sites/${sibling}${thing}`)).status,
        404,
        thing,
      )
    assert.equal(
      (
        await server.rest(
          both,
          'GET',
          `/api/v1/sites/${sibling}/backlinks/verifications/${links.verification}`,
        )
      ).status,
      404,
    )
    assert.equal(
      (
        await server.rest(both, 'PATCH', `/api/v1/sites/${c}/competitors/${pool.rival}`, {
          state: 'hidden',
        })
      ).status,
      404,
    )
  })
})
