import { defaultReportSettings } from '@crawlfoundry/contracts/shared-reports'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { AuditId, OperationId, UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { countAnswers, exportService, exportSources } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { platformModels } from '../../packages/core/src/providers/agent-models.ts'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { agentModels, agents } from '@crawlfoundry/database'
import * as repository from '@crawlfoundry/database/repository'
import { samples } from '@crawlfoundry/worker/sample'
import { agent, day, fixed, site, task } from './action-agent-fixture.ts'
import { backlinkObjects } from './route-access-backlinks.ts'
import { watchPages } from './index-fixture.ts'
import { googleFixture } from '../analytics-fixture.ts'
import { connectionObjects } from './route-access-connections.ts'
import { analysisObject } from './route-access-company.ts'
import { evaluationObjects } from './route-access-evaluations.ts'
import { gridObjects } from './route-access-grids.ts'
import { resultObjects } from './route-access-results.ts'
import { studyObjects } from './route-access-study.ts'
import { measured, visibilityRows } from './visibility-rows.ts'
import type { Session } from './route-access-fixture.ts'
import type { TestSystem } from '../setup.ts'

export type Json = Record<string, unknown>
type Answer = { status: number; text: string; location: string | null }
// Sends a request as a signed-in person. The path starts with `site/` or `team/` like in
// the table, or with a slash.
export type Send = (
  who: Session | null,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<Answer>
export type RouteObjects = Awaited<ReturnType<typeof routeObjects>>

// Every value has to exist. A missing one would only show up as a wrong refusal.
export const text = (value: unknown) => {
  assert.ok(typeof value === 'string' && value, 'a prepared object is missing')
  return value
}
export const part = (value: unknown) => (value ?? {}) as Json
const first = (value: unknown) => ((value ?? []) as Json[])[0] ?? {}
const date = (offset: number) => new Date(Date.now() + offset * day).toISOString().slice(0, 10)
const models = JSON.parse(
  readFileSync(new URL('../fast/agent-model-catalog-fixture.json', import.meta.url), 'utf8'),
) as CatalogData

// One object of every kind a route can name, all in website a.
export async function routeObjects(
  t: TestSystem,
  people: Record<'owner' | 'reader' | 'editor' | 'client' | 'operator', Session>,
  send: Send,
) {
  const { a, org, customerA } = t.fixture
  const { owner } = people
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    who = owner,
  ) => {
    const answer = await send(who, method, path, body, headers)
    assert.ok(
      answer.status < 300,
      `${method} ${path} ${String(answer.status)} ${answer.text.slice(0, 300)}`,
    )
    return (answer.text ? JSON.parse(answer.text) : {}) as Json
  }
  const post = (path: string, body: unknown, headers?: Record<string, string>, who = owner) =>
    call('POST', path, body, headers, who)
  const row = async <T extends Json>(query: string, values: unknown[] = []) => {
    const found = (await t.admin.query<T>(query, values)).rows[0]
    assert.ok(found, 'no row: ' + query)
    return found
  }
  const at = Date.now()
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  await t.admin.query("UPDATE app.customer SET name='Gärtnerei' WHERE id=$1", [customerA])
  await call('POST', '/api/v1/operator/organizations', { enabled: true }, {}, people.operator)
  const worker = await t.worker()
  try {
    // Two audits of the same website, with one page and its findings.
    const crawl = async () => {
      const { operationId } = await post(
        'site/audits',
        { mode: 'sample', pageLimit: 3 },
        { 'Idempotency-Key': randomUUID() },
      )
      assert.ok(typeof operationId === 'string')
      await processAudit(worker, samples(), operationId as OperationId)
      const found = await row<{ auditId: AuditId; urlId: UrlId }>(
        `SELECT p.audit_id AS "auditId",p.url_id AS "urlId" FROM data.audit_page p
         JOIN jobs.operation o ON o.result_id=p.audit_id WHERE o.id=$1 ORDER BY p.url_id LIMIT 1`,
        [operationId],
      )
      return { operationId, ...found }
    }
    const previous = await crawl()
    const audit = await crawl()
    // Before anything is bought for the website, so the study compares with its pages only.
    const study = await studyObjects(t, people)

    const issue = await (async () => {
      const { pages } = await call('GET', 'site/audits/' + audit.auditId + '/details')
      // Leave the missing title available for the suggestion decision.
      const found = (pages as { findings: { urlId: string; rule: string }[] }[])
        .flatMap((p) => p.findings)
        .find((item) => item.rule !== 'title_missing')
      assert.ok(found)
      return { auditId: audit.auditId, urlId: found.urlId, rule: found.rule }
    })()
    const finding = await post('site/work-packages', issue)
    const exception = await post('site/audit-exceptions', {
      exceptions: [{ rule: issue.rule, scope: 'page', path: '/', reason: 'So gewollt' }],
    })
    // Documents
    const document = async (title: string, body: Json) => {
      const id = randomUUID()
      await post('site/documents/save', { id, version: null, title, maximumCents: 0, body })
      return id
    }
    const profileId = await document('Profil', {
      kind: 'profile',
      brand: 'Garten',
      audience: 'Hobbygärtner',
      offer: 'Hochbeete',
      tone: 'freundlich',
    })
    const { briefId } = await post('site/content/briefs', { keyword: 'hochbeet' })
    const promptId = await document('Frage', {
      kind: 'prompt',
      text: 'Welches Hochbeet ist gut?',
      brand: 'Garten',
      market: 'DE',
      language: 'de',
      tracked: true,
    })
    await post('site/documents/visibility-topic-assign', { prompts: [promptId], topic: 'Beete' })
    const competitorId = await document('Beetwerk', {
      kind: 'competitor',
      domain: 'beetwerk.example',
      market: 'DE',
      note: null,
      brand: 'Beetwerk',
    })
    const report = {
      kind: 'report',
      language: 'de',
      layout: 'ledger',
      period: { from: date(-30), to: date(-1) },
      intro: 'Kurz',
      sections: [{ heading: 'Stand', date: date(-1), source: 'manual', text: 'Alles gut.' }],
    }
    const reportId = await document('Bericht', report)
    // One report has a schedule and a public link, the other one nothing yet.
    const freshReportId = await document('Zweiter Bericht', report)
    const settings = await call('GET', 'site/settings')
    // Keywords
    const imported = await post('site/keywords/import', {
      market: 'DE',
      language: 'de',
      device: 'desktop',
      location: null,
      engine: 'google',
      source: 'manual',
      list: null,
      tracked: true,
      maximumCents: 0,
      entries: ['hochbeet', 'beet', 'gießkanne', 'spaten', 'rosen'].map((phrase) => ({
        phrase,
        topic: null,
      })),
    })
    const [keywordId, orderedId, doneId, editorKeywordId, ideaId] = imported.ids as [
      string,
      string,
      string,
      string,
      string,
    ]
    const quote = async (id: string, kind = 'metrics', who = owner) => {
      const q = await post(
        'site/keywords/quotes',
        { kind, depth: kind === 'metrics' ? null : 10, fresh: true, targets: [{ id, version: 0 }] },
        {},
        who,
      )
      return {
        id: q.id,
        priceVersion: q.priceVersion,
        maximumCents: q.maximumCents,
        externalUsd: q.externalUsd,
      }
    }
    const order = await post(
      'site/keywords/orders',
      { ...(await quote(orderedId, 'tracking')), confirmed: true },
      { 'Idempotency-Key': randomUUID() },
    )
    const editorOrder = await post(
      'site/keywords/orders',
      { ...(await quote(editorKeywordId, 'tracking', people.editor)), confirmed: true },
      { 'Idempotency-Key': randomUUID() },
      people.editor,
    )
    const doneOrder = await post(
      'site/keywords/orders',
      { ...(await quote(doneId, 'tracking')), confirmed: true },
      { 'Idempotency-Key': randomUUID() },
    )
    await t.admin.query(
      "UPDATE jobs.keyword_order SET state='failed',settled_at=$2,charged=0 WHERE id=$1",
      [doneOrder.id, Date.now()],
    )
    const keywordQuote = await quote(keywordId)
    const observedAt = at - 25 * day
    await post('site/keywords/readings', {
      id: keywordId,
      reading: {
        kind: 'serp',
        observedAt,
        source: 'manual',
        costCents: 0,
        value: {
          depth: 1,
          results: [{ absolute: 1, organic: 1, url: 'https://garten.example/', title: null }],
        },
      },
    })
    const list = await post('site/keywords/lists', { mode: 'manual', name: 'Liste' })
    const view = await post('site/keywords/views', {
      name: 'Ansicht',
      state: { order: 'phrase', desc: false, columns: 'standard' },
    })
    const tag = await post('site/keywords/tags', { name: 'tag', color: 'teal' })
    const rankingView = await call('PUT', 'site/rankings/views', {
      area: 'rankings',
      name: 'Gemerkt',
      state: {},
    })
    await call('PUT', 'site/rankings/competitors/fixed', { domain: 'shop.example' })

    // A finished keyword search with one candidate and one confirmed purchase.
    const runId = randomUUID()
    const resultPlan = {
      place: { market: 'DE', language: 'de', device: 'desktop', location: '' },
      ...{ asked: 10, keys: ['hecke'], domain: 'garten.example', requests: [] },
    }
    const purchase = async (state: 'quoted' | 'queued', who = owner, kind = 'metrics') => {
      const id = randomUUID()
      await t.admin.query(
        `INSERT INTO pgboss.job(id,name,data) VALUES($1,'keyword-discovery-v1',
         jsonb_build_object('v',1,'id',$1::uuid,'workspaceId',$2::uuid,'organizationId',$3::uuid))`,
        [id, a, org],
      )
      await t.admin.query(
        `INSERT INTO data.discovery_task(id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,
         maximum_cents,actor,idempotency,created_at,expires_at,accepted_at,attempts)
         VALUES ($1,$2,$3,$4,$5,$12,$6,$13,3,$7,$8,$9,$10,$11,0)`,
        [
          id,
          a,
          org,
          customerA,
          // Result pages and the second supplier belong to no research.
          kind === 'serps' || kind.startsWith('supplier_') ? null : runId,
          state,
          who.subject,
          state === 'queued' ? randomUUID() : null,
          at,
          at + 600_000,
          state === 'queued' ? at : null,
          kind,
          {
            ...{ meter: 'dataforseo', eurPerUsd: '1', maximumUsd: ['0.01', '0.01', '0.01'] },
            ...(kind === 'serps' && resultPlan),
          },
        ],
      )
      return id
    }
    const discoveryOrderId = await (async () => {
      await t.admin.query(
        `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
         created_by,created_at,updated_at) VALUES($1,$2,$3,1,'["Hecke"]','DE','de','{base}',$4,$5,$5)`,
        [runId, a, org, owner.subject, at],
      )
      await t.admin.query(
        `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,sources,provenance,created_at)
         VALUES($1,$2,'hecke','Hecke',1,'{seed}','[]',$3)`,
        [runId, a, at],
      )
      return purchase('queued')
    })()
    const discoveryQuoteId = await purchase('quoted')
    const domainQuoteId = await purchase('quoted', owner, 'supplier_domain')
    const linkQuoteId = await purchase('quoted', owner, 'supplier_links')
    const editorDiscoveryOrderId = await purchase('queued', people.editor)
    const evaluations = await evaluationObjects(t, { post, purchase }, at)
    const results = await resultObjects(t, { post, purchase, row }, at, owner)

    // Agents, a task with a brief, an open start and a proposal that waits for approval.
    const lead = agent('strategist', 500, a)
    const maker = agent('content_maker', 300)
    for (const item of [lead, maker])
      assert.equal(
        (await t.app.write(owner, (tx) => agents.configureAgent(tx, org, item))).status,
        'created',
      )
    const work1 = await task(t, a)
    const packageId = work1.id
    const taskPath = 'site/tasks/' + packageId
    await post(taskPath + '/instructions', { text: 'Kurz halten.', key: randomUUID() })
    const proposer = await post('site/proposers', {
      requestId: randomUUID(),
      client: 'claude-desktop',
      domain: 'garten.example',
      confirmed: true,
    })
    const proposalId = randomUUID()
    {
      let id = 0
      const tool = async (name: string, args: Json) => {
        const answer = await send(
          null,
          'POST',
          '/mcp',
          {
            jsonrpc: '2.0',
            id: ++id,
            method: 'tools/call',
            params: {
              name,
              arguments: args,
              _meta: {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientInfo': { name: 'claude-desktop', version: '1.0.0' },
                'io.modelcontextprotocol/clientCapabilities': {},
              },
            },
          },
          {
            Authorization: 'Bearer ' + String(proposer.token),
            'X-Crawl-Client': 'claude-desktop',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': '2026-07-28',
            'Mcp-Method': 'tools/call',
            'Mcp-Name': name,
          },
        )
        assert.equal(answer.status, 200, answer.text)
        const { result } = JSON.parse(answer.text) as {
          result: { isError?: boolean; structuredContent: Json }
        }
        assert.ok(!result.isError, answer.text)
        return result.structuredContent
      }
      const lease = await tool('task_claim', { packageId, requestId: randomUUID(), ...fixed.fixedModel })
      await tool('task_propose', {
        runId: lease.runId,
        generation: lease.generation,
        packageId,
        requestId: proposalId,
        summary: 'Kürzerer Titel',
        instruction: {
          steps: ['Titel kürzen'],
          pages: [{ url: 'https://garten.example/', after: 'Garten' }],
        },
      })
      await tool('task_release', {
        runId: lease.runId,
        generation: lease.generation,
        outcome: 'released',
        note: 'Fertig',
      })
    }
    const waiting = await task(t, a)
    const wake = await post('site/tasks/' + waiting.id + '/start', {
      maximumCents: 30,
      key: randomUUID(),
    })
    const detail = await call('GET', taskPath)
    const companyProposalId = randomUUID()
    await t.admin.query(
      `INSERT INTO data.company_proposal(id,workspace_id,run_id,body,state,created_at)
       VALUES($1,$2,(SELECT id FROM jobs.agent_run WHERE workspace_id=$2 LIMIT 1),
         '{"statements":[],"questions":[{"field":"goals","text":"Welche Ziele?"}]}','open',1)`,
      [companyProposalId, a],
    )
    const team = await call('GET', 'team/agents')
    const schedule0 = await call('GET', 'team/agents/schedule')
    const code = await post('team/computer/code', { program: 'claude', language: 'de' })
    const computer = await (async () => {
      const paired = await send(null, 'POST', '/api/v1/computer/pair', {
        code: String(code.command).split(' ').at(-1),
        platform: 'windows',
        release: '1.0.0',
      })
      assert.ok(paired.status < 300, paired.text)
      return JSON.parse(paired.text) as Json
    })()
    const nextCode = await post('team/computer/code', { program: 'claude', language: 'de' })

    // Purchased market data: an offer, a running order and a repeated purchase.
    const market = { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' }
    const selection = (domain: string) => ({
      from: date(0),
      to: date(0),
      kind: 'domainSnapshot',
      domain,
      market,
      page: 1,
    })
    const offer = async (domain: string, who = owner) => {
      const q = await post(
        'site/documents/quote-market',
        { selection: selection(domain), refresh: true },
        {},
        who,
      )
      return Object.fromEntries(
        ['id', 'priceVersion', 'maximumCents', 'externalUsd']
          .filter((k) => k in q)
          .map((k) => [k, q[k]]),
      )
    }
    const marketOrder = await post('site/documents/buy-market', {
      ...(await offer('bestellt.example')),
      confirmed: true,
    })
    const editorMarketOrder = await post(
      'site/documents/buy-market',
      { ...(await offer('eigen.example', people.editor)), confirmed: true },
      {},
      people.editor,
    )
    const marketQuote = await offer('shop.example')
    await t.admin.query(
      `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
       VALUES (1004234,'DE','Teststadt,Testland,Germany','City','teststadt',true,true,'2026-12-01'),
         (1004235,'DE','Musterdorf,Testland,Germany','City','musterdorf',true,true,'2026-12-01')`,
    )
    const volume = async (place: number, phrase: string, who = owner) => {
      const q = await post(
        'site/keywords/local-volume/quotes',
        {
          ...{ market: 'DE', language: 'de', place, refresh: false },
          source: { kind: 'phrases', phrases: [phrase] },
        },
        {},
        who,
      )
      const { id, maximumCents, priceVersion, pricing } = q.offer as Json
      return {
        ...{ id, maximumCents, priceVersion, confirmed: true },
        ...(pricing ? { externalUsd: (pricing as Json).externalUsd } : {}),
      }
    }
    const buyVolume = async (place: number, who = owner) =>
      post('site/keywords/local-volume/orders', await volume(place, 'bestellt', who), {}, who)
    const localVolumeOrder = await buyVolume(1004234)
    const editorVolumeOrder = await buyVolume(1004235, people.editor)
    const localVolumeQuote = await volume(1004234, 'angebot')
    const series = await (async () => {
      const p = await post('site/documents/preview-market-series', {
        selection: selection('serie.example'),
        cadence: 'weekly',
        maximumRuns: 2,
        firstAt: null,
      })
      return post('site/documents/change-market-series', {
        id: p.id,
        version: p.version,
        action: 'start',
        confirmed: true,
        totalCents: p.totalCents,
        totalExternalUsd: p.totalExternalUsd,
      })
    })()

    const imports = {
      domain: 'garten.example',
      market,
      source: 'Import',
      sourceVersion: '1',
      origin: 'snapshot',
      partial: true,
      total: 14,
      date: '2025-11-15',
    }
    const rankingsId = await document('Rankings', {
      ...imports,
      kind: 'domainSnapshot',
      depth: 10,
      rows: [{ phrase: 'Beet', organic: [{ position: 2, url: 'https://garten.example/' }], paid: [] }],
    })
    await document('Links', {
      ...imports,
      kind: 'marketLinks',
      links: [
        {
          from: 'https://magazin.example/',
          to: 'https://garten.example/',
          anchor: 'Beet',
          follow: true,
          first: '2025-01-02',
          lost: null,
          status: 200,
        },
      ],
    })
    {
      const connection = {
        organizationId: org,
        workspaceId: a,
        installationId: 23,
        repositoryId: 84,
        revision: 1,
        owner: 'studio',
        repo: 'site',
        baseBranch: 'main',
        root: 'web',
        access: 'merge' as const,
      }
      const { installationId, repositoryId, owner: account, repo, baseBranch } = connection
      const projects = [{ repositoryId, owner: account, repo, baseBranch }]
      await site(t, owner, a, 'start', async (tx, s) => {
        const row = { installationId, account, kind: null, all: false, projects }
        await repository.confirmAccount(tx, s, row)
        return repository.change(tx, s, 0, connection)
      })
    }
    // Keep an independent ranking for the package, before connecting the old search report.
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
       VALUES ($1,$2,'serp',$3,'manual',$4,100,7,'https://garten.example/rosen')`,
      [
        ...[a, ideaId, at - day],
        {
          ...{ depth: 100, ended: true },
          results: [{ absolute: 1, organic: 1, url: 'https://garten.example/rosen', title: null }],
        },
      ],
    )
    const preview = await post('site/work-packages/data', {})
    const idea = (preview.suggestions as Json[]).find((item) => part(item.finding).keyword === 'rosen')
    const dataWork = await post('site/work-packages/data', { refs: [text(idea?.ref)] })
    assert.equal(dataWork.created, 1)
    const ranking = (dataWork.packages as Json[]).find((item) => item.source === 'ranking')
    assert.ok(ranking && ranking.state === 'open')
    // Sources
    await post('site/sources/connect', {
      request: randomUUID(),
      input: { provider: 'tracking' },
    })
    const sources = await call('GET', 'site/sources/monitoring')
    const googleId = randomUUID()
    const searchSourceId = randomUUID()
    await t.admin.query(
      `INSERT INTO app.google_account(id,organization_id,epoch,incarnation,user_id,provider,label,shared,sealed,created_at)
         SELECT $1,$2,$3,m.incarnation,$4,'gsc','Search',true,repeat('y',48),1 FROM app.membership m
         WHERE m.organization_id=$2 AND m.user_id=$4`,
      [googleId, org, t.epoch, owner.subject],
    )
    await t.admin.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,provider,target,
           label,sealed,fingerprint,created_at,fetched_at,snapshot)
         SELECT id,organization_id,customer_id,'googleSearch',$2,$3,'gsc','sc-domain:garten.example','Search',
           repeat('x',48),repeat('a',64),1,2,$4 FROM app.workspace WHERE id=$1`,
      [a, searchSourceId, t.epoch, googleFixture],
    )
    await t.admin.query('INSERT INTO data.google_binding(source,account) VALUES($1,$2)', [
      searchSourceId,
      googleId,
    ])
    const watch = await watchPages(t, a, searchSourceId, ['/'])
    const indexPage = await row<{ id: string }>('SELECT id FROM data.index_page WHERE monitor=$1', [
      watch,
    ])
    const readerKey = await post('site/settings/readers', {
      requestId: randomUUID(),
      client: 'reader',
      kind: 'api',
      domain: 'garten.example',
      scope: 'audit:read',
      confirmed: true,
    })

    // Schedules
    const rhythm = {
      frequency: 'weekly',
      weekdays: [1],
      timeOfDay: '06:00',
      timezone: 'UTC',
      startDate: date(1),
    }
    const schedule = await post('site/automation/schedules', {
      toolKind: 'reports',
      name: 'Bericht',
      scope: { kind: 'reports', reportId },
      rhythm,
    })
    const auditSchedule = await post('site/automation/schedules', {
      toolKind: 'audit',
      name: 'Audit',
      scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
      rhythm,
    })

    const { mapsScheduleId, areaGridId, measurementId } = await gridObjects(t, post, at)

    const binding = async (id: string) =>
      (
        await row<{ key: string }>(
          'SELECT data.period_binding(s) AS key FROM data.measurement_source s WHERE id=$1',
          [id],
        )
      ).key
    for (const [ago, position] of [
      [20, 4],
      [1, 18],
    ] as const)
      await t.admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
         VALUES ($1,$2,'serp',$3,'manual',$5,100,$4,'https://garten.example/')`,
        [
          a,
          keywordId,
          at - ago * day,
          position,
          {
            depth: 100,
            ended: true,
            results: [
              { absolute: 1, organic: 1, url: 'https://garten.example/', title: null },
              // A page to compare with (rankings/keywords/:keywordId/ahead).
              { absolute: 2, organic: 2, url: 'https://beet.example/', title: null },
            ],
          },
        ],
      )
    // Team
    const info = () => call('GET', 'team')
    await post('team/slug', { slug: 'studio-nord' })
    const invite = async (email: string) =>
      post('team/change', {
        revision: ((await info()).organization as Json).revision,
        change: {
          action: 'invite',
          email,
          permission: { role: 'member', level: 'read', scope: 'site', targets: [a], billing: false },
        },
      })
    const invited = await invite('operator@access.example')
    const newcomer = await invite('kim@example.com')
    await call(
      'POST',
      'team/access-requests',
      { target: { kind: 'site', workspaceId: a }, level: 'edit' },
      {},
      people.reader,
    )
    const accessRequest = await call('GET', 'team/access-requests')
    await call('POST', 'team/spending/requests', { maximumCents: 2_000_000 }, {}, people.editor)
    const spendingRequest = await call('GET', 'team/spending/requests')
    // A website of the same customer without a crawl address takes uploaded pages.
    const upload = await (async () => {
      const made = await post('site/settings/sites', {
        organizationId: org,
        domain: 'gartenbau-muster.de',
        confirmed: true,
      })
      await t.admin.query(
        'INSERT INTO app.assignment(user_id,organization_id,target) SELECT user_id,organization_id,$2 FROM app.assignment WHERE target=$1',
        [a, made.workspaceId],
      )
      const key = { 'Idempotency-Key': randomUUID() }
      const { operationId } = await post(
        '/api/v1/workspaces/' + text(made.workspaceId) + '/imports',
        {
          mode: 'export',
          pageLimit: 1,
          files: [{ path: '/', html: '<title>Hochbeete</title><p>Text</p>' }],
        },
        key,
      )
      await processAudit(worker, samples(), text(operationId) as OperationId)
      const found = await row(
        'SELECT p.audit_id AS "auditId",p.url_id AS "urlId" FROM data.audit_page p WHERE p.workspace_id=$1',
        [made.workspaceId],
      )
      return { ...made, ...found }
    })()
    {
      const known = buildCatalog(models, [], null, 1)
      assert.ok(known)
      await worker.process((tx) => agentModels.save(tx, known.catalog, null))
    }
    await call(
      'POST',
      '/api/v1/operator/providers',
      {
        kind: 'openrouter',
        version: 0,
        secret: 'local-synthetic-key',
        settings: { models: [platformModels[2].model], eurPerUsd: '1', monthlyLimitCents: 500 },
      },
      {},
      people.operator,
    )
    await send(
      null,
      'POST',
      '/api/website-analytics/api/send',
      {
        type: 'event',
        payload: {
          website: part(sources.source).id,
          hostname: 'garten.example',
          url: '/',
          proof: part(sources.install).proof,
        },
      },
      {
        origin: 'http://garten.example',
        'x-umami-website-id': text(part(sources.source).id),
        'x-umami-hostname': 'garten.example',
      },
    )
    const connections = await connectionObjects(t, { call, post, send }, keywordId)
    // Background work may raise the site revision between both calls. The app reloads then as well.
    for (let left = 3; ; left--) {
      const { version, siteRevision } = await call('GET', 'site/report-release/' + reportId)
      const answer = await send(owner, 'POST', 'site/report-release', {
        ...{ id: reportId, version, siteRevision, action: 'release', confirmed: true },
      })
      if (answer.status === 409 && left) continue
      assert.ok(answer.status < 300, 'report-release ' + answer.text.slice(0, 300))
      break
    }
    const customer = await post('site/repository/invite', { action: 'create' })
    const link = await post('site/report-links/' + reportId, { expiry: '90d', confirmed: true })
    const shared = await call('POST', 'team/shared-reports/browse', { page: 1 }, {}, people.client)
    // A file only its owner may load, a mail for later with its recipient, and two templates.
    const reportFile = await post('site/report-builder/files/' + reportId, {
      ...{ format: 'json', locale: 'de' },
    })
    const recipient = 'spaeter@example.com'
    const plannedMail = await post('site/report-builder/deliveries/' + reportId, {
      ...{ recipients: [recipient], expiry: '30d', confirmed: true, at: Date.now() + 86_400_000 },
    })
    const template = (name: string) =>
      post('team/report-templates', {
        ...{ id: randomUUID(), version: null, name, settings: defaultReportSettings('de') },
      })
    const [reportTemplate, trashedTemplate] = [await template('Quartal'), await template('Alt')]
    const removedTemplate = await post(`team/report-templates/${text(trashedTemplate.id)}/trash`, {})
    const trashedReportId = await document('Alter Bericht', report)
    const removedReport = await post('site/report-builder/trash/' + trashedReportId, {})

    // An open order with a provider. Nobody has paid it, so no provider is asked.
    const topUp = { id: randomUUID(), account: randomUUID() }
    await t.admin.query(
      `INSERT INTO billing.payment_account(id,epoch,provider,mode,reference,seller,hook,version,created_at,updated_at)
       VALUES($1,$2,'stripe','test','acct_access','operator',gen_random_uuid(),1,$3,$3)`,
      [topUp.account, t.epoch, at],
    )
    await t.admin.query(
      `INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,account,currency,
         price_version,tax_version,net,tax,gross,created_at,expires_at,account_id,session,business_at)
       VALUES($1,$2,$3,$4,$1,'stripe','test','acct_access','EUR',1,'de-19',1000,190,1190,$5::bigint,$5::bigint+86400000,$6,'cs_access',$5)`,
      [topUp.id, org, owner.subject, t.epoch, at, topUp.account],
    )
    // A written invoice for it. The seller is not active, so nothing else is for sale.
    const { id: invoiceId } = await row(
      `WITH seller AS (INSERT INTO billing.seller_profile(id,version,active,name,street,postal,city,country,email,
           tax_number,taxation,rate,prefix,created_at,created_by)
         VALUES(gen_random_uuid(),1,false,'Test Verkauf','Testweg 1','10115','Berlin','DE','rechnung@seller.example',
           '12/345/67890','regular',19,'RE',$3::bigint,$4) RETURNING id),
       document AS (INSERT INTO billing.invoice(id,organization_id,checkout_id,event_id,kind,mode,number,issued_at,
           paid_at,seller_id,buyer,method,currency,tax_case,rate,net,tax,gross)
         SELECT gen_random_uuid(),$2,$1,gen_random_uuid(),'invoice','test','TEST-2026-000001',$3,$3,id,'{}','online',
           'EUR','domestic',19,1000,190,1190 FROM seller RETURNING id),
       file AS (INSERT INTO billing.invoice_file(invoice_id,sha256,content,created_at)
         SELECT id,encode(sha256('%PDF-'),'hex'),'%PDF-',$3 FROM document)
       SELECT id FROM document`,
      [topUp.id, org, at, owner.subject],
    )

    // Checks of any domain: a finished and a running question of the website, a list of links.
    for (const [number, kind, site, state, module] of [
      [1, 'prompt', a, 'complete', 'promptAnswers'],
      [2, 'prompt', a, 'running', null],
      [3, 'links', null, 'complete', 'linkTotals'],
    ] as const) {
      const check = await row(
        `INSERT INTO data.domain_check(organization_id,workspace_id,number,kind,domain,market_key,scope,actor,state,
           simulated,created_at,finished_at) VALUES($1,$2,$3::integer,$4::text,'shop.example',
           CASE WHEN $4::text='links' THEN 'global' ELSE 'DE|de' END,$5::jsonb,$6,$7::text,true,$8::bigint,
           CASE WHEN $7::text='running' THEN NULL ELSE $8::bigint END) RETURNING id`,
        [
          org,
          site,
          number,
          kind,
          JSON.stringify({ modules: module ? [{ module, rows: 1 }] : [], questions: ['Wo kaufen?'] }),
          owner.subject,
          state,
          Date.now(),
        ],
      )
      if (module)
        await t.admin.query(
          `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body)
           VALUES($1,$2,1,$3,1,1,$4::jsonb)`,
          [
            check.id,
            module,
            date(0),
            JSON.stringify({
              domain: 'shop.example',
              date: date(0),
              kind: 'linkReport',
              source: 'Backlinks',
              delivery: 'purchase',
              report: { type: 'linkTotals', rows: [] },
            }),
          ],
        )
    }
    // An answer with a link, so the questions behind a website exist.
    const answerId = await document('Antwort', {
      kind: 'answer',
      prompt: promptId,
      model: 'Assistent',
      observedAt: at - 2 * 86_400_000,
      response: 'Garten hat Hochbeete.',
      citations: ['https://garten.example/hochbeete'],
      sources: [],
      followUps: [],
    })
    const visibilityRunId = await measured(visibilityRows(t), a, at - 3 * 86_400_000, [
      [promptId, 'openai', { response: 'Garten.', citations: ['https://garten.example/hochbeete'] }],
    ])
    await countAnswers(t.app, new AbortController().signal)
    const files = exportService(t.app, exportSources(t.app))
    const releaseState = await call('GET', 'site/report-release/' + reportId)
    const team1 = await info()
    const source = (sources.source ?? {}) as Json
    return {
      // Path parameters
      workspaceId: a,
      organizationId: org,
      packageId: text(packageId),
      auditId: text(audit.auditId),
      urlId: text(issue.urlId),
      operationId: text(audit.operationId),
      purchaseId: topUp.id,
      invoiceId: text(invoiceId),
      keywordId,
      listId: text(part(list.list).id),
      viewId: text(part(view.view).id),
      tagId: text(part(tag.tag).id),
      scheduleId: text(schedule.id),
      auditScheduleId: text(auditSchedule.id),
      mapsScheduleId,
      // Bought by the edit level itself.
      editorOrderId: text(editorOrder.id),
      editorDiscoveryOrderId,
      editorMarketOrderId: text(editorMarketOrder.id),
      agentId: text(maker.agentId),
      briefId: text(briefId),
      // Values
      customerId: customerA,
      orgSlug: 'studio-nord',
      revision: Number(part(team1.organization).revision),
      siteRevision: Number(releaseState.siteRevision),
      settingsRevision: Number(settings.revision),
      invitation: text(part(invited.invitation).token),
      newInvitation: text(part(newcomer.invitation).token),
      accessRequestId: text(first(accessRequest.requests).id),
      spendingRequestId: text(first(spendingRequest.requests).id),
      sharedKey: text(first(shared.items).key),
      reportId,
      answerId,
      visibilityRunId,
      freshReportId,
      trashedReportId: text(first(removedReport.items).id),
      trashedStep: text(first(removedReport.items).step),
      reportFileId: text(reportFile.id),
      recipient,
      plannedMailId: text(plannedMail.id),
      reportTemplateId: text(reportTemplate.id),
      trashedTemplateId: text(first(removedTemplate.items).id),
      reportVersion: Number(releaseState.version),
      linkId: text(link.id),
      publicSecret: text(link.secret),
      customerSecret: text(customer.url).split('#')[1] ?? '',
      previousAuditId: text(previous.auditId),
      exceptionId: text((exception.ids as string[])[0]),
      rule: text(issue.rule),
      packageRevision: Number(detail.revision),
      proposalId,
      wakeId: text(wake.wakeId),
      googleId,
      readerId: text(readerKey.id),
      readerToken: text(readerKey.token),
      keywordVersion: Number(
        (await row('SELECT version FROM data.keyword WHERE id=$1', [keywordId])).version,
      ),
      keywordQuote,
      keywordOrderId: text(order.id),
      runNumber: '1',
      discoveryOrderId,
      discoveryQuote: { id: discoveryQuoteId, maximumCents: 3, priceVersion: 1 },
      domainQuote: { id: domainQuoteId, maximumCents: 3, priceVersion: 1 },
      linkQuote: { id: linkQuoteId, maximumCents: 3, priceVersion: 1 },
      ...evaluations,
      ...results,
      candidateKey: 'hecke',
      rankingViewId: text(first(rankingView.items).id),
      agentSourceRevision: Number(schedule0.revision),
      agentScheduleRevision: Number(schedule0.revision),
      environmentRevision: Number(part(team.environment).revision),
      topic: text(first((await call('GET', '/api/v1/knowledge/basics')).topics).topic),
      computerId: text(computer.computerId),
      computerKey: text(computer.key),
      pairingCode: text(nextCode.command).split(' ').at(-1),
      proposerId: text(proposer.grantId),
      proposerToken: text(proposer.token),
      companyProposalId,
      analysisId: await analysisObject(t),
      study,
      profileId,
      promptId,
      competitorId,
      marketSeriesId: text(series.id),
      marketQuote,
      backlink: await backlinkObjects(t, worker, post),
      localVolumeQuote,
      localVolumeOrderId: text(localVolumeOrder.id),
      editorVolumeOrderId: text(editorVolumeOrder.id),
      marketOrderId: text(marketOrder.id),
      sourceId: text(source.id),
      sourceKey: await binding(text(source.id)),
      searchSourceId,
      indexPageId: Number(indexPage.id),
      // Somebody who waits for the approval of the operator.
      signupId: text(
        (
          await row(
            `INSERT INTO app.signup_request(email,password,step,ticket_hash,epoch,created_at,expires_at)
             SELECT 'wartet@example.com',repeat('x',64),'approval',$1,epoch,1,$2 FROM app.installation RETURNING id`,
            ['c'.repeat(64), Date.now() + 86_400_000],
          )
        ).id,
      ),
      userId: people.reader.subject,
      userRevision: Number(
        (
          await call(
            'GET',
            '/api/v1/operator/users/' + people.reader.subject,
            undefined,
            {},
            people.operator,
          )
        ).revision,
      ),
      observedAt,
      rankingsId,
      areaGridId,
      measurementId,
      uploadSite: text(upload.workspaceId) as WorkspaceId,
      uploadAudit: { auditId: text(upload.auditId), urlId: text(upload.urlId) },
      waitingId: waiting.id,
      doneOrderId: text(doneOrder.id),
      findingId: text(finding.packageId ?? part(finding.package).packageId),
      dataPackageId: text(ranking.packageId),
      suggestionRef: text(first((await call('GET', 'site/suggestions')).items).ref),
      searchKey: await binding(searchSourceId),
      searchPeriod: googleFixture.current.period,
      proof: text(part(sources.install).proof),
      agentStamp: text(schedule0.stamp),
      ...connections,
      organization: org,
      website: a,
      exportId: (await files.create(owner, a, { kind: 'knowledge.documents' })).id,
      teamExportId: (await files.organization.create(owner, org, { kind: 'automation.runs' })).id,
    }
  } finally {
    await worker.close()
  }
}
