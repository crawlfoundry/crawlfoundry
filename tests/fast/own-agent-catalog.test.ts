import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { globSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { agentCatalog, AgentType, EvidenceKind } from '@crawlfoundry/contracts/agents'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { ComputerOrder } from '@crawlfoundry/contracts/computer'
import {
  catalogClient,
  CatalogRequest,
  catalogTools,
  listenCatalog,
} from '@crawlfoundry/core/agent-catalog'
import { toolsFor, toolSpecs } from '@crawlfoundry/core/agent-loop'
import { ownForm, ownForms, ownTools } from '@crawlfoundry/core/capabilities/own'
import { allowedFor, capabilities } from '@crawlfoundry/core/capabilities'
import { logOutput } from '@crawlfoundry/core/log'
import { agentCatalog as catalogChannel, serveCatalog } from '@crawlfoundry/server/agent-catalog'
import type { Database } from '@crawlfoundry/database'

const expected: Partial<Record<AgentType, string[]>> = {
  strategist: [
    'actions.create',
    'actions.events',
    'actions.impact',
    'actions.suggestions',
    'actions.task',
    'actions.task_impact',
    'actions.tasks',
    'audit.anchors',
    'audit.chrome_speed',
    'audit.chrome_speed_compare',
    'audit.chrome_speed_pages',
    'audit.compare',
    'audit.compare_findings',
    'audit.compare_links',
    'audit.compare_pages',
    'audit.devices',
    'audit.exception',
    'audit.exceptions',
    'audit.external_links',
    'audit.finding_pages',
    'audit.findings',
    'audit.link_depth',
    'audit.link_summary',
    'audit.links',
    'audit.log',
    'audit.overview',
    'audit.page',
    'audit.page_by_id',
    'audit.page_history',
    'audit.page_links',
    'audit.page_performance',
    'audit.page_resources',
    'audit.pages',
    'audit.performance',
    'audit.progress',
    'audit.repeated_links',
    'audit.rule',
    'audit.rules',
    'audit.run',
    'audit.runs',
    'audit.site_comparison',
    'audit.statistics',
    'audit.structured_data',
    'audit.timeline',
    'audit.tree',
    'audit.trends',
    'competitors.duel',
    'competitors.get',
    'competitors.history',
    'competitors.keyword_gaps',
    'competitors.keywords',
    'competitors.list',
    'competitors.overview',
    'competitors.topics',
    'content.brief',
    'content.brief_preview',
    'content.briefs',
    'content.care',
    'content.check',
    'content.clicks',
    'content.links',
    'content.links_for_text',
    'content.opportunities',
    'content.overlaps',
    'content.page',
    'content.page_by_id',
    'content.pages',
    'content.plan',
    'content.score',
    'domains.changes',
    'domains.check',
    'domains.check.candidates',
    'domains.checked',
    'domains.checks',
    'domains.compare',
    'domains.history',
    'domains.keyword_history',
    'domains.keywords',
    'domains.list',
    'domains.market',
    'domains.opportunities',
    'domains.overview',
    'domains.page_keywords',
    'domains.pages',
    'domains.rankings',
    'domains.rivals',
    'domains.second_source',
    'domains.snapshot',
    'domains.snapshots',
    'domains.status',
    'domains.summary',
    'domains.timeline',
    'domains.trends',
    'keywords.chances',
    'keywords.compare',
    'keywords.get',
    'keywords.groups',
    'keywords.history',
    'keywords.list',
    'keywords.list_preview',
    'keywords.lists',
    'keywords.lookup',
    'keywords.matrix',
    'keywords.moves',
    'keywords.opportunities',
    'keywords.overlaps',
    'keywords.results',
    'keywords.spread',
    'keywords.stages',
    'keywords.summary',
    'keywords.tags',
    'keywords.target_pages',
    'keywords.topics',
    'keywords.views',
    'knowledge.analysis',
    'knowledge.briefing',
    'knowledge.chapter',
    'knowledge.document',
    'knowledge.documents',
    'knowledge.profile',
    'knowledge.rule',
    'knowledge.rules',
    'knowledge.search',
    'knowledge.skill',
    'knowledge.skills',
    'knowledge.statements',
    'knowledge.topic',
    'knowledge.topics',
    'rankings.cannibalization',
    'rankings.competitor_timeline',
    'rankings.competitors',
    'rankings.diagnosis',
    'rankings.groups',
    'rankings.heatmap',
    'rankings.history',
    'rankings.keyword',
    'rankings.matrix',
    'rankings.movers',
    'rankings.overlap',
    'rankings.results',
    'rankings.scatter',
    'rankings.serp_features',
    'rankings.serp_keywords',
    'rankings.suggestions',
    'rankings.summary',
    'rankings.table',
    'rankings.timeline',
    'rankings.views',
    'search_console.breakdown',
    'search_console.index',
    'search_console.index_history',
    'search_console.index_page',
    'search_console.index_page_by_id',
    'search_console.index_pages',
    'search_console.movers',
    'search_console.opportunities',
    'search_console.pages',
    'search_console.queries',
    'search_console.query_pages',
    'search_console.series',
    'search_console.sitemaps',
    'search_console.summary',
  ],
  watcher: [
    'audit.anchors',
    'audit.chrome_speed',
    'audit.chrome_speed_compare',
    'audit.chrome_speed_pages',
    'audit.compare',
    'audit.compare_findings',
    'audit.compare_links',
    'audit.compare_pages',
    'audit.devices',
    'audit.exception',
    'audit.exceptions',
    'audit.external_links',
    'audit.finding_pages',
    'audit.findings',
    'audit.link_depth',
    'audit.link_summary',
    'audit.links',
    'audit.log',
    'audit.overview',
    'audit.page',
    'audit.page_by_id',
    'audit.page_history',
    'audit.page_links',
    'audit.page_performance',
    'audit.page_resources',
    'audit.pages',
    'audit.performance',
    'audit.progress',
    'audit.repeated_links',
    'audit.rule',
    'audit.rules',
    'audit.run',
    'audit.runs',
    'audit.site_comparison',
    'audit.statistics',
    'audit.structured_data',
    'audit.timeline',
    'audit.tree',
    'audit.trends',
    'competitors.duel',
    'competitors.get',
    'competitors.history',
    'competitors.keyword_gaps',
    'competitors.keywords',
    'competitors.list',
    'competitors.overview',
    'competitors.topics',
    'rankings.cannibalization',
    'rankings.competitor_timeline',
    'rankings.competitors',
    'rankings.diagnosis',
    'rankings.groups',
    'rankings.heatmap',
    'rankings.history',
    'rankings.keyword',
    'rankings.matrix',
    'rankings.movers',
    'rankings.overlap',
    'rankings.results',
    'rankings.scatter',
    'rankings.serp_features',
    'rankings.serp_keywords',
    'rankings.suggestions',
    'rankings.summary',
    'rankings.table',
    'rankings.timeline',
    'rankings.views',
    'search_console.breakdown',
    'search_console.index',
    'search_console.index_history',
    'search_console.index_page',
    'search_console.index_page_by_id',
    'search_console.index_pages',
    'search_console.movers',
    'search_console.opportunities',
    'search_console.pages',
    'search_console.queries',
    'search_console.query_pages',
    'search_console.series',
    'search_console.sitemaps',
    'search_console.summary',
    'visitors.ai',
    'visitors.behavior',
    'visitors.behavior_page',
    'visitors.breakdown',
    'visitors.conversions',
    'visitors.ecommerce',
    'visitors.events',
    'visitors.goal_events',
    'visitors.goal_pages',
    'visitors.goals',
    'visitors.page',
    'visitors.series',
    'visitors.site_search',
    'visitors.summary',
    'visitors.web_vital_pages',
    'visitors.web_vitals',
  ],
  content_maker: [
    'actions.submit',
    'actions.task',
    'content.brief',
    'content.brief_preview',
    'content.briefs',
    'content.care',
    'content.check',
    'content.clicks',
    'content.links',
    'content.links_for_text',
    'content.opportunities',
    'content.overlaps',
    'content.page',
    'content.page_by_id',
    'content.pages',
    'content.plan',
    'content.score',
    'keywords.chances',
    'keywords.compare',
    'keywords.get',
    'keywords.groups',
    'keywords.history',
    'keywords.list',
    'keywords.list_preview',
    'keywords.lists',
    'keywords.lookup',
    'keywords.matrix',
    'keywords.moves',
    'keywords.opportunities',
    'keywords.overlaps',
    'keywords.results',
    'keywords.spread',
    'keywords.stages',
    'keywords.summary',
    'keywords.tags',
    'keywords.target_pages',
    'keywords.topics',
    'keywords.views',
    'knowledge.analysis',
    'knowledge.briefing',
    'knowledge.chapter',
    'knowledge.document',
    'knowledge.documents',
    'knowledge.profile',
    'knowledge.rule',
    'knowledge.rules',
    'knowledge.search',
    'knowledge.skill',
    'knowledge.skills',
    'knowledge.statements',
    'knowledge.topic',
    'knowledge.topics',
    'search_console.breakdown',
    'search_console.index',
    'search_console.index_history',
    'search_console.index_page',
    'search_console.index_page_by_id',
    'search_console.index_pages',
    'search_console.movers',
    'search_console.opportunities',
    'search_console.pages',
    'search_console.queries',
    'search_console.query_pages',
    'search_console.series',
    'search_console.sitemaps',
    'search_console.summary',
  ],
  technical_maker: [
    'actions.submit',
    'actions.task',
    'audit.anchors',
    'audit.chrome_speed',
    'audit.chrome_speed_compare',
    'audit.chrome_speed_pages',
    'audit.compare',
    'audit.compare_findings',
    'audit.compare_links',
    'audit.compare_pages',
    'audit.devices',
    'audit.exception',
    'audit.exceptions',
    'audit.external_links',
    'audit.finding_pages',
    'audit.findings',
    'audit.link_depth',
    'audit.link_summary',
    'audit.links',
    'audit.log',
    'audit.overview',
    'audit.page',
    'audit.page_by_id',
    'audit.page_history',
    'audit.page_links',
    'audit.page_performance',
    'audit.page_resources',
    'audit.pages',
    'audit.performance',
    'audit.progress',
    'audit.repeated_links',
    'audit.rule',
    'audit.rules',
    'audit.run',
    'audit.runs',
    'audit.site_comparison',
    'audit.statistics',
    'audit.structured_data',
    'audit.timeline',
    'audit.tree',
    'audit.trends',
  ],
  reviewer: [
    'actions.events',
    'actions.impact',
    'actions.results',
    'actions.task',
    'actions.task_impact',
    'audit.compare',
    'audit.compare_findings',
    'audit.compare_links',
    'audit.compare_pages',
    'audit.finding_pages',
    'audit.findings',
    'audit.overview',
    'audit.page',
    'audit.page_by_id',
    'audit.page_history',
    'audit.page_resources',
    'audit.pages',
    'audit.rule',
    'audit.rules',
    'audit.run',
    'audit.runs',
    'audit.statistics',
  ],
}

const catalog = capabilities.capabilities

await test('each own agent sees exactly its catalog, all other roles start empty', () => {
  for (const role of AgentType.options) {
    const ids = catalog.filter((entry) => allowedFor(role, entry)).map(({ id }) => id)
    assert.deepEqual(ids.sort(), expected[role] ?? [], role)
  }
  for (const { own, id } of catalog)
    for (const role of own ?? []) assert.ok(expected[role]?.includes(id), id)
})

const covered = ['knowledge.topics', 'knowledge.chapter', 'knowledge.rule', 'knowledge.skill']
const everyBase = (type: AgentType) =>
  toolSpecs(
    toolsFor(agentCatalog[type].role, {
      evidence: Object.fromEntries(
        EvidenceKind.options.map((kind) => [kind, () => Promise.resolve([])]),
      ),
      knowledge: true,
      company: true,
      sandbox: true,
    }),
  )
const lines = (list: string[]) =>
  list.flatMap((line) => {
    const [, area, queries] = /^([a-z_]+): (.+)$/.exec(line) ?? []
    return queries!.split('; ').map((query) => area! + '.' + /^[a-z0-9_.]+/.exec(query)![0])
  })

await test('two tools offer exactly the current read matrix', () => {
  for (const type of AgentType.options) {
    const reads = catalog.filter((entry) => entry.right === 'read' && allowedFor(type, entry))
    for (const areas of [
      AgentArea.options,
      AgentArea.options.filter((area) => area !== 'keywords'),
      [],
    ]) {
      const open = reads.filter((entry) => areas.some((area) => entry.area === area))
      const listed = open.map(({ id }) => id).filter((id) => !covered.includes(id))
      const offer = ownTools(type, areas)
      const specs = [...everyBase(type), ...offer]
      assert.ok(specs.length <= 40)
      assert.equal(new Set(specs.map((spec) => spec.name)).size, specs.length)
      ComputerOrder.shape.tools.parse(specs)
      assert.deepEqual(
        offer.map((spec) => spec.name),
        listed.length ? [catalogTools.query, catalogTools.describe] : [],
      )
      const text = offer[0]?.parameters.properties.id?.description ?? ''
      assert.deepEqual(lines(text.split('\n').slice(1)).sort(), listed.sort(), type)
      const { queries } = ownForms(type, areas, { ids: [] })
      assert.deepEqual(queries, text.split('\n').slice(1))
      for (const entry of catalog) {
        const form = () => ownForms(type, areas, { ids: [entry.id] })
        if (open.includes(entry)) assert.partialDeepStrictEqual(form(), { queries: [{ id: entry.id }] })
        else assert.throws(form, { code: 'forbidden' }, type + ' ' + entry.id)
      }
    }
  }
})

// Every round of a run pays for the offer again.
await test('the offer adds at most 8,000 characters to any type', () => {
  for (const type of AgentType.options) {
    const offer = ownTools(type, AgentArea.options)
    const size = offer.length ? JSON.stringify(offer).length : 0
    assert.ok(size <= 8000, `${type}: ${size}`)
    // Three descriptions fit into one answer of the loop.
    const reads = catalog.filter((entry) => entry.right === 'read' && allowedFor(type, entry))
    const largest = reads
      .map((entry) => JSON.stringify(ownForm(entry)).length)
      .sort((one, other) => other - one)
    assert.ok(largest.slice(0, 3).reduce((sum, length) => sum + length, 0) < 15_000, type)
  }
})

const proof = { runId: randomUUID(), generation: 1, token: '0'.repeat(64) }
const request = (capability = 'catalog', input = {}) =>
  CatalogRequest.parse({ proof, callId: randomUUID(), capability, input })
const fakeDb = (read: () => Promise<unknown>) => Object.assign({} as Database, { read })
function logged(t: TestContext) {
  const written: string[] = []
  t.mock.method(logOutput, 'write', (line: string) => written.push(line))
  return written
}

await test('many calls leave most connections to the app and an abandoned one asks nothing', async () => {
  let open = 0
  let most = 0
  let reads = 0
  const send = catalogChannel(
    fakeDb(async () => {
      most = Math.max(most, ++open)
      reads++
      await setTimeout(2)
      open--
      return null
    }),
    'https://app.test',
  )
  const denied = { ok: false, error: 'forbidden' }
  const answers = await Promise.all(Array.from({ length: 30 }, () => send(request())))
  for (const answer of answers) assert.deepEqual(answer, denied)
  assert.equal(most, 4)
  const before = reads
  const gone = AbortSignal.abort()
  await Promise.all(Array.from({ length: 30 }, () => send(request(), gone)))
  assert.equal(reads, before)
})

await test('a defect reaches the log with its call but without message, proof or input', async (t) => {
  const written = logged(t)
  const send = catalogChannel(
    fakeDb(() => Promise.reject(new Error('secret text'))),
    'https://app.test',
  )
  const asked = request('audit.findings', { search: 'private words' })
  assert.deepEqual(await send(asked), { ok: false, error: 'internal_error' })
  assert.equal(written.length, 1)
  assert.partialDeepStrictEqual(JSON.parse(written[0]!), {
    event: 'tool_failed',
    requestId: asked.callId,
    tool: 'audit.findings',
  })
  assert.doesNotMatch(written[0]!, /secret text|private words|0{64}/)
})

await test('an occupied socket leaves the app running and a large answer names its reason', async (t) => {
  const written = logged(t)
  const key = 'cf-' + randomUUID()
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + key : join(tmpdir(), key)
  let left: AbortSignal | undefined
  const stop = await listenCatalog((asked, signal) => {
    if (asked.capability === 'catalog') return Promise.resolve({ ok: true, data: 'x'.repeat(300_000) })
    left = signal
    return new Promise(() => undefined)
  }, endpoint)
  t.after(stop)
  const send = catalogClient(() => Promise.resolve(endpoint))
  assert.deepEqual(await send(request()), { ok: false, error: 'too_large' })
  const db = fakeDb(() => Promise.resolve(null))
  assert.equal(await serveCatalog(db, 'https://app.test', endpoint), undefined)
  assert.match(written.join(), /agent_catalog.unavailable/)
  // The server learns that the caller has left.
  const socket = connect(endpoint)
  socket.write(JSON.stringify(request('audit.run')) + '\n')
  while (!left) await setTimeout(5)
  assert.equal(left.aborted, false)
  socket.destroy()
  await once(left, 'abort')
})

await test('an answer nobody collects frees its place at the socket', async (t) => {
  const key = 'cf-' + randomUUID()
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + key : join(tmpdir(), key)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const asked = Promise.withResolvers<AbortSignal>()
  const stop = await listenCatalog((_, signal) => {
    asked.resolve(signal!)
    return Promise.resolve({ ok: true, data: 'x' })
  }, endpoint)
  t.after(stop)
  const socket = connect(endpoint)
  t.after(() => socket.destroy())
  socket.write(JSON.stringify(request()) + '\n')
  const left = await asked.promise
  await once(socket, 'readable')
  assert.equal(left.aborted, false)
  t.mock.timers.tick(10_000)
  await once(left, 'abort')
})

await test('own cannot grant deletion, spending, connections, permissions or publication', () => {
  const blocked = [
    'content.comparison_start',
    'content.comparison_retry',
    'content.comparison_page',
    'content.comparison_preview',
    'content.comparison_task',
    'content.comparison_draft',
    'content.comparison_stop',
    'content.comparison_remove',
    'items.delete',
    'items.trash',
    'actions.bulk_delete',
    'purchases.confirm',
    'rankings.preview',
    'audit.start',
    'automation.schedules.run',
    'sites.connection',
    'sites.connections',
    'actions.change',
    'actions.changes',
    'actions.repository',
    'actions.runs',
    'actions.run',
    'actions.files',
    'actions.contents',
    'audit.index_now',
    'search_console.connection',
    'search_console.properties',
    'visitors.sources',
    'visitors.live',
    'team.members',
    'team.balance',
    'team.invoices',
    'sites.update',
    'reports.send',
    'reports.share',
  ]
  for (const id of blocked)
    assert.ok(
      catalog.some((entry) => entry.id === id),
      id,
    )
  for (const entry of catalog) {
    if (!blocked.includes(entry.id) && !['delete', 'buy', 'run'].includes(entry.right)) continue
    for (const role of AgentType.options)
      assert.equal(allowedFor(role, { ...entry, own: [role] }), false, entry.id)
  }
})

await test('the catalog is independent of the server and transport libraries', () => {
  const files = globSync('packages/core/src/capabilities/**/*.ts')
  assert.ok(files.length)
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    assert.doesNotMatch(
      source,
      /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"`](?:hono\b|@modelcontextprotocol\/|@crawlfoundry\/(?:server|core)\b|[^'"`]*apps\/server\b)/,
      file,
    )
  }
  const index = readFileSync('packages/core/src/index.ts', 'utf8')
  assert.doesNotMatch(index, /['"]\.\/capabilities\//)
})
