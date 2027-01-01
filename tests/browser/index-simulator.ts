import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join, normalize } from 'node:path'
import {
  AccountChange,
  AccountResult,
  AccountState,
  type StoredAppearance,
} from '@crawlfoundry/contracts/account'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  AutomationSchedule,
  CreateScheduleInput,
  NotificationListResponse,
  ScheduleListResponse,
} from '@crawlfoundry/contracts/automation'
import {
  IndexCheck,
  IndexCheckResult,
  IndexCommand,
  IndexExport,
  IndexExportQuery,
  IndexPageDetail,
  IndexPageList,
  IndexPageQuery,
  IndexPageRequest,
  IndexState,
  IndexStatus,
  type IndexFilter,
  type IndexPage,
  type IndexWatch,
} from '@crawlfoundry/contracts/index-monitor'
import { SchedulePreview, SchedulePreviewInput } from '@crawlfoundry/contracts/schedules'
import { SourceState } from '@crawlfoundry/contracts/sources'

// Serves the built web app and answers its calls from memory: no database, no Google.
// Every request is read and every answer checked by the contract of the product.
const day = 86_400_000
const workspaceId = '10000000-0000-4000-8000-000000000001'
const organizationId = '20000000-0000-4000-8000-000000000002'
const sourceId = '30000000-0000-4000-8000-000000000003'
const subject = '40000000-0000-4000-8000-000000000004'
const session = 'a'.repeat(64)
const access = 'b'.repeat(64)
const domain = 'gartenwelt.example'
const pageCount = 48_212

// The frame of the app asks for these. It copes without an answer.
const frame = [
  /^\/organizations\/[0-9a-f-]+(\/header-balance)?$/,
  /^\/access-requests\/notices$/,
  /^\/support$/,
  /^\/capabilities$/,
  /^\/workspaces\/[0-9a-f-]+\/settings\/chat$/,
]

export type Phase = 'offer' | 'first' | 'running' | 'user' | 'access'

const shares: [IndexStatus, number][] = [
  ['indexed', 712],
  ['crawled', 96],
  ['discovered', 54],
  ['canonical', 47],
  ['noindex', 31],
  ['redirect', 26],
  ['unknown', 17],
  ['missing', 11],
  ['robots', 4],
  ['fetch', 2],
]
const areas = ['pflanzen', 'ratgeber', 'werkzeug', 'saatgut', 'terrasse', 'teich'] as const
const names = ['hochbeet', 'lavendel', 'heckenschere', 'tomaten', 'kompost', 'rosen', 'bambus'] as const
// Stable for every run: the same page always has the same numbers.
const roll = (seed: number, size: number) => ((seed * 2_654_435_761) >>> 0) % size

function build(now: number): IndexPage[] {
  return Array.from({ length: pageCount }, (_, i) => {
    let at = roll(i + 1, 1000)
    const status = shares.find(([, share]) => (at -= share) < 0)?.[0] ?? 'indexed'
    const path =
      i === 0
        ? '/'
        : `/${areas[i % areas.length] ?? ''}/${names[i % names.length] ?? ''}-${String(i)}` +
          (i % 97 ? '' : '-mit-besonders-langem-namen-fuer-balkon-und-terrasse-im-halbschatten')
    const impressions = status === 'indexed' ? Math.round(90_000 / (i + 3)) : 0
    const since = now - (1 + roll(i, 26)) * day
    const kind =
      i % 1301 === 5 && status !== 'indexed'
        ? 'dropped'
        : i % 307 === 7 && status === 'indexed'
          ? 'gained'
          : i % 2203 === 9 && status === 'indexed'
            ? 'pending'
            : null
    return {
      id: i + 1,
      path,
      status,
      checkedAt: now - roll(i, 27) * day - 3_600_000,
      crawledAt: status === 'unknown' || status === 'discovered' ? null : now - roll(i, 60) * day,
      clicks: Math.floor(impressions / 24),
      impressions,
      move: kind && {
        kind,
        was: kind === 'gained' ? 'discovered' : 'indexed',
        at: kind === 'pending' ? now - day : since,
      },
    }
  })
}

const matches = (row: IndexPage, filter: IndexFilter, now: number) => {
  const { status, move, age, text } = filter
  if (
    status === 'unchecked'
      ? row.status
      : status === 'excluded' && (!row.status || row.status === 'indexed')
  )
    return false
  if (status && status !== 'unchecked' && status !== 'excluded' && row.status !== status) return false
  if (move && row.move?.kind !== move) return false
  if (age === 'never' && row.checkedAt) return false
  if (age === 'recent' && (!row.checkedAt || row.checkedAt < now - 7 * day)) return false
  if (age === 'older' && (!row.checkedAt || row.checkedAt >= now - 14 * day)) return false
  return !text || row.path.toLowerCase().includes(text.toLowerCase())
}
const count = (rows: IndexPage[]) =>
  IndexStatus.options.flatMap((status) => {
    const found = rows.filter((row) => row.status === status).length
    return found ? [{ status, count: found }] : []
  })

export async function indexSimulator(phase: Phase, options: { dist?: string; canStart?: boolean } = {}) {
  const now = Date.now()
  const dist =
    options.dist ?? process.env.CF_WEB_DIST ?? join(import.meta.dirname, '../../apps/web/dist')
  const shell = await readFile(join(dist, 'index.html'), 'utf8')
  // The app only accepts answers of its own release.
  const release = /name="cf-release" content="([^"]+)"/.exec(shell)?.[1] ?? ''
  const pages = build(now)
  const notificationId = '50000000-0000-4000-8000-000000000005'
  let readAt: number | null = null
  let state = phase
  let used = 1340
  let schedule: AutomationSchedule | undefined
  let refuse: string | undefined
  const calls: { path: string; body: unknown }[] = []
  const unknown = new Set<string>()
  const firstDone = 6120
  // First round: pages after the ones already checked have no status, and nothing can change yet.
  const view = () =>
    state === 'first'
      ? pages.map((row, i) =>
          i < firstDone
            ? { ...row, move: null, checkedAt: now - (i % 3) * day }
            : { ...row, status: null, checkedAt: null, crawledAt: null, move: null },
        )
      : pages

  const watch = (): IndexWatch => {
    const rows = view()
    const checked = rows.filter((row) => row.status)
    const first = state === 'first'
    const length = first ? 3 : 28
    const moves = (kind: string) => count(rows.filter((row) => row.move?.kind === kind))
    return {
      pause: state === 'user' || state === 'access' ? state : null,
      pages: rows.length,
      checked: checked.length,
      skipped: 0,
      round: {
        first,
        done: first ? firstDone : 31_480,
        days: 25,
        endsAt: now + (first ? 22 : 9) * day,
      },
      quota: { used, limit: 2000 },
      statuses: count(checked),
      moves: { dropped: moves('dropped'), gained: moves('gained'), pending: moves('pending') },
      days: Array.from({ length }, (_, i) => ({
        day: new Date(now - (length - 1 - i) * day).toISOString().slice(0, 10),
        gained: first ? 0 : 2 + roll(i + 3, 8),
        dropped: first ? 0 : roll(i + 11, 5),
      })),
    }
  }
  const answer = () =>
    IndexState.parse({
      workspaceId,
      source: sourceId,
      watch: state === 'offer' ? null : watch(),
      offer: state === 'offer' ? { found: 61_340, pages: 50_000, days: 25, limit: 2000 } : null,
    })
  const sorted = (query: IndexPageQuery) => {
    const value = (row: IndexPage) =>
      query.sort === 'path'
        ? row.path
        : query.sort === 'checked'
          ? (row.checkedAt ?? 0)
          : query.sort === 'since'
            ? (row.move?.at ?? 0)
            : row.clicks
    return view()
      .filter((row) => matches(row, query.filter, now))
      .sort((a, b) => {
        const [x, y] = [value(a), value(b)]
        const order = x < y ? -1 : x > y ? 1 : 0
        return (query.descending ? -order : order) || a.id - b.id
      })
  }
  // The language chosen in the account menu, kept like the account keeps it.
  let appearance: StoredAppearance | undefined
  const dashboard = () =>
    Dashboard.parse({
      ...(appearance && { appearance }),
      directory: {
        organizations: [
          {
            organizationId,
            name: 'Gartenwelt',
            accessRevision: access,
            revision: 1,
            role: 'owner',
            scope: 'all',
            level: 'manage',
            billing: true,
            solo: false,
            slug: 'gartenwelt',
          },
        ],
        operator: false,
        canCreate: true,
      },
      orgAccess: access,
      orgRevision: access,
      identity: { subject, name: 'Test', session },
      sites: [
        {
          workspaceId,
          revision: 1,
          accessRevision: access,
          organizationId,
          organization: 'Gartenwelt',
          domain,
          canStart: options.canStart ?? true,
          slug: 'gartenwelt',
          orgSlug: 'gartenwelt',
          indicators: {
            search: {
              management: {
                provider: 'gsc',
                permitted: true,
                restored: false,
                failure: null,
                receivedAt: now,
              },
              fetchedAt: now,
              stale: false,
              current: null,
              previous: null,
            },
          },
          modules: ['googleSearch'],
          canManage: true,
          origin: 'https://' + domain,
          httpReady: false,
          latest: null,
          operations: [],
        },
      ],
    })
  const rows = () => {
    if (!schedule) return []
    const { id, name, state: status, nextRunAt, lastRunAt } = schedule
    return [
      {
        id,
        source: 'automation' as const,
        isLegacy: false,
        workspaceId,
        domain,
        siteLabel: null,
        toolKind: schedule.toolKind,
        name,
        scopeSummary: '',
        rhythmSummary: '',
        timeOfDay: schedule.rhythm.timeOfDay,
        timezone: schedule.rhythm.timezone,
        state: status,
        nextRunAt,
        lastRunAt,
        lastStatus: null,
        estimatedRunCents: 0,
        capPerMonthCents: null,
        monthSpentCents: 0,
        runCount: 0,
        automationSchedule: schedule,
      },
    ]
  }
  const rules = (input: CreateScheduleInput['rules']) =>
    (input ?? []).map((rule) => ({
      ...rule,
      id: randomUUID(),
      scheduleId: schedule?.id ?? randomUUID(),
      threshold: rule.threshold ?? null,
      workspaceId,
      createdAt: now,
      updatedAt: now,
    }))
  const inspection = (url: string, status: IndexStatus) => ({
    url,
    verdict: status === 'indexed' ? 'PASS' : 'NEUTRAL',
    coverage: status === 'indexed' ? 'Submitted and indexed' : 'Crawled - currently not indexed',
    robots: 'ALLOWED',
    indexing: 'INDEXING_ALLOWED',
    fetch: 'SUCCESSFUL',
    crawledAt: now - 2 * day,
    userCanonical: url,
    googleCanonical: url,
    richResults: null,
    amp: null,
    referring: [],
    sitemaps: [],
  })

  function api(path: string, body: unknown): unknown {
    const workspace = '/workspaces/' + workspaceId
    const local = path.startsWith(workspace) ? path.slice(workspace.length) : path
    switch (local) {
      case '/dashboard':
        return dashboard()
      case '/numbers':
        return { runs: [], packages: [], documents: [] }
      case '/resolve':
        return { organizationId, org: 'gartenwelt', workspaceId, ws: 'gartenwelt' }
      case '/sources/googleSearch':
        return SourceState.parse({
          workspaceId,
          feature: 'googleSearch',
          canManage: true,
          canRefresh: true,
          providers: ['gsc'],
          source: {
            id: sourceId,
            provider: 'gsc',
            target: 'sc-domain:' + domain,
            label: domain,
            restored: false,
            createdAt: now - 90 * day,
            attemptedAt: now,
            fetchedAt: now,
            receivedAt: now,
            loading: false,
            failure: null,
            snapshot: null,
          },
          install: null,
        })
      case '/google/sitemaps':
        return {
          source: sourceId,
          workspaceId,
          at: now,
          result: {
            ok: true,
            items: [
              {
                path: `https://${domain}/sitemap.xml`,
                submittedAt: now - 80 * day,
                downloadedAt: now - day,
                pending: false,
                errors: 0,
                warnings: 0,
                pages: pageCount,
              },
            ],
          },
        }
      case '/google-index/state':
        return answer()
      case '/google-index/command': {
        const { action } = IndexCommand.parse(body)
        state = action === 'pause' ? 'user' : action === 'start' ? 'first' : 'running'
        return answer()
      }
      case '/google-index/pages': {
        const query = IndexPageQuery.parse(body)
        const found = sorted(query)
        const from = (query.page - 1) * query.size
        return IndexPageList.parse({
          workspaceId,
          total: found.length,
          page: query.page,
          rows: found.slice(from, from + query.size),
        })
      }
      case '/google-index/rows': {
        const { filter, after } = IndexExportQuery.parse(body)
        const left = view().filter((row) => row.id > after && matches(row, filter, now))
        return IndexExport.parse({
          workspaceId,
          rows: left.slice(0, 1000),
          next: left.length > 1000 ? left[999]?.id : null,
        })
      }
      case '/google-index/page': {
        const { page } = IndexPageRequest.parse(body)
        const row = view()[page - 1]
        if (!row) return undefined
        return IndexPageDetail.parse({
          workspaceId,
          row,
          canonical: row.status === 'canonical' ? `https://${domain}/pflanzen` : null,
          nextAt: now + 6 * day,
          history: [
            ...(row.status && row.checkedAt ? [{ at: row.checkedAt, status: row.status }] : []),
            ...(row.move && row.checkedAt
              ? [{ at: row.checkedAt - 40 * day, status: row.move.was }]
              : []),
          ],
        })
      }
      case '/google-index/check': {
        const { paths } = IndexCheck.parse(body)
        if (refuse) return IndexCheckResult.parse({ ok: false, issue: refuse })
        used += paths.length
        return IndexCheckResult.parse({
          ok: true,
          at: now,
          items: paths.map((url, i) => {
            const status = i % 2 ? 'crawled' : 'indexed'
            return { status, inspection: inspection(url, status) }
          }),
        })
      }
      case '/automation/members':
        return {
          items: [{ userId: subject, name: 'Test', email: 'test@gartenwelt.example', role: 'owner' }],
        }
      case '/automation/notifications':
        return NotificationListResponse.parse({
          unreadCount: readAt === null ? 1 : 0,
          items: [
            {
              id: notificationId,
              workspaceId,
              organizationId,
              domain,
              scheduleId: '60000000-0000-4000-8000-000000000006',
              scheduleName: 'Google-Index',
              toolKind: 'index',
              ruleId: null,
              event: 'threshold_reached',
              title: 'Seiten aus dem Google-Index gefallen',
              message: 'Google zeigt 12 Seiten nicht mehr.',
              detail: null,
              deliveredInApp: true,
              deliveredEmail: false,
              readAt,
              createdAt: now - 3_600_000,
            },
          ],
        })
      case '/automation/notifications/read':
        assert.deepEqual(body, { ids: [notificationId] })
        if (readAt !== null) return { marked: 0 }
        readAt = now
        return { marked: 1 }
      case '/account': {
        const change = body === undefined ? undefined : AccountChange.parse(body)
        if (change) {
          assert(change.action === 'appearance')
          appearance = {
            version: randomUUID(),
            ...(change.appearance && { choice: change.appearance }),
          }
        }
        const account = AccountState.parse({
          ...{ name: 'Test', email: 'test@garten.example', createdAt: now, expiresAt: now + day },
          ...{ otherSessions: 0, passwordEnabled: true, mail: false },
          ...(appearance && { appearance }),
          purchases: { quiet: false, limitCents: 10 },
        })
        return change ? AccountResult.parse({ ok: true, account }) : account
      }
      case '/automation/preview': {
        SchedulePreviewInput.parse(body)
        assert(schedule)
        const { id, name, rhythm } = schedule
        return SchedulePreview.parse({
          ...{ previewId: null, expiresAt: null, scheduleId: id, tool: 'index', name, rhythm },
          ...{ scope: { kind: 'index' }, frequency: rhythm.frequency, chosen: [], runs: null },
          next: [1, 2, 3, 4].map((n) => now + n * day),
          ...{ currency: 'EUR', paidFrom: null, payer: null, availableCents: null, quota: null },
          expected: {
            ...{ perRunCents: 0, thisMonthCents: 0, runsThisMonth: 0, items: 0, reusedItems: 0 },
            priceVersion: null,
          },
          limits: { perRunCents: null, perMonthCents: null, totalCents: null, maximumRuns: null },
          ...{ tightest: null, problems: [] },
        })
      }
      case '/automation/schedules': {
        if (body) {
          const input = CreateScheduleInput.parse(body)
          const id = randomUUID()
          schedule = AutomationSchedule.parse({
            id,
            workspaceId,
            organizationId,
            domain,
            siteLabel: null,
            toolKind: input.toolKind,
            name: input.name,
            scope: input.scope,
            rhythm: input.rhythm,
            state: 'active',
            endsAt: null,
            nextRunAt: now + day,
            lastRunAt: null,
            lastResult: null,
            capPerRunCents: null,
            capPerMonthCents: null,
            monthSpentCents: 0,
            version: 1,
            quotaRef: null,
            estimatedRunCents: 0,
            runCount: 0,
            recentRuns: [],
            rules: rules(input.rules).map((rule) => ({ ...rule, scheduleId: id })),
            createdBy: subject,
            createdByName: 'Test',
            createdAt: now,
            updatedAt: now,
          })
          return schedule
        }
        return ScheduleListResponse.parse({
          items: rows(),
          siteQuota: {
            siteUsedThisMonth: 0,
            sitePlannedThisMonth: 0,
            siteLimit: 100,
            accountUsedThisMonth: 0,
            accountPlannedThisMonth: 0,
            accountLimit: 1000,
          },
        })
      }
      default:
        return local === '/automation/schedules/' + schedule?.id ? schedule : undefined
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    const send = (status: number, type: string, body: string | Buffer) => {
      response.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'X-Crawl-Release': release,
      })
      response.end(body)
    }
    if (!pathname.startsWith('/api/v1/')) {
      const file = normalize(join(dist, pathname))
      if (pathname.startsWith('/assets/') && file.startsWith(normalize(dist))) {
        const type = file.endsWith('.js')
          ? 'text/javascript'
          : file.endsWith('.css')
            ? 'text/css'
            : 'font/woff2'
        send(200, type, await readFile(file))
      } else send(200, 'text/html', shell)
      return
    }
    const path = pathname.slice('/api/v1'.length)
    if (path === '/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      const versions = [{ workspaceId, revision: 1, accessRevision: access }]
      const signal = { type: 'revision', versions, orgAccess: access, orgRevision: access, session }
      response.write(`data: ${JSON.stringify(signal)}\n\n`)
      return
    }
    const parts: Buffer[] = []
    for await (const part of request) parts.push(part as Buffer)
    const text = Buffer.concat(parts).toString('utf8')
    const body: unknown = text ? JSON.parse(text) : undefined
    calls.push({ path, body })
    const value = api(path, body)
    if (value === undefined) {
      if (!frame.some((part) => part.test(path))) unknown.add(path)
      send(
        404,
        'application/problem+json',
        JSON.stringify({ error: 'not_found', requestId: randomUUID() }),
      )
    } else send(200, 'application/json', JSON.stringify(value))
  }
  const failures: unknown[] = []
  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      failures.push(error)
      response.writeHead(500).end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing port')
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    calls,
    failures,
    unknown,
    total: (filter: IndexFilter) => view().filter((row) => matches(row, filter, now)).length,
    schedule: () => schedule,
    refuse: (issue?: string) => (refuse = issue),
    [Symbol.asyncDispose]: async () => {
      server.closeAllConnections()
      await new Promise((done) => server.close(done))
    },
  }
}
