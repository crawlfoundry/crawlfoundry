// Local search results and ranking checks through the DataForSEO purchase path.
// Recorded task shapes: a local task names the place and DataForSEO resolves it
// to its own location code in the result.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { Keyword } from '@crawlfoundry/contracts/keywords'
import { prepareKeywordData, type KeywordDataRequest } from '@crawlfoundry/core/providers'

const tag = '11111111-2222-4333-a444-555555555555'
const taskId = '99999999-1111-0000-0000-111111111111'
const stamp = '2026-12-16 09:30:00 +00:00'
const at = Date.UTC(2026, 11, 16)
const place = 'Munich,Bavaria,Germany'
const local = Keyword.parse({
  id: '11111111-2222-4333-a444-666666666666',
  phrase: 'Zahnarzt',
  topic: null,
  lists: [],
  market: 'DE',
  language: 'de',
  device: 'mobile',
  engine: 'google',
  location: place,
  tracked: true,
  version: 0,
  source: 'manual',
  createdAt: at,
  updatedAt: at,
})
const national = Keyword.parse({ ...local, id: '11111111-2222-4333-a444-777777777777', location: null })
const organic = 'https://api.dataforseo.com/v3/serp/google/organic/'
const request: KeywordDataRequest = { kind: 'tracking', depth: 10, tag, keywords: [local] }
const Body = z.array(z.record(z.string(), z.unknown()))

function envelope(task: Record<string, unknown>) {
  return JSON.stringify({
    status_code: 20000,
    cost: 0.002,
    tasks_count: 1,
    tasks_error: 0,
    tasks: [task],
  })
}
// DataForSEO echoes the request data in each task.
const echo = (data: Record<string, unknown>, fn: 'task_post' | 'task_get') => ({
  api: 'serp',
  function: fn,
  se: 'google',
  se_type: 'organic',
  ...data,
})

await test('a local ranking check names the place and accepts the resolved city result', async () => {
  let body: Record<string, unknown> = {}
  const submitted = await prepareKeywordData(request).submit((sent) => {
    assert.equal(sent.url, organic + 'task_post')
    body = Body.parse(JSON.parse(sent.body ?? '[]'))[0] ?? {}
    return Promise.resolve(
      envelope({
        id: taskId,
        cost: 0.002,
        status_code: 20100,
        result_count: 0,
        result: null,
        data: echo(body, 'task_post'),
      }),
    )
  })
  assert.equal(body.location_name, place)
  assert.equal('location_code' in body, false)
  const item = submitted.items[0]
  assert.equal(item?.state, 'pending')
  assert.ok(item?.ticket)

  const rows = Array.from({ length: 10 }, (_, i) => ({
    type: 'organic',
    rank_group: i + 1,
    rank_absolute: i + 1,
    url: 'https://praxis' + String(i + 1) + '.example/',
  }))
  const result = {
    keyword: local.phrase,
    type: 'organic',
    se_domain: 'google.de',
    location_code: 1004074,
    language_code: 'de',
    datetime: stamp,
    check_url: 'https://www.google.de/search?q=zahnarzt',
    items_count: rows.length,
    items: rows,
  }
  const read = await prepareKeywordData(request).poll(
    () =>
      Promise.resolve(
        envelope({
          id: taskId,
          cost: 0,
          status_code: 20000,
          result_count: 1,
          result: [result],
          data: echo(body, 'task_get'),
        }),
      ),
    item.ticket,
  )
  assert.equal(read.items[0]?.state, 'complete')

  // An answer for another place never counts as this measurement.
  const elsewhere = await prepareKeywordData(request).poll(
    () =>
      Promise.resolve(
        envelope({
          id: taskId,
          cost: 0,
          status_code: 20000,
          result_count: 1,
          result: [result],
          data: echo({ ...body, location_name: 'Berlin,Berlin,Germany' }, 'task_get'),
        }),
      ),
    item.ticket,
  )
  assert.notEqual(elsewhere.items[0]?.state, 'complete')
})

await test('local and national searches stay separate and keyword data stays national', () => {
  const both = prepareKeywordData({ ...request, kind: 'serp', keywords: [local, national] })
  assert.equal(new Set(both.tags.map((entry) => entry.tag)).size, 2)
  for (const location of ['München', '48.13,11.57', 'Munich,,Germany', 'a,1'])
    assert.throws(() => prepareKeywordData({ ...request, keywords: [{ ...local, location }] }), {
      issue: 'invalid',
    })
  assert.throws(() => prepareKeywordData({ kind: 'metrics', tag, keywords: [local] }), {
    issue: 'invalid',
  })
})
