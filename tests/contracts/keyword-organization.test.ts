import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BulkResult,
  DeleteListResult,
  DeleteSavedViewResult,
  KeywordLists,
  KeywordMatrix,
  Library,
  ListMutationResult,
  MutationResult,
  SavedViewMutationResult,
  SavedViews,
} from '@crawlfoundry/contracts/keywords'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { local } from '../../tools/local.ts'
import { expectProblem, login } from '../client.ts'
import { featureClient, ok } from '../features.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const

await test('lists, rule-based lists, bulk actions, inline fields, matrix, and saved views work end-to-end', async () => {
  await using site = await local({ worker: false })
  const editor = await featureClient(site, 'editor')
  const manager = await featureClient(site, 'owner')
  const viewer = await featureClient(site, 'reader')
  const stranger = await featureClient(site, 'other')
  const { a, b, c } = site.fixture
  async function sessionHeaders(profile: string) {
    const cookie = await login(site, profile)
    const data = Dashboard.parse(
      await (await fetch(`${site.origin}/api/v1/dashboard`, { headers: { cookie } })).json(),
    )
    return {
      cookie,
      session: data.identity.session,
      access: data.sites.find((row) => row.workspaceId === a)?.accessRevision ?? 'missing',
    }
  }
  const editorAuth = await sessionHeaders('editor')
  const viewerAuth = await sessionHeaders('reader')
  const managerAuth = await sessionHeaders('owner')
  function sendMethod(
    auth: typeof editorAuth,
    method: 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ) {
    return fetch(`${site.origin}/api/v1/workspaces/${a}/${path}`, {
      method,
      headers: {
        cookie: auth.cookie,
        origin: site.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': auth.session,
        'X-Crawl-Access': auth.access,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }
  const now = Date.now() - 60_000

  // 1. Create empty manual list & rule-based smart list.
  const createdManual = ListMutationResult.parse(
    await ok(await editor.call('keywords/lists', { mode: 'manual', name: 'Kampagne Ostern' })),
  )
  assert.equal(createdManual.list.mode, 'manual')
  assert.equal(createdManual.list.count, 0)

  const createdSmart = ListMutationResult.parse(
    await ok(
      await editor.call('keywords/lists', {
        mode: 'smart',
        name: 'Quick Wins',
        rules: {
          match: 'all',
          conditions: [
            { field: 'phrase', operator: 'contains', value: 'rose' },
            { field: 'volume', operator: 'gte', value: 500 },
            { field: 'difficulty', operator: 'lte', value: 40 },
            { field: 'position', operator: 'lte', value: 15 },
            { field: 'intent', operator: 'in', values: ['commercial', 'transactional'] },
            { field: 'origin', operator: 'in', values: ['manual'] },
          ],
        },
      }),
    ),
  )
  assert.equal(createdSmart.list.mode, 'smart')

  // Duplicate list name fails cleanly with 409, reader blocked with 403, foreign tenant 404.
  await expectProblem(
    await editor.call('keywords/lists', { mode: 'manual', name: 'Kampagne Ostern' }),
    409,
  )
  await expectProblem(await viewer.call('keywords/lists', { mode: 'manual', name: 'ReaderDenied' }), 403)
  await expectProblem(
    await stranger.call('keywords/lists', { mode: 'manual', name: 'StrangerDenied' }),
    404,
  )

  // Import 25 keywords (> pageSize 20 -> 2 pages) across two topics + null topic.
  const entries = Array.from({ length: 25 }, (_, i) => ({
    phrase: i < 15 ? `rosen tipp ${i}` : `stauden sorte ${i}`,
    topic: i < 10 ? 'Rosenpflege' : i < 20 ? 'Stauden' : null,
    metrics: {
      kind: 'metrics' as const,
      observedAt: now,
      source: 'manual' as const,
      costCents: 0 as const,
      value: {
        volume: i < 8 ? 1200 : 200,
        difficulty: i < 8 ? 28 : 65,
        competition: null,
        cpc: null,
        intent: i % 2 === 0 ? ('commercial' as const) : ('informational' as const),
        trend: [],
      },
    },
  }))
  const imported = MutationResult.parse(
    await ok(
      await editor.call('keywords/import', {
        ...market,
        source: 'manual',
        list: 'Kampagne Ostern',
        tracked: false,
        maximumCents: 0,
        entries,
      }),
    ),
  )
  assert.equal(imported.changed, 25)

  // Add SERP readings across position buckets: top3 (2), pos4_10 (7), pos11_20 (14), pos21_plus (25).
  const ranks = [2, 7, 14, 25, 2, 7]
  for (let i = 0; i < ranks.length; i++) {
    const id = imported.ids[i]
    const rank = ranks[i]!
    const depth = Math.max(10, rank)
    await ok(
      await editor.call('keywords/readings', {
        id,
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt: now + 1000,
          value: {
            depth,
            results: Array.from({ length: depth }, (_, pos) => ({
              organic: pos + 1,
              absolute: pos + 1,
              title: null,
              url:
                pos + 1 === rank
                  ? `https://garten.example/seite-${i}/`
                  : `https://nachbar.example/p-${pos + 1}/`,
            })),
          },
        },
      }),
    )
  }

  // Verify live list counts in GET /lists: manual = 25, smart "Quick Wins" = indices 0, 2, 4 (even intent=commercial, rose, vol=1200, kd=28, pos<=15).
  const listsRes = KeywordLists.parse(await ok(await viewer.call('keywords/lists')))
  assert.equal(listsRes.lists.find((l) => l.name === 'Kampagne Ostern')?.count, 25)
  assert.equal(listsRes.lists.find((l) => l.name === 'Quick Wins')?.count, 3)

  // Smart list filtering by name AND by listId.
  const smartSearch = Library.parse(
    await ok(
      await viewer.call('keywords/search', {
        page: 1,
        order: 'phrase',
        desc: false,
        list: 'Quick Wins',
      }),
    ),
  )
  assert.equal(smartSearch.total, 3)
  const smartById = Library.parse(
    await ok(
      await viewer.call('keywords/search', {
        page: 1,
        order: 'phrase',
        desc: false,
        listId: createdSmart.list.id,
      }),
    ),
  )
  assert.equal(smartById.total, 3)

  // Adding a manual keyword into a smart list name must fail with 409 conflict.
  await expectProblem(
    await editor.call('keywords/import', {
      ...market,
      source: 'manual',
      list: 'Quick Wins',
      tracked: false,
      maximumCents: 0,
      entries: [{ phrase: 'tulpen neu', topic: null }],
    }),
    409,
  )

  // Rename manual list and verify across pages.
  const renamed = ListMutationResult.parse(
    await ok(
      await sendMethod(editorAuth, 'PATCH', 'keywords/lists/' + createdManual.list.id, {
        name: 'Frühlingsliste',
      }),
    ),
  )
  assert.equal(renamed.list.name, 'Frühlingsliste')
  assert.equal(
    Library.parse(
      await ok(
        await viewer.call('keywords/search', {
          page: 1,
          order: 'phrase',
          desc: false,
          list: 'Frühlingsliste',
        }),
      ),
    ).total,
    25,
  )
  assert.equal(
    Library.parse(
      await ok(
        await viewer.call('keywords/search', {
          page: 1,
          order: 'phrase',
          desc: false,
          list: 'Kampagne Ostern',
        }),
      ),
    ).total,
    0,
  )

  // 2 & 3. Inline targetPage + priority edit via /modify with version check & priority sort.
  const pageOne = Library.parse(
    await ok(await viewer.call('keywords/search', { page: 1, order: 'phrase', desc: false })),
  )
  const firstRow = pageOne.items[0]!
  await ok(
    await editor.call('keywords/modify', {
      targets: [{ id: firstRow.id, version: firstRow.version }],
      change: { type: 'priority', priority: 'high' },
    }),
  )
  // Stale version fails with 409.
  await expectProblem(
    await editor.call('keywords/modify', {
      targets: [{ id: firstRow.id, version: firstRow.version }],
      change: { type: 'targetPage', targetPage: 'https://garten.example/rosen/' },
    }),
    409,
  )
  // Fresh version succeeds for targetPage.
  await ok(
    await editor.call('keywords/modify', {
      targets: [{ id: firstRow.id, version: firstRow.version + 1 }],
      change: { type: 'targetPage', targetPage: 'https://garten.example/rosen/' },
    }),
  )
  const prioHigh = Library.parse(
    await ok(
      await viewer.call('keywords/search', {
        page: 1,
        order: 'priority',
        desc: true,
        priority: 'high',
      }),
    ),
  )
  assert.equal(prioHigh.total, 1)
  assert.equal(prioHigh.items[0]?.targetPage, 'https://garten.example/rosen/')
  assert.equal(prioHigh.items[0]?.priority, 'high')

  // Cross-page / predicate bulk actions on >20 items via POST /bulk.
  const pageTwo = Library.parse(
    await ok(await viewer.call('keywords/search', { page: 2, order: 'phrase', desc: false })),
  )
  const crossPageIds = [pageOne.items[1]!.id, pageTwo.items[0]!.id, pageTwo.items[4]!.id]
  const bulkIdsRes = BulkResult.parse(
    await ok(
      await editor.call('keywords/bulk', {
        selection: { kind: 'ids', ids: crossPageIds },
        change: { type: 'priority', priority: 'medium' },
      }),
    ),
  )
  assert.equal(bulkIdsRes.changed, 3)

  // Predicate bulk topic & targetPage update across ALL matching Stauden keywords.
  const bulkFilterRes = BulkResult.parse(
    await ok(
      await editor.call('keywords/bulk', {
        selection: { kind: 'filter', filter: { topic: 'Stauden' } },
        change: { type: 'targetPage', targetPage: 'https://garten.example/stauden/' },
      }),
    ),
  )
  assert.equal(bulkFilterRes.changed, 10)

  // 5. Matrix view (Topic x Intent and Topic x Position) across all 25 rows.
  const intentMatrix = KeywordMatrix.parse(
    await ok(
      await viewer.call('keywords/matrix', {
        filter: {},
        axis: 'intent',
      }),
    ),
  )
  assert.equal(intentMatrix.total, 25)
  assert.equal(intentMatrix.rows.length, 3) // Rosenpflege, Stauden, null
  assert.equal(intentMatrix.rows.find((r) => r.topic === 'Rosenpflege')?.total, 10)
  assert.equal(intentMatrix.rows.find((r) => r.topic === null)?.total, 5)

  const posMatrix = KeywordMatrix.parse(
    await ok(
      await viewer.call('keywords/matrix', {
        filter: {},
        axis: 'position',
      }),
    ),
  )
  const rosenPos = posMatrix.rows.find((r) => r.topic === 'Rosenpflege')
  assert.equal(rosenPos?.cells.find((c) => c.column === 'top3')?.count, 2)
  assert.equal(rosenPos?.cells.find((c) => c.column === 'pos4_10')?.count, 2)
  assert.equal(rosenPos?.cells.find((c) => c.column === 'pos11_20')?.count, 1)
  assert.equal(rosenPos?.cells.find((c) => c.column === 'pos21_plus')?.count, 1)
  assert.equal(rosenPos?.cells.find((c) => c.column === 'unranked')?.count, 4)

  // Drill-down filter matches unassigned topic + intent.
  assert.equal(
    Library.parse(
      await ok(
        await viewer.call('keywords/search', {
          page: 1,
          order: 'phrase',
          desc: false,
          topicState: 'unassigned',
          intent: 'commercial',
        }),
      ),
    ).total,
    3,
  )

  // 6. Saved Views CRUD + reader restriction.
  const savedView = SavedViewMutationResult.parse(
    await ok(
      await editor.call('keywords/views', {
        name: 'Quick Wins Fokus',
        state: {
          list: 'Quick Wins',
          priority: 'high',
          order: 'volume',
          desc: true,
          columns: 'potenzial',
          mode: 'matrix',
          axis: 'position',
        },
      }),
    ),
  )
  assert.equal(savedView.view.name, 'Quick Wins Fokus')
  assert.equal(SavedViews.parse(await ok(await viewer.call('keywords/views'))).views.length, 1)
  assert.equal(
    SavedViews.parse(await ok(await manager.call('keywords/views', undefined, b))).views.length,
    0,
  )
  await expectProblem(await sendMethod(viewerAuth, 'DELETE', 'keywords/views/' + savedView.view.id), 403)
  const delView = DeleteSavedViewResult.parse(
    await ok(await sendMethod(editorAuth, 'DELETE', 'keywords/views/' + savedView.view.id)),
  )
  assert.equal(delView.deleted, true)

  // Delete manual list leaves keywords intact.
  await expectProblem(
    await sendMethod(editorAuth, 'DELETE', 'keywords/lists/' + createdManual.list.id),
    403,
  )
  const delList = DeleteListResult.parse(
    await ok(await sendMethod(managerAuth, 'DELETE', 'keywords/lists/' + createdManual.list.id)),
  )
  assert.equal(delList.deleted, true)
  assert.equal(
    Library.parse(
      await ok(await viewer.call('keywords/search', { page: 1, order: 'phrase', desc: false })),
    ).total,
    25,
  )

  // Bulk delete > 100 keywords (chunked cleanly via data.erase_keywords): editor denied (403), manager allowed!
  const more = MutationResult.parse(
    await ok(
      await editor.call('keywords/import', {
        ...market,
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries: Array.from({ length: 85 }, (_, i) => ({ phrase: `bulk del ${i}`, topic: 'Clean' })),
      }),
    ),
  )
  assert.equal(more.changed, 85)
  await expectProblem(
    await editor.call('keywords/bulk', {
      selection: { kind: 'filter', filter: {} },
      change: { type: 'delete', confirmed: true },
    }),
    403,
  )
  const bulkDeleted = BulkResult.parse(
    await ok(
      await manager.call('keywords/bulk', {
        selection: { kind: 'filter', filter: {} },
        change: { type: 'delete', confirmed: true },
      }),
    ),
  )
  assert.equal(bulkDeleted.changed, 110)
  assert.equal(
    Library.parse(
      await ok(await viewer.call('keywords/search', { page: 1, order: 'phrase', desc: false })),
    ).total,
    0,
  )
  await expectProblem(await viewer.call('keywords/lists', undefined, c), 404)
})
