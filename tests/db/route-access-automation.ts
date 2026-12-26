import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Planned runs of a website and of the whole organization.
export function automationRequests(x: RouteObjects): Record<string, RouteRequest> {
  const weekly = {
    frequency: 'weekly',
    weekdays: [1],
    timeOfDay: '06:00',
    timezone: 'UTC',
    startDate: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
  }
  const report = { kind: 'reports', reportId: x.reportId }
  return {
    'POST /api/v1/automation/policy': { body: { version: 0, siteRuns: 10, accountRuns: 100 } },
    'POST /api/v1/automation/bulk': {
      query: '?organizationId=' + x.organizationId,
      body: { action: 'pause', ids: [x.scheduleId] },
    },
    'GET /api/v1/automation/schedules': { query: '?organizationId=' + x.organizationId },
    'GET /api/v1/automation/calendar': { query: '?organizationId=' + x.organizationId },
    'GET /api/v1/automation/notifications': { query: '?organizationId=' + x.organizationId },
    'POST site/automation/schedules': {
      body: {
        toolKind: 'reports',
        name: 'Plan',
        scope: { ...report, reportId: x.freshReportId },
        rhythm: weekly,
      },
    },
    'POST site/automation/schedules/:scheduleId/run (audit)': {
      at: { scheduleId: x.auditScheduleId },
    },
    'POST site/automation/schedules (purchase)': {
      body: {
        toolKind: 'tracking',
        name: 'Rankings',
        scope: { kind: 'tracking', depth: 10, filter: 'all' },
        rhythm: weekly,
        capPerRunCents: 50,
        capPerMonthCents: 500,
      },
    },
    'POST site/automation/schedules/:scheduleId': { body: { name: 'Neuer Name' } },
    'POST site/automation/bulk': { body: { action: 'pause', ids: [x.scheduleId] } },
    'POST site/automation/preview': { body: { tool: 'reports', scope: report, rhythm: weekly } },
    'POST site/automation/preview (purchase)': {
      body: { tool: 'tracking', scope: { kind: 'tracking', depth: 10, filter: 'all' } },
    },
    'POST site/automation/save': {
      body: { scheduleId: x.scheduleId, version: 1, name: 'Neuer Name' },
    },
    'POST site/automation/schedules/:scheduleId/rules': { body: { rules: [] } },
    'POST site/automation/notifications/read': { body: {} },
    'POST site/automation/job-links': { body: { jobIds: [x.operationId] } },
    'GET site/automation/job/:jobId': { at: { jobId: x.operationId } },
    'GET /api/v1/sites/:siteId/exports/:id': { at: { siteId: x.workspaceId, id: x.exportId } },
    'GET team/exports/:id': { at: { id: x.teamExportId } },
  }
}
