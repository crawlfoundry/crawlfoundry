import { z } from 'zod'

// The one catalog of request errors (docs/adr/0013-errors.md). A code names the
// kind of remedy, never the place that raised it. Codes are never renamed or
// reused. Add one only when callers must react differently, and update the
// rule, both languages and docs/public/errors.md with it. Details go into typed
// fields, never into messages.
export const ErrorCode = z.enum([
  'invalid_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  // A name or entry that must be unique already exists.
  'duplicate',
  // A capacity is full: entries, parallel runs or a budget. Waiting does not help.
  'limit_reached',
  // The person may not spend this amount from the organization's balance.
  'spending_limit',
  // Too many requests in a short time. The same request works after retryAfter.
  'rate_limited',
  // Too many unconfirmed price quotes are open. They expire on their own within minutes.
  'quotes_open',
  // The action sends an email, but the installation has no mail server.
  'mail_unavailable',
  'detail_expired',
  'recovery_required',
  'unavailable',
  // A background service of the installation is not running. Its operator has to start it.
  'service_stopped',
  'internal_error',
  'too_large',
  'unsupported_version',
])
export type ErrorCode = z.infer<typeof ErrorCode>

// no: the same request fails again. now: nothing happened, repeat it once.
// later: repeat it after retryAfter seconds. reload: read the current state, then decide.
export const Retry = z.enum(['no', 'now', 'later', 'reload'])
export type Retry = z.infer<typeof Retry>

type Rule = { status: number; retry: Retry; title: string; retryAfter?: number }
export const errorRules = {
  invalid_request: { status: 400, retry: 'no', title: 'Invalid request' },
  unauthorized: { status: 401, retry: 'no', title: 'Sign-in required' },
  forbidden: { status: 403, retry: 'no', title: 'Not permitted' },
  not_found: { status: 404, retry: 'no', title: 'Not found' },
  conflict: { status: 409, retry: 'reload', title: 'State changed' },
  duplicate: { status: 409, retry: 'no', title: 'Already exists' },
  limit_reached: { status: 409, retry: 'no', title: 'Limit reached' },
  spending_limit: { status: 403, retry: 'no', title: 'Spending not permitted' },
  rate_limited: { status: 429, retry: 'later', title: 'Too many requests', retryAfter: 60 },
  quotes_open: { status: 429, retry: 'later', title: 'Too many open quotes', retryAfter: 60 },
  mail_unavailable: { status: 409, retry: 'no', title: 'Email is not set up' },
  detail_expired: { status: 410, retry: 'no', title: 'Details expired' },
  recovery_required: { status: 503, retry: 'later', title: 'Installation locked', retryAfter: 60 },
  unavailable: { status: 503, retry: 'later', title: 'Temporarily unavailable', retryAfter: 30 },
  service_stopped: { status: 503, retry: 'later', title: 'Service not running', retryAfter: 60 },
  internal_error: { status: 500, retry: 'now', title: 'Internal error' },
  too_large: { status: 413, retry: 'no', title: 'Request too large' },
  unsupported_version: { status: 400, retry: 'no', title: 'Unsupported version' },
} as const satisfies Record<ErrorCode, Rule>
export type FailureStatus = (typeof errorRules)[ErrorCode]['status']

// A stable identifier per code. It stays the same for self-hosted installations.
export const problemType = 'https://crawlfoundry.com/docs/errors#'
// Path and Zod issue code of an invalid input, never its value.
export const FieldIssue = z.strictObject({ path: z.string().max(200), issue: z.string().max(40) })
export type FieldIssue = z.infer<typeof FieldIssue>
// Why a request met changed state, for callers that react differently.
// already_sent: the paid request already went to the supplier and can no longer be stopped.
// sale_closed: the operator closed the sale of this data. Nothing was reserved or charged.
export const ConflictReason = z.enum(['already_sent', 'sale_closed'])
export type ConflictReason = z.infer<typeof ConflictReason>
// RFC 9457 problem details. `error` is the field clients branch on. The server
// always sends type, title, status and retry. They stay optional here so that
// clients of the first shape ({ error, requestId }) keep parsing.
export const Problem = z.strictObject({
  type: z.url().startsWith(problemType).optional(),
  title: z.string().max(80).optional(),
  status: z.int().min(400).max(599).optional(),
  error: ErrorCode,
  requestId: z.uuid(),
  retry: Retry.optional(),
  retryAfter: z.int().min(1).max(3600).optional(),
  fields: z.array(FieldIssue).min(1).max(20).optional(),
  // Only with conflict.
  reason: ConflictReason.optional(),
})
export type Problem = z.infer<typeof Problem>

export function problemBody(
  code: ErrorCode,
  requestId: string,
  extra: { retryAfter?: number; fields?: FieldIssue[]; reason?: ConflictReason } = {},
): Problem {
  const rule: Rule = errorRules[code]
  const retryAfter = rule.retry === 'later' ? (extra.retryAfter ?? rule.retryAfter) : undefined
  const fields = code === 'invalid_request' && extra.fields?.length ? extra.fields : undefined
  const reason = code === 'conflict' ? extra.reason : undefined
  return {
    type: problemType + code,
    title: rule.title,
    status: rule.status,
    error: code,
    requestId,
    retry: rule.retry,
    ...(retryAfter ? { retryAfter } : {}),
    ...(fields ? { fields } : {}),
    ...(reason ? { reason } : {}),
  }
}

// Who acts on a stored failure reason of a run or purchase. transient: the
// supplier or network is not ready, retry later. operator: supplier account,
// balance, rates or tariff of the installation. user: input, approval or
// budget of the person. site: the website itself. internal: a defect.
// A reason enum is derived from its family map, so the values exist once.
// Zod reads the keys, workers and pages read the family, and a database test
// compares every SQL check list with the keys (tests/db/operator-notice.test.ts).
export const FailureFamily = z.enum(['transient', 'operator', 'user', 'site', 'internal'])
export type FailureFamily = z.infer<typeof FailureFamily>
export function reasonEnum<const R extends string>(families: Readonly<Record<R, FailureFamily>>) {
  const values = Object.keys(families) as R[]
  const [first, ...rest] = values
  if (first === undefined) throw new Error('A reason enum needs a value')
  return z.enum([first, ...rest])
}

// The reference shown under an error and attached to a problem report. Logs keep
// the full ID, so the first eight characters suffice to find it.
export function shortReference(id: string) {
  return id.slice(0, 8).toLowerCase()
}
