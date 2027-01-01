import type { z } from 'zod'
import { Problem, type ErrorCode } from '@crawlfoundry/contracts/access'
import {
  errorRules,
  type ConflictReason,
  type FieldIssue,
  type Retry,
  type WatchingIssue,
} from '@crawlfoundry/contracts/errors'
import type { StartDetails } from '@crawlfoundry/contracts/reasons'
import type { Label } from './messages.ts'
import { buildChanged } from './build-hint.ts'

// network: no answer. proxy: an answer that is not ours. update: a newer release
// answered. Each is repeated or reloaded like its rule says (retryOf).
export class RequestError extends Error {
  readonly code: ErrorCode | 'network' | 'proxy' | 'update'
  // The request ID of a refusal. Its short form is the reference under the error.
  readonly id: string | undefined
  // Only with conflict, e.g. already_sent when a paid request reached the supplier.
  readonly reason: ConflictReason | undefined
  // Only with a refused start of an agent: which agent, run or time it is about.
  readonly start: StartDetails | undefined
  // Only with a refused change of what a schedule measures: which one, and how much room it has.
  readonly watching: WatchingIssue | undefined
  readonly crawlerMissing: boolean
  readonly writing: boolean
  // Only with invalid_request: the refused entries and why.
  readonly fields: readonly FieldIssue[]
  readonly retry: Retry
  // Seconds to wait with retry "later".
  readonly retryAfter: number | undefined
  constructor(
    code: RequestError['code'],
    id?: string,
    detail: {
      reason?: ConflictReason
      start?: StartDetails
      retry?: Retry
      retryAfter?: number
      watching?: WatchingIssue
      crawlerMissing?: boolean
      writing?: boolean
      fields?: readonly FieldIssue[]
    } = {},
  ) {
    super(code)
    this.code = code
    this.id = id
    this.reason = detail.reason
    this.start = detail.start
    this.watching = detail.watching
    this.writing = detail.writing ?? false
    this.crawlerMissing = detail.crawlerMissing ?? false
    this.fields = detail.fields ?? []
    this.retry =
      detail.retry ??
      (code === 'network' || code === 'proxy'
        ? 'now'
        : code === 'update'
          ? 'reload'
          : errorRules[code].retry)
    this.retryAfter =
      this.retry === 'later'
        ? (detail.retryAfter ??
          (code === 'network' || code === 'proxy' || code === 'update'
            ? undefined
            : (errorRules[code] as { retryAfter?: number }).retryAfter))
        : undefined
    remember(this)
  }
}

// A lost connection takes nothing away, only an answer of the server does.
export const refused = (error: unknown) =>
  error instanceof RequestError && ['unauthorized', 'forbidden', 'not_found'].includes(error.code)
// How a failed request may go on. A failure outside a request (a defect in the page)
// is repeated once.
export function retryOf(e: unknown): Retry {
  return e instanceof RequestError ? e.retry : 'now'
}

// Nothing delivers this data here. The app answers with the way to set it up, not with a retry.
export const missingSource = (e: unknown) =>
  e instanceof RequestError && e.code === 'not_configured' && !e.crawlerMissing

// The last three refusals for "Report a problem": code, request ID, time and the
// path of the view. Never a query, an answer text or an input.
export type RecentProblem = { code: RequestError['code']; reference?: string; at: number; page: string }
const recent: RecentProblem[] = []
function remember(error: RequestError) {
  if (typeof location === 'undefined') return
  recent.unshift({
    code: error.code,
    ...(error.id ? { reference: error.id } : {}),
    at: Date.now(),
    page: location.pathname,
  })
  recent.length = Math.min(recent.length, 3)
}
export function recentProblems(): RecentProblem[] {
  return recent.map((problem) => ({ ...problem }))
}
function invalidLabel(fields: readonly FieldIssue[]): Label {
  for (const { path, issue } of fields) {
    if (issue === 'visible_text_required') return 'auVisibleSearch'
    if (issue === 'invalid_characters') return 'invalidCharacter'
    if (path === 'seeds') {
      switch (issue) {
        case 'seed_empty':
          return 'kdRejectEmpty'
        case 'seed_numeric':
          return 'kdRejectNumeric'
        case 'seed_url':
          return 'kdRejectUrl'
        case 'seed_length':
          return 'kdSeedSize'
        case 'seed_words':
          return 'kdSeedWords'
        case 'seed_secret':
          return 'kdRejectSecret'
      }
    }
    if (path === 'domain' && issue === 'host_is_not_a_public_domain') return 'osUnreachable'
    if (path === 'list' && issue === 'use_name_from_lists') return 'dcChooseList'
    if (path.startsWith('targets.') && issue === 'public_address') return 'dcSeparateTargets'
  }
  return 'invalid'
}

export function errorLabel(e: unknown): Label {
  if (!(e instanceof RequestError)) return 'unavailable'
  if (e.reason === 'ai_day') return 'aiDayLimit'
  if (e.reason === 'ai_month') return 'aiMonthLimit'
  switch (e.code) {
    case 'network':
    case 'unavailable':
      return 'networkError'
    case 'proxy':
      return 'proxy'
    case 'update':
      return 'update'
    case 'unauthorized':
      return 'loginError'
    case 'detail_expired':
      return 'expired'
    case 'not_found':
      return 'notAvailable'
    case 'recovery_required':
      return 'recovery'
    case 'forbidden':
      return 'forbidden'
    case 'limit_reached':
      return 'limit'
    case 'spending_limit':
      return 'spendingLimit'
    case 'not_shared':
      if (e.reason === 'report_private') return 'rpReportPrivate'
      return e.reason === 'consent_missing' ? 'notAllowedYet' : 'notShared'
    case 'mail_unavailable':
      return 'mailUnavailable'
    case 'rate_limited':
      return 'rateLimited'
    case 'duplicate':
      return 'duplicate'
    case 'quotes_open':
      return 'quotesOpen'
    case 'not_configured':
      return e.crawlerMissing ? 'crawlerMissing' : 'notConfigured'
    case 'service_stopped':
      return 'serviceStopped'
    case 'too_large':
      return 'invalid'
    case 'invalid_request':
      if (e.fields.some((field) => field.issue === 'use_letters_or_numbers')) return 'kdFilterText'
      return invalidLabel(e.fields)
    case 'content_conflict':
      return 'contentConflict'
    case 'conflict':
      if (e.reason === 'missing_list') return 'caMissingList'
      if (e.reason === 'partial_list') return 'caPartialList'
      if (e.reason === 'no_rivals') return 'caNoRivals'
      return e.reason === 'sale_closed' ? 'visSaleClosed' : 'conflict'
    case 'unsupported_version':
      return 'unavailable'
    case 'internal_error':
      return e.writing ? 'writeFailed' : 'unavailable'
  }
}
const release =
  typeof document === 'undefined'
    ? undefined
    : document.querySelector<HTMLMetaElement>('meta[name="cf-release"]')?.content
// Runs only on a would-be proxy fault and never repeats the request.
const proxy = async (response: Response, error?: z.ZodError): Promise<never> => {
  // Browser checks use the same schema as the page. Never forward the body or Zod messages.
  if (error && typeof window !== 'undefined') {
    const issues = error.issues.slice(0, 3).map(({ path, code }) => [path.join('.') || '$', code])
    const endpoint = response.url && new URL(response.url).pathname.split('/').at(-1)
    window.dispatchEvent(
      new CustomEvent('cf:invalid-response', {
        detail: { endpoint, status: response.status, issues },
      }),
    )
  }
  throw new RequestError(
    (await buildChanged(response.headers.get('X-Crawl-Build'))) ? 'update' : 'proxy',
  )
}
// The server accepts POST only as JSON, also for a command without a body.
export const bare = { headers: { 'Content-Type': 'application/json' } }
// This page knows the limits in a purchase preview. Pages from before them get a preview without.
export const budgets = { 'X-Crawl-Budgets': '1' }
export async function read<S extends z.ZodType>(
  pending: Promise<Response>,
  schema: S,
  writing = false,
): Promise<z.output<S>> {
  const response = await pending.catch(() => {
    throw new RequestError('network')
  })
  // application/json and application/problem+json.
  if (!/^application\/(problem\+)?json\b/.test(response.headers.get('Content-Type') ?? ''))
    return proxy(response)
  const version = response.headers.get('X-Crawl-Release')
  if (
    release &&
    version !== release &&
    (!version ||
      !response.headers
        .get('X-Crawl-Compatible')
        ?.split(',')
        .some((v) => v.trim() === release))
  )
    throw new RequestError('update')
  const value: unknown = await response.json().catch(() => proxy(response))
  if (!response.ok) {
    const problem = Problem.safeParse(value)
    if (!problem.success) return proxy(response, problem.error)
    const { error, requestId, reason, start, watching, retry, retryAfter, fields = [] } = problem.data
    throw new RequestError(error, requestId, {
      writing,
      crawlerMissing:
        error === 'not_configured' &&
        fields.some(({ path, issue }) => path === 'crawler' && issue === 'not_running'),
      fields,
      ...(reason ? { reason } : {}),
      ...(start ? { start } : {}),
      ...(watching ? { watching } : {}),
      ...(retry ? { retry } : {}),
      ...(retryAfter ? { retryAfter } : {}),
    })
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) return proxy(response, parsed.error)
  return parsed.data
}

// A POST can be a search or a preview. Only the caller knows which requests save data.
export function write<S extends z.ZodType>(pending: Promise<Response>, schema: S) {
  return read(pending, schema, true)
}
