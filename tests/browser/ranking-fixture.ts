import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { BrowserContext, Page, Route } from 'playwright'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { Detail, KeywordRow, Library } from '@crawlfoundry/contracts/keywords'
import {
  BatchOrders,
  ConfirmBatch,
  KeywordOrder,
  KeywordOrders,
  KeywordQuote,
} from '@crawlfoundry/contracts/keyword-orders'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { CompetitorPool, PoolResult } from '@crawlfoundry/contracts/competitors'
import { product } from './product.ts'
import {
  type Body,
  cents,
  day,
  days,
  eurPerUsd,
  now,
  rivals,
  row,
  usdEach,
  words,
} from './ranking-rows.ts'
import { rankings } from './ranking-read-model.ts'

const shots = '.agent-work/staging/rank-design/built/'

// Keyword orders, quotes, detail, lists, import and bulk changes for the same workspace.
function keywords(workspaceId: string, organizationId: string, release: string) {
  const fake = {
    enabled: true,
    // Own provider access: the balance pays nothing, the provider cost is in USD.
    operator: false,
    changeQuote: undefined as ((quote: KeywordQuote) => KeywordQuote) | undefined,
    // The first order of a batch the server refuses.
    refuseFrom: undefined as number | undefined,
    orders: [] as KeywordOrder[],
    quotes: [] as { targets: unknown[]; cents: number }[],
    confirmed: [] as { body: Record<string, unknown>; key: string | null }[],
    imported: [] as Record<string, unknown>[],
    bulk: [] as Record<string, unknown>[],
    searches: [] as Record<string, unknown>[],
    cancelled: [] as string[],
  }
  const quotes = new Map<string, KeywordQuote>()
  function order(id: string, requested: number, state: KeywordOrder['state'], delivered = 0) {
    return KeywordOrder.parse({
      id,
      workspaceId,
      organizationId,
      kind: 'tracking',
      depth: 100,
      channel: 'cloud',
      simulated: false,
      priceVersion: 1,
      state,
      requested,
      cached: 0,
      delivered,
      maximumCents: fake.operator ? 0 : requested * cents,
      chargedCents: state === 'partial' ? (fake.operator ? 0 : delivered * cents) : null,
      ...(fake.operator
        ? {
            channel: 'selfhost',
            externalUsd: (requested * usdEach).toFixed(3),
            actualUsd: state === 'running' ? null : (delivered * usdEach).toFixed(3),
            budget: {
              maximumCents: Math.ceil(requested * usdEach * eurPerUsd * 100 - 1e-6),
              eurPerUsd: String(eurPerUsd),
              usedCents:
                state === 'running' ? null : Math.ceil(delivered * usdEach * eurPerUsd * 100 - 1e-6),
            },
          }
        : {}),
      createdAt: now,
      finishedAt: state === 'partial' ? now : null,
      nextCheckAt: null,
      reducedUrls: false,
    })
  }
  function detail(i: number) {
    const r = row(i, 'desktop')
    const observedAt = now - day
    const position = {
      organic: r.position,
      absolute: r.position,
      url: r.url,
      observedAt,
      depth: 100,
      source: 'manual' as const,
    }
    const results = [
      ...rivals.map((host, k) => ({
        absolute: k + 1,
        organic: k + 1,
        url: `https://${host}/rosen-${words[k]}/`,
        title: host,
      })),
      ...Array.from({ length: 6 }, (_, k) => ({
        absolute: k + 5,
        organic: k + 5,
        url: k === 0 && r.url ? r.url : `https://shop${k}.example/rosen/`,
        title: null,
      })),
    ]
    return Detail.parse({
      workspaceId,
      revision: 1,
      entry: KeywordRow.parse({
        id: r.id,
        phrase: r.phrase,
        market: 'DE',
        language: 'de',
        device: 'desktop',
        location: r.location,
        engine: 'google',
        lists: r.lists,
        topic: null,
        version: 3,
        source: 'manual',
        tracked: true,
        createdAt: now - 60 * day,
        updatedAt: now - day,
        metrics: {
          kind: 'metrics',
          source: 'manual',
          observedAt,
          costCents: 0,
          value: {
            volume: r.volume,
            trend: [],
            difficulty: null,
            cpc: { currency: 'EUR', minor: 85 },
            intent: null,
            competition: null,
          },
        },
        position: r.position ? position : null,
        previous: null,
      }),
      results: {
        kind: 'serp',
        source: 'manual',
        observedAt,
        costCents: 0,
        value: { depth: 10, results },
      },
      history: [],
      metricsHistory: [],
      costCents: 0,
    })
  }
  // A binding tracking quote for these keywords, confirmable like any other.
  function quote(ids: string[], depth: 10 | 100 = 100) {
    const id = randomUUID()
    const usd = ids.length * usdEach * (depth === 10 ? 0.1 : 1)
    const original = KeywordQuote.parse({
      id,
      workspaceId,
      organizationId,
      kind: 'tracking',
      depth,
      channel: 'cloud',
      simulated: false,
      priceVersion: 1,
      maximumCents: fake.operator ? 0 : ids.length * (depth === 10 ? 1 : cents),
      externalUsd: fake.operator ? usd.toFixed(depth === 10 ? 4 : 3) : null,
      ...(fake.operator
        ? {
            channel: 'selfhost',
            availability: {
              checkedAt: now,
              budget: {
                maximumCents: Math.ceil(usd * eurPerUsd * 100 - 1e-6),
                eurPerUsd: String(eurPerUsd),
              },
              availableCents: null,
              giftCents: null,
              reason: null,
            },
          }
        : {}),
      createdAt: now,
      expiresAt: Date.now() + 600000,
      fresh: true,
      items: ids.map((k) => ({ id: k, version: 1, measuredAt: null, unit: k })),
    })
    const value = fake.changeQuote?.(original) ?? original
    quotes.set(id, value)
    fake.quotes.push({
      targets: value.items.map(({ id, version }) => ({ id, version })),
      cents: value.maximumCents,
    })
    return value
  }
  async function handle(route: Route) {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/keywords\//, '')
    const method = request.method()
    const json = (data: unknown) =>
      route.fulfill({ headers: { 'X-Crawl-Release': release }, json: data })
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
    if (path === 'orders' && method === 'GET')
      return json(
        KeywordOrders.parse({
          workspaceId,
          canOrder: fake.enabled,
          enabled: fake.enabled,
          simulated: false,
          orders: fake.orders,
        }),
      )
    // Stopping a run before its request went to the supplier: nothing is charged.
    const cancel = /^orders\/([0-9a-f-]{36})\/cancel$/.exec(path)
    if (cancel && method === 'POST') {
      const stopped = fake.orders.find((o) => o.id === cancel[1])
      if (!stopped) return route.fulfill({ status: 404, json: problemBody('not_found', randomUUID()) })
      fake.cancelled.push(stopped.id)
      fake.orders = fake.orders.map((o) =>
        o === stopped
          ? KeywordOrder.parse({ ...o, state: 'cancelled', canCancel: false, chargedCents: 0 })
          : o,
      )
      return json(
        Cancellation.parse({
          kind: 'keywords',
          id: stopped.id,
          state: 'cancelled',
          cancelled: true,
          chargedCents: 0,
          releasedCents: stopped.maximumCents,
          heldCents: 0,
        }),
      )
    }
    if (path === 'quotes') {
      const targets = body.targets as { id: string; version: number }[]
      return json(
        quote(
          targets.map((t) => t.id),
          body.depth === 10 ? 10 : 100,
        ),
      )
    }
    if (path === 'orders/batch') {
      const key = request.headers()['idempotency-key'] ?? null
      const { orders } = ConfirmBatch.parse(body)
      const accepted = orders.slice(0, fake.refuseFrom).map((entry) => {
        fake.confirmed.push({ body: entry, key })
        const { id, items, depth, maximumCents, externalUsd } = quotes.get(entry.id)!
        return { ...order(id, items.length, 'queued'), depth, maximumCents, externalUsd }
      })
      const open = orders.slice(accepted.length).map(({ id }) => id)
      return json(
        BatchOrders.parse({
          ...{ workspaceId, orders: accepted, state: open.length ? 'partial' : 'accepted' },
          ...(open.length && { open, reason: 'limit_reached' }),
        }),
      )
    }
    if (path === 'orders' && method === 'POST') {
      fake.confirmed.push({ body, key: request.headers()['idempotency-key'] ?? null })
      const offered = quotes.get(String(body.id))
      assert.ok(offered)
      const { id, depth, maximumCents, externalUsd } = offered
      return json({ ...order(id, offered.items.length, 'queued'), depth, maximumCents, externalUsd })
    }
    if (path === 'lists' && method === 'GET')
      return json({
        workspaceId,
        lists: [
          {
            id: '00000000-0000-4000-8000-00000000aaaa',
            name: 'Kern',
            mode: 'manual',
            rules: null,
            color: 'teal',
            icon: 'list',
            count: 7,
            figures: { withVolume: 6, volume: 41000, difficulty: null, topTen: 2 },
            createdAt: now - 9 * day,
            updatedAt: now - day,
          },
          {
            id: '00000000-0000-4000-8000-00000000bbbb',
            name: 'Chancen',
            mode: 'smart',
            rules: { match: 'all', conditions: [{ field: 'data', operator: 'missing' }] },
            color: 'amber',
            icon: 'list',
            count: 12,
            figures: { withVolume: 0, volume: 0, difficulty: null, topTen: 0 },
            createdAt: now - 9 * day,
            updatedAt: now - day,
          },
        ],
      })
    // The keywords of a saved list: seven, two of them tracked, one without volume.
    if (path === 'search') {
      fake.searches.push(body)
      // A device asks for what it watches: twelve keywords, three of them in the list.
      const members = Array.from({ length: !body.device ? 7 : body.listId ? 3 : 12 }, (_, k) => {
        const entry = detail(20 + k).entry
        return { ...entry, tracked: !!body.device || k < 2, metrics: k === 6 ? null : entry.metrics }
      })
      const items = body.tracked === false ? members.filter((m) => !m.tracked) : members
      return json(
        Library.parse({
          workspaceId,
          revision: 1,
          total: items.length,
          tracked: items.filter((m) => m.tracked).length,
          withMetrics: 6,
          withSerp: 0,
          topTen: 0,
          unconfirmed: 0,
          lists: ['Kern'],
          ...(!!body.device && { tags: ['Frühling'] }),
          items,
          page: 1,
          costCents: 0,
        }),
      )
    }
    if (path === 'import') {
      fake.imported.push(body)
      const entries = body.entries as unknown[]
      return json({
        workspaceId,
        ids: entries.map(() => randomUUID()),
        changed: entries.length,
        costCents: 0,
      })
    }
    if (path === 'bulk') {
      fake.bulk.push(body)
      const selection = body.selection as { ids?: string[]; expectedCount?: number }
      const change = body.change as { type: string }
      const ids =
        change.type === 'watchOn'
          ? Array.from({ length: selection.ids?.length ?? selection.expectedCount ?? 0 }, () =>
              randomUUID(),
            )
          : (selection.ids ?? [])
      return json({
        workspaceId,
        ids,
        changed: ids.length,
        costCents: 0,
      })
    }
    if (/^[0-9a-f-]{36}$/.test(path)) return json(detail(parseInt(path.slice(-12), 16)))
    return route.fallback()
  }
  return { fake, order, quote, handle }
}

async function preview(context: BrowserContext, total: () => number, release: string) {
  await context.route('**/api/v1/workspaces/*/automation/preview', (route) =>
    route.fulfill({
      headers: { 'X-Crawl-Release': release },
      json: {
        previewId: randomUUID(),
        expiresAt: Date.now() + 300_000,
        scheduleId: null,
        tool: 'tracking',
        name: 'Rankings',
        scope: null,
        rhythm: null,
        frequency: 'daily',
        chosen: [],
        next: [],
        runs: 365,
        currency: 'EUR',
        paidFrom: 'wallet',
        payer: 'Demo',
        availableCents: 100000,
        expected: {
          perRunCents: total() * cents,
          thisMonthCents: total() * cents,
          runsThisMonth: 1,
          items: total(),
          reusedItems: 0,
          priceVersion: 1,
        },
        limits: {
          perRunCents: 2 * total() * cents,
          perMonthCents: 62 * total() * cents,
          totalCents: 730 * total() * cents,
          maximumRuns: null,
        },
        tightest: null,
        quota: null,
        problems: [],
      },
    }),
  )
}

export const shot = (page: Page, name: string, full = true) =>
  page.screenshot({ path: shots + name + '.png', fullPage: full })
export async function theme(page: Page, dark: boolean) {
  await page.evaluate((d) => {
    document.documentElement.dataset.theme = d ? 'dark' : 'light'
  }, dark)
}
export async function noOverflow(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  assert.ok(overflow <= 1, name + ' overflows by ' + overflow)
}
// Waits until the last request of a path matches, the page sends them asynchronously.
export async function sent(
  requests: { path: string; body: Body }[],
  path: string,
  match: (body: Body) => boolean,
) {
  for (let i = 0; i < 100; i++) {
    const last = requests.findLast((r) => r.path === path)
    if (last && match(last.body)) return last.body
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail(
    'no matching request ' +
      path +
      ': ' +
      JSON.stringify(requests.findLast((r) => r.path === path)?.body),
  )
}
export const periodOf = (requests: { path: string; body: Body }[], path: string) => {
  const last = requests.findLast((r) => r.path === path)
  assert.ok(last, 'no request ' + path)
  return days(last.body.period!).length
}

export async function open() {
  const p = await product()
  const { page, context, site } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const terms = keywords(site.fixture.a, site.fixture.org, release)
  const ranks = rankings(site.fixture.a, release, terms.quote, () => terms.fake.operator)
  await context.route('**/api/v1/workspaces/*/rankings/**', ranks.handle)
  await context.route('**/api/v1/workspaces/*/keywords/**', terms.handle)
  // The competitor pool shared with the competitor analysis: its confirmed
  // hosts are the fixed competitors of this fake.
  await context.route('**/api/v1/workspaces/*/competitors/pool**', (route) => {
    const request = route.request()
    const body = (request.postDataJSON() ?? {}) as { state?: string; domain?: string; label?: string }
    if (request.method() !== 'POST') {
      const host = body.domain!
      ranks.fake.fixed = ranks.fake.fixed.filter((f) => f.host !== host)
      if (request.method() === 'PUT' && body.state === 'confirmed')
        ranks.fake.fixed.push({ host, label: body.label ?? null, createdAt: Date.now() })
      return route.fulfill({
        headers: { 'X-Crawl-Release': release },
        json: PoolResult.parse({ workspaceId: site.fixture.a, entry: null }),
      })
    }
    const state = body.state ?? 'confirmed'
    const entry = (host: string, label: string | null, at: number, confirmed: boolean) => ({
      host,
      label,
      state: confirmed ? 'confirmed' : 'suggested',
      sources: ['tracking'],
      evidence: null,
      createdAt: at,
      updatedAt: at,
      confirmedAt: confirmed ? at : null,
    })
    const confirmed = ranks.fake.fixed.map((f) => entry(f.host, f.label, f.createdAt, true))
    // Every host of the overlap fake that is not fixed waits as a suggestion.
    const open = [...rivals, 'youtube.example', 'pinterest.example', 'forum.example']
      .filter((host) => !ranks.fake.fixed.some((f) => f.host === host))
      .map((host) => entry(host, null, Date.now(), false))
    const items = state === 'confirmed' ? confirmed : state === 'suggested' ? open : []
    const counts = { confirmed: confirmed.length, suggested: open.length, hidden: 0 }
    return route.fulfill({
      headers: { 'X-Crawl-Release': release },
      json: CompetitorPool.parse({
        workspaceId: site.fixture.a,
        state,
        page: 1,
        pageSize: 10,
        total: items.length,
        items,
        counts,
        limit: 10,
        canManage: true,
      }),
    })
  })
  await preview(context, () => ranks.fake.total, release)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  const main = page.getByRole('main')
  const table = main.locator('.rk-table table')
  const url = () => new URL(page.url())
  return { p, ranks, terms, base: site.origin + overview + '/rankings', main, table, url }
}
