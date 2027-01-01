import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Chat, ChatHistory, ChatPart } from '@crawlfoundry/contracts/chat'
import { sourcesOf } from '../../apps/web/src/chat-sources.ts'
import { merged, pastGroups, resting } from '../../apps/web/src/chat-state.ts'
import { proposed } from '../../apps/web/src/chat-wish.ts'

const turn = (number: number, state: string) => ({ id: 't' + number, number, state })
const text = (turnId: string, number: number, text: string) => ({
  ...{ turnId, number },
  payload: { kind: 'text', text },
})
const history = (turns: object[], parts: object[], chat: object = {}) =>
  ({ chat, turns, parts }) as ChatHistory

await test('an update continues the last text and keeps earlier turns', () => {
  const last = history([turn(1, 'done'), turn(2, 'running')], [text('t1', 1, 'A'), text('t2', 1, 'Ro')])
  const next = history([turn(2, 'done')], [text('t2', 1, 'sen'), text('t2', 2, 'B')])
  assert.deepEqual(
    merged(last, next),
    history(
      [turn(1, 'done'), turn(2, 'done')],
      [text('t1', 1, 'A'), text('t2', 1, 'Rosen'), text('t2', 2, 'B')],
    ),
  )
  // Nothing new: what is there stays, a turn that began meanwhile joins it.
  assert.deepEqual(merged(last, history([], [])), last)
  assert.equal(merged(last, history([turn(3, 'queued')], [])).turns.length, 3)
})

const now = Date.UTC(2026, 11, 31, 12)
await test('a paid conversation rests after half an hour without a question', () => {
  const at = (lastAt: number, finishedAt: number | null, turns = 1) =>
    history(
      Array.from({ length: turns }, () => ({ finishedAt })),
      [],
      { lastAt },
    )
  const minutes = (count: number) => now - count * 60_000
  assert.equal(resting(at(minutes(31), minutes(30)), now), true)
  assert.equal(resting(at(minutes(31), minutes(29)), now), false)
  assert.equal(resting(at(minutes(5), null), now), false)
  assert.equal(resting(at(minutes(90), null, 0), now), false)
})

await test('conversations stand by the day of their last question', () => {
  const day = 24 * 60 * 60_000
  const chats = [now - 40 * day, now, now - 3 * day].map((lastAt) => ({ lastAt }) as Chat)
  const groups = pastGroups(chats, now)
  assert.deepEqual(
    groups.map(([name, list]) => [name, list.length]),
    [
      ['today', 1],
      ['week', 1],
      ['older', 1],
    ],
  )
  assert.deepEqual(pastGroups([], now), [])
})

await test('sources are the pages an answer really read, in the order it names them', () => {
  const parts = (payloads: object[]) => {
    const listed: object[] = payloads.map((payload, i) => ({ turnId: 't', number: i + 1, payload }))
    return listed as ChatPart[]
  }
  const read = (id: string, outcome = 'ok') => ({
    kind: 'call',
    capability: 'query_data',
    input: { id, input: {} },
    outcome,
  })
  const words = 'Drei (audit.overview), 12 [rankings.summary, audit.runs], 7 (local.points), (e.g. x)'
  const { list, of } = sourcesOf(
    parts([
      read('rankings.summary'),
      read('audit.overview'),
      read('audit.runs'),
      read('local.points', 'not_shared'),
      read('search_console.summary'),
      read('team.members'),
      { kind: 'text', text: words },
    ]),
  )
  assert.deepEqual(
    list.map(({ number, route }) => [number, route]),
    [
      [1, '/audit'],
      [2, '/rankings'],
      [3, '/uebersicht'],
    ],
  )
  assert.equal(of.get('audit.runs')?.number, 1)
  assert.equal(of.has('local.points'), false)
  assert.equal(of.has('team.members'), false)
})

await test('a suggestion becomes only what a purchase window takes', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const targets = [{ id, version: 1 }]
  const offer = (product: string, selection: object) =>
    proposed({ kind: 'offer', product, selection } as Parameters<typeof proposed>[0])
  const serp = offer('keywords', { kind: 'serp', depth: 10, targets, fresh: false })
  assert.deepEqual(serp, { kind: 'results', count: 1, ids: [id] })
  const ranks = offer('keywords', { kind: 'tracking', depth: 100, targets, fresh: true })
  assert.equal(ranks?.kind, 'ranks')
  assert.equal(offer('keywords', { kind: 'serp', depth: 10, targets: [], fresh: false }), undefined)
  assert.equal(offer('measure', { ids: 'all' }), undefined)
  assert.equal(offer('something', {}), undefined)
})
