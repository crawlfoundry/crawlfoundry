import { randomUUID } from 'node:crypto'
import { contentComparison } from '@crawlfoundry/database'
import { purchaseCommand } from '../../packages/core/src/modules.ts'
import { comparisonId, comparisonRows } from '../capabilities/content.ts'
import { savedStudy } from '../capabilities/competitors.ts'
import type { TestSystem } from '../setup.ts'
import type { Person, Session } from './route-access-fixture.ts'
import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// The two writes stop at missing configuration before any personal data is written.
export const ownAiRoutes = [
  'GET /api/v1/account/chatgpt',
  'POST /api/v1/account/gemini/connect',
  'POST /api/v1/account/starter/code',
]
export const chatgptRoutes = [
  'POST /api/v1/account/chatgpt/connect',
  'POST /api/v1/account/chatgpt/disconnect',
  'GET /api/v1/account/chatgpt/models',
]
export const studyAndComparisonRoutes = (
  readers: readonly Person[],
  editors: readonly Person[],
  managers: readonly Person[],
) => [
  {
    who: readers,
    routes: [
      'POST site/competitors/studies/plan',
      'GET site/competitors/studies/plan',
      'GET site/competitors/studies/notices',
      'GET site/competitors/studies/watch',
      'GET site/competitors/studies',
      'GET site/competitors/studies/:id',
      'GET site/competitors/studies/:id/pages',
      'POST site/documents/comparisons/list',
      'POST site/documents/comparisons/read',
      'POST site/documents/comparisons/draft',
    ],
  },
  {
    who: editors,
    routes: [
      'POST site/competitors/studies',
      'POST site/competitors/studies/watch',
      'POST site/competitors/studies/:id/seen',
      'POST site/competitors/studies/:id/target',
      'POST site/competitors/studies/:id/wording-preview',
      'POST site/competitors/studies/:id/wording-confirm',
      'POST site/competitors/studies/:id/cancel (own)',
      'POST site/documents/comparisons/preview',
      'POST site/documents/comparisons/start',
      'POST site/documents/comparisons/retry',
      'POST site/documents/comparisons/own',
      'POST site/documents/comparisons/fill',
      'POST site/documents/comparisons/task',
      'POST site/documents/comparisons/stop',
    ],
  },
  {
    who: managers,
    routes: ['POST site/competitors/studies/:id/cancel', 'POST site/documents/comparisons/remove'],
  },
]

export function studyRequests(
  { study }: Pick<RouteObjects, 'study'>,
  previewId: string = randomUUID(),
): Record<string, RouteRequest> {
  const { host, period, market } = study.scope
  const place = { market: market.market, language: market.language, device: market.device }
  const query = '?' + new URLSearchParams({ host, ...period, ...place }).toString()
  const at = { id: study.id }
  const id = comparisonId
  const confirm = { request: randomUUID(), previewId, maximumCents: 0 }
  return {
    'POST site/competitors/studies/plan': { body: study.scope },
    'GET site/competitors/studies/plan': { query },
    'GET site/competitors/studies/watch': { query },
    'GET site/competitors/studies': { query: '?' + new URLSearchParams({ host, page: '1' }).toString() },
    'GET site/competitors/studies/:id': { at },
    'GET site/competitors/studies/:id/pages': { at, query: '?page=1&sort=strength&descending=true' },
    'POST site/competitors/studies': { body: { scope: study.scope, requestId: randomUUID() } },
    'POST site/competitors/studies/watch': { body: { scope: study.scope, enabled: true } },
    'POST site/competitors/studies/:id/seen': { at },
    'POST site/competitors/studies/:id/target': { at, body: { idea: 'feature:tables', page: '/' } },
    'POST site/competitors/studies/:id/wording-preview': { at, body: { language: 'de' } },
    'POST site/competitors/studies/:id/wording-confirm': {
      at,
      body: { language: 'de', previewId: randomUUID(), maximumCents: 1, confirmed: true },
    },
    'POST site/competitors/studies/:id/cancel': { at },
    'POST site/competitors/studies/:id/cancel (own)': { at: { id: study.editorId } },
    'POST site/documents/comparisons/list': { body: { page: 1 } },
    'POST site/documents/comparisons/read': { body: { id } },
    'POST site/documents/comparisons/preview': {
      body: {
        action: 'start',
        ...place,
        location: null,
        phrase: 'Gartenhaus',
        assistants: [],
        ownChoice: null,
      },
    },
    'POST site/documents/comparisons/start': { body: confirm },
    'POST site/documents/comparisons/retry': { body: { ...confirm, id, part: randomUUID() } },
    'POST site/documents/comparisons/own': {
      body: { ...confirm, id, url: 'https://garten.example/haus' },
    },
    'POST site/documents/comparisons/fill': { body: { id, entries: { amount: '40 Euro' } } },
    'POST site/documents/comparisons/draft': { body: { id, topics: ['price'] } },
    'POST site/documents/comparisons/task': { body: { id, topic: 'price' } },
    'POST site/documents/comparisons/stop': { body: { id } },
    'POST site/documents/comparisons/remove': { body: { id } },
  }
}

export async function studyObjects(t: TestSystem, people: Record<'owner' | 'editor', Session>) {
  const { a: site, org } = t.fixture
  const { app, admin, worker } = t
  const study = async (owner: Session) =>
    (await savedStudy({ app, admin, worker, site, org, owner })).run
  const mine = await study(people.owner)
  const theirs = await study(people.editor)
  await comparisonRows({ admin, site, owner: people.owner })
  return { id: mine.id, scope: mine.scope, editorId: theirs.id }
}

// An expired preview proves that the request reached the purchase check without buying.
export async function expiredComparisons(
  t: TestSystem,
  sessions: Record<Exclude<Person, 'guest'>, Session>,
) {
  const ids = new Map<Person, string>()
  for (const who of ['owner', 'admin', 'managerAll', 'manager', 'editor'] as const) {
    const id = randomUUID()
    await purchaseCommand('content', t.app, sessions[who], t.fixture.a, (tx, scope) =>
      contentComparison.preview(tx, scope, id, {}, Date.now() + 60000),
    )
    await t.admin.query('UPDATE jobs.comparison_purchase SET expires_at=1 WHERE id=$1', [id])
    ids.set(who, id)
  }
  return ids
}
