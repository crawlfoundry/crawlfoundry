import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

const ticket = 'A'.repeat(43)

// Registration, forgotten password, second step and starting credit.
export const signupRequests = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST /api/v1/setup/check': { bare: true, body: { code: 'A'.repeat(32) } },
  'POST /api/v1/operator/setup': {
    body: { version: 0, mode: 'team', done: [], skipped: [], last: 'mode', finished: false },
  },
  'POST /api/v1/operator/setup/modules': { body: { version: 0, enabled: ['keywords'] } },
  'POST /api/v1/signup': {
    bare: true,
    body: { email: 'neu@example.com', password: 'Ein langes Kennwort 7', proof: 'falsch' },
  },
  'POST /api/v1/signup/invited': {
    bare: true,
    body: { token: ticket, name: 'Neu', password: 'Ein langes Kennwort 7' },
  },
  'POST /api/v1/signup/state': { bare: true, body: { ticket } },
  'POST /api/v1/signup/renew': { bare: true, body: { ticket } },
  'POST /api/v1/signup/confirm': {
    bare: true,
    body: { ticket, code: '000000', password: 'Ein langes Kennwort 7' },
  },
  'POST /api/v1/password-forgotten': {
    bare: true,
    body: { email: 'owner@demo.example', proof: 'falsch' },
  },
  'POST /api/v1/login/factor': { bare: true, body: { code: '000000' } },
  'POST /api/v1/account/factor': { body: { action: 'start', password: 'falsch' } },
  'POST /api/v1/operator/registration': { body: { allowed: true } },
  'POST /api/v1/operator/registration/links': { body: { terms: null, privacy: null } },
  'POST /api/v1/operator/registration/:id': { at: { id: x.signupId }, body: { approve: false } },
  'POST /api/v1/operator/welcome': {
    body: {
      total: null,
      daily: 5000,
      monthly: 50000,
      active: false,
      addressDays: 0,
      freeAudit: true,
    },
  },
  'POST /api/v1/operator/welcome/:userId': {
    at: { userId: x.userId },
    body: { allowed: true, reason: 'Test' },
  },
})
