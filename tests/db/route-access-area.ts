import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

export function areaRequests(x: RouteObjects, absent: string): Record<string, RouteRequest> {
  const area = {
    location: 'Köln',
    market: 'DE',
    language: 'de',
    engine: 'google',
    center: { lat: 50.9, lon: 6.9 },
    radiusM: 1000,
    grid: '3x3',
    keywords: ['hochbeet'],
    devices: ['mobile'],
    depth: 10,
  }
  return {
    'POST site/documents/area-schedules': { body: { page: 1 } },
    'POST site/documents/preview-area-schedule': {
      body: { config: area, centerConfirmed: true, cadence: 'weekly', maximumRuns: 2 },
    },
    'POST site/documents/change-area-schedule': {
      body: {
        action: 'save',
        config: area,
        centerConfirmed: true,
        cadence: 'weekly',
        maximumRuns: 2,
        firstAt: null,
        capPerRunCents: null,
        capTotalCents: null,
      },
    },
    'POST site/documents/area-now': { body: { document: absent } },
    'POST site/documents/preview-area-now': {
      body: {
        ...{ id: x.areaGridId, version: 1, keywords: ['hochbeet'], devices: ['mobile'] },
        centerConfirmed: true,
      },
    },
    'POST site/documents/local-overview': { body: { surface: 'organic' } },
    'POST site/documents/local-days': {
      body: { from: '2025-11-01', to: '2025-11-30', surface: 'organic' },
    },
    'POST site/documents/local-suggestions': { body: {} },
    'POST site/documents/local-rivals': { body: { id: x.measurementId, band: 'all' } },
    'POST site/documents/local-task': { body: { measurementId: x.measurementId } },
    'POST site/documents/measure-area': {
      body: {
        ...{ id: x.areaGridId, version: 1, keywords: ['hochbeet'], devices: ['mobile'] },
        ...{ offerId: absent, priceVersion: 1, maximumCents: 1, totalCents: 1 },
        ...{ externalUsd: null, totalExternalUsd: null, confirmed: true },
      },
    },
  }
}
