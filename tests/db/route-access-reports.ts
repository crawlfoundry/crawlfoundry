import { randomUUID } from 'node:crypto'
import { defaultReportSettings } from '@crawlfoundry/contracts/shared-reports'
import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Building reports, their files, mails, recipients and trash, and what the organization owns.
export function reportRequests(
  x: RouteObjects,
  period: { from: string; to: string },
): Record<string, RouteRequest> {
  const settings = defaultReportSettings('de')
  const doc = { id: x.reportId }
  const brand = {
    ...{ agency: 'Studio Nord', initials: 'SN', contact: null, footer: null, font: 'modern' },
    ...{ primary: '#1f4e5f', accent: '#e08a3c', logoLight: null, logoDark: null },
  }
  return {
    'POST site/report-builder': {
      body: { id: randomUUID(), draft: true, period, settings },
    },
    'POST site/report-builder/readings': { body: { period } },
    'POST site/report-builder/template': {
      body: { id: randomUUID(), name: 'Aus dem Bericht', report: x.reportId },
    },
    'POST site/report-builder/recipients': { body: { address: x.recipient, decision: 'deny' } },
    'POST site/report-builder/files/:id': {
      kept: true,
      at: doc,
      body: { format: 'json', locale: 'de' },
    },
    'GET site/report-builder/files/:file': { at: { file: x.reportFileId } },
    'POST site/report-builder/trash/:id': { at: { id: x.freshReportId }, body: {} },
    'GET site/trash/steps/:step': { at: { step: x.trashedStep } },
    'POST site/trash/restore': { body: { ids: [x.trashedReportId] } },
    'GET site/report-builder/deliveries/:id': { at: doc },
    'POST site/report-builder/deliveries/:id': {
      at: doc,
      body: { recipients: ['kundin@example.com'], expiry: '30d', confirmed: true },
    },
    'POST site/report-builder/deliveries/:id/cancel': { at: { id: x.plannedMailId }, body: {} },
    'POST site/report-delivery/brand/suggestions': { body: {} },
    'POST team/report-templates': {
      body: { id: randomUUID(), version: null, name: 'Monatlich', settings },
    },
    'POST team/report-templates/:id/trash': { at: { id: x.reportTemplateId }, body: {} },
    'GET team/trash/steps/:step': { at: { step: x.trashedStep } },
    'POST team/trash/restore': { body: { ids: [x.trashedTemplateId] } },
    'POST team/report-brand': { body: { version: 0, brand, senderName: null, replyTo: null } },
  }
}
