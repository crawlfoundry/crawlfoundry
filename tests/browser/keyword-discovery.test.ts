// Keyword research in the browser against test doubles of the discovery API:
// start, search with live suggestions, tabs, filters, selection, purchase dialog,
// quiet small purchase, detail, saving, keyboard and layout at three widths.
// CF_WEB_DIST serves a separately built web bundle (the shared dist stays untouched).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page, Route } from 'playwright'
import { product } from './product.ts'
import { verifyLayout, accessibility } from './checks.ts'

const shots = '.agent-work/staging/keyword-design/built/'
const total = 1000
const seed = 'e-bike leasing'
const topicIds = Array.from({ length: 8 }, (_, i) => (i + 1).toString(16).padStart(16, 'a'))
const topicNames = [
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
    provenance: [{ source: sources[0], seed }],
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
    topic: topicIds[i % 8]!,
    createdAt: Date.now() - i * 1000,
    opportunity: measured ? (i * 13) % 100 : null,
  }
}

type Order = {
  id: string
  run: number
  kind: 'metrics' | 'related' | 'competitor' | 'fanout'
  state: 'queued' | 'completed' | 'unresolved'
  maximumCents: number
  chargedCents: number | null
  heldCents: number
  heldUntil: number | null
  found: number
  createdAt: number
  acceptedAt: number | null
  finishedAt: number | null
  issue: null
}

// One fake backend for the discovery routes, kept in memory for one test.
function discovery(workspaceId: string, release: string) {
  const rows: Row[] = Array.from({ length: total }, (_, i) => candidate(i))
  const quotes = new Map<string, { kind: Order['kind']; cents: number; keys?: string[] }>()
  const orders: Order[] = []
  const posted: { body: unknown; key: string | null }[] = []
  const suggests: string[] = []
  const saved: unknown[] = []
  const deleted: number[] = []
  let polls = 0
  let created = false
  const run = () => {
    const measured = rows.filter((r) => r.metrics).length
    return {
      id: '6f1c0b5e-4c1d-4a3a-9a11-3c0e2d1b7a07',
      number: 7,
      workspaceId,
      seeds: [seed],
      market: 'DE',
      language: 'de',
      groups: ['base', 'questions'],
      state: polls++ < 1 ? 'collecting' : 'ready',
      candidates: total,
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
  function page(body: Record<string, unknown>) {
    let list = rows
    const tab = body.tab ?? 'all'
    if (tab === 'questions' || body.onlyQuestions) list = list.filter((r) => r.question)
    if (tab === 'fanout') list = list.filter((r) => r.sources.includes('fanout'))
    const include = (body.include as string[] | undefined) ?? []
    for (const term of include)
      list = list.filter((r) => r.phrase.toLowerCase().includes(term.toLowerCase()))
    const questions = body.questions as string[] | undefined
    if (questions) list = list.filter((r) => r.question && questions.includes(r.question))
    const volume = body.volume as { min?: number; max?: number } | undefined
    if (volume)
      list = list.filter(
        (r) =>
          r.metrics &&
          r.metrics.volume >= (volume.min ?? 0) &&
          r.metrics.volume <= (volume.max ?? Infinity),
      )
    if (body.topic) list = list.filter((r) => r.topic === body.topic)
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
    const sort = (body.sort as string | undefined) ?? 'volume'
    const desc = body.desc !== false
    const value = (r: Row): number | string | null =>
      sort === 'phrase'
        ? r.phrase
        : sort === 'difficulty'
          ? (r.metrics?.difficulty ?? null)
          : sort === 'cpc'
            ? (r.metrics?.cpc.minor ?? null)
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
    return {
      run: 7,
      total: list.length,
      page: number,
      pageSize: size,
      rows: list.slice((number - 1) * size, number * size),
      counts: {
        tabs: {
          all: total,
          questions: rows.filter((r) => r.question).length,
          fanout: rows.filter((r) => r.sources.includes('fanout')).length,
          new: 0,
        },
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
            'seed',
          ].map((source) => [source, rows.filter((r) => r.sources.includes(source)).length]),
        ),
        orders: [],
      },
      terms: [],
      questions: [...words].map(([word, count]) => ({ word, count })),
    }
  }
  const topics = {
    run: 7,
    unassigned: 0,
    topics: topicIds.map((id, i) => ({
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
  const fanoutRows = rows.filter((r) => r.sources.includes('fanout')).slice(0, 24)
  const matrix = {
    run: 7,
    models: [
      { provider: 'openai', model: 'gpt-5-mini' },
      { provider: 'google', model: 'gemini-2.5-flash' },
    ],
    prompts: [
      { id: 0, text: 'Lohnt sich E-Bike-Leasing für Angestellte?', seed },
      { id: 1, text: 'Welche Anbieter für E-Bike-Leasing gibt es?', seed },
    ],
    cells: [
      { prompt: 0, model: 0, state: 'ok', queries: 12 },
      { prompt: 0, model: 1, state: 'stated', queries: 8 },
      { prompt: 1, model: 0, state: 'ok', queries: 12 },
      { prompt: 1, model: 1, state: 'stated', queries: 4 },
    ],
    queries: fanoutRows.flatMap((r, i) => [
      {
        key: r.key,
        origin: 'observed',
        query: r.phrase,
        hasVolume: !!r.metrics,
        volume: r.metrics?.volume ?? null,
        seen: [{ prompt: i % 2, model: 0 }],
      },
      ...(i % 3 === 0
        ? [
            {
              key: r.key,
              origin: 'stated',
              query: r.phrase,
              hasVolume: !!r.metrics,
              volume: r.metrics?.volume ?? null,
              seen: [{ prompt: i % 2, model: 1 }],
            },
          ]
        : []),
    ]),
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
  const limit = { tight: false }
  function quote(body: Record<string, unknown>) {
    const kind = body.kind as Order['kind']
    const keys = body.keys as string[] | undefined
    const cents =
      kind === 'metrics'
        ? keys
          ? Math.max(1, keys.filter((k) => !rows.find((r) => r.key === k)?.metrics).length * 4)
          : 180
        : kind === 'related'
          ? 90
          : kind === 'fanout'
            ? 32
            : 150
    const id = randomUUID()
    quotes.set(id, { kind, cents, ...(keys ? { keys } : {}) })
    const over = limit.tight && kind === 'competitor'
    const used = over ? { ...monthly, usedCents: 4900 } : monthly
    const purchased =
      kind === 'metrics' ? (keys ? keys.length : total - rows.filter((r) => r.metrics).length) : 100
    return {
      id,
      run: 7,
      kind,
      reused: kind === 'metrics' && !keys ? 600 : 0,
      purchased,
      subjects:
        kind === 'related' || kind === 'fanout' ? ((body.seeds as string[] | undefined) ?? [seed]) : [],
      lines: [{ id: kind, quantity: purchased, unitPrice: '0.0045', currency: 'USD' }],
      maximumCents: cents,
      payer: 'operator',
      walletCents: 0,
      externalUsd: null,
      eurPerUsd: null,
      priceVersion: 1,
      createdAt: Date.now(),
      expiresAt: Date.now() + 600000,
      budget: over ? { remainingCents: 100, limits: [used] } : budget,
      blocked: over ? 'budget' : null,
      blocking: over ? used : null,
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
      // Eleven older runs, so the list has a second page.
      const older = Array.from({ length: 11 }, (_, i) => ({
        ...item,
        id: crypto.randomUUID(),
        number: 30 - i,
        seeds: ['dienstrad ' + String(i + 1)],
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
      return json(run())
    }
    if (path === 'runs/7' && method === 'GET') return json(run())
    if (path === 'runs/7/candidates') return json(page(body))
    if (path === 'runs/7/topics') return json(topics)
    if (path === 'runs/7/fanout') return json(matrix)
    if (path === 'fanout-models') return json(models)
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
        ],
      })
    if (path === 'search-console')
      return json({
        source: 'search_console',
        fetchedAt: Date.now(),
        period: { from: '2026-11-17', to: '2026-12-16' },
        queries: 3,
        top: [
          { phrase: 'e-bike leasing', clicks: 40, impressions: 1200, position: 6.2, page: null },
          { phrase: 'dienstrad leasing', clicks: 12, impressions: 640, position: 9.1, page: null },
        ],
        near: [
          { phrase: 'e-bike leasing rechner', clicks: 2, impressions: 300, position: 12.4, page: null },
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
    if (path === 'runs/7/quotes') return json(quote(body))
    if (path === 'runs/7' && method === 'DELETE') {
      deleted.push(7)
      return json({ deleted: true })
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
        items: [{ id: 'keyword_overview', quantity: 1, unitPrice: '0.0045', currency: 'USD' }],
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
          order.maximumCents < 10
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
        added: (body.keys as string[]).length,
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
    return json({ type: 'about:blank', title: 'not_found', status: 404, code: 'not_found' }, 404)
  }
  return { handle, posted, suggests, saved, orders, deleted, limit }
}

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: shots + name + '.png',
    fullPage: !/^(detail|purchase|save|receipt|delete|filters|limit|raise|selection)/.test(name),
  })
async function theme(page: Page, dark: boolean) {
  await page.evaluate((d) => {
    document.documentElement.dataset.theme = d ? 'dark' : 'light'
  }, dark)
}

await test('keyword research: search, views, purchases, detail and layout', async () => {
  await using p = await product()
  const { page, context, site, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = discovery(site.fixture.a, release)
  await context.route('**/api/v1/workspaces/*/keyword-discovery/**', fake.handle)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  const base = site.origin + overview + '/keywords'
  const main = page.getByRole('main')

  // Start: cards with free sources and prices, one search line, no budget in the head.
  await page.goto(base)
  await main.getByRole('heading', { name: 'Keyword-Recherche', exact: true }).waitFor()
  const cards = main.locator('.kd-card')
  assert.equal(await cards.count(), 5)
  const heights = await cards.evaluateAll((all) =>
    all.map((c) => Math.round(c.getBoundingClientRect().height)),
  )
  assert.equal(new Set(heights).size, 1, 'cards share one height')
  assert.equal(
    await main
      .locator('.page-heading')
      .getByText(/Budget/)
      .count(),
    0,
  )
  // Without runs the list below the search explains where earlier research appears.
  await main
    .locator('.kd-earlier .kd-start-list')
    .getByRole('button', { name: /dienstrad leasing/ })
    .waitFor()
  await shot(page, 'start-light')

  // Live suggestions: debounced, keyboard operable, the pick starts the search.
  const field = main.getByRole('combobox', { name: 'Suchbegriff' })
  await field.focus()
  await page.keyboard.type('e-bike leas', { delay: 25 })
  const options = page.getByRole('listbox').getByRole('option')
  await options.first().waitFor()
  assert.ok(fake.suggests.length <= 2, 'suggestions wait for a pause: ' + fake.suggests.length)
  assert.equal(await field.getAttribute('aria-expanded'), 'true')
  await page.keyboard.press('ArrowDown')
  assert.equal(await options.first().getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await field.getAttribute('aria-expanded'), 'false')
  await field.fill(seed)
  await page.keyboard.press('Enter')
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/r/7'))

  // Results: flat bar, a real page of 50 of 1,000 rows, sort in the head.
  const table = main.locator('.kd-table table').first()
  await table.locator('tbody tr').nth(49).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 50)
  await main.getByText('1 bis 50 von 1.000').waitFor()
  await main.getByRole('button', { name: /Wettbewerber.*höchstens 1,50 €/ }).waitFor()
  // Own pages link out: a symbol and the path, a new tab, no opener.
  const link = table.locator('a.url-link').first()
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.match((await link.getAttribute('rel')) ?? '', /noopener/)
  assert.equal(await link.getAttribute('title'), 'https://alpenrad.example/leasing/')
  assert.equal((await link.innerText()).trim(), '/leasing/')
  // The cards stay open in a run, the head keeps icons only.
  assert.equal(await main.locator('.kd-card').count(), 5)
  assert.equal(await main.locator('.kd-expand, .kd-collapse, .kd-bar').count(), 0)
  await main.getByRole('button', { name: /400 Keywords ohne Kennzahlen/ }).waitFor()
  const head = main.locator('.page-actions')
  assert.equal(await head.getByRole('combobox').count(), 0)
  assert.equal(await head.getByText('Keyword-Liste prüfen').count(), 0)
  assert.deepEqual(
    await head.locator('.btn').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))),
    ['Datenbank öffnen', 'Recherche #7 löschen'],
  )
  await shot(page, 'results-light')

  // 1,000 rows stay quick: sorting re-renders one page, scrolling has no long tasks.
  const started = Date.now()
  const first = await table.locator('tbody tr').first().innerText()
  await table.getByRole('button', { name: /Schwierigkeit/ }).click()
  await page.waitForURL((url) => url.searchParams.get('sort') === 'difficulty')
  await page.waitForFunction(
    (before) => document.querySelector('.kd-table tbody tr')?.textContent !== before,
    first,
  )
  const sortMs = Date.now() - started
  const scrollLong = await page.evaluate(async () => {
    let long = 0
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) long += entry.duration
    })
    observer.observe({ type: 'longtask', buffered: false })
    for (let y = 0; y < 4000; y += 200) {
      window.scrollTo(0, y)
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    }
    window.scrollTo(0, 0)
    observer.disconnect()
    return long
  })
  console.log('sort ms', sortMs, 'scroll long tasks ms', Math.round(scrollLong))
  assert.ok(sortMs < 2500, 'sort took ' + sortMs)
  // Paging keeps the DOM at one page of rows. Timings depend on machine load and are logged.
  assert.equal(await page.locator('.kd-table tbody tr').count(), 50)

  // Pages: size and page number live in the address.
  const pager = main.getByRole('navigation', { name: 'Seiten' })
  await pager.getByRole('combobox').selectOption('25')
  await page.waitForURL((url) => url.searchParams.get('rows') === '25')
  await main.getByText('1 bis 25 von 1.000').waitFor()
  await pager.getByRole('button', { name: 'Seite 2', exact: true }).click()
  await page.waitForURL((url) => url.searchParams.get('page') === '2')
  await main.getByText('26 bis 50 von 1.000').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 25)
  await page.goBack()
  await page.goBack()
  await page.waitForURL((url) => !url.searchParams.has('rows'))

  // Filters live in the address: quick filters, a condition per column, removable tags.
  const filters = main.locator('.table-filters')
  await filters.getByRole('button', { name: 'Leicht' }).click()
  await page.waitForURL((url) => url.searchParams.get('quick') === 'easy')
  await page.goBack()
  await page.waitForURL((url) => !url.searchParams.has('quick'))
  await filters.getByRole('button', { name: 'Filter', exact: true }).click()
  const volumeFrom = dialog.getByRole('group', { name: 'Volumen' }).getByRole('spinbutton').first()
  await volumeFrom.fill('1000')
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL((url) => url.searchParams.get('volume') === '1000-')
  const tag = filters.locator('.table-tag').first()
  await tag.getByText(/Volumen ≥ 1\.000/).waitFor()
  await filters.getByText(/\d+ Treffer/).waitFor()
  await shot(page, 'filters-light')
  await tag.getByRole('button').click()
  await page.waitForURL((url) => !url.searchParams.has('volume'))

  // Tabs: questions with question words, topics chart, AI searches matrix.
  const tabs = main.locator('nav.tabs')
  await tabs.getByRole('link', { name: /Fragen/ }).click()
  await page.waitForURL((url) => url.searchParams.get('list') === 'questions')
  await main.locator('.kd-words').getByRole('button', { name: /wie/ }).click()
  await page.waitForURL((url) => url.searchParams.get('word') === 'wie')
  await shot(page, 'questions-light')
  await tabs.getByRole('link', { name: /Themen/ }).click()
  await page.waitForURL((url) => url.searchParams.get('list') === 'topics')
  const bubble = main.locator('.kd-bubble').first()
  await bubble.waitFor()
  await bubble.focus()
  await page.keyboard.press('Enter')
  await page.waitForURL((url) => url.searchParams.get('topic') === topicIds[0])
  await shot(page, 'topics-light')
  await theme(page, true)
  await shot(page, 'topics-dark')
  await theme(page, false)
  await tabs.getByRole('link', { name: /KI-Suchanfragen/ }).click()
  await page.waitForURL((url) => url.searchParams.get('list') === 'ai')
  const matrix = main.locator('.kd-matrix')
  await matrix.locator('.kd-mark.observed').first().waitFor()
  assert.ok((await matrix.locator('.kd-mark.stated').count()) > 0)
  await main.locator('.kd-legend').getByText('Vom Modell genannt').waitFor()
  await shot(page, 'ai-light')
  await theme(page, true)
  await shot(page, 'ai-dark')
  await theme(page, false)
  await tabs.getByRole('link', { name: /Alle/ }).click()
  await page.waitForURL((url) => !url.searchParams.has('list'))
  await table.locator('tbody tr').nth(10).waitFor()

  // Selection: the tool row stays where it is, a floating bar holds the actions.
  const checks = table.locator('tbody input[type=checkbox]')
  const toolTop = async () => Math.round((await main.locator('.table-filters').boundingBox())?.y ?? -1)
  const before = await toolTop()
  await checks.nth(0).check()
  await checks.nth(1).check()
  const actions = page.locator('.floating-selection')
  await actions.locator('strong[aria-live]', { hasText: '2 ausgewählt' }).waitFor()
  assert.equal(await main.locator('.table-filters').count(), 1)
  assert.equal(await toolTop(), before)
  assert.equal(await actions.evaluate((e) => getComputedStyle(e).position), 'fixed')
  await actions.getByRole('button', { name: /^Verwandte/ }).waitFor()
  await actions.getByRole('button', { name: 'Kopieren' }).waitFor()
  // One row at every width: what does not fit moves into "more".
  const oneRow = async (label: string) => {
    await page.waitForTimeout(150)
    const box = await actions.boundingBox()
    assert.ok(box && box.height <= 50, label + ': bar is ' + String(box?.height) + 'px high')
    const view = page.viewportSize()!
    assert.ok(box.x >= 0 && box.x + box.width <= view.width, label + ': bar leaves the window')
  }
  for (const width of [1480, 1100]) {
    await page.setViewportSize({ width, height: 940 })
    await oneRow('selection ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await oneRow('selection 1440')
  await shot(page, 'selection-light')
  await theme(page, true)
  await shot(page, 'selection-dark')
  await theme(page, false)
  await page.setViewportSize({ width: 1100, height: 940 })
  await oneRow('selection 1100')
  await shot(page, 'selection-1100-light')
  await page.setViewportSize({ width: 375, height: 812 })
  await oneRow('selection 375')
  await verifyLayout(page, 'selection 375')
  await actions.getByRole('button', { name: 'Weitere Aktionen' }).click()
  const more = actions.getByRole('menu', { name: 'Weitere Aktionen' })
  await more.getByRole('menuitem', { name: 'Exportieren' }).waitFor()
  await shot(page, 'selection-375-light')
  await page.keyboard.press('Escape')
  await more.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1440, height: 940 })
  await verifyLayout(page, 'selection')
  await actions.getByRole('button', { name: 'Liste', exact: true }).click()
  await dialog.getByRole('heading', { name: 'In Liste speichern' }).waitFor()
  await shot(page, 'save-light')
  await dialog
    .getByRole('button', { name: /speichern/ })
    .last()
    .click()
  await main.getByText(/2 Keywords gespeichert/).waitFor()
  assert.equal(fake.saved.length, 1)
  assert.equal(await main.locator('.table-filters').count(), 1)

  // Purchase dialog: product modal with the price on the button.
  await main.getByRole('button', { name: /400 Keywords ohne Kennzahlen/ }).click()
  await dialog.getByText('1,80 €').first().waitFor()
  await shot(page, 'purchase-light')
  await theme(page, true)
  await shot(page, 'purchase-dark')
  await theme(page, false)
  await verifyLayout(page, 'purchase')
  await dialog.getByRole('button', { name: 'Für 1,80 € laden' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(fake.posted.length, 1)
  assert.ok(fake.posted[0]!.key)
  assert.equal((fake.posted[0]!.body as { maximumCents: number }).maximumCents, 180)

  // Detail: two columns, arrows move through the table, a small purchase runs quietly.
  await page.goto(base + '/r/7?sort=phrase&asc=1&rows=100')
  await table.locator('tbody tr').nth(5).waitFor()
  const unmeasured = table
    .locator('tbody tr')
    .filter({ has: page.locator('.kd-open') })
    .first()
  const phrase = (await unmeasured.locator('button.kd-phrase').innerText()).trim()
  await unmeasured.locator('button.kd-phrase').click()
  await dialog.getByRole('heading', { name: phrase }).waitFor()
  await dialog.getByText('Nachfrage').waitFor()
  await dialog.getByText('Deine Website').waitFor()
  await dialog.getByRole('list', { name: 'Fragen dazu' }).getByRole('listitem').first().waitFor()
  await shot(page, 'detail-light')
  await theme(page, true)
  await shot(page, 'detail-dark')
  await theme(page, false)
  await verifyLayout(page, 'detail')
  await accessibility(page)
  await page.keyboard.press('ArrowRight')
  await dialog.getByRole('heading', { name: phrase }).waitFor({ state: 'detached' })
  await page.keyboard.press('ArrowLeft')
  await dialog.getByRole('heading', { name: phrase }).waitFor()
  await dialog.getByRole('button', { name: /Kennzahlen laden · 0,04 €/ }).click()
  await main.getByText(/Ohne Nachfrage gekauft/).waitFor()
  assert.equal(fake.posted.length, 2)
  assert.equal(await page.getByRole('dialog').count(), 0)
  // The provider gave no receipt: the order is unresolved and its maximum stays held.
  const toast = main.locator('.kd-toast')
  await toast.getByText(/Abruf ungeklärt: 0,04\s€ bleiben bis/).waitFor()
  await toast.getByRole('button', { name: 'Beleg' }).click()
  await dialog.getByRole('heading', { name: 'Beleg' }).waitFor()
  await dialog.getByText('Abruf ungeklärt', { exact: true }).waitFor()
  await dialog.getByText('Reserviert', { exact: true }).waitFor()
  // Own provider access: costs are labeled as such, nothing charged yet shows a dash.
  const charged = dialog.locator('.kd-receipt-facts div').filter({ hasText: 'Anbieterkosten' })
  assert.equal((await charged.locator('dd').innerText()).trim(), '–')
  await shot(page, 'receipt-light')
  await verifyLayout(page, 'receipt')
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  await dialog.waitFor({ state: 'detached' })

  // A known position shows its history as a line beside it.
  await page.goto(base + '/r/7')
  await table.locator('tbody tr').first().locator('button.kd-phrase').click()
  await dialog.locator('.kd-curve.position').waitFor()
  await dialog.locator('a.url-link').waitFor()
  await shot(page, 'detail-position-light')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // Layout and accessibility at three widths, light and dark.
  for (const width of [1480, 1100, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'results ' + width)
    if (width === 375) {
      await shot(page, 'results-375-light')
      await theme(page, true)
      await shot(page, 'results-375-dark')
      await theme(page, false)
    }
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await theme(page, true)
  await shot(page, 'results-dark')
  await theme(page, false)
  await accessibility(page)

  // A blocking monthly limit is raised in place by an owner, then the purchase goes on.
  fake.limit.tight = true
  const changes: unknown[] = []
  await context.route('**/api/v1/organizations/*/change', async (route) => {
    changes.push(route.request().postDataJSON())
    fake.limit.tight = false
    await route.continue()
  })
  await main.getByRole('button', { name: /Wettbewerber.*höchstens/ }).click()
  const rival = dialog.getByRole('combobox', { name: 'Domain des Wettbewerbers' })
  await rival.fill('velo')
  await page.getByRole('listbox').getByRole('option', { name: 'velo-leasing.example' }).click()
  assert.equal(await rival.inputValue(), 'velo-leasing.example')
  await dialog.getByText(/Es greift die Monatsgrenze der Organisation/).waitFor()
  await dialog.locator('.kd-price').getByText('Anbieterkosten, eigener Zugang').waitFor()
  await shot(page, 'limit-light')
  await dialog.getByRole('button', { name: 'Grenze erhöhen' }).click()
  const amount = dialog.getByLabel('Neue Grenze in Euro')
  assert.equal(await amount.inputValue(), '51')
  await amount.fill('80')
  await dialog.getByText(/Damit ist der Kauf über 1,50\s€ gedeckt/).waitFor()
  await shot(page, 'raise-light')
  await dialog.getByRole('button', { name: 'Grenze speichern' }).click()
  await dialog.getByRole('button', { name: /Für 1,50\s€ laden/ }).waitFor()
  assert.deepEqual(changes, [
    {
      revision: changes.length ? (changes[0] as { revision: number }).revision : 0,
      change: { action: 'monthlyLimit', maximumCents: 8000 },
    },
  ])
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // The start page lists earlier runs, a row opens its run, the head leads back.
  await main.getByRole('link', { name: 'Alle Recherchen' }).click()
  await page.waitForURL((url) => url.pathname.endsWith('/keywords'))
  const earlier = main.locator('.kd-earlier')
  await earlier.getByText('#7', { exact: false }).waitFor()
  // Amount, purchase kinds and sources per row, the running one marked, paged on the server.
  await earlier.getByText('1,82 €').waitFor()
  await earlier.getByRole('img', { name: 'Gekauft: Verwandte' }).first().waitFor()
  await earlier.getByText('läuft').waitFor()
  assert.equal(await earlier.locator('.kd-run-list li').count(), 10)
  await earlier.getByRole('button', { name: /Nächste|Weiter/ }).click()
  await earlier.getByText('dienstrad 11').waitFor()
  assert.equal(await earlier.locator('.kd-run-list li').count(), 2)
  await earlier.getByRole('button', { name: /Vorherige|Zurück/ }).click()
  await earlier.getByText('#7', { exact: false }).waitFor()
  await shot(page, 'runs-light')
  await theme(page, true)
  await shot(page, 'runs-dark')
  await theme(page, false)
  await page.setViewportSize({ width: 375, height: 812 })
  await verifyLayout(page, 'runs 375')
  await page.setViewportSize({ width: 1440, height: 940 })
  await earlier.getByRole('link').first().click()
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/r/7'))

  // Deleting a run asks in a modal and returns to a new search.
  await main.getByRole('button', { name: 'Recherche #7 löschen' }).click()
  await dialog.getByRole('heading', { name: 'Recherche #7 löschen?' }).waitFor()
  await shot(page, 'delete-light')
  await dialog.getByRole('button', { name: 'Endgültig löschen' }).click()
  await page.waitForURL((url) => url.pathname.endsWith('/keywords'))
  assert.deepEqual(fake.deleted, [7])
  p.clean()
})
