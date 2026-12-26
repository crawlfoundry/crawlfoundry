import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import { test } from 'node:test'
import { z } from 'zod'
import { Frame, pageSizes, type AgentRight } from '@crawlfoundry/contracts/agent/common'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import type { RepositoryReader } from '@crawlfoundry/core/repository-change'
import { capabilities, isShared } from '@crawlfoundry/server/capabilities'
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
// The connected project of the example website.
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

for (const channel of ['api', 'mcp'] satisfies Channel[])
  await test(`every capability as ${channel === 'api' ? 'REST endpoint' : 'tool'}`, async (suite) => {
    await using t = await setup()
    const { a, b, c, org, foreignOrg, customerA, customerB, owner } = t.fixture
    // Prices of keywords, of lists and of checks. Nothing is bought here.
    const keywordRates = exampleRates({ channel: 'selfhost' })
    // Prices of keywords, of lists and of checks. Nothing is bought here.
    await using server = await agentServer(t, {
      providers: {
        ...{ keywordRates, marketSupplier: playedSupplier(t) },
        visibility: { local: true, maximumCents: 0, model: 'sample', port: 65000 },
      },
      github: { integration: {} as RepositoryIntegration, reader },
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
    const fullFor = (area: Capability['area']) => programs.get(area) ?? assert.fail(area)
    for (const { connected } of prepares)
      await connected?.({ ...prepared, programFor: fullFor, origin: server.origin, keywordRates })
    const ended = await server.connect(channel)
    await server.end(ended)
    // Has every right, but asks only for websites of others.
    let stranger: { program: Program; room: number } | undefined
    async function another() {
      if (stranger && stranger.room > 0) stranger.room -= 1
      else {
        if (stranger) await server.end(stranger.program)
        stranger = { program: await server.connect(channel), room: 60 }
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

    await suite.test(
      'a value nothing can be stored or found with is refused with its field',
      async () => {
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
      },
    )
    // The files of a task open once somebody holds it.
    const claimed = ({ id }: Capability) => Number(id === 'actions.claim')
    for (const use of capabilities.capabilities.toSorted((a, b) => claimed(b) - claimed(a))) {
      if (channel === 'mcp' && !ways.has(use.id)) continue
      await suite.test(use.id, async () => {
        const { area, right } = use
        // A brief answer leaves fields out, so the check of the contract asks for all.
        const example = use.brief ? { ...use.example, fields: ['all'] } : use.example
        const full = fullFor(area)
        const elsewhere = await another()
        // Reading across the areas only leaves out what is closed (tests/db/agent-runs.test.ts).
        if (!(isShared(area) && right === 'read'))
          assert.deepEqual(refusal(await ask(await lacking(area, right), use, example)), {
            status: 403,
            error: 'forbidden',
          })
        assert.equal((await ask(ended, use, example)).status, 401)
        if (use.reach === 'site')
          for (const target of [b, c, sibling])
            assert.deepEqual(refusal(await ask(elsewhere, use, example, target)), {
              status: 404,
              error: 'not_found',
            })
        if (use.reach === 'organization' && channel === 'api')
          assert.equal((await ask(elsewhere, use, example, foreignOrg)).status, 404)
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

        const good = await ask(full, use, example)
        assert.equal(good.status, use.rest.status === 202 && channel === 'api' ? 202 : 200, good.text)
        const answer = z.strictObject({ ...Frame.shape, data: use.output }).safeParse(good.body)
        assert.ok(answer.success, answer.error?.message)
        // The chat shows a person every price before it is agreed to.
        if (use.prices) assert.ok(understands(answer.data.data), 'no display for this price')
        assert.equal(answer.data.site?.id ?? null, use.reach === 'site' ? a : null)
        assert.equal(answer.data.page !== null, use.paged)
        if (channel === 'mcp' && !('limit' in example)) {
          const { length } = JSON.stringify(good.body)
          assert.equal(length > usualCharacters, longer.has(use.id), `${length} characters`)
        }
        // The records below count the calls of the program itself, so another one asks for more.
        if (use.paged) {
          const most = { ...example, limit: pageSizes[channel].most }
          const { status, text } = await ask(elsewhere, use, most)
          assert.equal(status, 200, text)
        }
        if (!use.brief) return
        const brief = Brief.parse((await ask(full, use, use.example)).body)
        for (const item of brief.data.items)
          assert.deepEqual(new Set(['id', ...Object.keys(item)]), new Set(['id', ...use.brief]))
      })
    }

    await suite.test('every call left a record without its input', async () => {
      const { rows } = await t.admin.query<{ capability: string; outcome: string; row: string }>(
        `SELECT capability,outcome,to_jsonb(g)::text AS row FROM app.grant_call g WHERE grant_id=ANY($1)`,
        [[...programs.values()].map(({ connection }) => connection.id)],
      )
      const done = rows.filter(({ outcome }) => outcome === 'ok').map(({ capability }) => capability)
      const expected = capabilities.capabilities.filter(({ id }) => channel === 'api' || ways.has(id))
      // The brief answer was a call of its own.
      const calls = expected.flatMap(({ id, brief }) => (brief ? [id, id] : [id]))
      assert.deepEqual([...done].sort(), calls.sort())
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
    })
  })
