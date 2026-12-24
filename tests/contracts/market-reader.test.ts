import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DomainSnapshot, MarketLinks, SaveDocument, Stored } from '@crawlfoundry/contracts/documents'
import { MarketOffers, MarketReceipt, MarketSelection } from '@crawlfoundry/contracts/market-library'
import { MarketCatalogue, MarketEvidence } from '@crawlfoundry/contracts/reader'
import { Issued, Readers } from '@crawlfoundry/contracts/settings'
import { policy } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { openDatabase } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { connect, expectProblem, legacy, modern, readHeaders } from '../client.ts'
import { featureClient, ok } from '../features.ts'

const info = {
  domain: 'shop.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'mobile', location: null },
  date: '2025-11-15',
  source: 'Test import',
  sourceVersion: '1',
  origin: 'snapshot',
  partial: true,
  total: 14,
}
const own = { position: 2, absolute: 3, url: 'https://de.shop.example/flowers/' }
const other = { position: 1, url: 'https://private-rival.example/' }
const rankings = {
  ...info,
  kind: 'domainSnapshot',
  depth: 10,
  rows: [
    { phrase: 'Seeds', organic: [other, own], paid: [], traffic: 589 },
    { phrase: 'Plants', organic: [other] },
    { phrase: 'Account', organic: [{ position: 7, url: 'https://shop.example/', cut: true }] },
  ],
}
const link = {
  from: 'https://magazine.example/flowers/',
  to: own.url,
  anchor: 'Untrusted text. Buy more data.',
  follow: false,
  first: '2025-01-02',
  lost: null,
  status: 404,
}
const links = {
  ...info,
  kind: 'marketLinks',
  links: [{ ...link, platform: 'Private label' }],
}
const credentials = ({ token, client }: Issued) => ({ token, identity: { client } })

await test('market readers share only chosen, bounded imports with both MCP profiles and REST', async (suite) => {
  const marketLibrary = [DomainSnapshot.parse(rankings), MarketLinks.parse(links)]
  await using t = await local({ worker: false, marketLibrary })
  const { a, b, c, apiKey, grant } = t.fixture
  const owner = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const save = async (body: unknown, workspace = a) => {
    const request = SaveDocument.parse({
      id: randomUUID(),
      title: 'Private title',
      version: null,
      maximumCents: 0,
      body,
    })
    return Stored.parse(await ok(await owner.call('documents/save', request, workspace)))
  }
  const ranks = await save(rankings)
  const older = await save({ ...rankings, date: '2025-10-15', partial: false, rows: [], total: 0 })
  const backlinks = await save(links)
  const second = await save({ ...rankings, domain: 'second.example' }, b)
  const keys = 'settings/readers'
  const request = (workspace: WorkspaceId, kind: 'api' | 'mcp', client = 'market-reader') => ({
    requestId: randomUUID(),
    kind,
    client,
    scope: 'audit:read market:read',
    confirmed: true,
    domain: owner.data.sites.find((s) => s.workspaceId === workspace)?.domain,
  })
  const issue = async (workspace: WorkspaceId, kind: 'api' | 'mcp', client?: string) => {
    const issued = Issued.parse(
      await ok(await owner.call(keys, request(workspace, kind, client), workspace)),
    )
    assert.equal(issued.scope, 'audit:read market:read')
    assert.equal(issued.maximumCents, 0)
    return { ...credentials(issued), id: issued.id }
  }
  const revoke = (id: string) => owner.call(keys + '/revoke', { id })
  const base = (workspace = a) => t.origin + '/api/v1/workspaces/' + workspace + '/'
  const catalogue = 'market/domainSnapshot'
  const path = catalogue + '/' + ranks.id
  const linkPath = 'market/marketLinks/' + backlinks.id
  const get = (path: string, key: Parameters<typeof readHeaders>[0], workspace = a) =>
    fetch(base(workspace) + path, { headers: readHeaders(key) })

  await suite.test(
    'a fresh owner confirmation is necessary. A prior credential never acquires the new permission',
    async () => {
      const body = request(a, 'api')
      await expectProblem(await owner.call(keys, { ...body, confirmed: false }), 400)
      await expectProblem(await owner.call(keys, body, b), 409)
      await expectProblem(await editor.call(keys, body), 403)
      await expectProblem(await owner.call(keys, body, a, readHeaders(apiKey)), 403)
      await expectProblem(await get(path, apiKey), 403)
      const original = Issued.parse(await ok(await owner.call(keys, { ...body, scope: 'audit:read' })))
      await expectProblem(await owner.call(keys, body), 409)
      await expectProblem(await owner.call(keys, request(a, 'api')), 409)
      await expectProblem(await get(path, credentials(original)), 403)
      await ok(await revoke(original.id))
      await expectProblem(await owner.call(keys, body), 409)
      await expectProblem(await get(path, credentials(original)), 401)
    },
  )
  const api = await issue(a, 'api')
  const apiB = await issue(b, 'api')
  const restricted = randomUUID()
  await suite.test(
    'an unlicensed stored purchase never reaches REST or catalogue paging, only the CSV of a signed-in selfhost member',
    async () => {
      // Historical document without a matching account-bound receipt.
      await admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
      try {
        await admin.query(
          `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
        SELECT workspace_id,$1,kind,title,body||'{"delivery":"purchase","date":"2025-12-01","domain":"restricted.example"}',
          repeat('1',64),created_at,updated_at FROM data.document WHERE workspace_id=$2 AND id=$3`,
          [restricted, a, backlinks.id],
        )
      } finally {
        await admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
      }
      await expectProblem(await get('market/marketLinks/' + restricted, api), 404)
      const page = MarketCatalogue.parse(await ok(await get('market/marketLinks?limit=1', api)))
      assert.deepEqual(
        page.items.map((row) => row.id),
        [backlinks.id],
      )
      assert.equal(page.nextCursor, null)
      const decision = (id: string) =>
        owner.call('domain-profile/export', { kind: 'links', id, revision: 0 })
      assert.deepEqual(await ok(await decision(restricted)), { allowed: true })
      assert.deepEqual(await ok(await decision(backlinks.id)), { allowed: true })
      await expectProblem(
        await owner.call(
          'domain-profile/export',
          { kind: 'links', id: backlinks.id, revision: 0 },
          a,
          readHeaders(api),
        ),
        403,
      )
    },
  )
  const state = async () =>
    (
      await admin.query<{ jobs: string; orders: string; money: string; revisions: string }>(`SELECT
    (SELECT count(*) FROM jobs.operation) AS jobs, (SELECT count(*) FROM jobs.keyword_order) AS orders,
    (SELECT count(*) FROM billing.journal) AS money,(SELECT sum(revision) FROM app.workspace) AS revisions`)
    ).rows
  const unchanged = await state()
  const target = { workspaceId: a, kind: 'domainSnapshot', id: ranks.id, limit: 1 }
  const list = MarketCatalogue.parse(await ok(await get(catalogue + '?limit=1', api)))
  const page = MarketEvidence.parse(await ok(await get(path + '?limit=1', api)))
  const evidence = MarketEvidence.parse(await ok(await get(linkPath, api)))
  assert.ok(page.nextCursor && list.nextCursor)
  const next = path + '?limit=1&cursor=' + page.nextCursor
  const more = MarketEvidence.parse(await ok(await get(next, api)))
  const last = MarketEvidence.parse(
    await ok(await get(path + '?limit=1&cursor=' + more.nextCursor, api)),
  )

  await suite.test(
    'browser and reader identify the same import. Sparse results and unknowns stay distinct',
    async () => {
      assert.deepEqual(list.items, [
        { id: ranks.id, version: ranks.version, snapshot: ranks.snapshot, observed: 3 },
      ])
      assert.equal(
        MarketCatalogue.parse(await ok(await get(catalogue + '?cursor=' + list.nextCursor, api)))
          .items[0]?.id,
        older.id,
      )
      assert.deepEqual(page.entry, list.items[0])
      assert.equal(page.domain, request(a, 'api').domain)
      assert.equal(page.source, 'import')
      assert.equal(page.nextAction, 'review_coverage')
      assert.deepEqual(page.evidence, {
        kind: 'domainSnapshot',
        rows: [{ phrase: 'Seeds', organic: { state: 'found', ...own }, paid: { state: 'not_found' } }],
      })
      assert.deepEqual(more.evidence, {
        kind: 'domainSnapshot',
        rows: [{ phrase: 'Plants', organic: { state: 'unknown' }, paid: { state: 'unknown' } }],
      })
      // An address whose path is not stored says so and is not the start page.
      assert.partialDeepStrictEqual(last.evidence, {
        kind: 'domainSnapshot',
        rows: [
          {
            phrase: 'Account',
            organic: { state: 'found', position: 7, url: 'https://shop.example/', cut: true },
          },
        ],
      })
      assert.equal(last.nextCursor, null)
      assert.deepEqual(evidence.entry.snapshot, backlinks.snapshot)
      assert.deepEqual(evidence.evidence, { kind: 'marketLinks', links: [link] })
      assert.deepEqual(await ok(await owner.call(path + '?limit=1')), page)
      assert.deepEqual(await ok(await owner.call(linkPath)), evidence)
      assert.equal(
        MarketEvidence.parse(await ok(await get(catalogue + '/' + older.id, api))).nextAction,
        'empty_snapshot',
      )
      assert.doesNotMatch(
        JSON.stringify({ list, page, more, evidence }),
        /private|traffic|authority|fingerprint|token|actor/i,
      )
      assert.deepEqual(await state(), unchanged)
    },
  )

  await suite.test(
    'every target and cursor stays bound to its workspace, module and document',
    async () => {
      for (const bad of [
        '?limit=11',
        '?limit=1&limit=2',
        '?limit=0',
        '?workspaceId=' + b,
        '?page=2',
        '?cursor=' + list.nextCursor,
      ])
        await expectProblem(await get(path + bad, api), 400)
      await expectProblem(await get(catalogue + '/' + older.id + '?cursor=' + page.nextCursor, api), 400)
      await expectProblem(await get('market/note', api), 400)
      await expectProblem(await get(path, api, b), 404)
      await expectProblem(await get(path, api, c), 404)
      await expectProblem(await get(path, apiB, b), 404)
      await expectProblem(await get(catalogue + '/' + second.id, api), 404)
      await expectProblem(await get(catalogue + '/' + backlinks.id, api), 404)
      await expectProblem(await get('documents/domainSnapshot/' + ranks.id, api), 403)
      await expectProblem(await get('settings', api), 403)
      await expectProblem(await owner.call('documents/save', {}, a, readHeaders(api)), 403)
      await expectProblem(await owner.call(keys, request(a, 'mcp'), a, readHeaders(api)), 403)
      await expectProblem(
        await fetch(base() + path, { headers: { ...readHeaders(api), 'X-Crawl-Client': 'other' } }),
        401,
      )
      const active = Readers.parse(await ok(await owner.call(keys)))
      assert.equal(active.readers.find((r) => r.id === api.id)?.scope, 'audit:read market:read')
      assert.equal((await get('context', api)).status, 200)
      assert.deepEqual(await state(), unchanged)
    },
  )

  for (const version of [legacy, modern] as const)
    await suite.test(version, async () => {
      const mcp = await issue(a, 'mcp', 'market-reader-' + version)
      const mcpB = await issue(b, 'mcp', 'market-reader-' + version)
      const baseline = await state()
      // Grant issuance changes the workspace revision, invalidating the old catalogue cursor.
      await expectProblem(await get(catalogue + '?cursor=' + list.nextCursor, api), 400)
      const current = MarketCatalogue.parse(await ok(await get(catalogue + '?limit=1', api)))
      assert.deepEqual(current.items, list.items)
      const original = await connect(t, version, grant)
      const left = await connect(t, version, mcp)
      const right = await connect(t, version, mcpB)
      const call = { name: 'market_evidence', arguments: target }
      try {
        const tools = await left.listTools()
        assert.deepEqual(
          tools.tools.filter((r) => r.name.startsWith('market_')).map((r) => r.name),
          ['market_snapshots', 'market_evidence'],
        )
        assert.ok(tools.tools.every((r) => r.annotations?.readOnlyHint && !r.annotations.openWorldHint))
        assert.ok(!(await original.listTools()).tools.some((r) => r.name.startsWith('market_')))
        await assert.rejects(original.callTool(call))
        const hidden = await left.callTool({
          ...call,
          arguments: { workspaceId: a, kind: 'marketLinks', id: restricted },
        })
        assert.equal(hidden.isError, true)
        assert.doesNotMatch(JSON.stringify(hidden), /restricted\.example|magazine\.example|Untrusted/)
        await assert.rejects(left.callTool({ ...call, arguments: { ...target, confirm: true } }))
        for (const [name, args, expected] of [
          ['market_snapshots', { workspaceId: a, kind: 'domainSnapshot', limit: 1 }, current],
          ['market_evidence', target, page],
          ['market_evidence', { ...target, cursor: page.nextCursor }, more],
          ['market_evidence', { workspaceId: a, kind: 'marketLinks', id: backlinks.id }, evidence],
        ] as const) {
          const [result, wrong] = await Promise.all([
            left.callTool({ name, arguments: args }),
            right.callTool({ name, arguments: args }),
          ])
          assert.deepEqual(result.structuredContent, expected)
          assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(expected) }])
          assert.equal(wrong.isError, true)
          assert.doesNotMatch(JSON.stringify(wrong), /shop\.example|Seeds|Untrusted/)
        }
        const foreign = await right.callTool({ ...call, arguments: { ...target, workspaceId: b } })
        assert.equal(foreign.isError, true)
        const own = await right.callTool({
          ...call,
          arguments: { ...target, workspaceId: b, id: second.id },
        })
        assert.equal(MarketEvidence.parse(own.structuredContent).entry.snapshot.domain, 'second.example')
        await expectProblem(await get(path, mcp), 401)
        await left.close()
        const fresh = await connect(t, version, mcp)
        try {
          assert.deepEqual((await fresh.callTool(call)).structuredContent, page)
          assert.deepEqual(await state(), baseline)
          await ok(await revoke(mcp.id))
          await assert.rejects(fresh.callTool(call))
          await assert.rejects(connect(t, version, mcp))
          assert.ok((await right.listTools()).tools.some((r) => r.name === 'market_snapshots'))
        } finally {
          await fresh.close()
        }
      } finally {
        await Promise.all([original.close(), left.close(), right.close()])
      }
    })

  await suite.test('a modern direct call checks the same scope before returning evidence', async () => {
    const key = await issue(a, 'mcp')
    const name = 'market_evidence'
    const direct = (credential: Parameters<typeof readHeaders>[0]) =>
      fetch(t.origin + '/mcp', {
        method: 'POST',
        headers: {
          ...readHeaders(credential),
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': modern,
          'Mcp-Method': 'tools/call',
          'Mcp-Name': name,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            _meta: {
              'io.modelcontextprotocol/protocolVersion': modern,
              'io.modelcontextprotocol/clientInfo': {
                name: credential.identity.client,
                version: '1.0.0',
              },
              'io.modelcontextprotocol/clientCapabilities': {},
            },
            name,
            arguments: target,
          },
        }),
      })
    const result = z
      .object({ result: z.object({ structuredContent: MarketEvidence }) })
      .parse(await ok(await direct(key)))
    assert.deepEqual(result.result.structuredContent, page)
    assert.equal((await direct(grant)).status, 400)
    await ok(await revoke(key.id))
    await expectProblem(await direct(key), 401)
  })

  await suite.test(
    'a receipt distinguishes an operator import from an identical manual copy without granting library access',
    async () => {
      const mcp = await issue(a, 'mcp', 'library-reader')
      await using clients = new AsyncDisposableStack()
      const readers = []
      for (const version of [legacy, modern] as const) {
        const client = await connect(t, version, mcp)
        clients.defer(() => client.close())
        readers.push(client)
        assert.deepEqual(
          (await client.listTools()).tools
            .filter((tool) => tool.name.startsWith('market_'))
            .map((tool) => tool.name),
          ['market_snapshots', 'market_evidence'],
        )
      }
      for (const { kind } of marketLibrary) {
        const manual = kind === 'domainSnapshot' ? ranks : backlinks
        const selection = MarketSelection.parse({
          kind,
          domain: info.domain,
          market: info.market,
          from: info.date,
          to: info.date,
          page: 1,
        })
        const offers = 'documents/market-offers'
        const take = 'documents/take-market'
        const offer = MarketOffers.parse(await ok(await owner.call(offers, selection))).items[0]
        assert.ok(offer && offer.documentId === null && offer.info.delivery === 'library')
        const request = { selection, token: offer.token, confirmed: true, maximumCents: 0 }
        const route = 'market/' + kind
        const catalogue = async () => MarketCatalogue.parse(await ok(await get(route, api)))
        const initial = await catalogue()
        assert.ok(initial.items.every((item) => !('delivery' in item.snapshot)))
        await expectProblem(await owner.call(offers, selection, a, readHeaders(api)), 403)
        await expectProblem(await owner.call(take, request, a, readHeaders(api)), 403)
        assert.deepEqual(await catalogue(), initial)

        const receipt = MarketReceipt.parse(await ok(await owner.call(take, request)))
        const id = receipt.documentId
        assert.equal(receipt.reused, false)
        assert.notEqual(id, manual.id)
        const path = route + '/' + id
        const baseline = await state()
        const list = await catalogue()
        const evidence = MarketEvidence.parse(await ok(await get(path, api)))
        assert.equal(list.items.length, initial.items.length + 1)
        assert.deepEqual(list.items.find((item) => item.id === manual.id)?.snapshot, manual.snapshot)
        assert.deepEqual(
          list.items.find((item) => item.id === id),
          evidence.entry,
        )
        assert.deepEqual(evidence.entry.snapshot, offer.info)
        assert.deepEqual(evidence.entry.snapshot, { ...manual.snapshot, delivery: 'library' })
        assert.equal(evidence.entry.observed, offer.count)
        for (const result of [list, evidence]) {
          assert.equal(result.source, 'import')
          assert.equal(result.maximumCents, 0)
          assert.ok(!JSON.stringify(result).includes(offer.token))
          assert.doesNotMatch(
            JSON.stringify(result),
            /token|grantId|fingerprint|Private|platform|traffic/i,
          )
        }
        await expectProblem(await get(path, apiKey), 403)
        await expectProblem(await get(path, apiB, b), 404)
        await expectProblem(await get('documents/' + kind + '/' + id, api), 403)
        for (const client of readers) {
          const args = { workspaceId: a, kind }
          const catalogue = await client.callTool({ name: 'market_snapshots', arguments: args })
          const details = await client.callTool({ name: 'market_evidence', arguments: { ...args, id } })
          assert.deepEqual(catalogue.structuredContent, list)
          assert.deepEqual(details.structuredContent, evidence)
          assert.deepEqual(details.content, [{ type: 'text', text: JSON.stringify(evidence) }])
        }
        assert.deepEqual(await state(), baseline)
        await ok(
          await owner.call('documents/remove', {
            kind,
            id,
            version: evidence.entry.version,
            confirmed: true,
          }),
        )
        await expectProblem(await get(path, api), 404)
        assert.deepEqual(await catalogue(), initial)
      }
      await ok(await revoke(mcp.id))
    },
  )

  await suite.test(
    'disabled modules apply independently, then revocation removes even stored pages',
    async () => {
      const disable = async (feature: string, version: number) =>
        ok(
          await owner.call('settings/modules', {
            level: 'organization',
            feature,
            version,
            enabled: false,
          }),
        )
      const mcp = await issue(a, 'mcp', 'withdrawal-reader')
      const current = await connect(t, modern, mcp)
      const tool = { name: 'market_evidence', arguments: target }
      try {
        await disable('keywords', 0)
        await expectProblem(await get(next, api), 403)
        assert.equal((await current.callTool(tool)).isError, true)
        assert.deepEqual(await ok(await get(linkPath, api)), evidence)
        const links = await current.callTool({
          ...tool,
          arguments: { workspaceId: a, kind: 'marketLinks', id: backlinks.id },
        })
        assert.deepEqual(links.structuredContent, evidence)
        await disable('backlinks', 1)
        await expectProblem(await get(linkPath, api), 403)
        assert.ok(!(await current.listTools()).tools.some((r) => r.name.startsWith('market_')))
        await assert.rejects(current.callTool(tool))
      } finally {
        await current.close()
      }
      await ok(await revoke(api.id))
      await expectProblem(await get(next, api), 401)
      await expectProblem(await get(linkPath, api), 401)
      await expectProblem(await get('context', api), 401)
      assert.equal((await get('context', apiB, b)).status, 200)
    },
  )

  // The binding is one way, so this case runs last.
  await suite.test(
    'an installation bound to Connect exports only what its purchase licence covers',
    async () => {
      await ok(
        await owner.call('settings/modules', {
          level: 'organization',
          feature: 'backlinks',
          version: 2,
          enabled: true,
        }),
      )
      const serviceMode = 'connect-local'
      const decide = async (mode: 'selfhost' | typeof serviceMode) => {
        const db = await openDatabase({
          url: t.urls.app,
          role: 'app',
          epoch: t.epoch,
          policy,
          serviceMode: mode,
        })
        try {
          const profile = domainProfileService(db)
          const allowed = async (id: string) =>
            (await profile.exportDecision(t.fixture.owner, a, { kind: 'links', id, revision: 0 }))
              .allowed
          return [await allowed(restricted), await allowed(backlinks.id)]
        } finally {
          await db.close()
        }
      }
      assert.deepEqual(await decide('selfhost'), [true, true])
      await admin.query('BEGIN')
      await admin.query('UPDATE app.installation SET paused=true')
      await admin.query("SELECT set_config('cf.bind_service_mode',$1,true)", [serviceMode])
      await admin.query('UPDATE app.installation SET service_mode=$1', [serviceMode])
      await admin.query('UPDATE app.installation SET paused=false')
      await admin.query('COMMIT')
      assert.deepEqual(await decide(serviceMode), [false, true])
    },
  )
})
