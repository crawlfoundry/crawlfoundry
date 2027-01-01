import { randomUUID } from 'node:crypto'
import { chatTiers } from '@crawlfoundry/core/providers'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { RouteObjects } from './route-access-objects.ts'
import { areaRequests } from './route-access-area.ts'
import { auditRequests } from './route-access-audit.ts'
import { automationRequests } from './route-access-automation.ts'
import { chatRequests } from './route-access-chat.ts'
import { companyRequests } from './route-access-company.ts'
import { contentRequests } from './route-access-content.ts'
import { evaluationRequests } from './route-access-evaluations.ts'
import { indexRequests } from './route-access-index.ts'
import { keywordPurchases } from './route-access-keywords.ts'
import { boardRequests, signupRequests } from './route-access-signup.ts'
import { reportRequests } from './route-access-reports.ts'
import { resultRequests } from './route-access-results.ts'
import { studyRequests } from './route-access-study.ts'
import { taskRequests } from './route-access-tasks.ts'
import { visibilityRequests } from './route-access-visibility.ts'

// Valid bodies reach the access check. `at` overrides path parameters from the fixture.
export type RouteRequest = {
  at?: Record<string, string>
  // Another website of the organization, for routes that need another kind of website.
  site?: WorkspaceId
  query?: string
  body?: unknown
  // Writes in several steps that build on each other, so nothing of it is rolled back.
  kept?: true
  // A return from another service or a public form carries no page headers.
  bare?: true
  // Paths below an organization whose handler checks the stamp of a website, and the reverse.
  headers?: Record<string, string>
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const hex = 'a'.repeat(64)
const ticket = 'A'.repeat(43)
const absent = randomUUID()

export function requests(x: RouteObjects, port = 587): Record<string, RouteRequest> {
  const mail = {
    version: 0,
    host: 'mail.example',
    port,
    security: 'starttls',
    username: null,
    sender: 'seo@example.com',
  }
  const period = { from: day(-29), to: day(-1) }
  const market = {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    engine: 'google',
  }
  const domain = 'garten.example'
  const rival = 'shop.example'
  const rules = { match: 'all', conditions: [{ field: 'phrase', operator: 'contains', value: 'beet' }] }
  const selection = { from: day(0), to: day(0), kind: 'domainSnapshot', domain, market, page: 1 }
  const suggestion = { language: 'de', market: 'DE', phrase: 'hochbeet', vertical: 'web' }
  const reader = {
    role: 'member',
    level: 'read',
    scope: 'site',
    targets: [x.workspaceId],
    billing: false,
  }
  const agent = {
    agentId: randomUUID(),
    type: 'watcher',
    workspaceId: null,
    name: null,
    instructions: '',
    workTypes: [],
    pace: 'daily',
    state: 'active',
    budgetCents: 100,
    model: { policy: 'auto' },
  }
  const connection = {
    installationId: 23,
    repositoryId: 84,
    owner: 'studio',
    repo: 'site',
    root: 'web',
    baseBranch: 'main',
    access: 'read',
    action: 'connect',
    revision: 1,
  }
  const viewState = { order: 'phrase', desc: false, columns: 'standard' }
  const discovery = { number: x.runNumber, id: x.discoveryOrderId }
  const metrics = { kind: 'metrics', keys: [x.candidateKey] }
  const doc = { id: x.reportId }
  const google = { provider: 'gsc', account: x.googleId }
  const authorize =
    '?' +
    new URLSearchParams({
      client_id: x.clientId,
      redirect_uri: 'http://127.0.0.1:3999/callback',
      response_type: 'code',
      code_challenge: ticket,
      code_challenge_method: 'S256',
      resource: 'http://127.0.0.1:3100/mcp',
      scope: 'audit:read',
      state: 'x',
    }).toString()
  return {
    'GET /displays/compact/:name': { at: { name: 'chart' } },
    'GET /assets/*': { at: { '*': 'app.js' } },
    'GET /*': { at: { '*': '' } },
    ...signupRequests(x),
    ...boardRequests(),
    ...auditRequests(x),
    ...automationRequests(x),
    ...indexRequests(x),
    ...taskRequests(x),
    ...reportRequests(x, period),
    // Organization
    'POST team/chat-settings': {
      body: {
        ...chatTiers,
        revision: x.revision,
        enabled: false,
        retentionDays: 90,
        conversationCents: 100,
        organizationMonthlyCents: 2000,
      },
    },
    'POST team/connection-overview': { body: {} },
    'POST team/site-handovers': { body: { revision: x.revision, change: { action: 'list' } } },
    'POST team/billing-report': {
      body: { customerId: x.customerId, month: day(0).slice(0, 7), markupBps: 0 },
    },
    'GET team/checkouts/:page': { at: { page: '1' } },
    'POST team/checkouts': {
      body: { id: absent, version: 1, confirmed: true, action: 'requestRefund', netCents: 100 },
    },
    'POST team/spending': { body: { zone: 'UTC' } },
    'POST team/spending/overview': { body: { zone: 'UTC', period, group: 'customer' } },
    'POST team/spending/jobs': {
      body: { zone: 'UTC', asOf: Date.now(), sort: 'time', descending: true, page: 1, size: 10 },
    },
    'POST team/activity/overview': { body: { zone: 'UTC', period: 30 } },
    'POST team/activity/days': { body: { zone: 'UTC', period: 30 } },
    'GET team/payments/page/:page': { at: { page: '1' } },
    'GET team/invoices/page/:page': { at: { page: '1' } },
    'POST team/invoices': { body: { action: 'resend', id: absent } },
    'GET team/invoices/:id/file': { at: { id: x.invoiceId } },
    'POST team/payments': {
      body: {
        requestId: randomUUID(),
        accountId: absent,
        netCents: 1000,
        grossCents: null,
        business: true,
        locale: 'de',
      },
    },
    'POST team/payments/:id/check': { at: { id: x.purchaseId } },
    'POST team/payments/:id/document': { at: { id: x.purchaseId } },
    'POST team/payments/:id/refund': { at: { id: absent }, body: { version: 1, netCents: 100 } },
    'POST /api/payments/:address': { bare: true, at: { address: absent } },
    'POST /api/v1/operator/payments/check': {
      body: { provider: 'polar', mode: 'test', version: 0, id: absent },
    },
    'POST /api/v1/operator/payments/account': {
      body: { provider: 'polar', mode: 'test', version: 0, id: absent, enable: false },
    },
    'POST /api/v1/operator/payments/command': { body: { action: 'approveSales', note: null } },
    'POST /api/v1/operator/payments/transfer-quote': {
      body: { organizationId: x.organizationId, netCents: 1000 },
    },
    'POST /api/v1/operator/payments/transfer': {
      body: {
        organizationId: x.organizationId,
        requestId: randomUUID(),
        netCents: 1000,
        grossCents: 1190,
        reference: 'Überweisung 1',
        paidAt: Date.now() - 1000,
        note: 'Eingang',
      },
    },
    'POST team/timeline': { body: { category: 'all' } },
    'GET team/activity/:page': { at: { page: '1' } },
    'POST team/change': { body: { revision: x.revision, change: { action: 'rename', name: 'Neu' } } },
    'POST team/closures/preview': { body: { kind: 'site', target: x.workspaceId } },
    'POST team/closures/preview (organization)': {
      body: { kind: 'organization', target: x.organizationId },
    },
    'POST team/closures': {
      body: {
        revision: x.revision,
        change: { action: 'archive', kind: 'site', target: x.workspaceId },
      },
    },
    'POST team/closures (delete)': {
      body: {
        revision: x.revision,
        change: { action: 'delete', kind: 'site', target: x.workspaceId, confirm: 'falsch.example' },
      },
    },
    'POST team/closures (organization)': {
      body: {
        revision: x.revision,
        change: { action: 'archive', kind: 'organization', target: x.organizationId },
      },
    },
    'POST team/change (invite)': {
      body: {
        revision: x.revision,
        change: { action: 'invite', email: 'neu@example.com', permission: reader },
      },
    },
    'POST /api/v1/organizations': { body: { name: 'Zweite', domain: 'zweite.example' } },
    'POST /api/v1/operator/organizations': { body: { enabled: true } },
    'POST /api/v1/invitations/preview': { body: { token: x.invitation }, bare: true },
    'POST /api/v1/invitations/accept': { body: { token: x.invitation } },
    'POST /api/v1/invitations/register': {
      body: { token: x.newInvitation, name: 'Kim Neu', password: 'Ein langes Kennwort 7' },
      bare: true,
    },
    'POST team/access-requests': { body: { target: { kind: 'all' }, level: 'manage' } },
    'POST team/access-requests/contact': { body: { target: { kind: 'all' }, level: 'manage' } },
    'POST team/access-requests/:requestId/decision': {
      at: { requestId: x.accessRequestId },
      body: { decision: 'decline' },
    },
    'POST team/spending/requests': { body: { maximumCents: 2_000_000 } },
    'POST team/spending/requests/:requestId/decision': {
      at: { requestId: x.spendingRequestId },
      body: { decision: 'decline' },
    },
    'POST /api/v1/access-requests/notices/read': { body: { ids: [absent] } },
    'POST team/shared-reports/browse': { body: { page: 1 } },
    'GET team/shared-reports/:key': { at: { key: x.sharedKey } },
    'POST team/shared-reports/:key/reply': { at: { key: x.sharedKey }, body: { kind: 'approve' } },
    'POST site/report-release/answers': { body: { ids: [x.reportId] } },
    'POST team/slug': { body: { slug: 'neue-adresse' } },
    // Reports
    'GET site/report-release/:id/preview': { at: doc },
    'POST site/report-release': {
      body: {
        id: x.reportId,
        version: x.reportVersion,
        siteRevision: x.siteRevision,
        action: 'release',
        confirmed: true,
      },
    },
    'GET site/report-release/:id': { at: doc },
    'POST site/report-schedules': {
      body: { id: x.freshReportId, version: null, action: 'save', cadence: 'monthly', day: 1 },
    },
    'GET site/report-schedules/:id': { at: doc },
    'GET site/report-links/:id': { at: doc },
    'POST site/report-links/:id': { at: doc, body: { expiry: '30d', confirmed: true } },
    'POST site/report-links/:id/revoke/:link': { at: { ...doc, link: x.linkId } },
    'POST site/report-delivery/brand': {
      body: { scope: 'site', version: 0, brand: null, senderName: null, replyTo: null },
    },
    'POST site/report-delivery/activity': { body: { ids: [x.reportId] } },
    'POST site/report-delivery/send/:id': {
      at: doc,
      body: { recipients: ['kundin@example.com'], expiry: '30d', confirmed: true },
    },
    'GET site/report-delivery/plan/:id': { at: doc },
    'POST site/report-delivery/plan/:id': { at: doc, body: { version: 0, recipients: [], note: null } },
    'POST /api/v1/public/reports': { body: { id: x.linkId, secret: x.publicSecret }, bare: true },
    // Addresses and account
    'POST /api/v1/account/ai-payer': { body: { way: null } },
    'POST /api/v1/account/gemini/connect': { body: { key: 'x'.repeat(32), model: 'gemini-invalid' } },
    'POST /api/v1/account/gemini/disconnect': { body: {} },
    'POST /api/v1/account/chatgpt/connect': { body: {} },
    'POST /api/v1/account/chatgpt/disconnect': { body: {} },
    'POST /api/v1/account/starter': { body: { action: 'remove', id: absent } },
    'POST /api/v1/account/starter/code': { body: {} },
    'POST /api/v1/starter/pair': { body: { platform: 'linux', release: 1, keyHash: '0'.repeat(64) } },
    'POST /api/v1/starter/messages': { body: { op: 'wait', problem: null } },
    'GET /api/v1/resolve': { query: '?org=' + x.orgSlug },
    'POST site/slug': { body: { slug: 'neuer-garten' } },
    'POST /api/v1/account': { body: { action: 'profile', name: 'Neuer Name' } },
    'POST /api/v1/account/closure': { body: { action: 'restore' } },
    'POST /api/v1/email-change': { body: { token: ticket }, bare: true },
    'POST /api/v1/password-reset': {
      body: { token: ticket, password: 'Ein langes Kennwort 7' },
      bare: true,
    },
    // Audits and tasks from audits
    'GET /api/v1/dashboard/states': { query: '?view=' + hex },
    'POST site/runs/:runId/cancel': { at: { runId: x.operationId }, body: { confirmed: true } },
    'POST team/runs/:runId/cancel': { at: { runId: x.operationId }, body: { confirmed: true } },
    'POST /api/v1/dashboard/jobs': { body: { view: hex, history: false } },
    'POST /api/v1/dashboard/orders': { body: { view: hex } },
    'POST /api/v1/dashboard/orders/attention': { body: { view: hex } },
    'GET site/audits/:beforeAuditId/compare/:afterAuditId': {
      at: { beforeAuditId: x.previousAuditId, afterAuditId: x.auditId },
    },
    'GET site/work-packages/:packageId': { at: { packageId: x.findingId } },
    'POST site/work-packages/:packageId/data': {
      at: { packageId: x.dataPackageId },
      body: { action: 'declined', revision: 1 },
    },
    'POST site/work-packages/search': {
      body: {
        key: x.searchKey,
        span: 30,
        period: x.searchPeriod,
        selection: { group: 'page', index: 0, snapshotAt: 2 },
      },
    },
    'POST site/tasks/page-suggestions': { body: { text: 'Rosen pflegen' } },
    'POST site/tasks': {
      body: { from: 'finding', finding: { auditId: x.auditId, urlId: x.urlId, rule: x.rule } },
    },
    'POST site/work-packages': { body: { auditId: x.auditId, urlId: x.urlId, rule: x.rule } },
    'POST site/work-packages/:packageId/decision': { body: { decision: 'declined' } },
    'POST site/sample': { body: { field: 'title', value: 'Neuer Titel' } },
    'POST site/operations/:operationId/cancel': { body: { confirmed: true } },
    'POST site/imports': {
      site: x.uploadSite,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { mode: 'export', pageLimit: 1, files: [{ path: '/', html: '<title>Neu</title>' }] },
    },
    'POST site/crawls': {
      headers: { 'Idempotency-Key': randomUUID() },
      body: { pageLimit: 1, crawl: 'list', urls: ['/'] },
    },
    'POST site/audits': {
      headers: { 'Idempotency-Key': randomUUID() },
      body: { mode: 'sample', pageLimit: 3 },
    },
    'GET site/audits/:auditId/insights': { query: '?part=overview' },
    'GET site/audit-stats': { query: '?part=series' },
    'POST site/work-packages/data': { body: {} },
    'GET site/audit-crawl-log': { query: '?part=history' },
    'GET site/audits/:auditId/urls/:urlId/images/:index': { at: { index: '0' } },
    'GET site/audits/:auditId/performance': { query: '?part=summary' },
    'PUT site/audit-performance': { body: { labPages: 5 } },
    // Settings
    'POST site/settings': {
      body: {
        name: 'Garten',
        market: 'DE',
        language: 'de',
        pageLimit: 25,
        crawl: { rendering: 'auto', maxDepth: null, exclude: [] },
        revision: x.settingsRevision,
      },
    },
    'POST site/settings/sites': {
      body: { organizationId: x.organizationId, domain: 'neu.example', confirmed: true },
    },
    'POST site/settings/connections/remove': {
      body: { kind: 'website', feature: 'monitoring', id: x.sourceId },
    },
    'POST site/settings/modules': {
      body: { feature: 'content', level: 'organization', enabled: true, version: 0 },
    },
    'POST site/settings/overview': { body: { hide: [], show: ['audit'] } },
    'POST site/settings/readers': {
      body: {
        requestId: randomUUID(),
        client: 'reader',
        kind: 'api',
        domain,
        scope: 'audit:read',
        confirmed: true,
      },
    },
    'POST site/settings/readers/revoke': { body: { id: x.readerId } },
    // Keywords
    ...keywordPurchases(x),
    'GET site/keywords/places': { query: '?market=DE&for=results&q=Muster' },
    'POST site/keywords/places': { body: { market: 'DE' } },
    'GET site/keywords/businesses': {},
    'POST site/keywords/businesses/locations': { body: { q: '51.25, 6.98' } },
    'POST site/keywords/businesses/resolve': { body: { reference: '12345' } },
    'POST site/keywords/businesses': {
      body: {
        action: 'save',
        cid: '1234567890',
        placeId: null,
        name: 'Musterladen',
        address: null,
        position: null,
      },
    },
    'GET site/keywords/businesses/runs/:schedule': { at: { schedule: x.mapsScheduleId } },
    'POST site/keywords/local-volume/quotes': {
      body: {
        ...{ market: 'DE', language: 'de', place: 1004234, refresh: false },
        source: { kind: 'phrases', phrases: ['neu'] },
      },
    },
    'POST site/keywords/local-volume/orders': { body: x.localVolumeQuote },
    'POST site/keywords/local-volume/orders/:orderId/cancel': { at: { orderId: x.localVolumeOrderId } },
    'POST site/keywords/local-volume/orders/:orderId/cancel (own)': {
      at: { orderId: x.editorVolumeOrderId },
    },
    'POST site/keywords/orders/:orderId/cancel': { at: { orderId: x.keywordOrderId } },
    'POST site/keywords/orders/:orderId/cancel (own)': { at: { orderId: x.editorOrderId } },
    'POST site/keywords/compare': {
      body: {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        location: null,
        domains: [rival],
        page: 1,
      },
    },
    'POST site/keywords/lookup': { body: { ...market, phrases: ['hochbeet'] } },
    'POST site/keywords/results': {
      body: {
        id: x.keywordId,
        version: x.keywordVersion,
        observedAt: x.observedAt,
        source: 'manual',
        minimumDepth: 1,
      },
    },
    ...chatRequests(absent),
    'POST site/search': { body: { text: 'beet' } },
    'POST site/search/pages': { body: { text: 'beet' } },
    'POST site/search/open': { body: { kind: 'keyword', id: x.keywordId } },
    'POST site/search/forget': { body: { all: true } },
    'POST site/keywords/search': { body: { page: 1, order: 'phrase', desc: false } },
    'POST site/keywords/matrix': { body: { filter: {}, axis: 'intent' } },
    'POST site/keywords/lists': { body: { mode: 'manual', name: 'Neue Liste' } },
    'PATCH site/keywords/lists/:listId': { body: { name: 'Andere Liste' } },
    'POST site/keywords/views': { body: { name: 'Neue Ansicht', state: viewState } },
    'PATCH site/keywords/views/:viewId': { body: { name: 'Andere Ansicht', state: viewState } },
    'PUT site/keywords/stages': { body: { stages: [{ key: 'backlog', name: null, color: 'teal' }] } },
    'POST site/keywords/tags': { body: { name: 'neues-tag', color: 'teal' } },
    'PATCH site/keywords/tags/:tagId': { body: { name: 'anderes-tag' } },
    'POST site/keywords/list-preview': { body: { rules } },
    'POST site/keywords/scatter': { body: { filter: {}, color: 'intent' } },
    'POST site/keywords/spread': { body: { filter: {}, field: 'cpc' } },
    'POST site/keywords/serp-moves': { body: { id: x.keywordId } },
    'POST site/keywords/bulk': {
      body: {
        selection: { kind: 'ids', ids: [x.keywordId] },
        change: { type: 'priority', priority: 'high' },
      },
    },
    'POST site/keywords/suggest': { body: suggestion },
    'POST site/keywords/suggest-questions': { body: suggestion },
    'POST site/keywords/import': {
      body: {
        ...market,
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries: [{ phrase: 'neues beet', topic: null }],
      },
    },
    'POST site/keywords/modify': {
      body: {
        targets: [{ id: x.keywordId, version: x.keywordVersion }],
        change: { type: 'delete', confirmed: true },
      },
    },
    'POST site/keywords/readings': {
      body: {
        id: x.keywordId,
        reading: {
          observedAt: Date.now() - 1000,
          source: 'manual',
          costCents: 0,
          kind: 'metrics',
          value: { volume: 10, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
        },
      },
    },
    'GET site/keywords/:id': { at: { id: x.keywordId } },
    'GET site/keywords/content/:auditId/:urlId': { site: x.uploadSite, at: x.uploadAudit },
    // Keyword discovery
    'POST site/keyword-discovery/runs': { body: { seeds: ['blumen'], market: 'DE', language: 'de' } },
    'GET site/keyword-discovery/runs/:number': { at: discovery },
    'PATCH site/keyword-discovery/runs/:number': { at: discovery, body: { pinned: true } },
    'DELETE site/keyword-discovery/runs/:number': { at: discovery },
    'POST site/keyword-discovery/runs/:number/seeds': { at: discovery, body: { seeds: ['rosen'] } },
    'POST site/keyword-discovery/runs/:number/detail': { at: discovery, body: { key: x.candidateKey } },
    'POST site/keyword-discovery/runs/:number/price': { at: discovery, body: { kind: 'competitor' } },
    'POST site/keyword-discovery/runs/list': { body: {} },
    'POST site/keyword-discovery/runs/:number/candidates': { at: discovery, body: {} },
    'PATCH site/keyword-discovery/runs/:number/candidates': {
      at: discovery,
      body: { keys: [x.candidateKey], hidden: true },
    },
    'GET site/keyword-discovery/runs/:number/orders/:id/receipt': { at: discovery },
    'POST site/keyword-discovery/runs/:number/export': { at: discovery, body: {} },
    'POST site/keyword-discovery/runs/:number/save': {
      at: discovery,
      body: { keys: [x.candidateKey], list: null, tracked: false },
    },
    'POST site/keyword-discovery/runs/:number/preview': { at: discovery, body: metrics },
    'POST site/keyword-discovery/runs/:number/quotes': { at: discovery, body: metrics },
    'GET site/keyword-discovery/runs/:number/fanout': { at: discovery },
    'POST site/keyword-discovery/orders/:id/cancel': { at: discovery },
    'POST site/keywords/orders/data/:orderId/cancel': { at: { orderId: discovery.id } },
    'POST site/keywords/orders/data/:orderId/cancel (own)': {
      at: { orderId: x.editorDiscoveryOrderId },
    },
    'POST site/domains/lost-keywords': { body: { domain: 'rival.example' } },
    'GET site/domains/data': { query: '?domain=rival.example&market=DE' },
    'POST site/domains/quotes/data': {
      body: { domain: 'rival.example', market: 'DE', parts: ['overview'] },
    },
    'POST site/domains/orders/data': {
      headers: { 'Idempotency-Key': randomUUID() },
      body: { ...x.domainQuote, confirmed: true },
    },
    'GET site/links/data': { query: '?domain=rival.example' },
    'POST site/links/export': {
      body: { domain: 'rival.example', part: 'links', listId: 'a'.repeat(64) },
    },
    'POST site/links/quotes/data': {
      body: { domain: 'rival.example', parts: ['summary'], limit: 100 },
    },
    'POST site/links/orders/data': {
      headers: { 'Idempotency-Key': randomUUID() },
      body: { ...x.linkQuote, confirmed: true },
    },
    'POST site/data-sources': { body: { kind: 'keywordMetrics', supplier: null } },
    'POST /api/v1/operator/data-sources': {
      body: { kind: 'keywordMetrics', supplier: 'dataforseo' },
    },
    'POST site/keyword-discovery/orders/:id/cancel (own)': { at: { id: x.editorDiscoveryOrderId } },
    'POST site/keyword-discovery/runs/:number/orders': {
      at: discovery,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { ...x.discoveryQuote, confirmed: true },
    },
    'GET site/keyword-discovery/runs/:number/topics': { at: discovery },
    ...evaluationRequests(x),
    'GET site/keyword-discovery/runs/:number/orders': { at: discovery },
    'POST site/keyword-discovery/questions': {
      body: { phrase: 'hochbeet', market: 'DE', language: 'de' },
    },
    'POST site/keyword-discovery/suggest': {
      body: { phrase: 'hochbeet', market: 'DE', language: 'de' },
    },
    ...resultRequests(x),
    ...contentRequests(x),
    // Rankings
    ...Object.fromEntries(
      [
        'summary',
        'timeline',
        'movers',
        'keywords',
        'keywords/:keywordId/history',
        'competitors',
        'competitors/timeline',
        'heatmap',
        'scatter',
        'cannibalization',
        'competitors/overlap',
        'competitors/heatmap',
        'serp',
        'serp/keywords',
        'export',
        'losses',
      ].map((name) => ['POST site/rankings/' + name, { body: { period } }]),
    ),
    'POST site/rankings/losses/detail': { body: { period, phrase: 'hochbeet' } },
    'POST site/rankings/keywords/:keywordId/ahead': { at: { keywordId: x.keywordId }, body: {} },
    'POST site/rankings/suggestions': { body: { markets: [market] } },
    'POST site/rankings/groups': { body: { period, by: 'page' } },
    'POST site/rankings/measure/price': { body: { selection: { ids: [x.keywordId] } } },
    'POST site/rankings/measure/quotes': { body: { selection: { ids: [x.keywordId] } } },
    'POST site/rankings/measure/retry': { body: { orderId: x.doneOrderId } },
    'GET site/rankings/views/:area': { at: { area: 'rankings' } },
    'PUT site/rankings/views': { body: { area: 'rankings', name: 'Ansicht', state: {} } },
    'DELETE site/rankings/views': { body: { area: 'rankings', id: x.rankingViewId } },
    'PUT site/rankings/competitors/fixed': { body: { domain: 'neu.example' } },
    'DELETE site/rankings/competitors/fixed': { body: { domain: rival } },
    'GET site/rankings/orders/:orderId/keywords': { at: { orderId: x.keywordOrderId } },
    // Competitors, backlinks and domains
    'POST site/competitors/pool/list': { body: {} },
    'PUT site/competitors/pool': { body: { domain: 'neu.example', state: 'confirmed' } },
    'DELETE site/competitors/pool': { body: { domain: rival } },
    'POST site/competitors/analysis': { body: { period } },
    'POST site/competitors/gaps': { body: {} },
    'POST site/competitors/gaps/change': {
      body: { selection: { kind: 'phrases', phrases: ['rosen'] }, action: { do: 'hide' } },
    },
    'POST site/competitors/export': {
      body: { kind: 'competitors.keywords', filter: { period } },
      kept: true,
    },
    'POST site/competitors/brand': { body: { domain: rival } },
    'POST site/competitors/duel': { body: { period, a: domain, b: rival } },
    'POST site/competitors/prices': { body: { domains: [rival], market, ...period } },
    'POST site/backlinks/view': { body: { domain, span: 30 } },
    'POST site/backlinks/table': { body: { domain, span: 30, table: 'links' } },
    ...x.backlink,
    'POST site/backlinks/prices': { body: { domain } },
    'POST site/backlinks/prices/links': { body: { domain, referrers: ['magazin.example'] } },
    'POST team/checks/terms': { body: { kind: 'links' } },
    'POST team/checks/list': { body: { kind: 'links', page: 1, site: null } },
    'POST team/checks/quote': {
      body: { check: { kind: 'links', domain: rival, modules: [{ module: 'linkTotals', rows: 1 }] } },
    },
    'POST team/checks/buy': { body: { id: absent, maximumCents: 1, priceVersion: 1 } },
    // Asked inside the website, so its people see them.
    'POST team/checks/entry': { body: { number: 1, site: x.workspaceId } },
    'POST team/checks/page': { body: { number: 1, module: 'promptAnswers', page: 1 } },
    'POST team/checks/stop': { body: { number: 2 } },
    'POST team/checks/remove': { body: { number: 1 } },
    'POST site/adopt-check': { body: { number: 3 } },
    'POST site/backlinks/checks/remove': { body: { domain, date: '2025-11-15' } },
    'POST site/backlinks/checks': { body: {} },
    'POST site/backlinks/search-import': {
      body: {
        date: day(-1),
        preview: true,
        sites: [{ domain: rival, pages: 1, targets: 1 }],
        links: [],
        pages: [],
      },
    },
    'POST site/backlinks/merged': { body: {} },
    'POST site/domain-profile/export': { body: { kind: 'keywords' } },
    'POST site/domain-profile/latest': { body: { domain, group: 'keywords' } },
    'POST site/domain-profile/recent': { body: { market } },
    'POST site/domain-profile/target': {
      body: { domain, group: 'keywords', market, target: { scope: 'folder', path: '/blog' } },
    },
    'POST site/domain-profile/timeline': { body: { domain, group: 'keywords', metrics: ['traffic'] } },
    'POST site/domain-profile/entities': { body: { domain, kind: 'keyword' } },
    'POST site/domain-profile/observations': { body: { domain, group: 'keywords' } },
    'POST site/domain-profile/prices': { body: { domain, group: 'keywords', market } },
    'POST site/domain-profile/status': { body: { domain, group: 'keywords', market } },
    'POST site/domain-profile/comparison': { body: { domain, market } },
    'POST site/domain-profile/trends': { body: { domain, figures: ['keywords'], market, ...period } },
    'POST site/domain-profile/opened': { body: { domain, surface: 'domainOverview' } },
    'POST site/domain-profile/modules': { body: { domains: [domain], group: 'keywords', market } },
    // Agents
    'PUT team/agents/source': { body: { kind: 'own_key', revision: x.agentSourceRevision } },
    'PUT team/agent-models': { body: { selection: { policy: 'auto' }, revision: 0 } },
    'PUT /api/v1/operator/agent-models': {
      body: { revision: 0, blocked: [], allowStorage: false, maximumRunCents: null },
    },
    'PUT team/agents/schedule': {
      body: { active: true, revision: x.agentScheduleRevision, stamp: x.agentStamp },
    },
    'POST team/agents': { body: agent },
    'PATCH team/agents/:agentId': {
      body: { ...agent, agentId: x.agentId, type: 'content_maker', revision: 1 },
    },
    'PUT team/agents/:agentId/state': { body: { state: 'paused', revision: 1 } },
    'DELETE team/agents/:agentId': { body: { revision: 1 } },
    'PUT team/agent-environment': { body: { kind: 'own_computer', revision: x.environmentRevision } },
    'GET /api/v1/knowledge/basics/:topic': { at: { topic: x.topic } },
    'GET /api/v1/knowledge/basics/:topic/parts/:part': { at: { topic: x.topic, part: '1' } },
    'POST team/computer/code': { body: { program: 'claude', language: 'de' } },
    'DELETE team/computer': { body: { computerId: x.computerId } },
    'POST /api/v1/computer/pair': {
      body: { code: x.pairingCode, platform: 'windows', release: '1.0.0' },
      bare: true,
    },
    'POST /api/v1/computer/beat': {
      bare: true,
      body: {
        release: '1.0.0',
        program: 'claude',
        version: null,
        signIn: { state: 'out', method: null, until: null },
        models: [],
        problem: null,
        run: null,
      },
    },
    'POST /api/v1/computer/runs/:runId/tools': {
      bare: true,
      at: { runId: absent },
      body: { generation: 1, callId: randomUUID(), name: 'task', arguments: {} },
    },
    'POST /api/v1/computer/runs/:runId/end': {
      bare: true,
      at: { runId: absent },
      body: {
        outcome: 'stopped',
        failure: null,
        summary: '',
        tokens: { input: 0, output: 0 },
        generation: 1,
      },
    },
    'PUT site/agent-cap': { body: { monthlyCents: 100 } },
    'POST site/proposers': {
      body: { requestId: randomUUID(), client: 'claude-desktop', domain, confirmed: true },
    },
    'POST site/proposers/revoke': { body: { grantId: x.proposerId } },
    // Company
    'POST site/company/decision': {
      body: { decision: 'reject', proposalId: x.companyProposalId, note: null },
    },
    'POST site/company/brief': { body: { selection: null } },
    'POST site/company/brief/text': {
      body: {
        selection: { policy: 'auto' },
        language: 'de',
        maximumCents: 1,
        automatic: false,
        request: randomUUID(),
        source: { kind: 'stored' },
      },
    },
    'POST site/company/profile': { body: { documentId: x.profileId, text: 'Neuer Text' } },
    'POST site/company/analysis': { body: {} },
    ...companyRequests(x.analysisId),
    // Repository
    'POST site/repository': { body: { action: 'disconnect', revision: 1 } },
    'POST site/repository/authorize': { body: connection },
    'POST site/repository/invite': { body: { action: 'withdraw' } },
    'POST team/github/:installationId/remove': {
      at: { installationId: '23' },
      body: { revision: x.revision, sites: [x.workspaceId] },
    },
    'POST /api/v1/public/github': { bare: true, body: { secret: x.customerSecret } },
    'POST /api/v1/public/github/start': { bare: true, body: {} },
    'POST /api/v1/operator/github': { body: {} },
    'POST /api/v1/operator/github/setup': { body: { version: 0, secret: 'g'.repeat(32) } },
    'POST /api/v1/github/webhook': { bare: true, body: {} },
    'GET /api/v1/github/callback': { bare: true, query: '?code=x&state=y' },
    'GET /api/v1/github/registered': { bare: true, query: '?code=x&state=y' },
    'GET /api/v1/github/installed': { bare: true },
    // Knowledge, reports and purchased data
    ...studyRequests(x),
    'POST site/keyword-discovery/search-console': { body: { market: 'DE', language: 'de' } },
    ...visibilityRequests(x, period),
    'POST site/documents/market-offers': { body: selection },
    'POST site/documents/quote-market': { body: { selection, refresh: true } },
    'POST site/documents/market-series': { body: { page: 1 } },
    'POST site/documents/preview-market-series': {
      body: { selection, cadence: 'weekly', maximumRuns: 2, firstAt: null },
    },
    'POST site/documents/change-market-series': {
      body: { id: x.marketSeriesId, version: 1, action: 'end' },
    },
    ...areaRequests(x, absent),
    'POST site/documents/buy-market': { body: { ...x.marketQuote, confirmed: true } },
    'POST site/documents/market-orders/:orderId/cancel': { at: { orderId: x.marketOrderId } },
    'POST site/documents/market-orders/:orderId/cancel (own)': {
      at: { orderId: x.editorMarketOrderId },
    },
    'POST site/documents/take-market': {
      body: { selection, token: hex, confirmed: true, maximumCents: 0 },
    },
    'POST site/documents/fetch-market': {
      body: { selection, token: hex, confirmed: true, maximumCents: 0 },
    },
    'POST site/documents/browse': { body: { page: 1, kind: 'report' } },
    'POST site/documents/briefing': {
      body: {
        workspaceId: x.workspaceId,
        entries: [{ id: x.profileId, kind: 'profile', version: 1, chamber: 'client' }],
      },
    },
    'GET site/documents/:kind/:id': { at: { kind: 'report', id: x.reportId } },
    'POST site/documents/read-source': { body: { name: 'beet.md', base64: 'QmVldA==' } },
    'POST site/documents/save': {
      body: {
        id: randomUUID(),
        version: null,
        title: 'Notiz',
        maximumCents: 0,
        body: { kind: 'competitor', domain: rival, market: 'DE', note: 'Sortiment' },
      },
    },
    'POST site/documents/remove': {
      body: { kind: 'prompt', id: x.promptId, version: 1, confirmed: true },
    },
    'GET site/market/:kind': { at: { kind: 'domainSnapshot' } },
    'GET site/market/:kind/:id': { at: { kind: 'domainSnapshot', id: x.rankingsId } },
    'GET site/measurements/search': { query: '?span=30' },
    'GET site/measurements/visitors': { query: '?span=30' },
    'GET site/goals': { query: '?span=30' },
    'GET site/goals/events': { query: '?span=30' },
    'POST site/goals': { body: { goals: [{ event: 'signup', counts: true }] } },
    'GET site/measurements/visibility': { query: '?span=30' },
    'GET site/measurements/visibility-period': { query: '?span=30' },
    'GET site/measurements/visibility-citations': { query: '?span=30' },
    'GET site/measurements/content': { query: '?span=30' },
    // Sources
    'POST site/sources/public-https/start': {
      site: x.uploadSite,
      headers: { 'Idempotency-Key': randomUUID() },
      body: {
        approvalId: absent,
        version: 1,
        origin: 'https://gartenbau-muster.de',
        pageLimit: 1,
        confirmed: true,
      },
    },
    'POST site/sources/public-https/schedule': {
      site: x.uploadSite,
      body: {
        approvalId: absent,
        version: 1,
        origin: 'https://gartenbau-muster.de',
        pageLimit: 1,
        confirmed: true,
        requestId: randomUUID(),
        cadence: 'daily',
        firstAt: Math.ceil(Date.now() / 60_000) * 60_000 + 86_400_000,
        runs: 2,
        zone: 'UTC',
      },
    },
    'POST site/sources/public-https/revoke': {
      site: x.uploadSite,
      body: { approvalId: absent, version: 1, origin: 'https://gartenbau-muster.de' },
    },
    'GET site/sources/:feature': { at: { feature: 'monitoring' } },
    'POST site/sources/sites': { body: { provider: 'plausible', token: 'token' } },
    'POST site/sources/connect': { body: { request: randomUUID(), input: { provider: 'tracking' } } },
    'POST site/sources/refresh': { body: { feature: 'monitoring', id: x.sourceId, automatic: false } },
    'POST site/sources/update': { body: { feature: 'monitoring', key: x.sourceKey, fetchedAt: 1 } },
    'POST site/sources/schedule': { body: { feature: 'monitoring', id: x.sourceId, action: 'status' } },
    'POST site/sources/disconnect': { body: { feature: 'monitoring', id: x.sourceId } },
    'POST site/sources/period': {
      body: { feature: 'monitoring', key: x.sourceKey, span: 30, refresh: false },
    },
    'POST site/sources/live': { body: { id: x.sourceId, fetchedAt: 1, offset: 0 } },
    'POST site/sources/verify': { body: { feature: 'monitoring', id: x.sourceId } },
    'POST site/sources/saved-vitals': { body: { id: x.sourceId, fetchedAt: 1 } },
    'POST site/sources/vitals': { body: { id: x.sourceId, fetchedAt: 1, page: '/' } },
    'POST site/sources/behavior': { body: { id: x.sourceId, page: null } },
    // Google
    'GET site/google/:provider': { at: { provider: 'gsc' } },
    'POST site/google/begin': { body: { provider: 'gsc', label: 'Konto', shared: false } },
    'POST site/google/choices': { body: { fresh: true } },
    'POST site/google/find': { body: { provider: 'gsc', fresh: false } },
    'POST site/google/change': { body: { ...google, label: 'Anders', shared: true } },
    'POST site/google/forget': { body: google },
    'POST site/google/inspect': {
      body: { source: x.searchSourceId, paths: ['https://garten.example/'], language: 'de' },
    },
    'POST site/google/sitemaps': { body: { source: x.searchSourceId } },
    'POST site/google/history': { body: { source: x.searchSourceId } },
    'POST site/google/search-rows': { body: { dimension: 'query', span: 28 } },
    'POST site/google/search-rows/sync': { body: {} },
    'GET /api/v1/google/callback': { bare: true, query: '?state=x&code=y' },
    'GET /api/v1/bing/callback': { bare: true, query: '?state=x&code=y' },
    'POST site/bing/report': { body: { span: 30 } },
    'POST site/bing/course': { body: { kind: 'query', name: 'rosen', span: 30 } },
    'POST site/bing/begin': { body: { shared: false } },
    'POST site/chrome-speed/refresh': { body: {} },
    'POST site/chrome-speed/batch': { body: { all: 'hosts' } },
    'POST site/chrome-speed/tasks': { body: { pages: ['/'] } },
    'POST site/index-now/submit': { body: { paths: ['/'] } },
    // Installation
    'POST /api/v1/operator/mail/check': { body: mail },
    'POST /api/v1/operator/mail': { body: mail },
    'POST /api/v1/operator/mail/test': { body: {} },
    'POST /api/v1/operator/mail/remove': { body: { version: 0, confirmed: true } },
    'POST /api/v1/operator/users/search': { body: { page: 1 } },
    'POST /api/v1/operator/closures': { body: { id: absent, paidCents: 100, reason: 'Test' } },
    'POST /api/v1/operator/users/invite': {
      body: { organizationId: x.organizationId, email: 'gast@example.com', permission: reader },
    },
    'GET /api/v1/operator/users/:userId': { at: { userId: x.userId } },
    'POST /api/v1/operator/users/:userId/change': {
      at: { userId: x.userId },
      body: { revision: x.userRevision, change: { action: 'endSessions' } },
    },
    'POST /api/v1/operator/organizations/search': { body: { page: 1 } },
    'POST /api/v1/operator/organizations/:organizationId/credit': {
      body: { requestId: randomUUID(), cents: 100, reason: 'Kulanz' },
    },
    'POST /api/v1/support': { body: { kind: 'help', message: 'Eine Frage zur Bedienung', page: '/' } },
    'POST /api/v1/operator/providers': {
      body: { kind: 'autocomplete', version: 0, settings: { mode: 'direct' } },
    },
    'GET /api/v1/operator/providers/setup/:kind': { at: { kind: 'google' } },
    'POST /api/v1/operator/providers/preview': { body: { kind: 'google', clientId: null } },
    'GET /api/v1/operator/providers/models': { query: '?kind=openrouter' },
    'POST /api/v1/operator/providers/models': { body: { kind: 'openrouter' } },
    'POST /api/v1/operator/providers/test': { body: { kind: 'autocomplete', version: 1 } },
    'POST /api/v1/operator/providers/remove': {
      body: { kind: 'autocomplete', version: 1, confirmed: true },
    },
    'POST /api/v1/operator/providers/local-chat': { body: { version: 0, endpoint: null } },
    'POST /api/v1/operator/providers/suggestions': { body: { enabled: false } },
    // Without a stored account it answers what is missing.
    'POST /api/v1/operator/providers/programs': {
      body: { version: 1, allowed: true, language: 'de', confirmed: true },
    },
    'POST /api/v1/operator/connect': { body: { action: 'refresh' } },
    'POST /api/v1/operator/connect/orders': { body: { before: null } },
    'GET /api/v1/connect-requests/:id': { at: { id: randomUUID() } },
    'POST team/connect-requests/:id': {
      at: { id: randomUUID() },
      body: { approve: false },
    },
    'POST team/installations': { body: { monthlyLimit: 1000 } },
    'GET team/installations/:id/origin': { at: { id: randomUUID() } },
    'POST team/installations/:id': { at: { id: randomUUID() }, body: { action: 'pause' } },
    'POST team/connect': {
      body: {
        action: 'approve',
        confirmed: true,
        terms: {
          id: absent,
          installation: absent,
          keyHash: hex,
          issuedAt: Date.now(),
          expiresAt: Date.now() + 300_000,
          service: 'keyword-metrics-test',
          priceVersion: 1,
          dailyLimit: 100,
        },
      },
    },
    // Session and protocols
    'POST /api/v1/setup': {
      bare: true,
      body: {
        code: 'A'.repeat(32),
        email: 'neu@example.com',
        organization: 'Neu',
        password: 'Ein langes Kennwort 7',
      },
    },
    'POST /api/v1/demo': { bare: true, body: { profile: 'owner' } },
    'POST /api/v1/login': { bare: true, body: { email: 'owner@demo.example', password: 'falsch' } },
    'POST /oauth/register': {
      bare: true,
      body: { client_name: 'Client', redirect_uris: ['http://127.0.0.1:3999/callback'] },
    },
    'GET /oauth/authorize': {
      bare: true,
      query: authorize,
    },
    'ALL /oauth/authorize': { bare: true, query: authorize },
    'POST /oauth/token': { bare: true, body: {} },
    'POST /oauth/revoke': { bare: true, body: {} },
    'POST /api/v1/oauth/request/preview': { body: { request: x.oauthRequest } },
    'POST /api/v1/oauth/request/decide': { body: { request: x.oauthRequest, decision: 'deny' } },
    'POST /api/website-analytics/behavior': {
      bare: true,
      headers: { origin: 'http://' + domain },
      body: {
        id: x.sourceId,
        host: domain,
        proof: x.proof,
        path: '/',
        events: [{ event: '50', target: '', count: 1 }],
      },
    },
    'POST /api/website-analytics/api/send': {
      bare: true,
      headers: {
        origin: 'http://' + domain,
        'x-umami-website-id': x.sourceId,
        'x-umami-hostname': domain,
      },
      body: {
        type: 'event',
        payload: { website: x.sourceId, hostname: domain, url: '/', proof: x.proof },
      },
    },
    'POST /api/v1/connect-test': {
      bare: true,
      body: {
        key: 'A'.repeat(59),
        request: {
          grant: absent,
          installation: absent,
          nonce: absent,
          at: Date.now(),
          call: { action: 'balance' },
        },
      },
    },
    'POST /mcp': {
      bare: true,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'claude-desktop', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
    },
  }
}
