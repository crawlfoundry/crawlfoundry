import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Monitoring of the Google index.
export const indexRequests = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST site/google-index/state': { body: { source: x.searchSourceId } },
  'POST site/google-index/pages': {
    body: {
      source: x.searchSourceId,
      filter: {},
      sort: 'clicks',
      descending: true,
      page: 1,
      size: 25,
    },
  },
  'POST site/google-index/page': { body: { source: x.searchSourceId, page: x.indexPageId } },
  'POST site/google-index/rows': { body: { source: x.searchSourceId, filter: {}, after: 0 } },
  'POST site/google-index/command': { body: { source: x.searchSourceId, action: 'pause' } },
  'POST site/google-index/check': {
    body: { source: x.searchSourceId, paths: ['https://garten.example/'] },
  },
})
