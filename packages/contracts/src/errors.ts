import { AgentStartReason, StartDetails } from './agent-start-reasons.ts'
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
  'content_conflict',
  // A name or entry that must be unique already exists.
  'duplicate',
  // A capacity is full: entries, parallel runs or a budget. Waiting does not help.
  'limit_reached',
  // The person may not spend this amount from the organization's balance.
  'spending_limit',
  // The data exists, but bought data may not leave the app on this way.
  'not_shared',
  // Too many requests in a short time. The same request works after retryAfter.
  'rate_limited',
  // Too many unconfirmed price quotes are open. They expire on their own within minutes.
  'quotes_open',
  // The action sends an email, but the installation has no mail server.
  'mail_unavailable',
  'detail_expired',
  'recovery_required',
  'unavailable',
  // The installation has no source for this, or its operator switched it off. Waiting does not help.
  'not_configured',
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
  content_conflict: { status: 409, retry: 'no', title: 'Confirmed fact conflicts with text' },
  duplicate: { status: 409, retry: 'no', title: 'Already exists' },
  limit_reached: { status: 409, retry: 'no', title: 'Limit reached' },
  spending_limit: { status: 403, retry: 'no', title: 'Spending not permitted' },
  not_shared: { status: 403, retry: 'no', title: 'Data not shared with this access' },
  rate_limited: { status: 429, retry: 'later', title: 'Too many requests', retryAfter: 60 },
  quotes_open: { status: 429, retry: 'later', title: 'Too many open quotes', retryAfter: 60 },
  mail_unavailable: { status: 409, retry: 'no', title: 'Email is not set up' },
  detail_expired: { status: 410, retry: 'no', title: 'No longer available' },
  recovery_required: { status: 503, retry: 'later', title: 'Installation locked', retryAfter: 60 },
  unavailable: { status: 503, retry: 'later', title: 'Temporarily unavailable', retryAfter: 30 },
  not_configured: { status: 409, retry: 'no', title: 'Not set up' },
  service_stopped: { status: 503, retry: 'later', title: 'Service not running', retryAfter: 60 },
  internal_error: { status: 500, retry: 'now', title: 'Internal error' },
  too_large: { status: 413, retry: 'no', title: 'Request too large' },
  unsupported_version: { status: 400, retry: 'no', title: 'Unsupported version' },
} as const satisfies Record<ErrorCode, Rule>
export type FailureStatus = (typeof errorRules)[ErrorCode]['status']

// A stable identifier per code. It stays the same for self-hosted installations.
export const problemType = 'https://crawlfoundry.com/docs/errors#'
// Path and Zod issue code of an invalid input, never its value.
export const FieldIssue = z.strictObject({
  path: z.string().max(200),
  issue: z.string().max(40),
  // Only with ambiguous: what the name could mean. Repeat the call with one of these IDs.
  matches: z
    .array(z.strictObject({ id: z.uuid(), name: z.string().max(300) }))
    .max(10)
    .optional(),
  // Only for programs: the values of a choice, or the fields an object knows. At most 20.
  allowed: z.array(z.string().max(120)).min(1).max(20).optional(),
  // Only for programs: the least and the most it takes, both included. A number or a day.
  // unit says what is counted when it is not the value itself.
  minimum: z.union([z.number(), z.string().max(40)]).optional(),
  maximum: z.union([z.number(), z.string().max(40)]).optional(),
  unit: z.enum(['characters', 'entries', 'days']).optional(),
})
export type FieldIssue = z.infer<typeof FieldIssue>
// Why a request met changed state, for callers that react differently.
// already_sent: the paid request already went to the supplier and can no longer be stopped.
// sale_closed: the operator closed the sale of this data. Nothing was reserved or charged.
// needs_purchase: it costs money here and was not confirmed as a purchase. Nothing started.
// Purchases of programs, where nothing was charged:
// preview_expired: only with detail_expired. The price was valid for a few minutes.
// preview_outdated: the price or what it covers changed since the preview.
// already_bought: the same was bought since the preview or is on its way.
// insufficient_funds: only with limit_reached. The balance no longer covers it.
// Schedules, where nothing started and nothing was saved:
// paused: it runs again only after somebody resumed it. ended: only with new dates.
// already_running: one of its runs is still under way.
// changed_since: somebody changed it after the version that was sent.
// consent_missing: only with not_shared. The operator has not allowed programs to use bought data. The
// field supplier names the second supplier if it is about that one.
const prerequisites = [
  'domain_unavailable',
  'site_price',
  'confirm_competitor',
  'prompt_answered',
  'schedule_exists',
  'no_open_steps',
  'ended',
  'grid_single',
  'grid_inactive',
  'not_connected',
  'claim_required',
  'question_pending',
  'lab_text_missing',
  'lab_not_ready',
  'lab_gap_missing',
] as const
export const ConflictReason = z.enum([
  ...prerequisites,
  ...AgentStartReason.options,
  ...(['already_sent', 'sale_closed', 'needs_purchase', 'consent_missing', 'report_private'] as const),
  ...(['already_bought', 'insufficient_funds', 'ai_day', 'ai_month'] as const),
  ...(['already_running', 'changed_since', 'budget_held'] as const),
  ...(['no_rivals', 'missing_list', 'partial_list'] as const),
])
export type ConflictReason = z.infer<typeof ConflictReason>
// What stands in the way when a program changes the watched keywords.
export const WatchingIssue = z.strictObject({
  // schedule: a running paid schedule measures them at every run.
  // campaign: an approved campaign still measures them.
  by: z.enum(['schedule', 'campaign']),
  // Name of the schedule.
  schedule: z.string().max(120).optional(),
  // Only with limit_reached: how many of the new keywords its confirmed limit per run covers.
  room: z.int().min(0).optional(),
})
export type WatchingIssue = z.infer<typeof WatchingIssue>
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
  retryAfter: z.int().min(1).max(86400).optional(),
  // The tool to call instead when a compact caller has the wrong kind.
  callWith: z.string().max(40).optional(),
  // Only with invalid_request, with not_found for a website the connection does not reach, with
  // duplicate for new questions that exist already, with not_shared for the second supplier and
  // with unavailable for an entry that could not be checked.
  fields: z.array(FieldIssue).min(1).max(20).optional(),
  // MCP only. Saved names can come from another person or program.
  untrusted: z
    .array(z.enum(['fields.matches.name', 'watching.schedule']))
    .length(1)
    .optional(),
  // Start refusals keep the existing status and carry the reason separately.
  reason: ConflictReason.optional(),
  start: StartDetails.optional(),
  newMaximumCents: z.int().nonnegative().optional(),
  // Only with forbidden and limit_reached.
  watching: WatchingIssue.optional(),
})
export type Problem = z.infer<typeof Problem>

export function problemBody(
  code: ErrorCode,
  requestId: string,
  extra: {
    retryAfter?: number
    fields?: FieldIssue[]
    callWith?: string
    reason?: ConflictReason
    start?: StartDetails
    newMaximumCents?: number
    watching?: WatchingIssue
  } = {},
): Problem {
  const rule: Rule = errorRules[code]
  const retryAfter = rule.retry === 'later' ? (extra.retryAfter ?? rule.retryAfter) : undefined
  // With not_configured the field names a choice this installation does not offer.
  const named =
    code === 'invalid_request' ||
    code === 'not_found' ||
    code === 'duplicate' ||
    code === 'not_configured' ||
    code === 'not_shared' ||
    code === 'unavailable'
  const fields = named && extra.fields?.length ? extra.fields : undefined
  const reasoned = ['conflict', 'detail_expired', 'not_shared', 'limit_reached'].includes(code)
  const start =
    AgentStartReason.safeParse(extra.reason).success &&
    ['conflict', 'forbidden', 'not_found', 'spending_limit', 'unavailable'].includes(code)
  const textLimit = code === 'rate_limited' && extra.reason === 'ai_day'
  const reason = reasoned || start || textLimit ? extra.reason : undefined
  const watching = code === 'forbidden' || code === 'limit_reached' ? extra.watching : undefined
  return {
    type: problemType + code,
    title: rule.title,
    status: rule.status,
    error: code,
    requestId,
    retry: code === 'conflict' && prerequisites.some((item) => item === reason) ? 'no' : rule.retry,
    ...(retryAfter ? { retryAfter } : {}),
    ...(fields ? { fields } : {}),
    ...(code === 'invalid_request' && extra.callWith && { callWith: extra.callWith }),
    ...(reason ? { reason } : {}),
    ...(start && extra.start && { start: StartDetails.parse(extra.start) }),
    ...(reason === 'preview_outdated' &&
      extra.newMaximumCents !== undefined && {
        newMaximumCents: extra.newMaximumCents,
      }),
    ...(watching ? { watching } : {}),
  }
}

export { reasonEnum, FailureFamily } from './reason-enum.ts'

// The reference shown under an error and attached to a problem report. Logs keep
// the full ID, so the first eight characters suffice to find it.
export function shortReference(id: string) {
  return id.slice(0, 8).toLowerCase()
}
