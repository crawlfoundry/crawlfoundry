import type { SymbolName } from '@crawlfoundry/ui'
import type { OperatorBoard, OperatorCauses, OperatorRuns } from '@crawlfoundry/contracts/operator-board'
import type { Command } from './command-line.ts'
import type { DocsPage } from './docs-links.ts'
import type { Label, Locale, Translate } from './messages.ts'

export type Cause = OperatorCauses['items'][number]
export type Run = OperatorRuns['items'][number]
type Reason = NonNullable<Cause['reason']>
export const causeId = ({ state, reason }: Cause) => state + ':' + (reason ?? 'none')

// ---------- Queue ----------
const hour = 3_600_000
// From this age on the oldest job of a service has waited unusually long.
export const lateMs = 15 * 60_000
const services = [
  { id: 'audit', label: 'audit', icon: 'audit', queues: ['audit-'] },
  {
    id: 'data',
    label: 'obQueueData',
    icon: 'trend',
    queues: [
      'keyword-data-',
      'keyword-discovery-',
      'suggestions-',
      'market-data-',
      'market-places-',
      'local-volume-',
      'content-comparison',
    ],
  },
  { id: 'agents', label: 'cnProduct_agent', icon: 'bot', queues: ['agent-'] },
  { id: 'schedules', label: 'obQueueSchedules', icon: 'clock', queues: ['automation-'] },
  { id: 'mail', label: 'obMail', icon: 'mail', queues: ['mail-'] },
  { id: 'reports', label: 'obQueueReports', icon: 'chart', queues: [] },
] as const satisfies readonly {
  id: string
  label: Label
  icon: SymbolName
  queues: readonly string[]
}[]
export type Service = {
  id: string
  label: Label
  icon: SymbolName
  waiting: number
  oldestMs: number | null
}
// The queues of the server under the names a person knows. A new queue counts with the reports.
export function serviceRows(queues: OperatorBoard['attention']['queues']): Service[] {
  const place = (name: string) =>
    services.find((service) => service.queues.some((queue) => name.startsWith(queue)))?.id ?? 'reports'
  return services.map(({ id, label, icon }) => {
    const own = queues.filter((queue) => place(queue.name) === id)
    const ages = own.flatMap(({ oldestMs }) => (oldestMs === null ? [] : [oldestMs]))
    return {
      id,
      label,
      icon,
      waiting: own.reduce((sum, queue) => sum + queue.waiting, 0),
      oldestMs: ages.length ? Math.max(...ages) : null,
    }
  })
}

// ---------- Ages ----------
export function ageText(ms: number, locale: Locale) {
  const [value, unit] =
    ms < hour
      ? [Math.max(1, Math.round(ms / 60_000)), 'minute']
      : ms < 48 * hour
        ? [Math.round(ms / hour), 'hour']
        : [Math.round(ms / (24 * hour)), 'day']
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit,
    unitDisplay: unit === 'day' ? 'long' : 'short',
  }).format(value)
}

// ---------- Causes ----------
// What the operator can do about it. Everything else settles itself or belongs to the customer.
type Way =
  | { kind: 'server'; commands: Command[]; guide: DocsPage }
  // One line that reads a file of the operator, so it only fits the package.
  | { kind: 'file'; line: string | undefined; guide: DocsPage }
  | { kind: 'providers' }
  | { kind: 'none' }
export type Advice = { title: Label; text: Label; steps: Label[]; way: Way }
const group = {
  provider: { text: 'obProviderText', steps: ['obProviderFix', 'obStartAgain'] },
  // The provider or the network had a short disturbance.
  passing: { text: 'obPassingText', steps: [] },
  website: { text: 'obWebsiteText', steps: [] },
  customer: { text: 'obCustomerText', steps: [] },
  answer: { text: 'obAnswerText', steps: ['obAnswerCheck', 'obAnswerReport'] },
} as const satisfies Record<string, { text: Label; steps: readonly Label[] }>
const reasons = {
  balance: ['obWhyBalance', 'provider'],
  account: ['obWhyAccount', 'provider'],
  access: ['obWhyAccount', 'provider'],
  tariff: ['obWhyTariff', 'provider'],
  rates: ['obWhyRates', 'provider'],
  provider_limit: ['obWhyLimit', 'provider'],
  busy: ['obWhyBusy', 'passing'],
  interrupted: ['obWhyInterrupted', 'passing'],
  late: ['obWhyLate', 'passing'],
  timed_out: ['obWhyTime', 'passing'],
  expired: ['obWhyExpired', 'passing'],
  declined: ['obWhyDeclined', 'passing'],
  unavailable: ['obWhyUnavailable', 'passing'],
  empty: ['obWhyEmpty', 'passing'],
  check_failed: ['obWhyCheck', 'passing'],
  fetch_denied: ['obWhyDenied', 'website'],
  dns_failed: ['obWhyDns', 'website'],
  redirect_foreign: ['obWhyRedirect', 'website'],
  robots: ['obWhyRobots', 'website'],
  unreachable: ['obWhyUnreachable', 'website'],
  oversize: ['obWhyOversize', 'website'],
  unsupported: ['obWhyUnsupported', 'website'],
  access_changed: ['obWhyChanged', 'customer'],
  revoked: ['obWhyChanged', 'customer'],
  permission: ['obWhyPermission', 'customer'],
  no_access: ['obWhyPermission', 'customer'],
  not_exposed: ['obWhyPermission', 'customer'],
  unfunded: ['obWhyUnfunded', 'customer'],
  budget: ['obWhyBudget', 'customer'],
  budget_exhausted: ['obWhyBudget', 'customer'],
  limit: ['obWhyBudget', 'customer'],
  day: ['obWhyBudget', 'customer'],
  selection: ['obWhySelection', 'customer'],
  cancelled: ['obWhyCancelled', 'customer'],
  rejected: ['obWhyRejected', 'answer'],
  invalid: ['obWhyRejected', 'answer'],
  unreadable: ['obWhyUnreadable', 'answer'],
  model_price: ['aiModelPrice', 'customer'],
  invalid_response: ['obWhyUnreadable', 'answer'],
  oversized: ['obWhyOversized', 'answer'],
  undelivered: ['obWhyUndelivered', 'answer'],
  reconcile: ['obWhyReceipt', 'answer'],
  unknown_receipt: ['obWhyReceipt', 'answer'],
  unresolved: ['obWhyReceipt', 'answer'],
} as const satisfies Record<Reason, readonly [Label, keyof typeof group]>

const receiptLine =
  'reconcile-cloud --home "$INSTANCE" --email "$OPERATOR_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" --receipt "$FILE" --confirm'
// A sale is matched in the Cloud, a purchase with the own access through the invoice check.
export function advice({ state, reason }: Pick<Cause, 'state' | 'reason'>, selling: boolean): Advice {
  if (state === 'unresolved')
    return {
      title: 'obWhyReceipt',
      text: 'obReceiptText',
      steps: selling ? ['obReceiptFind', 'obReceiptMatch'] : ['obReceiptFind', 'obReceiptGuide'],
      way: { kind: 'file', line: selling ? receiptLine : undefined, guide: 'invoices' },
    }
  if (state === 'stalled')
    return {
      title: 'obWhyStalled',
      text: 'obStalledText',
      steps: ['obStalledWait', 'obStalledCheck'],
      way: { kind: 'server', commands: ['status'], guide: 'services' },
    }
  if (reason === null)
    return { title: 'obWhyNone', text: 'obNoneText', steps: ['obAnswerReport'], way: { kind: 'none' } }
  const [title, kind] = reasons[reason]
  const { text, steps } = group[kind]
  return {
    title,
    text,
    steps: [...steps],
    way: kind === 'provider' ? { kind: 'providers' } : { kind: 'none' },
  }
}
// Red: somebody has to act. Amber: worth a look. Everything else is only counted.
export function causeTone(cause: Pick<Cause, 'state' | 'reason'>) {
  if (cause.state === 'unresolved') return 'red'
  if (cause.state === 'stalled') return 'amber'
  const kind = cause.reason && reasons[cause.reason][1]
  return kind === 'provider' ? 'red' : kind === 'answer' || cause.reason === null ? 'amber' : 'neutral'
}

// ---------- Kinds ----------
const kinds = {
  audit: 'audit',
  metrics: 'odMetrics',
  serp: 'odSerp',
  tracking: 'fundsTracking',
  domainSnapshot: 'odDomain',
  marketLinks: 'fundsLinks',
  visibility: 'odQuery',
  discovery: 'fundsDiscovery',
  area: 'fundsArea',
  agent: 'fundsAgent',
  companyBrief: 'odBrief',
  reviewAnswer: 'odReviewAnswer',
  websiteAnalysis: 'odWebsiteAnalysis',
  answerLab: 'odAnswerLab',
  contentComparison: 'odContentComparison',
  studyWording: 'odStudyWording',
  localVolume: 'odVolume',
  connect: 'obConnectSale',
  linkCheck: 'obLinkCheck',
  domainCheck: 'obDomainCheck',
} as const satisfies Record<Run['kind'], Label>
export const kindName = (t: Translate, kind: Run['kind']) => t(kinds[kind])
export const shortId = (id: string) => id.slice(0, 8)
