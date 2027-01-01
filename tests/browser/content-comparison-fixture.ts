import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Problem } from '@crawlfoundry/contracts/errors'
import type { ComparisonReason } from '@crawlfoundry/contracts/agent/content-comparison'
import type { Page, Route } from 'playwright'
import {
  comparisonOutput,
  comparisonWebInput,
  ComparisonView,
  placeStateOf,
  Result,
  type Answer,
  type Cell,
  type ComparisonPreview,
  type GooglePage,
  type Source,
} from '@crawlfoundry/contracts/content-comparison'

// Test double of the comparisons of one website. Every request and answer passes the real contract,
// so a field the server would refuse fails here as well. Nothing leaves the computer.
type Level = Cell['level']
const day = 86400000
const phrase = 'Was kostet eine Inspektion?'
const pages = [
  ['autohaus-nord.example', 'offer', '/inspektion/'],
  ['werkstatt-preise.example', 'guide', '/inspektion-kosten/'],
  ['kfz-meister.example', 'offer', '/leistungen/inspektion/'],
  ['autoratgeber.example', 'guide', '/ratgeber/inspektion/'],
  ['schrauberforum.example', 'other', '/thema/inspektion/'],
  ['inspektion-online.example', 'offer', '/'],
  ['freie-werkstatt.example', 'offer', '/preise/'],
  ['motorwelt.example', 'guide', '/service/'],
  ['kleinwagen.example', 'guide', '/kosten/'],
] as const
const questions = [
  ['price', 'Was kostet eine Inspektion?', 'Eine kleine Inspektion kostet zwischen 150 und 250 Euro.'],
  ['scope', 'Was wird geprüft?', 'Geprüft werden Bremsen, Öl, Licht, Reifen und Fahrwerk.'],
  ['duration', 'Wie lange dauert es?', 'Die Inspektion dauert etwa zwei Stunden.'],
  [
    'appointment',
    'Wie schnell gibt es einen Termin?',
    'Einen Termin gibt es meist innerhalb einer Woche.',
  ],
  [
    'condition',
    'Bleibt die Garantie erhalten?',
    'Die Garantie bleibt auch in der freien Werkstatt erhalten.',
  ],
] as const
// The own page: what it answers, mentions or leaves out, by question.
type Shape = {
  own: Level[] | 'no_match' | 'no_crawl' | 'blocked'
  topics: number
  results: number
  unread: number
  // Pages only an assistant links to.
  cited: number
  google: GooglePage
  assistants: ('google_ai_overview' | 'openai' | 'gemini' | 'perplexity')[]
  answers: Partial<Record<string, 'none' | 'failed' | 'unknown' | 'named'>>
  // Why a part did not arrive, by its kind or its assistant.
  reasons: Partial<Record<string, ComparisonReason>>
  method: 'model' | 'words'
}
const usual: Shape = {
  own: ['absent', 'answered', 'absent', 'mentioned', 'answered'],
  ...{ topics: 5, results: 9, unread: 1, cited: 0, google: { state: 'ready', unknown: [] } },
  assistants: ['google_ai_overview', 'openai', 'gemini'],
  ...{ answers: { gemini: 'named' }, reasons: {}, method: 'model' },
}
const texts = {
  openai:
    'Eine kleine Inspektion kostet zwischen 150 und 250 Euro. Geprüft werden Bremsen, Öl, Licht, Reifen und Fahrwerk. Die genaue Höhe hängt vom Wagen und vom Hersteller ab.\n\n- Kleine Inspektion: jedes Jahr\n- Große Inspektion: alle zwei Jahre\n\nFrag vorher nach einem Festpreis.',
  gemini: (domain: string) =>
    `Die Inspektion dauert etwa zwei Stunden. Eine kleine Inspektion kostet zwischen 150 und 250 Euro. Anbieter mit Festpreis sind zum Beispiel ${domain} und autohaus-nord.example.`,
  perplexity:
    'Eine kleine Inspektion kostet zwischen 150 und 250 Euro. Geprüft werden Bremsen, Öl, Licht, Reifen und Fahrwerk.',
  google_ai_overview:
    'Eine kleine Inspektion kostet zwischen 150 und 250 Euro. Die Garantie bleibt auch in der freien Werkstatt erhalten.',
}

export function resultOf(domain: string, change: Partial<Shape> = {}): Result {
  const shape = { ...usual, ...change }
  const now = Date.now()
  const text = (provider: Shape['assistants'][number]) =>
    provider === 'gemini' ? texts.gemini(domain) : texts[provider]
  const linked = shape.cited ? ['c1'] : ['r1', 'r2'].slice(0, shape.results)
  const answers = shape.assistants.map((provider): Answer => {
    const how = shape.answers[provider]
    const lost = how === 'failed' || how === 'unknown'
    return {
      ...{ provider, state: lost ? how : 'ready' },
      reason: how === 'failed' ? (shape.reasons[provider] ?? 'supplier') : null,
      ...{ noOverview: how === 'none', text: lost || how === 'none' ? null : text(provider) },
      ...{ mentionedAt: null, sources: lost || how === 'none' ? [] : linked, measuredAt: now },
    }
  })
  const results = pages.slice(0, shape.results)
  const source = (
    id: string,
    role: 'result' | 'own' | 'cited',
    host: string,
    path: string,
    more: object,
  ): Source => ({
    ...{ id, role, host, url: `https://${host}${path}`, title: null, place: null, provider: null },
    ...{ kind: 'offer', state: 'ready', reason: null, whole: true, at: now },
    placeState: placeStateOf('place' in more ? Number(more.place) || null : null, shape.google),
    ...more,
  })
  const unread = { kind: null, state: 'failed', reason: 'timeout', whole: false }
  const sources: Source[] = [
    ...results.map(([host, kind, path], i) =>
      source('r' + (i + 1), 'result', host, path, {
        ...{ place: i + 1, kind },
        ...(i >= results.length - shape.unread && unread),
      }),
    ),
    ...pages
      .slice(shape.results, shape.results + shape.cited)
      .map(([host, kind, path], i) => source('c' + (i + 1), 'cited', host, path, { kind })),
    ...(Array.isArray(shape.own)
      ? [source('own', 'own', domain, '/inspektion/', { place: shape.results < 9 ? null : 10 })]
      : []),
    ...answers.map(({ provider, state, reason, text }): Source => ({
      ...{ id: 'a-' + provider, role: 'answer', host: null, url: null, title: null, place: null },
      ...{ provider, kind: null, state, reason, whole: !!text, at: now },
    })),
  ]
  const quote = (id: string, said: string, start = 0) => ({
    ...{ text: said, source: id, start, end: start + said.length },
  })
  const topics = questions.slice(0, shape.topics).map(([type, question, said], i) => ({
    ...{ id: 'q' + (i + 1), type, question },
    cells: sources.map((one, at): Cell => {
      if (one.role === 'answer') {
        const body = answers.find(({ provider }) => provider === one.provider)?.text
        const start = body?.indexOf(said) ?? -1
        return start >= 0
          ? { source: one.id, level: 'answered', quote: quote(one.id, said, start) }
          : { source: one.id, level: body ? 'absent' : 'unread' }
      }
      const level: Level =
        one.role === 'own'
          ? (Array.isArray(shape.own) && shape.own[i]) || 'absent'
          : one.state === 'failed'
            ? 'unread'
            : (at + i) % (i + 2) < 1 + (i === 0 ? 1 : 0)
              ? 'answered'
              : (at + i) % 4 === 1
                ? 'mentioned'
                : 'absent'
      return level === 'answered' || level === 'mentioned'
        ? {
            source: one.id,
            level,
            quote: quote(one.id, level === 'answered' ? said : 'Zu diesem Thema beraten wir dich gern.'),
          }
        : { source: one.id, level }
    }),
  }))
  const open = Array.isArray(shape.own) ? topics.filter((_, i) => shape.own[i] === 'absent') : []
  const counts: Record<string, number> = { guide: 0, offer: 0, home: 0, other: 0 }
  for (const one of sources)
    if (one.role === 'result' && one.kind) counts[one.kind] = (counts[one.kind] ?? 0) + 1
  return Result.parse({
    version: 1,
    google: shape.google,
    intent: { kind: 'mixed', counts },
    ...{ sources, answers, topics },
    own: Array.isArray(shape.own)
      ? { url: `https://${domain}/inspektion/`, title: 'Inspektion', place: null, how: 'search' }
      : {
          reason: shape.own,
          nearest:
            shape.own === 'no_match'
              ? [
                  {
                    url: `https://${domain}/werkstatt/`,
                    has: ['werkstatt'],
                    lacks: ['inspektion', 'kosten'],
                  },
                  { url: `https://${domain}/reifen/`, has: [], lacks: ['inspektion'] },
                ]
              : [],
        },
    drafts: open.map((topic) => ({
      topic: topic.id,
      parts:
        shape.method === 'words'
          ? [{ gap: topic.id, label: topic.question }]
          : [
              { text: topic.id === 'q1' ? 'Eine Inspektion kostet bei uns ' : 'Die Inspektion dauert ' },
              { gap: topic.id, label: topic.question },
              { text: '. ' },
              {
                fact: quote('own', 'Wir prüfen Bremsen, Öl und Licht.'),
                value: 'Wir prüfen Bremsen, Öl und Licht.',
              },
            ],
    })),
    asOf: now,
  })
}

type Way = 'ready' | 'insufficient_funds' | 'limit_reached'
export function comparisons(release: string, domain: string) {
  const views: ComparisonView[] = []
  const prices = new Map<string, { input: ComparisonPreview; cents: number }>()
  const fake = {
    views,
    asked: [] as { op: string; body: Record<string, unknown> }[],
    price: { state: 'ready' as Way, cents: 9, stored: 0 },
    // The next answer to an operation instead of the usual one.
    refuse: new Map<string, { status: number; code: string; more?: object }>(),
    // Operations that are carried out once without an answer.
    lose: new Set<string>(),
    // How long an answer takes, to look at what stands there meanwhile.
    delay: 0,
    add,
    handle,
  }
  function add(view: Partial<ComparisonView> = {}, shape?: Partial<Shape> | null) {
    const number = views.length + 1
    const assistants = shape?.assistants ?? usual.assistants
    const result = shape === null ? null : resultOf(domain, shape)
    const part = (kind: 'serp' | 'answer' | 'text', provider: string | null, state: string) => ({
      ...{ operationId: randomUUID(), kind, provider, state },
      reason: state === 'failed' ? (shape?.reasons?.[provider ?? kind] ?? 'supplier') : null,
    })
    const made = ComparisonView.parse({
      ...{ id: randomUUID(), number, phrase, market: 'DE', language: 'de', device: 'desktop' },
      ...{ location: null, assistants, ownChoice: null, method: shape?.method ?? 'model' },
      ...{ state: 'ready', reason: null, createdAt: Date.now() - number * day, finishedAt: Date.now() },
      ...{ expiresAt: Date.now() + 365 * day, visibility: true, entries: {}, chargedCents: 7 },
      parts: [
        part('serp', null, shape?.google?.state === 'failed' ? 'failed' : 'ready'),
        ...assistants.map((provider) => {
          const how = shape?.answers?.[provider]
          return part('answer', provider, how === 'failed' || how === 'unknown' ? how : 'ready')
        }),
        ...(shape?.reasons?.text ? [part('text', null, 'failed')] : []),
      ],
      progress: { done: 10, total: 10 },
      ...{ own: result?.own ?? null, result },
      ...view,
    })
    views.push(made)
    return made
  }
  const change = (id: unknown, next: Partial<ComparisonView>) => {
    const at = views.findIndex((view) => view.id === id)
    const view = views[at]
    if (!view) return undefined
    const made = ComparisonView.parse({ ...view, ...next })
    views[at] = made
    return made
  }
  // The shared double of a purchase: one line for each thing that is bought and the free reading.
  function retried(input: Extract<ComparisonPreview, { action: 'retry' }>) {
    const view = views.find(({ id }) => id === input.id)
    const part = view?.parts.find(({ operationId }) => operationId === input.part)
    return part?.kind === 'answer'
      ? 'answers_' + part.provider
      : part?.kind === 'serp'
        ? 'result_page'
        : 'comparison_text'
  }
  function preview(input: ComparisonPreview) {
    const previewId = randomUUID()
    const { state, stored } = fake.price
    const bought =
      input.action === 'start' ? input.assistants.filter((a) => a !== 'google_ai_overview') : []
    const line = (item: string, cents: number, quantity = 1) => ({
      ...{ item, quantity, unitPrice: (cents / 100 / quantity).toFixed(4), fee: null, cents },
    })
    const items = [
      ...(input.action === 'start' && !stored ? [line('result_page', 1)] : []),
      ...bought.map((provider) => line('answers_' + provider, 2)),
      // Its share of a cent is already part of the sum below.
      ...(bought.length ? [{ ...line('longer_answers', 0), unitPrice: '0.0004' }] : []),
      ...(input.action === 'retry' ? [line(retried(input), 2)] : []),
      ...(input.action === 'retry'
        ? []
        : [line('comparison_text', Math.max(0, fake.price.cents - 1 - 2 * bought.length), 3)]),
      line('read_pages', 0, 10),
    ]
    const maximumCents = items.reduce((sum, { cents }) => sum + cents, 0)
    prices.set(previewId, { input, cents: maximumCents })
    const poor = state === 'insufficient_funds'
    return comparisonOutput.preview.parse({
      ...{ previewId: state === 'ready' ? previewId : null, state, reason: null },
      ...{ kind: 'content.comparison', payer: 'wallet', currency: 'EUR', items },
      reused: {
        count: stored,
        oldestAt: stored ? new Date(Date.now() - 3600000).toISOString() : null,
        newestAt: stored ? new Date(Date.now() - 3600000).toISOString() : null,
      },
      ...{ running: [], maximumCents, expectedCents: maximumCents, supplierUsd: null },
      ...{ availableCents: poor ? 2 : 4210, missingCents: poor ? maximumCents - 2 : 0 },
      ...{ budget: null, schedule: null, link: null },
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      comparison: {
        ...{ method: 'model', visibility: true, pages: 10, calls: 3, serpStored: stored > 0 },
        charges: [
          {
            ...{ part: 'serp', payer: 'wallet', currency: 'EUR', maximumCents, maximumUsd: null },
            ...{ availableCents: 4210, lines: [0] },
          },
        ],
        assistants: (input.action === 'start' ? input.assistants : []).map((provider) => ({
          provider,
          state: provider === 'google_ai_overview' ? 'included' : 'buy',
        })),
      },
    })
  }
  const requests = new Map<string, ComparisonView>()
  function answer(op: string, body: Record<string, unknown>) {
    const view = views.find((one) => one.id === body.id || one.number === body.number)
    if (op === 'list') {
      const at = (Number(body.page) - 1) * 25
      const rows = [...views].reverse().map((one) => {
        const { visibility, parts, progress, own, result, entries, chargedCents, ...row } = one
        void [visibility, parts, progress, own, result, entries, chargedCents]
        return row
      })
      return { rows: rows.slice(at, at + 25), total: views.length, visibility: true }
    }
    if (op === 'preview') return preview(body as ComparisonPreview)
    if (op === 'start') {
      // The same request twice is one purchase.
      const known = requests.get(String(body.request))
      if (known) return known
      const input = prices.get(String(body.previewId))?.input
      if (input?.action !== 'start') return undefined
      const made = add(
        {
          ...{ phrase: input.phrase, state: 'queued', finishedAt: null, chargedCents: null },
          ...{ progress: { done: 0, total: 0 }, ownChoice: input.ownChoice },
          ...{ createdAt: Date.now(), assistants: input.assistants },
        },
        null,
      )
      requests.set(String(body.request), made)
      return made
    }
    if (!view) return undefined
    if (op === 'read') return view
    if (op === 'stop')
      return change(view.id, { state: 'stopped', reason: 'stopped', finishedAt: Date.now() })
    if (op === 'retry') return change(view.id, { state: 'asking', finishedAt: null })
    if (op === 'own') return change(view.id, { state: 'matching', finishedAt: null })
    if (op === 'fill') return change(view.id, { entries: body.entries as ComparisonView['entries'] })
    if (op === 'task') return { packageId: randomUUID() }
    if (op === 'remove') {
      views.splice(views.indexOf(view), 1)
      return { removed: true }
    }
    const wanted = body.topics as string[]
    const drafts = view.result?.drafts.filter(({ topic }) => wanted.includes(topic)) ?? []
    const parts = drafts.map(({ parts }) =>
      parts
        .map((part) =>
          'text' in part
            ? part.text
            : 'fact' in part
              ? part.value
              : (view.entries[part.gap] ?? '[' + part.label + ']'),
        )
        .join(''),
    )
    return {
      ...{ title: view.phrase, text: parts.join('\n\n') },
      target: view.own && 'url' in view.own ? view.own.url : null,
      missing: drafts.flatMap(({ topic }) => (view.entries[topic] ? [] : [topic])),
    }
  }
  async function handle(route: Route) {
    const request = route.request()
    const op = new URL(request.url()).pathname.split('/').at(-1) as keyof typeof comparisonOutput
    const body = comparisonWebInput[op].parse(request.postDataJSON()) as Record<string, unknown>
    fake.asked.push({ op, body })
    if (fake.delay) await new Promise((done) => setTimeout(done, fake.delay))
    const headers = { 'X-Crawl-Release': release }
    const fail = (status: number, error: string, more = {}) =>
      route.fulfill({
        status,
        headers: { ...headers, 'content-type': 'application/problem+json' },
        body: JSON.stringify(Problem.parse({ error, requestId: randomUUID(), retry: 'no', ...more })),
      })
    const refused = fake.refuse.get(op)
    if (refused) {
      fake.refuse.delete(op)
      return fail(refused.status, refused.code, refused.more)
    }
    const data = answer(op, body)
    if (!data) return fail(404, 'not_found')
    if (fake.lose.delete(op)) return route.abort('connectionreset')
    return route.fulfill({ headers, json: comparisonOutput[op].parse(data) })
  }
  return Object.assign(fake, { change })
}

// Another area led here: what was looked at stands in the field and nothing is bought.
export async function compareOpened(page: Page, phrase: string | undefined, own?: string) {
  await page.waitForURL(/content\/comparisons(\?|$)/)
  const field = page.getByRole('textbox', { name: 'Suche oder Frage' })
  await field.waitFor()
  if (phrase !== undefined) assert.equal(await field.inputValue(), phrase)
  if (own) await page.locator('.cv-with').getByText(own, { exact: true }).waitFor()
}
