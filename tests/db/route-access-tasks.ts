import { randomUUID } from 'node:crypto'
import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Working on the tasks of a website, from the start to the published change.
export const taskRequests = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST site/suggestions/decision': {
    body: { kind: 'reject', ref: x.suggestionRef, reason: 'later' },
  },
  'POST site/tasks/:packageId/cloud-instruction': { body: { quote: true } },
  'POST site/tasks/:packageId/start': { body: { quote: true } },
  'POST site/tasks/:packageId/assignment': {
    body: {
      key: randomUUID(),
      revision: x.packageRevision,
      briefVersion: 1,
      environmentRevision: x.environmentRevision,
      agentId: null,
      model: null,
    },
  },
  'POST site/tasks/:packageId/instructions': { body: { text: 'Kürzer.', key: randomUUID() } },
  'PATCH site/tasks/:packageId': { body: { priority: 'high' } },
  'POST site/tasks/:packageId/finish': { body: { done: true } },
  'POST site/tasks/:packageId/remove': { body: { code: 'not_now', key: randomUUID() } },
  'POST site/tasks/:packageId/review': {
    body: { proposalId: x.proposalId, briefVersion: 1, revision: x.packageRevision },
  },
  'POST site/tasks/:packageId/approve': { body: { target: 'start', key: randomUUID() } },
  'PUT site/tasks/:packageId/impact': { body: { action: 'pages', pages: ['/'] } },
  'POST site/tasks/:packageId/repository': { body: { action: 'status' } },
  'POST site/tasks/:packageId/repository-read': {
    at: { packageId: x.waitingId },
    body: {
      action: 'grant',
      confirmed: true,
      wakeId: x.wakeId,
      repositoryId: 84,
      revision: 1,
      commit: 'a'.repeat(40),
      paths: ['web/README.md'],
    },
  },
})
