import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Overview, scores and planning of the content area.
export const contentRequests = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST site/content/checks': { site: x.uploadSite, body: { url: 'https://gartenbau-muster.de/' } },
  'POST site/content/page-tasks': { site: x.uploadSite, body: { pages: [x.uploadAudit.urlId] } },
  'POST site/content/opportunities': { body: {} },
  'GET site/content/scores/:pageId': { at: { pageId: x.urlId } },
  'POST site/content/check-text': { body: { text: 'Wir bauen Hochbeete.' } },
  'POST site/content/check-address': { body: { url: 'https://andere.auditfixture/' } },
  'POST site/content/plan': { body: { keyword: 'hochbeet' } },
  // Stored first, then read back.
  'POST site/content/briefs': { body: { keyword: 'rankgitter' }, kept: true },
  'POST site/content/facts': { body: { keyword: 'hochbeet', text: 'Wir bauen aus Lärche.' } },
  'POST site/content/briefs/list': { body: {} },
  'GET site/content/briefs/:briefId': { at: { briefId: x.briefId } },
  'DELETE site/content/briefs/:briefId': { at: { briefId: x.briefId } },
  'POST site/content/clicks': { body: { pageId: x.urlId } },
  'POST site/content/links': { body: { page: { pageId: x.urlId } } },
  'POST site/content/step-tasks': { body: { pageId: x.urlId } },
  'POST site/content/decisions': {
    body: { target: 'page', ids: [x.urlId], decision: 'leave' },
  },
  'POST site/content/tasks': { body: { briefId: x.briefId } },
})
