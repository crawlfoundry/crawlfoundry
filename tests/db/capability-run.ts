import assert from 'node:assert/strict'
import { createSecretKey, randomBytes } from 'node:crypto'
import { globSync } from 'node:fs'
import type { TestContext } from 'node:test'
import { z } from 'zod'
import { Reported, sample as actions } from '@crawlfoundry/contracts/agent/actions'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { Frame, pageSizes, type AgentRight } from '@crawlfoundry/contracts/agent/common'
import { PackageId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { SearchResults } from '@crawlfoundry/contracts/search'
import { recentSearches } from '@crawlfoundry/core/search'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import type { RepositoryReader } from '@crawlfoundry/core/repository-change'
import { capabilities, isShared } from '@crawlfoundry/core/capabilities'
import { addInstruction } from '@crawlfoundry/core/tasks'
import {
  agentServer,
  everyRight,
  toQuery,
  without,
  type Channel,
  type Program,
  type Reply,
} from '../agent.ts'
import { understands } from '../../apps/web/src/displays/purchase.ts'
import type { Connected, Prepared } from '../capabilities/prepared.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { playedSupplier } from './market-channel-fixture.ts'

// Every capability of the register, over REST and as a tool: its example works, and
// a missing right, another client, another website, an ended connection and a wrong
// input are refused. A new capability is covered as soon as it is registered.
type Capability = (typeof capabilities.capabilities)[number]
const Brief = z.object({ data: z.object({ items: z.array(z.record(z.string(), z.unknown())) }) })
const bases = { site: '/api/v1/sites/', organization: '/api/v1/organizations/', connection: '/api/v1' }
const ways = new Map(
  capabilities.tools.flatMap((tool) =>
    [...tool.uses].map(([way, use]) => [use.id, { tool, way }] as const),
  ),
)
// An answer without a limit has to leave room in the context of a model. A longer one
// stands here with its reason, otherwise its capability names a smaller usual number.
const usualCharacters = 6000
const longer = new Map([
  ['knowledge.topics', 'the contents of the collection, read once to choose a topic'],
  ['knowledge.topic', 'a part of a text the caller asked for'],
  ['knowledge.skill', 'a part of a text the caller asked for'],
])
// The publication is already verified. Reconciliation must not contact GitHub.
const unexpected = () => assert.fail('Unexpected GitHub request')
const integration: RepositoryIntegration = {
  approvalKey: createSecretKey(randomBytes(32)),
  grantInstallation: unexpected,
  previewOrigin: unexpected,
  checkSite: unexpected,
  forge: {
    verifyInstallation: unexpected,
    readVersion: unexpected,
    inspectResult: unexpected,
    readPull: unexpected,
    readPreview: unexpected,
    readDeployment: unexpected,
    reconcile: unexpected,
    applyApproved: unexpected,
  },
}
const reader: RepositoryReader = {
  listFiles: () =>
    Promise.resolve({ base: 'a'.repeat(40), paths: ['web/index.html'], truncated: false }),
  readFiles: (_, __, paths) =>
    Promise.resolve(
      paths.map((path) => ({ path, content: '<title>Garten</title>', mode: '100644', type: 'blob' })),
    ),
}
// What fits the type of a field and still cannot be stored or searched. Each of these once ended
// as an internal error. The last word is the field the refusal names.
const long = 'a'.repeat(1096)
const early = '0001-01-01'
const huge = 3_000_000_000
const unusable: [id: string, change: Record<string, unknown>, path: string][] = [
  ['actions.create', { title: 'Garten \ud800' }, 'title'],
  ['sites.context', { validUntil: early }, 'validUntil'],
  ['sites.search', { perKind: 5 }, 'perKind'],
  ['sites.search_pages', { page: 10_001 }, 'page'],
  ['team.activity', { search: 'Garten\0' }, 'search'],
  ['actions.tasks', { changedSince: early + 'T00:00:00Z' }, 'changedSince'],
  ['actions.create', { measuredAt: early + 'T00:00:00Z' }, 'measuredAt'],
  ['actions.runs', { from: '1970-01-01' }, 'from'],
  ['actions.team_runs', { to: early }, 'to'],
  ['actions.submit', { briefVersion: huge }, 'briefVersion'],
  ['sites.events', { since: early + 'T00:00:00Z' }, 'since'],
  ['runs.list', { startedFrom: early + 'T00:00:00Z' }, 'startedFrom'],
  ['knowledge.change', { validFrom: early }, 'validFrom'],
  ['knowledge.remember', { validUntil: early }, 'validUntil'],
  ['ai_visibility.results', { day: early }, 'day'],
  ['ai_visibility.changes', { base: early }, 'base'],
  ['ai_visibility.answer_save', { seenAt: early + 'T00:00:00Z' }, 'seenAt'],
  ['ai_visibility.brand_save', { version: huge }, 'version'],
  ['backlinks.overview', { at: '1999-12-31' }, 'at'],
  ['content.decide_page', { until: early }, 'until'],
  ['automation.schedules.calendar', { from: early }, 'from'],
  ['automation.schedules.calendar', { from: '9999-12-31' }, 'from'],
  ['automation.schedules.preview', { limits: { totalCents: huge } }, 'limits.totalCents'],
  ['rankings.reading', { measuredAt: '1999-12-31T00:00:00Z' }, 'measuredAt'],
  ['rankings.view_change', { version: huge }, 'version'],
  [
    'keywords.measure',
    { metrics: { volume: 880, measuredAt: '1999-12-31T00:00:00Z' } },
    'metrics.measuredAt',
  ],
  ['reports.team_update_template', { version: huge }, 'version'],
  ['reports.send', { at: '9999-12-31T00:00:00Z' }, 'at'],
  ['audit.pages', { minClicks: huge }, 'minClicks'],
  ['audit.recheck_preview', { urls: ["/%_'"] }, 'urls'],
  ['content.brief_preview', { url: '/' + long }, 'url'],
  ['search_console.query_pages', { page: '/' + 'ä'.repeat(400) }, 'page'],
  ['search_console.index_check', { urls: ['/' + long] }, 'urls'],
  ['search_console.bing_compare', { search: 'a'.repeat(100) }, 'search'],
  ['visitors.vitals_sync', { url: '/' + 'rosen-'.repeat(100) }, 'url'],
  ['research.start', { seeds: ['2026', '%_'] }, 'seeds'],
  ['research.save', { phrases: ['%_'] }, 'phrases'],
  ['research.keywords_change', { phrases: ['%_'] }, 'phrases'],
]
const refusal = (reply: Reply) => ({ status: reply.status, error: reply.body.error })
// Project files require a claim, which only a writer can hold.
const claimedFiles = new Set(['actions.files', 'actions.contents'])
const privateField =
  /"(?:secret|token|passwordHash|accessToken|refreshToken|apiKey|clientSecret|privateKey|stack)":/i
function checkReply(reply: Reply, program: Program) {
  assert.ok(!reply.text.includes(program.token))
  assert.ok(!privateField.test(reply.text))
}
const hidden = { status: 404, error: 'not_found' }
const denied = { status: 403, error: 'forbidden' }
const organizationOnly = new Set([
  'team.billing_report',
  'team.invoices',
  'team.invoice_file',
  'team.member_spending',
  'team.modules',
  'team.installations',
  'team.closures',
  'actions.schedule_save',
])
// There is no approved public crawl, free import, customer release or issued invoice in this fixture.
const unavailable = new Map<string, { status: number; error: string }>([
  ['reports.shared_report', hidden],
  // No comparison preview belongs to these example IDs.
  ['content.comparison_start', hidden],
  ['content.comparison_retry', hidden],
  ['content.comparison_page', hidden],
  ['team.invoice_file', hidden],
  ...['domains.take_market', 'backlinks.take_market', 'audit.public_schedule'].map(
    (id) => [id, { status: 409, error: 'conflict' }] as const,
  ),
])
const prepares = await Promise.all(
  globSync('../capabilities/*.ts', { cwd: import.meta.dirname })
    .sort()
    .filter((name) => !name.endsWith('prepared.ts') && !name.endsWith('.test.ts'))
    .map(async (name) => {
      const url = new URL(name.replaceAll('\\', '/'), import.meta.url)
      return (await import(url.href)) as {
        prepare?: (t: Prepared) => Promise<void>
        connected?: (t: Connected) => Promise<void>
      }
    }),
)

export const everyCapability = (channel: Channel) => async (suite: TestContext) => {
  await using t = await setup()
  const { a, b, c, org, foreignOrg, customerA, customerB, customerC, owner, other } = t.fixture
  // Prices of keywords, of lists and of checks. Nothing is bought here.
  const keywordRates = exampleRates({ channel: 'selfhost' })
  // Prices of keywords, of lists and of checks. Nothing is bought here.
  await using server = await agentServer(t, {
    providers: {
      ...{ keywordRates, marketSupplier: playedSupplier(t) },
      visibility: { local: true, maximumCents: 0, model: 'sample', port: 65000 },
    },
    github: { integration, reader },
  })
  // A second website of the same client that the connection does not name.
  const sibling = crypto.randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
    [sibling, org, customerA],
  )
  const prepared = { admin: t.admin, app: t.app, owner, site: a, org, customer: customerA }
  for (const { prepare } of prepares) await prepare?.(prepared)

  // A single connection may only ask 300 times a minute, and a person may only have 20.
  // So areas share one until it holds 100 capabilities.
  const programs = new Map<Capability['area'], Program>()
  let shared: { program: Program; room: number } | undefined
  for (const [area, { length }] of Map.groupBy(capabilities.capabilities, (use) => use.area)) {
    if (!shared || shared.room < length) shared = { program: await server.connect(channel), room: 100 }
    shared.room -= length
    programs.set(area, shared.program)
  }
  const organizationProgram = await server.connect(channel, { whole: true })
  const organizationReader = await server.connect(channel, {
    whole: true,
    rights: presetRights('view'),
  })
  const ending = await server.connect(channel)
  const fullFor = (area: Capability['area']) => programs.get(area) ?? assert.fail(area)
  for (const { connected } of prepares)
    await connected?.({
      ...{ ...prepared, worker: t.worker, programFor: fullFor },
      ...{ origin: server.origin, keywordRates },
    })
  const readOnly = await server.connect(channel, {
    rights: { sites: ['read'], ai_visibility: ['read'], backlinks: ['read'], audit: ['read'] },
  })
  await suite.test(
    'read-only connections can filter topic questions within their organization',
    async () => {
      const use =
        capabilities.capabilities.find(({ id }) => id === 'ai_visibility.check_questions') ??
        assert.fail()
      const input = { ...use.example, brandStatus: 'not_mentioned' }
      const found = await ask(readOnly, use, input)
      assert.equal(found.status, 200)
      assert.partialDeepStrictEqual(found.body.data, {
        items: [{ question: 'Welche Rosen?', brandStatus: 'not_mentioned', mentioned: false }],
      })
      assert.deepEqual((await ask(readOnly, use, { ...input, brandStatus: 'with_link' })).body.data, {
        items: [],
      })
      if (channel === 'api')
        assert.deepEqual(refusal(await ask(readOnly, use, input, foreignOrg)), hidden)
    },
  )
  await suite.test('a read-only connection cannot preview, stop or change checks', async () => {
    for (const id of [
      'ai_visibility.tool_preview',
      'backlinks.preview_domain_check',
      'ai_visibility.check_cancel',
      'audit.lab_save',
      'content.comparison_preview',
      'content.comparison_stop',
      'content.comparison_draft',
    ]) {
      const use = capabilities.capabilities.find((entry) => entry.id === id) ?? assert.fail(id)
      assert.deepEqual(refusal(await ask(readOnly, use, use.example)), {
        status: 403,
        error: 'forbidden',
      })
    }
  })
  await suite.test('website search only lists readable groups and leaves history alone', async () => {
    const use = capabilities.capabilities.find(({ id }) => id === 'sites.search') ?? assert.fail()
    const pages =
      capabilities.capabilities.find(({ id }) => id === 'sites.search_pages') ?? assert.fail()
    const before = await recentSearches(t.app, owner, a)
    const input = { text: 'Rosen', perKind: 1 }
    const closed = await ask(readOnly, use, input)
    assert.deepEqual(closed.body.data, { workspaceId: a, incomplete: [] })
    assert.deepEqual(closed.body.untrusted, [])
    assert.deepEqual((await ask(readOnly, pages, { text: 'Rosen' })).body.data, closed.body.data)
    const view = await server.connect(channel, { rights: presetRights('view') })
    assert.deepEqual(refusal(await ask(view, use, input, c)), hidden)
    const result = await ask(view, use, input)
    const hits = SearchResults.parse(result.body.data)
    assert.equal(hits.keyword?.[0]?.name, 'Womit pflege ich Rosen')
    assert.equal(hits.page?.length, 1)
    assert.match(hits.page?.[0]?.title ?? '', /Rosen/)
    assert.deepEqual(result.body.untrusted, ['keyword.name', 'page.name', 'page.title'])
    const tasks = await ask(view, use, { text: 'Schuhpflege' })
    assert.equal(SearchResults.parse(tasks.body.data).task?.[0]?.id, actions.task)
    assert.deepEqual(tasks.body.untrusted, ['task.name'])
    const reports = await ask(view, use, { text: 'Monatsbericht' })
    assert.equal(SearchResults.parse(reports.body.data).report?.[0]?.name, 'Monatsbericht Oktober')
    assert.deepEqual(reports.body.untrusted, ['report.name'])
    const trashed = await ask(view, use, { text: 'Gelöscht' })
    assert.deepEqual(SearchResults.parse(trashed.body.data).report, [])
    const hiddenReport = await ask(view, pages, { text: 'Gelöscht', kind: 'report' })
    assert.deepEqual(hiddenReport.body.data, {
      workspaceId: a,
      incomplete: [],
      report: { total: 0, items: [] },
    })
    const privateReport = await ask(readOnly, use, { text: 'Monatsbericht' })
    assert.deepEqual(privateReport.body.data, { workspaceId: a, incomplete: [] })
    await server.end(view)
    const titles = await server.connect(channel, {
      rights: { sites: ['read'], reports: ['read'] },
    })
    const drafts = await ask(titles, use, { text: 'Entwurf' })
    const { report } = SearchResults.parse(drafts.body.data)
    assert.deepEqual(
      report?.map((row) => row.state),
      ['draft'],
    )
    await server.end(titles)
    const narrow = await server.connect(channel, {
      rights: { sites: ['read'], keywords: ['read'] },
    })
    const words = await ask(narrow, use, input)
    assert.deepEqual(words.body.data, { workspaceId: a, incomplete: [], keyword: hits.keyword })
    assert.deepEqual(words.body.untrusted, ['keyword.name'])
    const limited = await ask(narrow, pages, { text: 'Rosen' })
    assert.deepEqual(Object.keys(limited.body.data as object).sort(), [
      'incomplete',
      'keyword',
      'workspaceId',
    ])
    assert.deepEqual(limited.body.untrusted, ['keyword.items.name'])
    await server.end(narrow)
    assert.deepEqual(await recentSearches(t.app, owner, a), before)
  })
  await server.end(readOnly)
  const ended = await server.connect(channel)
  await server.end(ended)
  // Has every right on one website. Its denials stay separate from the example calls.
  let stranger: { program: Program; room: number } | undefined
  async function another() {
    if (stranger && stranger.room > 0) stranger.room -= 1
    else {
      if (stranger) await server.end(stranger.program)
      stranger = { program: await server.connect(channel), room: 50 }
    }
    return stranger.program
  }
  // One at a time.
  let limited: { lacks: string; program: Program } | undefined
  async function lacking(area: Capability['area'], right: AgentRight) {
    const lacks = area + right
    if (limited?.lacks === lacks) return limited.program
    if (limited) await server.end(limited.program)
    limited = { lacks, program: await server.connect(channel, { rights: without(area, right) }) }
    return limited.program
  }

  function ask(
    program: Program,
    use: Capability,
    input: Record<string, unknown>,
    target: string = use.reach === 'site' ? a : org,
  ) {
    if (channel === 'mcp') {
      const { tool, way } = ways.get(use.id) ?? assert.fail()
      return server.call(program, tool.name, {
        ...(use.reach === 'site' && { site: target }),
        ...(tool.choice && { [tool.choice]: way }),
        ...input,
      })
    }
    const { method, params } = use.rest
    const rest = Object.fromEntries(Object.entries(input).filter(([name]) => !params.includes(name)))
    const base = use.reach === 'connection' ? bases.connection : bases[use.reach] + target
    const path =
      base +
      use.rest.path.replaceAll(/\{(\w+)\}/g, (_, name: string) =>
        encodeURIComponent(String(input[name])),
      )
    return method === 'GET' || method === 'DELETE'
      ? server.rest(program, method, path + toQuery(rest))
      : server.rest(program, method, path, rest)
  }

  // Rotate below the per-connection rate limit.
  let pair: { foreign: Program; view: Program; left: number } | undefined
  async function checkAccess(use: Capability, example: Record<string, unknown>, elsewhere: Program) {
    if (!pair || !pair.left) {
      if (pair) await server.end(pair.view)
      pair = {
        foreign: await server.connect(channel, {
          organization: foreignOrg,
          person: other,
          customer: customerC,
          sites: [c],
        }),
        view: await server.connect(channel, { rights: presetRights('view') }),
        left: 200,
      }
    }
    pair.left--
    if (use.reach === 'site' || (channel === 'api' && use.reach === 'organization')) {
      assert.deepEqual(refusal(await ask(pair.foreign, use, example)), hidden)
    } else if (channel === 'mcp') {
      // The customer in the tool address selects the organization.
      const wrongCustomer = { ...pair.foreign, address: pair.view.address }
      assert.equal((await ask(wrongCustomer, use, example)).status, 401)
    } else {
      // REST /me, /sites and shared reference material have no organization path.
      const override = await ask(pair.foreign, use, { ...example, organizationId: org })
      assert.deepEqual(refusal(override), { status: 400, error: 'invalid_request' })
      const own = await ask(pair.foreign, use, example)
      assert.equal(own.status, 200)
      assert.ok(!own.text.includes(org) && !own.text.includes(a))
      if (use.id === 'sites.list' || use.id === 'sites.connection')
        assert.partialDeepStrictEqual(own.body.data, { organization: { id: foreignOrg } })
    }
    const restricted = await ask(pair.view, use, example)
    if (organizationOnly.has(use.id)) {
      assert.deepEqual(refusal(restricted), use.right === 'read' ? hidden : denied)
      assert.deepEqual(refusal(await ask(elsewhere, use, example)), hidden)
      const malformed = { ...example, unheardOf: true }
      const invalid = { status: 400, error: 'invalid_request' }
      assert.deepEqual(refusal(await ask(elsewhere, use, malformed)), invalid)
      // A foreign organization stays hidden before anything is said about the input.
      if (channel === 'api')
        assert.deepEqual(refusal(await ask(elsewhere, use, malformed, foreignOrg)), hidden)
    }
    const view = organizationOnly.has(use.id) ? await ask(organizationReader, use, example) : restricted
    if (use.id === 'sites.disconnect' && channel === 'api') {
      await server.end(pair.view)
      pair = undefined
    }
    if (use.right !== 'read' || claimedFiles.has(use.id) || use.id === 'team.billing_report')
      assert.deepEqual(refusal(view), denied)
    else if (unavailable.has(use.id)) assert.deepEqual(refusal(view), unavailable.get(use.id))
    else {
      assert.equal(view.status, 200, use.id)
      assert.ok(z.strictObject({ ...Frame.shape, data: use.output }).safeParse(view.body).success)
      checkReply(view, organizationOnly.has(use.id) ? organizationReader : (pair?.view ?? assert.fail()))
      assert.ok(!view.text.includes(foreignOrg) && !view.text.includes(c))
    }
  }

  await suite.test('a value nothing can be stored or found with is refused with its field', async () => {
    const program = await server.connect(channel)
    const answers: unknown[] = []
    const reached = unusable.filter(([id]) => channel === 'api' || ways.has(id))
    for (const [id, change] of reached) {
      const use = capabilities.capabilities.find((entry) => entry.id === id) ?? assert.fail(id)
      const reply = await ask(program, use, { ...use.example, ...change })
      const fields = reply.body.fields as { path: string }[] | undefined
      answers.push([id, reply.status, reply.body.error, fields?.map(({ path }) => path)])
    }
    assert.deepEqual(
      answers,
      reached.map(([id, , path]) => [id, 400, 'invalid_request', [path]]),
    )
    // An address somebody plans is only read for its words, so a broken escape is no obstacle.
    const links = capabilities.capabilities.find(({ id }) => id === 'content.links_for_text')
    const planned = await ask(program, links ?? assert.fail(), { ...links?.example, url: "/%_'" })
    assert.equal(planned.status, 200, planned.text)
  })
  // Claim before reading files, preview before proposing a profile, read before trashing reviews.
  // Creating another website ends the full coverage of both allCurrent connections.
  const first = new Set(['actions.claim', 'knowledge.brief_preview', 'local.answer'])
  const order = ({ id }: Capability) => Number(id === 'sites.create') - Number(first.has(id))
  let questionStep: number | undefined
  for (const use of capabilities.capabilities.toSorted((a, b) => order(a) - order(b))) {
    if (channel === 'mcp') assert.ok(ways.has(use.id), use.id)
    await suite.test(use.id, async () => {
      const { area, right } = use
      // A brief answer leaves fields out, so the check of the contract asks for all.
      let example = use.brief ? { ...use.example, fields: ['all'] } : use.example
      if (use.id === 'team.billing_report') example = { ...example, customerId: customerA }
      const full = organizationOnly.has(use.id)
        ? organizationProgram
        : use.id === 'sites.disconnect'
          ? ending
          : fullFor(area)
      const elsewhere = await another()
      await checkAccess(use, example, elsewhere)
      // Reading across the areas only leaves out what is closed (tests/db/agent-runs.test.ts).
      if (!(isShared(area) && right === 'read'))
        assert.deepEqual(refusal(await ask(await lacking(area, right), use, example)), {
          status: 403,
          error: 'forbidden',
        })
      assert.equal((await ask(ended, use, example)).status, 401)
      if (use.reach === 'site')
        for (const target of [b, c, sibling, crypto.randomUUID()])
          assert.deepEqual(refusal(await ask(elsewhere, use, example, target)), {
            status: 404,
            error: 'not_found',
          })
      if (use.reach === 'organization' && channel === 'api')
        for (const target of [foreignOrg, crypto.randomUUID()])
          assert.deepEqual(refusal(await ask(elsewhere, use, example, target)), hidden)
      const more = { unheardOf: 'geheimer wert', 'geheimer name': 1 }
      const wrong = await ask(full, use, { ...example, ...more })
      assert.deepEqual(refusal(wrong), { status: 400, error: 'invalid_request' })
      // The name helps to correct it, unless it could be something else. Values never return.
      const fields = wrong.body.fields as { path: string; issue: string; allowed?: string[] }[]
      assert.deepEqual(
        fields.map(({ path, issue }) => ({ path, issue })),
        ['unheardOf', ''].map((path) => ({ path, issue: 'unrecognized_keys' })),
      )
      // What the input takes instead, 20 names at most.
      const known = Object.keys(z.toJSONSchema(use.input[channel], { io: 'input' }).properties ?? {})
      for (const { allowed = [] } of fields) {
        assert.equal(allowed.length, Math.min(known.length, 20))
        assert.ok(allowed.every((name) => known.includes(name)))
      }
      assert.doesNotMatch(wrong.text, /geheimer/)

      // The question and the result belong to the same claim. Only a person can answer.
      if (use.id === 'actions.submit') {
        assert.deepEqual(refusal(await ask(full, use, example)), { status: 409, error: 'conflict' })
        const reply = await addInstruction(t.app, owner, a, PackageId.parse(actions.claimed), {
          text: 'Nein, bitte ohne Preisangabe.',
          replyTo: questionStep ?? assert.fail('Missing question'),
          key: crypto.randomUUID(),
        })
        example = { ...example, briefVersion: reply.briefVersion }
      }
      const good = await ask(full, use, example)
      checkReply(good, full)
      if (unavailable.has(use.id)) {
        assert.deepEqual(refusal(good), unavailable.get(use.id))
        return
      }
      if (use.id === 'sites.disconnect') assert.equal((await ask(full, use, example)).status, 401)
      if (use.id === 'sites.my_budget') assert.doesNotMatch(good.text, /confirmedBy|payerName|wording/)
      assert.equal(good.status, use.rest.status === 202 && channel === 'api' ? 202 : 200, good.text)
      const answer = z.strictObject({ ...Frame.shape, data: use.output }).safeParse(good.body)
      assert.ok(answer.success, answer.error?.message)
      if (
        use.id === 'actions.start_preview' ||
        use.id === 'local.answer_preview' ||
        use.id === 'knowledge.brief_preview'
      )
        assert.notEqual(answer.data.data.state, 'ready')
      if (use.id === 'actions.reconcile') assert.equal(answer.data.data.state, 'verified')
      if (use.id === 'actions.question') questionStep = Reported.parse(answer.data.data).lastStep
      // A connection's claim has no agent ID and ends immediately on cancellation.
      if (use.id === 'actions.run_cancel')
        assert.deepEqual(answer.data.data, { id: actions.run, state: 'cancelled', stopping: false })
      if (use.id === 'ai_visibility.check_questions')
        assert.deepEqual(answer.data.data, {
          items: [
            {
              question: 'Welche Rosen?',
              platform: 'google',
              volume: 35,
              volumeKind: 'google_searches',
              brandStatus: 'not_mentioned',
              brandReason: null,
              mentioned: false,
              competitors: [],
              cited: false,
              sources: ['blumen.example'],
            },
          ],
        })
      // The chat shows a person every price before it is agreed to.
      if (use.prices) assert.ok(understands(answer.data.data), 'no display for this price')
      assert.equal(answer.data.site?.id ?? null, use.reach === 'site' ? a : null)
      assert.equal(answer.data.page !== null, use.paged)
      if (channel === 'mcp' && !('limit' in example)) {
        const { length } = JSON.stringify(good.body)
        assert.equal(length > usualCharacters, longer.has(use.id), `${length} characters`)
      }
      // Only the full program can read the bill, including its largest page.
      if (use.paged) {
        const most = { ...example, limit: pageSizes[channel].most }
        const { status, text } = await ask(
          use.id === 'team.billing_report'
            ? full
            : organizationOnly.has(use.id)
              ? organizationReader
              : elsewhere,
          use,
          most,
        )
        assert.equal(status, 200, text)
      }
      if (!use.brief) return
      const brief = Brief.parse((await ask(full, use, use.example)).body)
      for (const item of brief.data.items)
        assert.deepEqual(new Set(['id', ...Object.keys(item)]), new Set(['id', ...use.brief]))
    })
  }

  await suite.test('examples are refused after the underlying data changes', async () => {
    const conflict = { status: 409, error: 'conflict' }
    for (const [id, expected] of [
      ['team.modules', hidden],
      ['team.billing_report', hidden],
      ['actions.schedule_save', hidden],
      ['knowledge.brief_preview', conflict],
      ['local.answer', hidden],
    ] as const) {
      const use = capabilities.capabilities.find((entry) => entry.id === id) ?? assert.fail(id)
      const program = organizationOnly.has(id) ? organizationProgram : fullFor(use.area)
      const reply = await ask(program, use, use.example)
      assert.deepEqual(refusal(reply), expected)
    }
  })
  await suite.test('every call left a record without its input', async () => {
    type CallRow = { capability: string; outcome: string; row: string }
    const { rows }: { rows: CallRow[] } = await t.admin.query<CallRow>(
      `SELECT capability,outcome,to_jsonb(g)::text AS row FROM app.grant_call g WHERE grant_id=ANY($1)`,
      [[...programs.values(), organizationProgram, ending].map(({ connection }) => connection.id)],
    )
    // Only count the expected fixture denials and successful calls, including both brief reads.
    const done = rows
      .filter(
        ({ capability, outcome }) => outcome === 'ok' || unavailable.get(capability)?.error === outcome,
      )
      .map(({ capability, outcome }) => [capability, outcome])
    const expected = capabilities.capabilities.filter(({ id }) => channel === 'api' || ways.has(id))
    const calls = expected.flatMap(({ id, brief }) => {
      const call = [id, unavailable.get(id)?.error ?? 'ok']
      return brief || id === 'team.billing_report' ? [call, call] : [call]
    })
    assert.deepEqual(done.sort(), calls.sort())
    assert.doesNotMatch(rows.map(({ row }) => row).join(), /geheimer|trailrunning/)
  })
  await suite.test('a connection for another client reaches only that one', async () => {
    const other = await server.connect(channel, {
      customer: customerB,
      sites: [b],
      rights: everyRight,
    })
    const use = capabilities.capabilities.find(({ id }) => id === 'sites.overview') ?? assert.fail()
    assert.equal((await ask(other, use, {}, b)).status, 200)
    assert.equal((await ask(other, use, {}, a)).status, 404)
    const questions = capabilities.capabilities.find(({ id }) => id === 'ai_visibility.check_questions')
    assert.ok(questions)
    assert.deepEqual(refusal(await ask(other, questions, questions.example)), {
      status: 404,
      error: 'not_found',
    })
  })
}
