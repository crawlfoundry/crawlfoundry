import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Settings and exceptions of the Site Audit.
export const auditRequests = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST site/audit-preferences': {
    body: {
      revision: 0,
      profiles: [],
      alerts: {
        enabled: false,
        recipients: 'managers',
        triggers: ['failed'],
        severity: 'error',
        threshold: 1,
      },
    },
  },
  'POST site/audit-exceptions': {
    body: { exceptions: [{ rule: x.rule, scope: 'site', reason: 'So gewollt' }] },
  },
  'DELETE site/audit-exceptions/:exceptionId': { at: { exceptionId: x.exceptionId } },
})
