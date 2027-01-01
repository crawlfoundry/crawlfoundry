import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import type { Route } from 'playwright'
import { problemBody } from '@crawlfoundry/contracts/errors'

const total = 1000
export const seed = 'e-bike leasing'
export const longSeeds = [
  'beste orte für autofotografie in nordrhein westfalen und umgebung',
  'auto fotospots in düsseldorf und umgebung bei nacht',
  'motorrad fotoshooting im studio oder draußen',
  'oldtimer fotografie preise für sammler',
  'fotograf für sportwagen in der nähe',
  'autofotograf buchen',
]
export const topicIds = Array.from({ length: 8 }, (_, i) => (i + 1).toString(16).padStart(16, 'a'))
export const topicNames = [
  'Leasing Arbeitgeber',
  'Leasing Rechner',
  'Leasing Selbstständige',
  'Leasing Versicherung',
  'Leasing Rückgabe',
  'Leasing Steuer',
  'Leasing Anbieter',
  'Leasing Lastenrad',
]
const words = [
  'rechner',
  'arbeitgeber',
  'steuer',
  'versicherung',
  'rückgabe',
  'anbieter',
  'lastenrad',
  'privat',
]
const questionWords = ['wie', 'was', 'warum', 'wann']
const month = (i: number) => new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 10)

type Row = ReturnType<typeof candidate>
function candidate(i: number) {
  const question = i % 5 === 0 ? questionWords[i % 4]! : null
  const phrase = question
    ? `${question} funktioniert ${seed} ${words[i % 8]} ${i}`
    : `${seed} ${words[i % 8]} ${i}`
  const measured = i < 600
  const volume = Math.round(20000 / (1 + i / 3))
  const sources =
    i % 9 === 0
      ? ['autocomplete', 'fanout']
      : i % 7 === 0
        ? ['search_console', 'autocomplete']
        : i % 3 === 0
          ? ['questions']
          : ['autocomplete']
  return {
    key: phrase,
    phrase,
    words: phrase.split(' ').length,
    question,
    sources,
    provenance: sources.includes('fanout')
      ? [
          { source: sources[0], seed },
          { source: 'fanout', provider: 'openai', model: 'openai/gpt-5-mini' },
          ...(i % 2 ? [] : [{ source: 'fanout_stated', provider: 'google', model: 'gemini-2.5-flash' }]),
        ]
      : [
          // Every other one was seen often and clicked rarely.
          sources[0] === 'search_console'
            ? {
                ...{ source: sources[0], seed, clicks: i % 2 ? 12 : 180 },
                ...{ impressions: 1840, position: 3 + (i % 30) },
              }
            : { source: sources[0], seed },
        ],
    saved: i % 13 === 0,
    metrics: measured
      ? {
          volume,
          difficulty: (i * 7) % 100,
          cpc: { minor: 40 + (i % 200), currency: 'EUR' },
          competition: 30,
          intent: (['informational', 'commercial', 'transactional', 'navigational'] as const)[i % 4],
          trend: Array.from({ length: 12 }, (_, m) => ({
            month: month(m),
            volume: Math.round(volume * (0.7 + ((m * 37 + i) % 10) / 20)),
          })),
          measuredAt: Date.now() - 86400000,
        }
      : null,
    position:
      i % 7 === 0
        ? {
            position: 3 + (i % 30),
            url: 'https://alpenrad.example/leasing/',
            source: 'search_console' as const,
          }
        : null,
    topic: topicIds[i % 8]! as string | null,
    createdAt: Date.now() - i * 1000,
    opportunity: measured ? (i * 13) % 100 : null,
  }
}

type Order = {
  id: string
  run: number
  kind: 'metrics' | 'related' | 'competitor' | 'fanout'
  state: 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'unresolved'
  maximumCents: number
  chargedCents: number | null
  heldCents: number
  heldUntil: number | null
  found: number
  createdAt: number
  acceptedAt: number | null
  finishedAt: number | null
  issue: null | 'busy' | 'limit' | 'unavailable' | 'not_exposed'
  progress?: { done: number; total: number }
}

// One fake backend for the discovery routes, kept in memory for one test.
export function discovery(workspaceId: string, release: string) {
  const rows: Row[] = Array.from({ length: total }, (_, i) => candidate(i))
  const quotes = new Map<string, { kind: Order['kind']; cents: number; keys?: string[] }>()
  const orders: Order[] = []
  const posted: { body: unknown; key: string | null }[] = []
  const suggests: string[] = []
  const saved: unknown[] = []
  const started: unknown[] = []
  const deleted: number[] = []
  const edited: Record<string, unknown>[] = []
  // Name, pin and note of run 7 and its hidden rows, which a person changes.
  const hidden = new Set<string>()
  const shelf: { name: string | null; pinned: boolean; note: string | null } = {
    name: null,
    pinned: false,
    note: null,
  }
  let polls = 0
  let created = false
  const run = () => {
    const measured = rows.filter((r) => r.metrics).length
    return {
      id: '6f1c0b5e-4c1d-4a3a-9a11-3c0e2d1b7a07',
      number: 7,
      workspaceId,
      seeds: limit.seeds,
      ...shelf,
      market: 'DE',
      language: 'de',
      groups: ['base', 'questions'],
      state: polls++ < 1 || topics.collecting ? 'collecting' : 'ready',
      candidates: total,
      hidden: hidden.size,
      measured,
      withVolume: rows.filter((r) => r.metrics?.volume != null).length,
      sources: [
        { source: 'autocomplete', state: 'done', found: 612, done: 40, total: 40, issue: null },
        { source: 'questions', state: 'done', found: 280, done: 12, total: 12, issue: null },
        { source: 'search_console', state: 'done', found: 143, done: 1, total: 1, issue: null },
        { source: 'saved', state: 'done', found: 77, done: 1, total: 1, issue: null },
        { source: 'audit', state: 'partial', found: 12, done: 1, total: 2, issue: 'rate_limited' },
        { source: 'serp_related', state: 'skipped', found: 0, done: 0, total: 0, issue: null },
      ],
      createdAt: Date.now() - 60000,
      updatedAt: Date.now(),
    }
  }
  // The quick filters of the one table, as the server counts them.
  const quick: Record<string, (r: Row) => boolean> = {
    all: () => true,
    questions: (r) => !!r.question,
    fanout: (r) => r.sources.includes('fanout'),
    new: (r) => !r.saved,
    easy: (r) => !!r.metrics && r.metrics.difficulty < 30,
    volume: (r) => !!r.metrics && r.metrics.volume >= 100,
    chances: (r) => !!r.position && r.position.position >= 4 && r.position.position <= 20,
  }
  function page(body: Record<string, unknown>) {
    let list = rows.filter((r) => hidden.has(r.key) === (body.hidden === true))
    const include = (body.include as string[] | undefined) ?? []
    for (const term of include)
      list = list.filter((r) => r.phrase.toLowerCase().includes(term.toLowerCase()))
    const starts = body.starts as string | undefined
    if (starts) list = list.filter((r) => r.phrase.toLowerCase().startsWith(starts.toLowerCase()))
    const cpc = body.cpc as { min?: number; max?: number } | undefined
    if (cpc)
      list = list.filter(
        (r) =>
          r.metrics &&
          r.metrics.cpc.minor >= (cpc.min ?? 0) &&
          r.metrics.cpc.minor <= (cpc.max ?? Infinity),
      )
    const volume = body.volume as { min?: number; max?: number } | undefined
    if (volume)
      list = list.filter(
        (r) =>
          r.metrics &&
          r.metrics.volume >= (volume.min ?? 0) &&
          r.metrics.volume <= (volume.max ?? Infinity),
      )
    const chosen = body.topics as (string | null)[] | undefined
    if (chosen) list = list.filter((r) => chosen.includes(r.topic))
    const sources = body.sources as string[] | undefined
    if (sources) list = list.filter((r) => r.sources.some((s) => sources.includes(s)))
    const difficulty = body.difficulty as { min?: number; max?: number } | undefined
    if (difficulty)
      list = list.filter(
        (r) =>
          r.metrics &&
          r.metrics.difficulty >= (difficulty.min ?? 0) &&
          r.metrics.difficulty <= (difficulty.max ?? 100),
      )
    // Excluded words come last, the page says how many keywords they leave out.
    const without = ((body.exclude as string[] | undefined) ?? []).map((term) => term.toLowerCase())
    const leftOut = (r: Row) => without.some((term) => r.phrase.toLowerCase().includes(term))
    const excluded = list.filter(leftOut)
    list = list.filter((r) => !leftOut(r))
    const sort = (body.sort as string | undefined) ?? 'volume'
    const desc = body.desc !== false
    const value = (r: Row): number | string | null =>
      sort === 'phrase'
        ? r.phrase
        : sort === 'difficulty'
          ? (r.metrics?.difficulty ?? null)
          : sort === 'clicks'
            ? ((r.provenance[0] as { clicks?: number } | undefined)?.clicks ?? null)
            : sort === 'cpc'
              ? (r.metrics?.cpc.minor ?? null)
              : sort === 'position'
                ? (r.position?.position ?? null)
                : (r.metrics?.volume ?? null)
    list = list.toSorted((a, b) => {
      const x = value(a)
      const y = value(b)
      if (x === null || y === null) return Number(x === null) - Number(y === null)
      return (desc ? -1 : 1) * (x < y ? -1 : x > y ? 1 : 0)
    })
    const size = Number(body.pageSize ?? 50)
    const number = Number(body.page ?? 1)
    const words = new Map<string, number>()
    for (const r of list) if (r.question) words.set(r.question, (words.get(r.question) ?? 0) + 1)
    // Counts hold under the column filters, the page shows the chosen quick filter.
    const filtered = list
    const inTab = quick[typeof body.tab === 'string' ? body.tab : 'all']!
    list = list.filter(inTab)
    return {
      run: 7,
      total: list.length,
      page: number,
      pageSize: size,
      rows: list.slice((number - 1) * size, number * size),
      counts: {
        excluded: excluded.filter(inTab).length,
        tabs: Object.fromEntries(
          Object.entries(quick).map(([id, test]) => [id, filtered.filter(test).length]),
        ),
        intents: Object.fromEntries(
          ['informational', 'navigational', 'commercial', 'transactional'].map((intent) => [
            intent,
            filtered.filter((r) => r.metrics?.intent === intent).length,
          ]),
        ),
        sources: Object.fromEntries(
          [
            'autocomplete',
            'questions',
            'search_console',
            'saved',
            'audit',
            'serp_related',
            'related',
            'competitor',
            'fanout',
            'fanout_stated',
            'ai_answers',
            'seed',
          ].map((source) => [source, filtered.filter((r) => r.sources.includes(source)).length]),
        ),
        orders: [],
      },
      terms: [],
      questions: [...words].map(([word, count]) => ({ word, count })),
    }
  }
  type Topic = {
    id: string
    name: string
    count: number
    volume: number | null
    difficulty: number | null
    measured: number
    opportunity: {
      score: number | null
      status: 'high' | 'medium' | 'low' | 'unmeasured'
      next: string
      parts: { volume: number | null; ease: number | null; position: number }
    }
    examples: string[]
    own?: true
  }
  // A test changes them. Their counts follow the rows.
  const topics = {
    fail: false,
    // Free sources still bring keywords.
    collecting: false,
    list: topicIds.map((id, i): Topic => ({
      id,
      name: topicNames[i]!,
      count: 125,
      volume: 42000 - i * 4800,
      difficulty: 12 + i * 10,
      measured: 75,
      opportunity: {
        score: 88 - i * 9,
        status: i < 3 ? 'high' : i < 6 ? 'medium' : 'low',
        next: i < 3 ? 'create_content' : 'plan_content',
        parts: { volume: 80 - i * 6, ease: 85 - i * 9, position: 20 },
      },
      examples: [`${seed} ${words[i]}`],
    })),
  }
  const shownTopics = () => {
    const of = (id: string | null) => rows.filter((r) => r.topic === id && !hidden.has(r.key)).length
    return {
      run: 7,
      unassigned: of(null),
      topics: topics.list
        .map((topic) => ({ ...topic, count: of(topic.id) }))
        .filter((topic) => topic.own || topic.count > 0),
    }
  }
  // An own topic takes the keywords of a filter or of single keys, null gives them back.
  function assign(body: Record<string, unknown>) {
    const keys = body.keys as string[] | undefined
    const list = keys
      ? rows.filter((r) => keys.includes(r.key))
      : page({ ...(body.filter as Record<string, unknown>), pageSize: total }).rows
    const name = body.topic as string | null
    let own = name === null ? undefined : topics.list.find((topic) => topic.name === name)
    if (name !== null && !own) {
      own = {
        ...{ id: createHash('sha256').update(name).digest('hex').slice(0, 16), name, own: true },
        ...{ count: 0, volume: null, difficulty: null, measured: 0, examples: [] },
        opportunity: {
          ...{ score: null, status: 'unmeasured', next: 'load_metrics' },
          parts: { volume: null, ease: null, position: 100 },
        },
      }
      topics.list.push(own)
    }
    for (const row of list) row.topic = own?.id ?? topicIds[rows.indexOf(row) % 8]!
    return { changed: list.length, topic: own ? { id: own.id, name: own.name } : null }
  }
  const models = {
    models: [
      {
        provider: 'openai',
        model: 'gpt-5-mini',
        label: 'ChatGPT',
        maximumCents: 18,
        exposesQueries: true,
        queryOrigin: 'observed',
      },
      {
        provider: 'google',
        model: 'gemini-2.5-flash',
        label: 'Gemini',
        maximumCents: 14,
        exposesQueries: false,
        queryOrigin: 'observed_or_stated',
      },
    ],
  }
  // The organization's default monthly limit. Owners and admins raise it themselves.
  const monthly = {
    scope: 'organization' as const,
    period: 'monthly' as const,
    maximumCents: 5000,
    usedCents: 320,
    canRaise: true,
    resetsAt: Date.UTC(2027, 0, 1),
  }
  const budget = { remainingCents: 4680, limits: [monthly] }
  // tight: the limit is almost used up, so a competitor purchase is blocked.
  // raise: where the server says the limit can be raised.
  const limit = {
    ...{ both: false, pairTight: false, tight: false, unconnected: false, noModels: false, slow: 0 },
    ...{ allTracked: false, seeds: [seed] },
    raise: null as { target: string; revision: number } | null,
  }
  // Purchases of related keywords stay in this state until a test changes it.
  const flow: { related: Partial<Order> | null } = { related: null }
  function quote(body: Record<string, unknown>, preview: boolean) {
    const kind = body.kind as Order['kind']
    const keys = body.keys as string[] | undefined
    // The search terms of a purchase as the server names them: at most 100.
    const wanted = body.filter
      ? rows.map((r) => r.phrase)
      : (keys?.map((k) => rows.find((r) => r.key === k)?.phrase ?? k) ??
        (body.seeds as string[] | undefined) ?? [seed])
    const most = kind === 'fanout' ? (body.scope === 'extended' ? 20 : 60) : 100
    const subjects = wanted.slice(0, most)
    const left = wanted.slice(most)
    const asked = subjects.length * (body.scope === 'extended' ? 3 : 1)
    const requests = 2 * subjects.length + Math.ceil(subjects.length / 20)
    const each = Math.min(100, Math.floor(4000 / requests))
    const cents =
      kind === 'metrics'
        ? keys
          ? Math.max(1, keys.filter((k) => !rows.find((r) => r.key === k)?.metrics).length * 4)
          : 180
        : kind === 'related'
          ? Math.ceil((requests * 0.012 + requests * each * 0.00012) * 92)
          : kind === 'fanout'
            ? asked * 12
            : 150
    const id = preview ? undefined : randomUUID()
    if (id) quotes.set(id, { kind, cents, ...(keys ? { keys } : {}) })
    const over = limit.tight && kind === 'competitor'
    const used = over ? { ...monthly, usedCents: 4900 } : monthly
    const purchased =
      kind === 'metrics'
        ? keys
          ? keys.length
          : total - rows.filter((r) => r.metrics).length
        : kind === 'related'
          ? requests * each
          : kind === 'fanout'
            ? asked * 2
            : 100
    return {
      ...(id && { id }),
      ...(limit.both &&
        preview &&
        kind === 'related' &&
        !body.supplier && {
          comparison: { primary: 'dataforseo', seeds: [seed], skipped: 0, rowCap: 100 },
        }),
      ...(body.supplier === 'seranking' && { supplier: 'seranking' }),
      previewId: createHash('sha256')
        .update(JSON.stringify([body, cents]))
        .digest('hex'),
      run: 7,
      kind,
      reused: kind === 'metrics' && !keys ? 600 : 0,
      purchased,
      subjects: kind === 'related' || kind === 'fanout' ? subjects : [],
      omitted:
        (kind === 'related' || kind === 'fanout') && left.length
          ? { count: left.length, phrases: left.slice(0, 500), reason: 'purchase' }
          : null,
      estimatedCents: kind === 'fanout' ? asked * 2 : null,
      lines:
        kind === 'related'
          ? [
              {
                id: 'relatedKeywords:request',
                quantity: subjects.length,
                unitPrice: '0.012',
                currency: 'USD',
              },
              {
                id: 'relatedKeywords:row',
                quantity: subjects.length * each,
                unitPrice: '0.00012',
                currency: 'USD',
              },
              {
                id: 'keywordSuggestions:request',
                quantity: subjects.length,
                unitPrice: '0.012',
                currency: 'USD',
              },
              {
                id: 'keywordSuggestions:row',
                quantity: subjects.length * each,
                unitPrice: '0.00012',
                currency: 'USD',
              },
              {
                id: 'keywordIdeas:request',
                quantity: Math.ceil(subjects.length / 20),
                unitPrice: '0.012',
                currency: 'USD',
              },
              {
                id: 'keywordIdeas:row',
                quantity: Math.ceil(subjects.length / 20) * each,
                unitPrice: '0.00012',
                currency: 'USD',
              },
            ]
          : kind === 'fanout'
            ? [
                { id: 'openai:gpt-6-luna', quantity: asked, unitPrice: '0.11', currency: 'EUR' },
                { id: 'google:gemini-3.8-flash', quantity: asked, unitPrice: '0.01', currency: 'EUR' },
              ]
            : [{ id: kind, quantity: purchased, unitPrice: '0.0045', currency: 'USD' }],
      maximumCents: cents,
      payer: 'operator',
      walletCents: 0,
      externalUsd: null,
      eurPerUsd: null,
      priceVersion: 1,
      createdAt: Date.now(),
      expiresAt: Date.now() + 600000,
      budget:
        limit.pairTight && body.rowCap
          ? { remainingCents: cents, limits: [] }
          : over
            ? { remainingCents: 100, limits: [used] }
            : budget,
      blocked: over ? 'budget' : null,
      blocking: over ? used : null,
      limit: {
        ...{ scope: 'organization', period: 'monthly', canRaise: true },
        remainingCents: over ? 100 : budget.remainingCents,
        raise:
          over && limit.raise
            ? {
                ...{ ...limit.raise, budgetKind: 'organization', currentCents: 5000 },
                ...{ ceilingCents: null, neededCents: 4900 + cents },
              }
            : null,
      },
    }
  }
  async function handle(route: Route) {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^.*\/keyword-discovery\//, '')
    const method = request.method()
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, headers: { 'X-Crawl-Release': release }, json: data })
    if ((path === 'runs' && method === 'GET') || path === 'runs/list') {
      const item = {
        ...run(),
        spentCents: 182,
        purchases: ['metrics', 'related'],
        sources: [
          { source: 'autocomplete', found: 600 },
          { source: 'search_console', found: 120 },
          { source: 'related', found: 280 },
        ],
      }
      // Eleven older runs, so the list has a second page. One searched for several long keywords,
      // one for another country.
      const older = Array.from({ length: 11 }, (_, i) => ({
        ...item,
        id: crypto.randomUUID(),
        number: 30 - i,
        seeds: i === 1 ? longSeeds : ['dienstrad ' + String(i + 1)],
        market: i === 2 ? 'AT' : 'DE',
        name: null,
        pinned: false,
        note: null,
        state: i === 0 ? 'collecting' : 'ready',
        spentCents: 0,
        purchases: [],
        sources: [{ source: 'autocomplete', found: 40 }],
      }))
      const all = created ? [item, ...older] : []
      const page = Number(body.page ?? 1)
      const pageSize = Number(body.pageSize ?? 20)
      return json({
        workspaceId,
        page,
        pageSize,
        total: all.length,
        runs: all.slice((page - 1) * pageSize, page * pageSize),
      })
    }
    if (path === 'runs' && method === 'POST') {
      created = true
      started.push(body.seeds)
      if (limit.slow) await new Promise((done) => setTimeout(done, limit.slow))
      return json(run())
    }
    if (path === 'runs/7' && method === 'GET') return json(run())
    if (path === 'runs/7/candidates' && method === 'POST') return json(page(body))
    if (path === 'runs/7/topics')
      return topics.fail ? json(problemBody('internal_error', randomUUID()), 500) : json(shownTopics())
    if (path === 'fanout-models') return json(limit.noModels ? { models: [] } : models)
    if (path === 'competitors')
      return json({
        domain: 'alpenrad.example',
        competitors: [
          {
            domain: 'velo-leasing.example',
            label: null,
            origins: ['brain', 'results'],
            keywords: 42,
            shared: 18,
            best: 2,
            analyzedAt: null,
          },
          {
            domain: 'jobrad.example',
            label: null,
            origins: ['ranking'],
            keywords: 30,
            shared: 11,
            best: 1,
            analyzedAt: null,
          },
          ...Array.from({ length: 6 }, (_, i) => ({
            domain: 'mitbewerber-' + String(i + 1) + '.example',
            label: null,
            origins: ['results'],
            keywords: 12 - i,
            shared: 3,
            best: 4 + i,
            analyzedAt: null,
          })),
        ],
      })
    if (path === 'search-console' && limit.unconnected)
      return json({ source: 'none', fetchedAt: null, period: null, queries: 0, top: [], near: [] })
    if (path === 'search-console')
      return json({
        source: 'search_console',
        fetchedAt: Date.now(),
        period: { from: '2026-11-17', to: '2026-12-16' },
        queries: 24,
        top: [
          { phrase: 'e-bike leasing', clicks: 40, impressions: 1200, position: 6.2, page: null },
          { phrase: 'dienstrad leasing', clicks: 12, impressions: 640, position: 9.1, page: null },
          ...Array.from({ length: 21 }, (_, i) => ({
            phrase: 'jobrad ' + words[i % 8] + ' ' + String(i + 1),
            clicks: Math.max(0, 10 - i),
            impressions: 500 - i * 20,
            position: 4 + i,
            page: null,
          })),
        ],
        untracked: limit.allTracked
          ? []
          : Array.from({ length: 12 }, (_, i) => ({
              ...{ phrase: 'lastenrad ' + words[i % 8] + ' ' + String(i + 1), clicks: 12 - i },
              ...{ impressions: 300 - i * 10, position: 5 + i, page: null },
            })),
        near: [
          { phrase: 'e-bike leasing rechner', clicks: 2, impressions: 300, position: 12.4, page: null },
          // Also among the top queries: it appears once.
          { phrase: 'dienstrad leasing', clicks: 12, impressions: 640, position: 9.1, page: null },
        ],
      })
    if (path === 'budget') return json(budget)
    if (path === 'suggest') {
      const phrase = String(body.phrase)
      suggests.push(phrase)
      return json({
        suggestions: [phrase + ' rechner', phrase + ' arbeitgeber', phrase + ' steuer'],
        cached: false,
      })
    }
    if (limit.both && path === 'runs/7/quotes' && body.supplier === 'seranking')
      return json({ error: 'conflict', requestId: randomUUID() }, 409)
    if (path === 'runs/7/preview' || path === 'runs/7/quotes')
      return json(quote(body, path.endsWith('preview')))
    if (path === 'runs/7' && method === 'PATCH') {
      Object.assign(shelf, body)
      return json(run())
    }
    if (path === 'runs/7/candidates' && method === 'PATCH') {
      edited.push(body)
      if (body.topic !== undefined) return json(assign(body))
      const keys = body.keys as string[]
      for (const key of keys)
        if (body.hidden) hidden.add(key)
        else hidden.delete(key)
      return json({ changed: keys.length, topic: null })
    }
    if (path === 'runs/7' && method === 'DELETE') {
      deleted.push(7)
      return json({ deleted: true, trash: '77777777-7777-4777-8777-777777777777' })
    }
    if (path === 'runs/7/price')
      return json({
        kind: 'competitor',
        maximumCents: 150,
        lines: [{ id: 'ranked_keywords', quantity: 500, unitPrice: '0.003', currency: 'USD' }],
        externalUsd: '1.5',
        eurPerUsd: '0.92',
        priceVersion: 1,
        budget,
        blocked: null,
        blocking: null,
      })
    if (path === 'runs/7/detail') {
      const index = rows.findIndex((r) => r.key === body.key)
      const row = rows[index]
      if (!row) return json({ error: 'not_found', requestId: randomUUID() }, 404)
      const position = row.position?.position
      const related = (list: Row[], via: 'seed' | 'topic') =>
        list.slice(0, 4).map((r) => ({
          key: r.key,
          phrase: r.phrase,
          question: r.question,
          volume: r.metrics?.volume ?? null,
          opportunity: r.opportunity,
          via,
        }))
      return json({
        run: 7,
        candidate: row,
        history: position
          ? Array.from({ length: 8 }, (_, i) => ({
              at: Date.now() - (8 - i) * 7 * 86400000,
              position: Math.max(1, position + ((i * 5) % 7) - 3),
              source: 'ranking',
            }))
          : [],
        related: related(
          rows.filter((r) => r.topic === row.topic && r.key !== row.key && !r.question),
          'topic',
        ),
        questions: related(
          rows.filter((r) => r.question && r.key !== row.key),
          'seed',
        ),
      })
    }
    const receipt = /^runs\/7\/orders\/([^/]+)\/receipt$/.exec(path)
    if (receipt) {
      const order = orders.find((o) => o.id === receipt[1])
      if (!order) return json({ error: 'not_found', requestId: randomUUID() }, 404)
      return json({
        id: order.id,
        run: 7,
        kind: order.kind,
        area: order.kind === 'fanout' ? 'ai_answers' : 'keyword_data',
        state: order.state,
        createdAt: order.createdAt,
        acceptedAt: order.acceptedAt,
        finishedAt: order.finishedAt,
        items: [{ id: 'keyword_overview', quantity: 1 }],
        found: order.found,
        currency: 'EUR',
        maximumCents: order.maximumCents,
        chargedCents: order.chargedCents,
        heldCents: order.heldCents,
      })
    }
    if (path === 'runs/7/orders' && method === 'POST') {
      posted.push({ body, key: request.headers()['idempotency-key'] ?? null })
      const q = quotes.get(String(body.id))
      assert.ok(q)
      const order: Order = {
        id: String(body.id),
        run: 7,
        kind: q.kind,
        state: 'queued',
        maximumCents: q.cents,
        chargedCents: null,
        heldCents: 0,
        heldUntil: null,
        found: 0,
        createdAt: Date.now(),
        acceptedAt: Date.now(),
        finishedAt: null,
        issue: null,
      }
      orders.push(order)
      for (const key of q.keys ?? [])
        Object.assign(rows.find((r) => r.key === key) ?? {}, { metrics: candidate(1).metrics })
      return json(order)
    }
    if (path === 'runs/7/orders') {
      // Small orders end without a receipt from the provider: unresolved, held for a day.
      for (const order of orders)
        Object.assign(
          order,
          order.kind === 'related' && flow.related
            ? {
                ...flow.related,
                ...(flow.related.finishedAt === undefined ? {} : { finishedAt: Date.now() }),
              }
            : order.maximumCents < 10
              ? {
                  state: 'unresolved',
                  heldCents: order.maximumCents,
                  heldUntil: Date.now() + 86400000,
                  finishedAt: Date.now(),
                }
              : {
                  state: 'completed',
                  chargedCents: order.maximumCents,
                  found: 1,
                  finishedAt: Date.now(),
                },
        )
      return json({ run: 7, orders })
    }
    if (path === 'runs/7/save') {
      saved.push(body)
      return json({
        // Every match of the filter when no key is named.
        added: (body.keys as string[] | undefined)?.length ?? 1,
        existing: 0,
        skipped: 0,
        reason: null,
        measured: 0,
      })
    }
    if (path === 'runs/7/export')
      return route.fulfill({
        headers: { 'X-Crawl-Release': release, 'content-type': 'text/csv' },
        body: 'keyword\n',
      })
    return json(problemBody('not_found', randomUUID()), 404)
  }
  return {
    ...{ handle, posted, suggests, saved, started, orders, deleted, shelf, limit, flow },
    ...{ rows, topics, edited, page },
  }
}
