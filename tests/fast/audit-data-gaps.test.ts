import assert from 'node:assert/strict'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { test } from 'node:test'
import { Fetched, PageResponse, responseValueLimit } from '@crawlfoundry/contracts/fetch'
import { pageResponse, readResponse } from '../../apps/worker/src/gateway/http.ts'

function message(fields: Record<string, string[]>, body: string) {
  const response = new IncomingMessage(new Socket())
  response.statusCode = 200
  response.statusMessage = 'OK'
  response.httpVersion = '1.1'
  const headers = { 'content-type': ['text/html; charset=utf-8'], ...fields }
  Object.defineProperties(response, {
    headersDistinct: { value: headers },
    headers: { value: Object.fromEntries(Object.entries(headers).map(([n, v]) => [n, v[0]])) },
    rawHeaders: { value: Object.entries(headers).flatMap(([n, v]) => v.flatMap((value) => [n, value])) },
  })
  response.complete = true
  response.push(Buffer.from(body))
  response.push(null)
  return response
}

await test('a page answer keeps a fixed, bounded header selection and never cookies', async () => {
  const fields = {
    'cache-control': ['max-age=60', 'public'],
    etag: ['"abc"'],
    'last-modified': ['Tue, 15 Dec 2026 10:00:00 GMT'],
    'strict-transport-security': ['max-age=31536000'],
    'content-security-policy': ["default-src 'self'; " + 'x'.repeat(400)],
    'x-frame-options': ['DENY'],
    'x-content-type-options': ['nosniff'],
    'referrer-policy': ['no-referrer'],
    'set-cookie': ['session=secret-cookie'],
    'x-powered-by': ['secret-stack'],
    'x-binary': ['ä'],
  }
  const html = '<html><title>Ä</title></html>'
  const answer = pageResponse(message(fields, html), Buffer.byteLength(html), 42.4)
  assert.equal(answer.ttfb, 42)
  assert.equal(answer.type, 'text/html; charset=utf-8')
  assert.equal(answer.cache, 'max-age=60, public')
  assert.equal(answer.etag, '"abc"')
  assert.equal(answer.nosniff, 'nosniff')
  assert.equal(answer.csp?.length, responseValueLimit)
  assert.doesNotMatch(JSON.stringify(answer), /secret|cookie/)
  assert.ok(answer.transferred > Buffer.byteLength(html) + 300)
  assert.deepEqual(PageResponse.parse(answer), answer)

  // readResponse records the answer only with a send time and only for pages.
  const page = await readResponse(message(fields, html), false, undefined, false, performance.now() - 5)
  assert.ok(page.response && page.response.ttfb >= 5)
  assert.equal((await readResponse(message(fields, html), false)).response, undefined)
  const policy = message({ ...fields, 'content-type': ['text/plain'] }, 'User-agent: *')
  assert.equal(
    (await readResponse(policy, true, undefined, false, performance.now())).response,
    undefined,
  )

  // The contract refuses unlisted keys, control characters, long values and image answers.
  assert.equal(PageResponse.safeParse({ ...answer, cookie: 'a' }).success, false)
  assert.equal(PageResponse.safeParse({ ...answer, etag: 'a\nb' }).success, false)
  assert.equal(PageResponse.safeParse({ ...answer, etag: 'a'.repeat(201) }).success, false)
  const ok = {
    ok: true,
    path: '/',
    status: 200,
    html,
    redirects: 0,
    headers: 0,
    response: answer,
  } as const
  assert.equal(Fetched.safeParse(ok).success, true)
  assert.equal(Fetched.safeParse({ ...ok, headers: undefined }).success, false)
})
