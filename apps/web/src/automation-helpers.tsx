import type {
  AutomationRunRecord,
  AutomationSchedule,
  AutomationToolKind,
  CalendarDay,
  ScheduleRhythm,
  ScheduleScope,
} from '@crawlfoundry/contracts/automation'
import { Badge, type SymbolName } from '@crawlfoundry/ui'
import type { Locale, Translate } from './messages.ts'

// "Nächste Termine" in Geplant and in the tool view: the planned future slots of
// the calendar, so both lists name the same dates.
export function nextSlots(days: readonly CalendarDay[] | undefined, scheduleId?: string, count = 3) {
  const now = Date.now()
  return (days ?? [])
    .flatMap((d) => d.items)
    .filter(
      (i) => i.status === 'planned' && i.slotAt > now && (!scheduleId || i.scheduleId === scheduleId),
    )
    .map((i) => i.slotAt)
    .sort((x, y) => x - y)
    .slice(0, count)
}

export function euroCents(cents: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-US', {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100)
}

export function toolLabel(tool: AutomationToolKind, t: Translate): string {
  switch (tool) {
    case 'audit':
      return t('autoToolAudit')
    case 'tracking':
      return t('autoToolTracking')
    case 'metrics':
      return t('autoToolMetrics')
    case 'visibility':
      return t('autoToolVisibility')
    case 'market':
      return t('autoToolMarket')
    case 'links':
      return t('autoToolLinks')
    case 'competitors':
      return t('autoToolCompetitors')
    case 'reports':
      return t('autoToolReports')
    case 'index':
      return t('autoToolIndex')
    case 'watch':
      return t('autoToolWatch')
    case 'local':
      return t('autoToolLocal')
  }
}

const toolIcons: Record<AutomationToolKind, SymbolName> = {
  audit: 'audit',
  tracking: 'trend',
  metrics: 'chart',
  visibility: 'bot',
  market: 'globe',
  links: 'link',
  competitors: 'team',
  reports: 'chart',
  index: 'search',
  watch: 'eye',
  local: 'place',
}
const toolTones: Record<AutomationToolKind, string> = {
  audit: 'audit',
  tracking: 'rankings',
  metrics: 'rankings',
  visibility: 'ai',
  market: 'neutral',
  links: 'backlinks',
  competitors: 'neutral',
  reports: 'neutral',
  index: 'audit',
  watch: 'neutral',
  local: 'rankings',
}
export const toolIcon = (tool: AutomationToolKind) => toolIcons[tool]
export const toolTone = (tool: AutomationToolKind) => toolTones[tool]

// Explains why a scheduled run did not start, in the words of the customer.
const reasons = {
  site_quota_exceeded: 'autoReasonSiteQuota',
  account_quota_exceeded: 'autoReasonAccountQuota',
  run_cap_exceeded: 'autoReasonRunCap',
  month_cap_exceeded: 'autoReasonMonthCap',
  total_cap_exceeded: 'vsReasonTotalCap',
  budget_counter_exceeded: 'autoReasonMonthCap',
  insufficient_balance: 'autoReasonBalance',
  permission: 'autoReasonPermission',
  previous_running: 'autoReasonPreviousRunning',
  price_changed: 'autoReasonPriceChanged',
  prices_unavailable: 'autoReasonPricesUnavailable',
  no_quote: 'autoReasonNoQuote',
  not_supported: 'autoReasonNotSupported',
  site_crawl_unscheduled: 'autoReasonSiteCrawl',
  crawl_scope_invalid: 'autoAuditInvalid',
  offline_workspace: 'autoReasonSiteCrawl',
  site_busy: 'autoReasonSiteBusy',
  missed: 'autoReasonMissed',
  creator_permission: 'autoReasonCreatorPermission',
  agent_access: 'autoReasonAgentAccess',
  agent_budget: 'autoReasonAgentBudget',
  crawl_limit: 'autoReasonCrawlLimit',
  crawler_offline: 'autoReasonCrawlerOffline',
  site_unavailable: 'autoReasonSiteUnavailable',
  paused: 'autoReasonPaused',
  start_error: 'autoReasonStartError',
  no_price: 'autoReasonNoPrice',
  denied: 'autoReasonDenied',
  order_open: 'autoReasonOrderOpen',
  order_failed: 'autoReasonOrderFailed',
  order_cancelled: 'autoReasonOrderFailed',
  order_removed: 'autoReasonOrderFailed',
  order_unresolved: 'autoReasonOrderUnresolved',
  selection: 'autoReasonSelection',
  report_missing: 'autoReasonReportMissing',
  report_rhythm: 'autoReasonReportRhythm',
  report_busy: 'autoReasonReportBusy',
  report_skipped: 'autoReasonReportSkipped',
  report_removed: 'autoReasonReportMissing',
  edition_exists: 'autoReasonEditionExists',
  no_prompts: 'vsReasonNoPrompts',
  sale_closed: 'vsReasonSaleClosed',
  account_changed: 'vsReasonAccountChanged',
  no_answers: 'vsReasonNoAnswers',
  index_off: 'autoReasonIndexOff',
} as const
export function runReason(reason: string, t: Translate): string {
  const key = reasons[reason as keyof typeof reasons]
  return key ? t(key) : t('autoReasonOther')
}

function clock(timeOfDay: string, locale: Locale) {
  const time = Date.parse(`2000-01-01T${timeOfDay}Z`)
  return new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: 'UTC' }).format(time)
}

export function formatRhythm(rhythm: ScheduleRhythm, locale: Locale): string {
  const names =
    locale === 'de'
      ? ['', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
      : ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const t = clock(rhythm.timeOfDay, locale)
  if (rhythm.frequency === 'once') {
    return locale === 'de' ? `Einmalig · ${rhythm.startDate} ${t}` : `Once · ${rhythm.startDate} ${t}`
  }
  if (rhythm.frequency === 'daily') {
    return locale === 'de' ? `Täglich · ${t}` : `Daily · ${t}`
  }
  if (rhythm.frequency === 'weekly') {
    const days = [...(rhythm.weekdays ?? [1])].sort((a, b) => a - b)
    if (days.length === 5 && days.join(',') === '1,2,3,4,5') {
      return locale === 'de' ? `Mo–Fr · ${t}` : `Mon–Fri · ${t}`
    }
    if (days.length === 7) return locale === 'de' ? `Täglich · ${t}` : `Daily · ${t}`
    return `${days.map((d) => names[d]).join(', ')} · ${t}`
  }
  const day = rhythm.monthDay ?? Number.parseInt(rhythm.startDate.slice(8, 10), 10)
  return locale === 'de' ? `Monatl. ${day}. · ${t}` : `Monthly ${day} · ${t}`
}

// What a paid schedule may still cost. One from before has no total.
export function formatTotal(schedule: AutomationSchedule, t: Translate, locale: Locale): string {
  const { capTotalCents, totalLeftCents } = schedule
  return capTotalCents == null
    ? t('autoNoTotal')
    : t('autoTotalLeftOf', {
        left: euroCents(totalLeftCents ?? 0, locale),
        total: euroCents(capTotalCents, locale),
      })
}

export function formatScope(scope: ScheduleScope, locale: Locale): string {
  if (scope.kind === 'audit') {
    const m =
      scope.mode === 'render'
        ? locale === 'de'
          ? 'JS-Rendering'
          : 'JS render'
        : scope.mode === 'sitemap'
          ? 'Sitemap'
          : scope.mode === 'list'
            ? locale === 'de'
              ? 'URL-Liste'
              : 'URL list'
            : 'HTML-Crawl'
    return `${scope.maxPages} ${locale === 'de' ? 'Seiten' : 'pages'} · ${m}`
  }
  if (scope.kind === 'tracking') {
    const src =
      scope.filter === 'all'
        ? locale === 'de'
          ? 'Alle getrackten'
          : 'All tracked'
        : scope.filter === 'starred'
          ? locale === 'de'
            ? 'Priorisierte'
            : 'Priority'
          : scope.filter === 'tag'
            ? `#${scope.tag ?? ''}`
            : `${scope.keywordIds?.length ?? 0} Keywords`
    return `${src} · Top ${scope.depth}`
  }
  if (scope.kind === 'metrics')
    return locale === 'de'
      ? `Älter als ${scope.olderThanDays} Tage`
      : `Older than ${scope.olderThanDays} days`
  if (scope.kind === 'visibility') {
    const de = locale === 'de'
    const questions =
      scope.prompts === 'tracked'
        ? de
          ? 'Alle beobachteten Fragen'
          : 'All tracked questions'
        : `${scope.promptIds?.length ?? 0} ${de ? 'Fragen' : 'questions'}`
    return `${questions} · ${scope.providers.length} ${de ? 'Anbieter' : 'providers'}`
  }
  if (scope.kind === 'links') return locale === 'de' ? 'Verweisende Domains' : 'Referring domains'
  if (scope.kind === 'reports') return locale === 'de' ? 'Berichtsausgabe' : 'Report edition'
  if (scope.kind === 'index') return locale === 'de' ? 'Geprüfte Seiten' : 'Checked pages'
  if (scope.kind === 'watch') return locale === 'de' ? 'Vorhandene Messwerte' : 'Stored measurements'
  return scope.label || scope.domain || scope.reportType || scope.kind
}

export function RunStatusBadge({
  status,
  t,
}: {
  status: AutomationRunRecord['status'] | null
  t: Translate
}) {
  switch (status) {
    case 'completed':
      return <Badge tone="teal">{t('autoStateCompleted')}</Badge>
    case 'failed':
      return <Badge tone="red">{t('autoStateFailed')}</Badge>
    case 'blocked_quota':
      return <Badge tone="amber">{t('autoStateBlockedQuota')}</Badge>
    case 'blocked_budget':
      return <Badge tone="amber">{t('autoStateBlockedBudget')}</Badge>
    case 'started':
      return <Badge tone="blue">{t('autoStateStarted')}</Badge>
    case 'claimed':
      return <Badge tone="blue">{t('autoStateClaimed')}</Badge>
    case 'skipped':
    case null:
      return <Badge tone="neutral">{status === 'skipped' ? t('autoStateSkipped') : '–'}</Badge>
  }
}

export function PauseGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
      <rect x="4" y="3" width="3" height="10" rx="0.8" />
      <rect x="9" y="3" width="3" height="10" rx="0.8" />
    </svg>
  )
}

export function RunChain({
  runs,
  locale,
}: {
  runs: Array<{ runId?: string; id?: string; slotAt: number; status: AutomationRunRecord['status'] }>
  locale: Locale
}) {
  const ordered = [...runs].slice(-10)
  return (
    <span className="auto-run-chain" aria-hidden="true">
      {ordered.map((r, i) => {
        const dt = new Date(r.slotAt).toLocaleDateString(locale === 'de' ? 'de-DE' : 'en-US')
        return (
          <span
            key={r.runId ?? r.id ?? i}
            className="auto-run-pip"
            data-status={r.status}
            title={`${dt} · ${r.status}`}
          />
        )
      })}
    </span>
  )
}

// Two-part bar without inline styles: used (solid) and planned (light), scaled to the limit.
export function AutoMeter({
  used,
  planned = 0,
  limit,
}: {
  used: number
  planned?: number
  limit: number
}) {
  const scale = (n: number) => Math.max(0, Math.min(100, (n / Math.max(1, limit)) * 100))
  const a = scale(used)
  const b = Math.min(100 - a, scale(planned))
  return (
    <svg className="auto-meter" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
      <rect className="auto-meter-track" width="100" height="6" />
      <rect className="auto-meter-used" width={a} height="6" />
      <rect className="auto-meter-planned" x={a} width={b} height="6" />
    </svg>
  )
}
