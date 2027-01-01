// Stands in for the chat of the server: conversations, a model without a price or with one, and
// an answer that arrives in parts. Everything else of the page talks to the real server.
import assert from 'node:assert/strict'
import type { Route } from 'playwright'
import type { PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import type {
  ChatHistory,
  ChatOffer,
  ChatPayload,
  ChatQuestion,
  ChatReason,
  ChatTurn,
} from '@crawlfoundry/contracts/chat'
import type { z } from 'zod'
import { cases as rankings } from '../displays/rankings.ts'
import type { product } from './product.ts'

type Turn = z.input<typeof ChatTurn>
type Talk = { chat: ChatHistory['chat']; turns: Turn[]; parts: ChatHistory['parts'] }
type Answer = { parts: ChatPayload[]; state?: 'running' | 'done'; reason?: ChatReason }
export const receipt = '00000000-0000-4000-8000-0000000000c2'
export const stamp = 'a'.repeat(64)
const day = 86_400_000
const uuid = (kind: string, n: number) =>
  `00000000-0000-4000-8000-${kind}${String(n).padStart(12 - kind.length, '0')}`

const rates = { inputUsdPer1M: '2', outputUsdPer1M: '10', cacheReadUsdPer1M: '0.1' }
const price = {
  ...{ version: 1 as const, model: 'maker/model', release: 'maker/model-1', ...rates },
  ...{ route: { storage: 'none' as const, operators: ['maker'] }, cacheWriteUsdPer1M: '2.5' },
  steps: [{ ...rates, cacheWriteUsdPer1M: '5', inputUsdPer1M: '4', fromTokens: 100_000 }],
}

// What Google may charge for one question with an own key.
const google = {
  ...{
    model: 'gemini-3.5-flash',
    currency: 'USD' as const,
    quantity: 8,
    fees: 0 as const,
    reuse: 0 as const,
  },
  ...{ unitMaximum: '0.0156', maximum: '0.1248' },
}

export async function chatServer({ page, site }: Awaited<ReturnType<typeof product>>) {
  const context = page.context()
  const { a: workspaceId, org: organizationId } = site.fixture
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  const headers = { 'X-Crawl-Release': release }
  const talks = new Map<string, Talk>()
  let ids = 0
  const server = {
    // Whether questions are allowed, or the only page that hears so.
    on: true as boolean | string,
    payer: null as 'direct' | 'wallet' | null,
    // The own AI of the person that answers instead.
    way: undefined as PersonalWay | undefined,
    refusal: undefined as ChatReason | undefined,
    // The receipt of the next question gets lost, or the question itself does.
    lost: undefined as 'receipt' | 'question' | undefined,
    // What the model answers next, and what the open answer still brings.
    next: { parts: [{ kind: 'text', text: 'Rosen stehen gut da.' }] } as Answer,
    rest: undefined as Answer | undefined,
    asked: [] as z.infer<typeof ChatQuestion>[],
    quoted: [] as unknown[],
    votes: [] as unknown[],
    talks,
    add(title: string, area: string, lastAt: number, turns: [question: string, answer: Answer][] = []) {
      const id = uuid('c', ++ids)
      const chat = {
        ...{ id, organizationId, workspaceId, title, area, tier: 'fast', limitCents: 100 },
        ...{ retentionDays: 90, lastAt, expiresAt: lastAt + 90 * day },
      } as Talk['chat']
      const talk: Talk = { chat, turns: [], parts: [] }
      talks.set(id, talk)
      for (const [question, answer] of turns) begin(talk, question, null, answer, lastAt)
      return talk
    },
  }
  const add = (talk: Talk, turn: Turn, { parts, state = 'done', reason }: Answer) => {
    const known = talk.parts.filter(({ turnId }) => turnId === turn.id).length
    for (const [i, payload] of parts.entries())
      talk.parts.push({ turnId: turn.id, number: known + i + 1, payload } as Talk['parts'][number])
    turn.state = reason ? 'failed' : state
    turn.reason = reason ?? null
    turn.finishedAt = turn.state === 'running' ? null : talk.chat.lastAt
  }
  function begin(talk: Talk, question: string, view: Turn['view'], answer: Answer, at = Date.now()) {
    const { chat, turns } = talk
    chat.lastAt = at
    const turn: Turn = {
      ...{ id: uuid('d', ids * 100 + turns.length + 1), chatId: chat.id, number: turns.length + 1 },
      ...{ question, view, model: 'local', priceReceipt: null, instructionVersion: 1 },
      ...{ state: 'running', reason: null, generation: 1, createdAt: at, deadline: at + 90_000 },
      ...{ finishedAt: null, feedback: null, feedbackReason: null },
    }
    turns.push(turn)
    add(talk, turn, answer)
    return turn
  }
  const offer = ({ turns }: Talk): z.input<typeof ChatOffer> => {
    const number = turns.length + 1
    const expiresAt = Date.now() + 600_000
    if (server.refusal) return { ok: false, reason: server.refusal }
    if (!server.payer)
      return {
        ...{ ok: true, payer: null, maximumCents: 0, number, expiresAt, priceReceipt: null, stamp },
        ...(server.way
          ? { way: server.way, model: server.way === 'gemini_key' ? google.model : server.way }
          : { model: 'local' }),
        ...(server.way === 'gemini_key' && { google }),
      }
    const paid = {
      ...{ ok: true as const, eurPerUsd: '0.9', quantity: 1 as const, maximumRounds: 8 as const },
      ...{ feeCents: 0 as const, reuseCents: 0 as const, maximumCents: 100, number, expiresAt },
      ...{ priceReceipt: receipt, price },
    }
    if (server.payer === 'direct')
      return { ...paid, payer: 'direct', currency: 'USD', availableCents: 1870 }
    return {
      ...{ ...paid, payer: 'wallet', currency: 'EUR', markupPercent: 50 },
      ...{ approvalRequired: !turns.length, availableCents: 100 },
    }
  }
  const refused = { ok: false, reason: 'forbidden' }
  await context.route('**/api/v1/workspaces/*/settings/chat', (route) => {
    const { pathname } = new URL(route.request().frame().url())
    const on = typeof server.on === 'string' ? pathname.startsWith(server.on) : server.on
    const [fast, deep] = on ? ['local', 'maker/model'] : [null, null]
    return route.fulfill({ headers, json: { workspaceId, fast, deep } })
  })
  await context.route(/\/api\/v1\/workspaces\/[^/]+\/chats(\/|$|\?)/, async (route: Route) => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const [id, ...rest] = (pathname.split('/chats')[1] ?? '').split('/').slice(1)
    const json = (value: unknown, status = 200) =>
      route.fulfill({ headers, status, json: value }).catch(() => undefined)
    if (!id) {
      if (request.method() === 'GET') return json({ chats: [...talks.values()].map(({ chat }) => chat) })
      const { title, area } = request.postDataJSON() as { title: string; area: string }
      return json({ ok: true, chat: server.add(title, area, Date.now()).chat })
    }
    const talk = talks.get(id)
    if (!talk) return json({ error: 'not_found', requestId: uuid('e', 1) }, 404)
    const { chat, turns, parts } = talk
    const [step, turnId, act, part, last] = rest
    if (!step) return json({ chat, turns, parts })
    if (step === 'quote') {
      server.quoted.push(request.postDataJSON())
      return json(offer(talk))
    }
    if (step === 'delete') return json(talks.delete(id) ? { ok: true } : refused)
    if (step === 'turns' && !turnId) {
      if (server.lost === 'question') return route.abort('connectionreset')
      const asked = request.postDataJSON() as z.infer<typeof ChatQuestion>
      server.asked.push(asked)
      const turn = begin(talk, asked.question, asked.view, server.next)
      if (asked.way) turn.way = asked.way
      return server.lost ? route.abort('connectionreset') : json({ ok: true, turn })
    }
    const turn = turns.find((item) => item.id === turnId)
    if (step === 'turns' && turn) {
      if (act === 'stop') {
        add(talk, turn, { parts: [] })
        turn.state = 'stopped'
        return json({ ok: true })
      }
      if (act === 'feedback') {
        const vote = request.postDataJSON() as Pick<Turn, 'feedback' | 'feedbackReason'>
        server.votes.push(vote)
        Object.assign(turn, vote)
        return json({ ok: true })
      }
      assert.deepEqual([act, last], ['parts', 'figures'])
      const shown = parts.find((item) => item.turnId === turnId && item.number === Number(part))
      assert.equal(shown?.payload.kind, 'display')
      const { site: named, ...answered } = rankings.stand!.answered as { site: object }
      return json({ ...answered, site: { ...named, id: workspaceId } })
    }
    assert.equal(step, 'stream')
    const open = turns.at(-1)!
    assert.equal(searchParams.get('turn'), String(open.number))
    const event = (value: object) =>
      route
        .fulfill({
          headers: { ...headers, 'Content-Type': 'text/event-stream' },
          body: `data: ${JSON.stringify(value)}\n\n`,
        })
        .catch(() => undefined)
    // Without a rest this one goes on until somebody stops it.
    if (!server.rest || open.state !== 'running') return event({ type: 'heartbeat' })
    const before = parts.filter((item) => item.turnId === open.id)
    const cut = Number(searchParams.get('textLength'))
    const start = before.at(-1)?.payload
    const [head, ...others] = server.rest.parts
    assert.ok(start?.kind === 'text' && head?.kind === 'text' && head.text.startsWith(start.text))
    start.text = head.text
    add(talk, open, { ...server.rest, parts: others })
    server.rest = undefined
    const [first, ...more] = parts.filter((item) => item.turnId === open.id)
    const text = { ...first, payload: { kind: 'text', text: head.text.slice(cut) } }
    return event({
      ...{ type: 'change', history: { chat, turns, parts: [text, ...more] } },
      cursor: { turn: open.number, part: more.length + 1, textLength: 0 },
    })
  })
  return server
}

// An answer with everything it may bring. `home` is the address of the website.
export const everything = (home: string): ChatPayload[] => [
  {
    kind: 'text',
    text: 'Die Sichtbarkeit steigt auf **25,0** (rankings.summary). Vier Seiten haben keinen Titel (audit.findings, audit.overview).',
  },
  {
    ...{ kind: 'call', capability: 'query_data', input: { id: 'rankings.summary', input: {} } },
    ...{ durationMs: 12, outcome: 'ok' },
  },
  {
    ...{ kind: 'call', capability: 'query_data', input: { id: 'audit.findings', input: {} } },
    ...{ durationMs: 12, outcome: 'ok' },
  },
  {
    ...{ kind: 'call', capability: 'query_data', input: { id: 'audit.overview', input: {} } },
    ...{ durationMs: 12, outcome: 'ok' },
  },
  { kind: 'display', display: 'rankings', input: { id: 'rankings.summary', input: {} } },
  {
    kind: 'text',
    text: 'Zwei Schritte:\n- Titel kürzen\n- [Link](https://böse.example) prüfen (secrets.list)',
  },
  { kind: 'display', display: 'open_view', input: { view: 'audit', address: home + '/audit' } },
  { kind: 'display', display: 'open_view', input: { view: 'x', address: '//böse.example/o/a/w/b' } },
  { kind: 'display', display: 'open_view', input: { view: 'x', address: '/admin/providers' } },
  {
    kind: 'task',
    title: 'Titel kürzen',
    description: 'Vier Seiten sind betroffen.\n- /rosen\n- /beete',
  },
]
