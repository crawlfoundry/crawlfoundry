import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { Client as PgClient } from 'pg'
import { legacy, modern, connect, expectProblem, login, readHeaders } from '../client.ts'
import { hc } from 'hono/client'
import { z } from 'zod'
import type { AuditApi } from '@crawlfoundry/server/audit'
import { Accepted, AuditSummary, Dashboard, Operation } from '@crawlfoundry/contracts/audit'
import { Problem, Signal } from '@crawlfoundry/contracts/access'
import { FieldIssue } from '@crawlfoundry/contracts/errors'
import { local } from '../../tools/local.ts'
import { standard } from '../setup.ts'

async function expectRpc(response: Response, code: number, status = 400) {
  assert.equal(response.status, status)
  const body = z
    .strictObject({
      jsonrpc: z.literal('2.0'),
      id: z.literal(1),
      error: z.strictObject({
        code: z.literal(code),
        message: z.string(),
        data: z
          .union([
            z.strictObject({ supported: z.array(z.string()), requested: z.string() }),
            z.strictObject({ fields: z.array(FieldIssue) }),
          ])
          .optional(),
      }),
    })
    .parse(await response.json())
  assert.doesNotMatch(JSON.stringify(body), /internalTrace|internal_trace|password|secret/)
}
await test('real HTTP login, status, SSE, pg-boss worker, REST, API key and both MCP profiles', async (suite) => {
  await using t = await local()
  const admin = new PgClient({ connectionString: t.urls.migrate })
  await admin.connect()
  const { origin } = t
  const { a, b, c, apiKey, grant, grantB } = t.fixture
  const root = origin + '/api/v1'
  const url = (id: string) => root + '/workspaces/' + id + '/audits'
  try {
    await expectProblem(await fetch(root + '/dashboard'), 401)
    const cookie = await login(t, 'editor')
    const readCookie = await login(t, 'reader')
    const headers = { origin, cookie, 'content-type': 'application/json' }
    const bindingUrl = root + '/workspace-binding'
    const binding = { workspaceId: a, domain: 'garten.example' }
    await suite.test('a reader can discover only its bound website before the first audit', async () => {
      const read = readHeaders(apiKey)
      assert.deepEqual(await (await fetch(bindingUrl, { headers: read })).json(), binding)
      await expectProblem(await fetch(bindingUrl + '?workspaceId=' + b, { headers: read }), 400)
      await expectProblem(await fetch(bindingUrl, { headers }), 403)
      await expectProblem(await fetch(bindingUrl, { headers: readHeaders(grant) }), 401)
      await expectProblem(await fetch(bindingUrl), 401)
    })
    const key = randomUUID()
    const request = (id: string, body: unknown = standard, as = cookie) =>
      fetch(url(id), {
        method: 'POST',
        headers: { ...headers, cookie: as, 'Idempotency-Key': key },
        body: JSON.stringify(body),
      })
    await suite.test('a browser command is bound to the displayed session and site access', async () => {
      const view = Dashboard.parse(await (await fetch(root + '/dashboard', { headers })).json())
      const site = view.sites.find((s) => s.workspaceId === a)
      assert.ok(site)
      const guarded = async (session: string, access: string) =>
        fetch(url(a), {
          method: 'POST',
          headers: {
            ...headers,
            'X-Crawl-Session': session,
            'X-Crawl-Access': access,
            'Idempotency-Key': randomUUID(),
          },
          body: JSON.stringify(standard),
        })
      await expectProblem(await guarded('0'.repeat(64), site.accessRevision), 403)
      await expectProblem(await guarded(view.identity.session, '0'.repeat(64)), 403)
      const unchanged = Dashboard.parse(await (await fetch(root + '/dashboard', { headers })).json())
      assert.deepEqual(unchanged, view)
    })
    await expectProblem(await request(a, { ...standard, internalTrace: 'secret' }), 400)
    await expectProblem(await request(a, { mode: 'sample', pageLimit: '3' }), 400)
    await expectProblem(await request(a, { ...standard, pageLimit: 1e90 }), 400)
    const oversized = await request(a, { ...standard, excess: 'x'.repeat(70_000) })
    await expectProblem(oversized, 413)
    assert.equal(oversized.headers.get('connection'), 'close')
    await suite.test('a proxy can finish the oversized import before the 413', async () => {
      const view = Dashboard.parse(await (await fetch(root + '/dashboard', { headers })).json())
      const site = view.sites.find((s) => s.workspaceId === a)
      assert.ok(site)
      const bytes = 12 * 400 * 1024
      const result = await new Promise<[number | undefined, boolean]>((resolve, reject) => {
        const upload = httpRequest(root + '/workspaces/' + a + '/imports', {
          method: 'POST',
          headers: {
            ...headers,
            'X-Crawl-Session': view.identity.session,
            'X-Crawl-Access': site.accessRevision,
            'Content-Length': bytes,
            'Idempotency-Key': randomUUID(),
          },
          signal: AbortSignal.timeout(10000),
        })
        upload.on('error', reject)
        upload.on('response', (response) => {
          response.resume()
          resolve([response.statusCode, upload.writableFinished])
        })
        upload.write(Buffer.alloc(1024))
        const rest = setTimeout(() => upload.end(Buffer.alloc(bytes - 1024)), 100)
        upload.once('close', () => clearTimeout(rest))
      })
      assert.deepEqual(result, [413, true])
    })
    await expectProblem(await request(a, standard, readCookie), 403)
    await expectProblem(await request(b), 404)
    await expectProblem(await request(c), 404)
    await expectProblem(await request('invalid'), 400)
    await expectProblem(
      await fetch(url(a), {
        method: 'POST',
        headers: { ...headers, origin: 'https://other.example' },
        body: '{}',
      }),
      403,
    )
    await expectProblem(await fetch(url(a), { method: 'POST', headers, body: '{' }), 400)
    await expectProblem(
      await fetch(root + '/dashboard', { headers: { authorization: 'Bearer invalid', cookie } }),
      401,
    )
    const client = hc<AuditApi>(origin, { headers })
    const initial = await client.api.v1.dashboard.$get()
    assert.equal(initial.status, 200)
    const before = Dashboard.parse(await initial.json())
    assert.equal(before.sites.length, 1)
    assert.equal(before.sites[0]?.latest, null)
    const stream = await fetch(root + '/events', {
      headers: { cookie },
      signal: AbortSignal.timeout(20000),
    })
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/)
    const reader = stream.body?.pipeThrough(new TextDecoderStream()).getReader()
    assert.ok(reader)
    let buffer = ''
    const read = async () => {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read()
        assert.equal(done, false)
        buffer += value
      }
      const idx = buffer.indexOf('\n\n')
      const data = buffer.slice(0, idx).replace(/^data: */, '')
      buffer = buffer.slice(idx + 2)
      assert.doesNotMatch(data, /trace|example|cost|amount|warning|receipt/i)
      return Signal.parse(JSON.parse(data))
    }
    const first = await read()
    assert.equal(first.type, 'revision')
    assert.equal(first.versions[0]?.revision, 0)
    const [created, duplicate] = await Promise.all([request(a), request(a)])
    assert.equal(created.status, 202)
    const accepted = Accepted.parse(await created.json())
    assert.equal(created.headers.get('location'), accepted.statusPath)
    assert.deepEqual(await duplicate.json(), accepted)
    await expectProblem(await request(a, { mode: 'sample', pageLimit: 4 }), 409)
    for (;;) {
      const event = await read()
      assert.equal(event.type, 'revision')
      if (event.versions[0]?.revision === 3) break
    }
    await reader.cancel()
    const status = Operation.parse(await (await fetch(origin + accepted.statusPath, { headers })).json())
    assert.equal(status.status, 'completed')
    assert.ok(status.auditId)
    const target = { workspaceId: a, auditId: status.auditId }
    const link = url(a) + '/' + status.auditId
    const rest = await client.api.v1.workspaces[':workspaceId'].audits[':auditId'].$get({
      param: target,
    })
    assert.equal(rest.status, 200)
    const summary = AuditSummary.parse(await rest.json())
    // The counts follow the current rule set. A new rule set changes only this subtest,
    // so it can never stop the cross-tenant checks below.
    await suite.test('the sample pages produce the findings of the current rule set', () => {
      // Rule set 10 on the three sample pages, as in tests/db/evidence.test.ts: one error (title_missing).
      assert.equal(summary.warningCount, 20)
      assert.equal(summary.findingCount, 21)
    })
    assert.equal(summary.revision, 3)
    const trace = (
      await admin.query<{ internal_trace: string }>(
        'SELECT internal_trace FROM data.audit WHERE id=$1',
        [status.auditId],
      )
    ).rows[0]?.internal_trace
    assert.ok(trace)
    assert.ok(!JSON.stringify(summary).includes(trace))
    assert.deepEqual(await (await fetch(link, { headers: readHeaders(apiKey) })).json(), summary)
    await suite.test('a run is only visible under its own site', async () => {
      await expectProblem(await fetch(link, { headers: readHeaders(grant) }), 401)
      await expectProblem(await fetch(url(b) + '/' + status.auditId, { headers }), 404)
      await expectProblem(await fetch(url(c) + '/' + status.auditId, { headers }), 404)
      await expectProblem(await fetch(url(a) + '/' + randomUUID(), { headers }), 404)
    })
    const api = await client.api.v1.dashboard.$get()
    assert.equal(api.status, 200)
    const next = Dashboard.parse(await api.json())
    assert.deepEqual(next.sites[0]?.latest, summary)
    assert.equal(next.sites[0]?.operations.length, 1)

    const postMcp = (payload: unknown, extra: Record<string, string> = {}) =>
      fetch(origin + '/mcp', {
        method: 'POST',
        headers: {
          ...readHeaders(grant),
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...extra,
        },
        body: JSON.stringify(payload),
      })
    // Codex 0.180 opens with 2025-06-18. The handshake answers with the version this server speaks.
    for (const protocolVersion of ['2024-11-05', '2025-06-18', legacy, modern]) {
      const opened = await postMcp({
        jsonrpc: '2.0',
        method: 'initialize',
        id: 1,
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: 'audit-reader', version: '1.0.0' },
        },
      })
      assert.equal(opened.status, 200, protocolVersion)
      assert.match(await opened.text(), new RegExp(`"protocolVersion":"${legacy}"`))
    }
    await expectRpc(await postMcp({ jsonrpc: '2.0', method: 'initialize', id: 1, params: {} }), -32022)
    await expectRpc(
      await postMcp(
        { jsonrpc: '2.0', method: 'tools/list', id: 1 },
        { 'MCP-Protocol-Version': '2024-11-05' },
      ),
      -32022,
    )
    await expectRpc(
      await postMcp({ jsonrpc: '2.0', method: 'tools/list', id: 1 }, { 'MCP-Protocol-Version': modern }),
      -32602,
    )
    await expectProblem(
      await postMcp(
        { jsonrpc: '2.0', method: 'tools/list', id: 1 },
        { 'X-Crawl-Client': 'another', 'MCP-Protocol-Version': legacy },
      ),
      401,
    )
    await expectRpc(
      await postMcp(
        {
          jsonrpc: '2.0',
          method: 'tools/call',
          id: 1,
          params: { name: 'audit_summary', arguments: { ...target, internalTrace: trace } },
        },
        { 'MCP-Protocol-Version': legacy },
      ),
      -32602,
    )
    const metadata = {
      'io.modelcontextprotocol/protocolVersion': modern,
      'io.modelcontextprotocol/clientInfo': { name: 'audit-reader', version: '1.0.0' },
      'io.modelcontextprotocol/clientCapabilities': {},
    }
    await expectRpc(
      await postMcp(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'workspace_binding', arguments: { workspaceId: b } },
        },
        { 'MCP-Protocol-Version': legacy },
      ),
      -32602,
    )
    await suite.test('MCP checks the profile and routing headers before the named client', async () => {
      const request = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
      const clientInfo = { name: 'internalTrace', version: '1.0.0' }
      const _meta = { ...metadata, 'io.modelcontextprotocol/clientInfo': clientInfo }
      const modernRequest = { ...request, params: { _meta } }
      const headers = { 'MCP-Protocol-Version': modern, 'Mcp-Method': request.method }
      await expectRpc(await postMcp(modernRequest, headers), -32602)
      await expectRpc(await postMcp(modernRequest, { 'Mcp-Method': request.method }), -32020)
      await expectRpc(await postMcp(modernRequest, { 'MCP-Protocol-Version': modern }), -32020)
      await expectRpc(await postMcp(modernRequest, { ...headers, 'Mcp-Name': 'internalTrace' }), -32020)
      const init = { ...request, method: 'initialize', params: { protocolVersion: legacy, clientInfo } }
      await expectRpc(await postMcp(init), -32602)
      await expectRpc(await postMcp(init, { 'MCP-Protocol-Version': '2024-11-05' }), -32022)
      await expectRpc(await postMcp(request), -32022)
      await expectRpc(
        await postMcp({ ...request, method: 'server/discover' }, { 'MCP-Protocol-Version': legacy }),
        -32022,
      )
    })
    const unsupported = 'tools/unavailable'
    await expectRpc(
      await postMcp(
        { jsonrpc: '2.0', id: 1, method: unsupported, params: { _meta: metadata } },
        { 'MCP-Protocol-Version': modern, 'Mcp-Method': unsupported },
      ),
      -32601,
      404,
    )
    await expectRpc(
      await postMcp(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { _meta: metadata, name: 'absent', arguments: target },
        },
        { 'MCP-Protocol-Version': modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'absent' },
      ),
      -32602,
    )
    for (const profile of [legacy, modern]) {
      const _meta = profile === legacy ? {} : metadata
      await expectRpc(
        await postMcp(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { _meta, name: 'audit_summary', arguments: target },
          },
          { 'MCP-Protocol-Version': profile, 'Mcp-Method': 'tools/list', 'Mcp-Name': 'internalTrace' },
        ),
        profile === modern ? -32020 : -32602,
      )
    }
    for (const extra of [
      { 'MCP-Protocol-Version': legacy, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'audit_summary' },
      { 'MCP-Protocol-Version': modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'internalTrace' },
      { 'MCP-Protocol-Version': modern, 'Mcp-Method': 'tools/call' },
    ]) {
      await expectRpc(
        await postMcp(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { _meta: metadata, name: 'audit_summary', arguments: target },
          },
          extra,
        ),
        -32020,
      )
    }
    await expectProblem(await fetch(root + '/events', { headers: readHeaders(apiKey) }), 403)
    assert.equal((await fetch(origin + '/mcp')).status, 405)

    await suite.test('direct modern call without discovery', async () => {
      const result = await postMcp(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            _meta: {
              'io.modelcontextprotocol/protocolVersion': modern,
              'io.modelcontextprotocol/clientInfo': { name: 'audit-reader', version: '1.0.0' },
              'io.modelcontextprotocol/clientCapabilities': {},
            },
            name: 'audit_summary',
            arguments: target,
          },
        },
        { 'MCP-Protocol-Version': modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'audit_summary' },
      )
      const text = await result.text()
      assert.equal(result.status, 200, text.slice(0, 350))
      assert.ok(!text.includes(trace))
      const parsed = z
        .object({ result: z.object({ structuredContent: AuditSummary }) })
        .parse(JSON.parse(text))
      assert.deepEqual(parsed.result.structuredContent, summary)
    })

    const ownerCookie = await login(t, 'owner')
    const secondAudit = Accepted.parse(await (await request(b, standard, ownerCookie)).json())
    let statusB: Operation | undefined
    for (let i = 0; i < 60 && !statusB?.auditId; i++) {
      await delay(100)
      statusB = Operation.parse(
        await (
          await fetch(origin + secondAudit.statusPath, { headers: { cookie: ownerCookie } })
        ).json(),
      )
    }
    assert.ok(statusB?.auditId)
    const targetB = { workspaceId: b, auditId: statusB.auditId }
    for (const version of [legacy, modern] as const) {
      await suite.test(
        'SDK ' + version + ' with grant isolation, reconnection and revocation',
        async () => {
          const selected = version === legacy ? grant : t.fixture.modernGrant
          const active = await connect(t, version, selected)
          const second = await connect(t, version, grantB)
          const tool = { name: 'audit_summary', arguments: target }
          try {
            const list = await active.listTools()
            assert.deepEqual(
              list.tools.map((item) => item.name),
              [
                'audit_summary',
                'audit_details',
                'work_packages',
                'work_package',
                'workspace_binding',
                'website_context',
                'audit_findings',
                'url_evidence',
                'compare_audits',
                'seo_knowledge',
              ],
            )
            const lookup = { name: 'workspace_binding' }
            const [here, there] = await Promise.all([
              active.callTool(lookup),
              second.callTool({ ...lookup, arguments: {} }),
            ])
            assert.deepEqual(here.structuredContent, binding)
            assert.deepEqual(here.content, [{ type: 'text', text: JSON.stringify(binding) }])
            assert.deepEqual(there.structuredContent, { workspaceId: b, domain: 'radhaus.example' })
            const [response, other, wrongA, wrongB] = await Promise.all([
              active.callTool(tool),
              second.callTool({ ...tool, arguments: targetB }),
              active.callTool({ ...tool, arguments: targetB }),
              second.callTool(tool),
            ])
            assert.equal(AuditSummary.parse(other.structuredContent).auditId, targetB.auditId)
            assert.equal(wrongA.isError, true)
            assert.equal(wrongB.isError, true)
            assert.deepEqual(response.structuredContent, summary)
            assert.ok(!JSON.stringify(response).includes(trace))
            assert.deepEqual(response.content, [{ type: 'text', text: JSON.stringify(summary) }])
            for (const invalid of [
              await second.callTool(tool),
              await second.callTool({ ...tool, arguments: { ...target, workspaceId: b } }),
              await active.callTool({ ...tool, arguments: { ...target, workspaceId: c } }),
              await active.callTool({ ...tool, arguments: { ...target, auditId: randomUUID() } }),
            ]) {
              assert.equal(invalid.isError, true)
              assert.ok(!JSON.stringify(invalid).includes(trace))
              // ADR 0013: the problem body without internals.
              assert.ok(Problem.safeParse(invalid.structuredContent).success)
            }
            await active.close()
            const fresh = await connect(t, version, selected)
            try {
              assert.deepEqual((await fresh.callTool(lookup)).structuredContent, binding)
              assert.deepEqual((await fresh.callTool(tool)).structuredContent, summary)
              await admin.query('UPDATE app.access_grant SET revoked=true WHERE id=$1', [selected.id])
              await assert.rejects(fresh.callTool(tool))
              await assert.rejects(fresh.callTool(lookup))
              await assert.rejects(connect(t, version, selected))
              assert.deepEqual(
                (await second.callTool(lookup)).structuredContent,
                there.structuredContent,
              )
              assert.deepEqual(
                (await second.listTools()).tools.map((t) => t.name),
                list.tools.map((t) => t.name),
              )
            } finally {
              await fresh.close()
              await assert.rejects(
                admin.query('UPDATE app.access_grant SET revoked=false WHERE id=$1', [selected.id]),
                { code: 'CF403' },
              )
            }
          } finally {
            await active.close()
            await second.close()
          }
        },
      )
    }
    await assert.rejects(
      admin.query('UPDATE app.access_grant SET workspace_id=$1 WHERE id=$2', [a, grantB.id]),
      { code: 'CF403' },
    )
    await admin.query('UPDATE app.access_grant SET revoked=true WHERE id=$1', [apiKey.id])
    await expectProblem(await fetch(bindingUrl, { headers: readHeaders(apiKey) }), 401)
    await expectProblem(await fetch(link, { headers: readHeaders(apiKey) }), 401)
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [
      t.fixture.editor.subject,
    ])
    await expectProblem(await fetch(link, { headers }), 404)
    await expectProblem(await request(a), 404)
    const ownerStream = await fetch(root + '/events', {
      headers: { cookie: ownerCookie },
      signal: AbortSignal.timeout(6000),
    })
    const ownerReader = ownerStream.body?.getReader()
    assert.ok(ownerReader)
    await ownerReader.read()
    const freshLogin = await fetch(root + '/demo', {
      method: 'POST',
      headers: { ...headers, cookie: ownerCookie },
      body: JSON.stringify({ profile: 'reader' }),
    })
    assert.equal(freshLogin.status, 200)
    assert.match(new TextDecoder().decode((await ownerReader.read()).value), /revoked/)
    assert.equal((await ownerReader.read()).done, true)
    await expectProblem(await fetch(root + '/dashboard', { headers: { cookie: ownerCookie } }), 401)
    const stillConnected = await connect(t, modern, grantB)
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [
      t.fixture.owner.subject,
    ])
    try {
      await assert.rejects(stillConnected.callTool({ name: 'audit_summary', arguments: targetB }))
    } finally {
      await stillConnected.close()
    }
    assert.equal((await admin.query('SELECT 1 FROM jobs.operation')).rowCount, 2)
    await delay(20)
    const logout = await fetch(root + '/logout', { method: 'POST', headers })
    assert.equal(logout.status, 200)
    await expectProblem(await fetch(root + '/dashboard', { headers: { cookie } }), 401)
  } finally {
    await admin.end()
  }
})
