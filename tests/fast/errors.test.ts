import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  ErrorCode,
  Problem,
  errorRules,
  problemBody,
  problemType,
  shortReference,
} from '@crawlfoundry/contracts/errors'
import { Fault } from '@crawlfoundry/core'
import { logError, logEvent, logOutput, withLogContext } from '@crawlfoundry/core/log'
import { release } from '../../apps/server/src/app.ts'
import { input, problem, programInput, requestContext } from '../../apps/server/src/transport.ts'
import { toolFailure } from '../../apps/server/src/mcp-errors.ts'
import { failureView } from '../../apps/web/src/failure-view.ts'
import { failureMessages } from '../../apps/web/src/failure-messages.ts'

const secret = 'cfk_canary_secret_' + '0'.repeat(4)
function capture() {
  const lines: Record<string, unknown>[] = []
  const write = logOutput.write
  logOutput.write = (line) => void lines.push(JSON.parse(line) as Record<string, unknown>)
  return { lines, restore: () => (logOutput.write = write) }
}
function app() {
  return new Hono()
    .use('*', requestContext)
    .get('/ok', (c) => c.json({ ok: true }))
    .get('/defect', () => {
      throw new Error(`database said ${secret}`)
    })
    .get('/pace', () => {
      throw new Fault('rate_limited', { retryAfter: 12 })
    })
    .get('/stale', () => {
      throw new Fault('conflict')
    })
    .post('/input', async (c) => {
      input(z.strictObject({ name: z.string().max(3), tags: z.array(z.string()) }), await c.req.json())
      return new Response(null, { status: 204 })
    })
    .onError((error, c) => problem(c, error))
}

await test('every code has a status, a retry rule and a wait exactly when retry is later', () => {
  for (const code of ErrorCode.options) {
    const rule: { status: number; retry: string; title: string; retryAfter?: number } = errorRules[code]
    assert.ok(rule.status >= 400 && rule.status < 600, code)
    assert.equal(rule.retry === 'later', rule.retryAfter !== undefined, code)
    const body = Problem.parse(problemBody(code, crypto.randomUUID()))
    assert.equal(body.type, problemType + code)
    assert.equal(body.status, rule.status)
    assert.equal(body.retryAfter !== undefined, rule.retry === 'later', code)
  }
  // Clients of the first shape keep parsing.
  assert.ok(Problem.safeParse({ error: 'not_found', requestId: crypto.randomUUID() }).success)
  assert.equal(shortReference('7F3A9C12-5D0E-4B8A-9A11-2F6C0F1E9B40'), '7f3a9c12')
})

await test('a defect answers internal_error and logs its frames under the same request ID', async () => {
  const log = capture()
  try {
    const response = await app().request('/defect')
    assert.equal(response.status, 500)
    const text = await response.text()
    const body = Problem.parse(JSON.parse(text))
    assert.equal(body.error, 'internal_error')
    assert.equal(body.retry, 'now')
    assert.equal(response.headers.get('X-Request-Id'), body.requestId)
    assert.equal(response.headers.get('Content-Type'), 'application/json')
    assert.doesNotMatch(text, /canary|database/)
    const line = log.lines.find((l) => l.event === 'request_failed')
    assert.ok(line)
    assert.equal(line.requestId, body.requestId)
    assert.equal(line.status, 500)
    assert.equal(line.method, 'GET')
    assert.equal(line.route, '/defect')
    const error = line.error as { name: string; frames: string[] }
    assert.equal(error.name, 'Error')
    assert.ok(error.frames.length > 0)
    assert.ok(error.frames.some((frame) => frame.includes('fast/errors.test.')))
    assert.doesNotMatch(JSON.stringify(log.lines), /canary|database said|Users/)
  } finally {
    log.restore()
  }
})

await test('every answer names its request ID', async () => {
  const first = (await app().request('/ok')).headers.get('X-Request-Id')
  const second = (await app().request('/ok', { headers: { 'X-Request-Id': 'client' } })).headers.get(
    'X-Request-Id',
  )
  assert.ok(z.uuid().safeParse(first).success)
  assert.ok(z.uuid().safeParse(second).success)
  assert.notEqual(first, second)
})

await test('refusals carry retry hints, Retry-After and the problem media type on request', async () => {
  const log = capture()
  try {
    const pace = await app().request('/pace', {
      headers: { Accept: 'application/problem+json' },
    })
    assert.equal(pace.status, 429)
    assert.equal(pace.headers.get('Content-Type'), 'application/problem+json')
    assert.equal(pace.headers.get('Retry-After'), '12')
    const paced = Problem.parse(await pace.json())
    assert.equal(paced.retryAfter, 12)
    assert.equal(pace.headers.get('X-Request-Id'), paced.requestId)
    const stale = await app().request('/stale')
    assert.equal(stale.status, 409)
    assert.equal(stale.headers.get('Retry-After'), null)
    assert.equal(Problem.parse(await stale.json()).retry, 'reload')
    // A full capacity is no pace: waiting does not help, so there is no Retry-After.
    const full = problemBody('limit_reached', crypto.randomUUID(), { retryAfter: 12 })
    assert.deepEqual([full.status, full.retry, full.retryAfter], [409, 'no', undefined])
    assert.deepEqual(
      [problemBody('duplicate', crypto.randomUUID()).status, errorRules.rate_limited.status],
      [409, 429],
    )
    // Refusals are no defects and stay out of the log.
    assert.deepEqual(log.lines, [])
  } finally {
    log.restore()
  }
})

await test('an invalid input answers without quoting it', async () => {
  const response = await app().request('/input', {
    method: 'POST',
    body: JSON.stringify({ name: secret, tags: [7], extra: secret }),
  })
  assert.equal(response.status, 400)
  const text = await response.text()
  assert.doesNotMatch(text, /canary/)
  assert.equal(Problem.parse(JSON.parse(text)).retry, 'no')
  // Only paths and issue codes may ever be listed.
  const listed = problemBody('invalid_request', crypto.randomUUID(), {
    fields: [{ path: 'tags.0', issue: 'invalid_type' }],
  })
  assert.deepEqual(Problem.parse(listed).fields, [{ path: 'tags.0', issue: 'invalid_type' }])
  assert.equal(
    problemBody('conflict', crypto.randomUUID(), { fields: [{ path: 'tags.0', issue: 'invalid_type' }] })
      .fields,
    undefined,
  )
  for (const reason of [
    'no_open_steps',
    'question_pending',
    'not_connected',
    'schedule_exists',
    'grid_single',
    'grid_inactive',
    'ended',
    'site_price',
    'domain_unavailable',
    'confirm_competitor',
    'prompt_answered',
    'claim_required',
    'lab_text_missing',
    'lab_gap_missing',
    'lab_not_ready',
  ] as const) {
    const problem = Problem.parse(problemBody('conflict', crypto.randomUUID(), { reason }))
    assert.deepEqual([problem.reason, problem.retry], [reason, 'no'])
  }
  assert.equal(problemBody('conflict', crypto.randomUUID(), { reason: 'changed_since' }).retry, 'reload')
  // A conflict may say why, for example a purchase that already went to the supplier.
  assert.equal(
    Problem.parse(problemBody('conflict', crypto.randomUUID(), { reason: 'already_sent' })).reason,
    'already_sent',
  )
  assert.equal(
    Problem.parse(problemBody('conflict', crypto.randomUUID(), { reason: 'sale_closed' })).reason,
    'sale_closed',
  )
  assert.equal(
    problemBody('unavailable', crypto.randomUUID(), { reason: 'already_sent' }).reason,
    undefined,
  )
})

await test('a failed MCP tool call has the problem shape, advice and a reference', () => {
  const log = capture()
  try {
    const refused = toolFailure(new Fault('unavailable'), 'read_audit')
    assert.equal(refused.isError, true)
    const body = Problem.parse(refused.structuredContent)
    assert.equal(body.retryAfter, 30)
    assert.match(
      refused.content[0]?.text ?? '',
      /^unavailable: .*Retry after 30 seconds\. Reference [0-9a-f]{8}\.$/,
    )
    // An unavailable service is logged by its code, without frames.
    assert.equal(log.lines[0]?.event, 'tool_unavailable')
    assert.equal(log.lines[0]?.level, 'warn')
    assert.equal(log.lines[0]?.error, undefined)
    // What nobody set up is no matter of time.
    const missing = toolFailure(new Fault('not_configured'), 'research_preview')
    assert.deepEqual([missing.structuredContent.status, missing.structuredContent.retry], [409, 'no'])
    assert.equal(missing.structuredContent.retryAfter, undefined)
    assert.match(missing.content[0]?.text ?? '', /operator of this installation has to set up/)
    assert.doesNotMatch(missing.content[0]?.text ?? '', /Retry after/)
    log.lines.length = 0
    const defect = withLogContext({ requestId: '0b8d4c3e-7a61-4f0e-9a4b-1c2d3e4f5a6b' }, () =>
      toolFailure(new TypeError(secret), 'read_audit'),
    )
    assert.equal(defect.structuredContent.error, 'internal_error')
    assert.equal(defect.structuredContent.requestId, '0b8d4c3e-7a61-4f0e-9a4b-1c2d3e4f5a6b')
    assert.match(defect.content[0]?.text ?? '', /Reference 0b8d4c3e\.$/)
    assert.equal(log.lines[0]?.tool, 'read_audit')
    assert.doesNotMatch(JSON.stringify([defect, log.lines]), /canary/)
  } finally {
    log.restore()
  }
})

await test('the log keeps only fields of the allowlist in their shape', () => {
  const log = capture()
  const env = { detail: process.env.CF_LOG_DETAIL, node: process.env.NODE_ENV }
  try {
    process.env.CF_LOG_DETAIL = '1'
    process.env.NODE_ENV = 'production'
    const fields = {
      requestId: 'not an id ' + secret,
      route: '/api/v1/x?key=' + secret,
      code: 'balance',
      queue: 'market',
      attempt: 2,
      jobId: '0b8d4c3e-7a61-4f0e-9a4b-1c2d3e4f5a6b',
    }
    logEvent('warn', 'supplier.refused', fields)
    const cause = Object.assign(new Error(secret), { code: '23505' })
    logError('job_failed', new Error(secret, { cause }))
    const event: string = 'built ' + secret
    // @ts-expect-error A computed event name does not compile.
    logEvent('info', event)
    const [refused, failed, invalid] = log.lines
    assert.deepEqual(
      { ...refused, at: 0 },
      {
        at: 0,
        level: 'warn',
        event: 'supplier.refused',
        code: 'balance',
        queue: 'market',
        attempt: 2,
        jobId: fields.jobId,
      },
    )
    const error = failed?.error as { name: string; cause: { code: string } }
    assert.equal(error.cause.code, '23505')
    assert.equal(invalid?.event, 'invalid_event')
    assert.doesNotMatch(JSON.stringify(log.lines), /canary|message/)
  } finally {
    process.env.CF_LOG_DETAIL = env.detail
    process.env.NODE_ENV = env.node
    if (env.detail === undefined) delete process.env.CF_LOG_DETAIL
    if (env.node === undefined) delete process.env.NODE_ENV
    log.restore()
  }
})

await test('failureView offers a free retry and "nothing charged" only from server amounts', () => {
  const id = '7f3a9c12-5d0e-4b8a-9a11-2f6c0f1e9b40'
  assert.deepEqual(
    failureView({ family: 'transient', chargedCents: 0, retryCents: 0, operator: false, reference: id }),
    { nothingCharged: true, action: { kind: 'retry', priceCents: 0 }, reference: '7f3a9c12' },
  )
  const unknown = failureView({
    family: 'transient',
    chargedCents: null,
    retryCents: 54,
    operator: false,
  })
  assert.equal(unknown.nothingCharged, false)
  assert.deepEqual(unknown.action, { kind: 'retry', priceCents: 54 })
  assert.equal(unknown.reference, null)
  // With an own supplier account a cost below one cent is still a cost.
  const own = (chargedUsd: string | null) =>
    failureView({ family: 'transient', chargedCents: 0, chargedUsd, retryCents: 0, operator: false })
      .nothingCharged
  assert.deepEqual([own('0'), own('0.0006'), own(null)], [true, false, false])
  assert.deepEqual(
    failureView({ family: 'operator', chargedCents: 0, retryCents: 0, operator: false }).action,
    { kind: 'none', note: 'fvOperatorInformed' },
  )
  assert.deepEqual(
    failureView({ family: 'operator', chargedCents: 0, retryCents: 0, operator: true }).action,
    { kind: 'operator' },
  )
  assert.deepEqual(
    failureView({ family: 'user', chargedCents: 0, retryCents: 0, operator: true }).action,
    { kind: 'fix' },
  )
  assert.deepEqual(
    failureView({ family: 'transient', chargedCents: 0, retryCents: null, operator: false }).action,
    { kind: 'none', note: 'fvWait' },
  )
  assert.deepEqual(
    failureView({ family: 'internal', chargedCents: 0, retryCents: null, operator: false }).action,
    { kind: 'none', note: null },
  )
})

await test('failure texts share placeholders and the error reference names every code', () => {
  const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
  for (const [key, [de, en]] of Object.entries(failureMessages))
    assert.deepEqual(holes(de), holes(en), key)
  for (const file of ['docs/public/errors.md', 'docs/public/de/errors.md']) {
    const text = readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
    for (const code of ErrorCode.options) assert.ok(text.includes('`' + code + '`'), file + ' ' + code)
  }
})

await test('the web client keeps retry rules and the last three refusals without queries', async () => {
  const { RequestError, read, recentProblems, retryOf } = await import('../../apps/web/src/api.ts')
  const id = crypto.randomUUID()
  const answer = (body: object, status: number) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/problem+json', 'X-Crawl-Release': release },
      }),
    )
  Object.assign(globalThis, { location: { pathname: '/tools/prompts', search: '?q=secret' } })
  try {
    const paced = await read(
      answer(problemBody('rate_limited', id, { retryAfter: 7 }), 429),
      z.unknown(),
    ).catch((error: unknown) => error)
    assert.ok(paced instanceof RequestError)
    assert.deepEqual(
      [paced.code, paced.id, paced.retry, paced.retryAfter],
      ['rate_limited', id, 'later', 7],
    )
    // Without the newer fields the rule of the catalog applies.
    const full = new RequestError('limit_reached', id)
    assert.deepEqual([full.retry, full.retryAfter], ['no', undefined])
    assert.equal(retryOf(new RequestError('network')), 'now')
    assert.equal(retryOf(new RequestError('update')), 'reload')
    new RequestError('conflict', crypto.randomUUID())
    const problems = recentProblems()
    assert.equal(problems.length, 3)
    assert.deepEqual(
      problems.map((problem) => problem.code),
      ['conflict', 'update', 'network'],
    )
    assert.ok(problems.every((problem) => problem.page === '/tools/prompts'))
    assert.doesNotMatch(JSON.stringify(problems), /secret/)
  } finally {
    Reflect.deleteProperty(globalThis, 'location')
  }
})

await test('NUL names the affected field in bodies, queries and program arguments', async () => {
  const send = (tag: string) =>
    app().request('/input', {
      method: 'POST',
      body: JSON.stringify({ name: 'OK', tags: [tag] }),
    })
  const failed = await send('a\0b')
  assert.equal(failed.status, 400)
  const fields = [{ path: 'tags.0', issue: 'invalid_characters' }]
  assert.deepEqual(Problem.parse(await failed.json()).fields, fields)
  assert.equal((await send('a b')).status, 204)
  for (const parse of [input, programInput]) {
    const query = z.strictObject({ text: z.string() })
    assert.throws(() => parse(query, Object.fromEntries(new URLSearchParams('text=a%00b'))), {
      code: 'invalid_request',
      details: { fields: [{ path: 'text', issue: 'invalid_characters' }] },
    })
    assert.equal(parse(query, { text: '👨‍👩‍👧‍👦' }).text, '👨‍👩‍👧‍👦')
  }
})

await test('only a failed write says not saved, a preview still reports a read failure', async () => {
  const { read, write, errorLabel, RequestError } = await import('../../apps/web/src/api-response.ts')
  const id = crypto.randomUUID()
  const failed = () => Promise.resolve(Response.json(problemBody('internal_error', id), { status: 500 }))
  for (const [send, label] of [
    [read, 'unavailable'],
    [write, 'writeFailed'],
  ] as const) {
    const error = await send(failed(), z.string()).catch((e: unknown) => e)
    assert.ok(error instanceof RequestError)
    assert.equal(error.id, id)
    assert.equal(errorLabel(error), label)
    assert.equal(await send(Promise.resolve(Response.json('ok')), z.string()), 'ok')
  }
  assert.equal(errorLabel(new RequestError('network')), 'networkError')
})
