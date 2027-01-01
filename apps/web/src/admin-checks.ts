import type { AutomaticBackup } from '@crawlfoundry/contracts/session'
import type { ConnectView, StopReason } from '@crawlfoundry/contracts/connect-installation'
import type { MailSettings } from '@crawlfoundry/contracts/mail'
import type {
  GithubSetup,
  ProviderKind,
  ProviderSetting,
  ProviderSettings,
  ProviderSetupReason,
} from '@crawlfoundry/contracts/provider-settings'
import { backupView, type BackupView, type CheckTone, type Status } from './backup-state.ts'
import type { Label } from './messages.ts'
import { problemStates } from './provider-problem.ts'
import { serviceViews } from './service-state.ts'

export type AdminSection =
  | 'figures'
  | 'runs'
  | 'sales'
  | 'providers'
  | 'connect'
  | 'payments'
  | 'system'
  | 'users'
  | 'organizations'
  | 'registration'
export type Check = { state: Label; tone: CheckTone }
export type AdminProblem = {
  id: string
  tone: 'amber' | 'red'
  title: Label
  effect: Label
  section: AdminSection
  provider?: ProviderKind
  at?: number
  used?: number
  limit?: number
  // An archive somebody has to move.
  file?: string
}
export type AdminChecks = {
  services: Check
  backup: Check
  providers: Check
  mail: Check
  problems: AdminProblem[]
  // Everything was read. Only then may the page say that all is well.
  complete: boolean
}

const unread: Check = { state: 'adUnread', tone: 'amber' }
const limitOf = (item: ProviderSetting, key: string) => {
  const value = item.settings[key]
  return typeof value === 'number' ? value : 0
}
// A limit of 0 is a deliberate stop, not a problem.
function reached(item: ProviderSetting) {
  const month = limitOf(item, 'monthlyLimitCents')
  if (month > 0 && item.usage.monthCents >= month)
    return { title: 'adMonthReached', used: item.usage.monthCents, limit: month } as const
  const day = limitOf(item, 'dailyLimitCents')
  if (day > 0 && item.usage.dayCents >= day)
    return { title: 'adDayReached', used: item.usage.dayCents, limit: day } as const
  return undefined
}
const outcomes = {
  auth: ['adProviderAuth', 'adProviderAuthDo'],
  unavailable: ['adProviderDown', 'adProviderTestDo'],
  invalid: ['adProviderInvalid', 'adProviderTestDo'],
} as const satisfies Record<string, readonly [Label, Label]>

// The provider answers, but the account cannot pay.
const unpaid = {
  balance: ['adProviderEmpty', 'adProviderEmptyDo'],
  key_limit: ['adProviderKeyFull', 'adProviderKeyFullDo'],
} as const satisfies Partial<Record<ProviderSetupReason, readonly [Label, Label]>>
function outcomeOf({ testOutcome, testReason }: ProviderSetting) {
  if (!testOutcome || testOutcome === 'ok') return undefined
  return testReason === 'balance' || testReason === 'key_limit'
    ? unpaid[testReason]
    : outcomes[testOutcome]
}

// Without an account for SEO data its service has nothing to do yet.
export function marketDown(providers: ProviderSettings | undefined) {
  const { market, items = [], fallback = [] } = providers ?? {}
  const used = items.some((item) => item.kind === 'dataforseo') || fallback.includes('dataforseo')
  return used && market !== 'ready' ? market : undefined
}
const marketStates = {
  stopped: { state: 'adMarketOff', tone: 'red' },
  missing: { state: 'adMarketNone', tone: 'red' },
} as const satisfies Record<string, Check>

export function providerState(
  item: ProviderSetting | undefined,
  fallback: boolean,
  market?: ReturnType<typeof marketDown>,
): Check {
  if (market) return marketStates[market]
  if (!item)
    return fallback ? { state: 'prvFile', tone: 'neutral' } : { state: 'prvOff', tone: 'neutral' }
  if (item.testReason) return { state: problemStates[item.testReason], tone: 'amber' }
  if (item.testOutcome && item.testOutcome !== 'ok')
    return { state: `prvOutcome_${item.testOutcome}`, tone: 'amber' }
  // Stored and right, but nobody has switched it on or somebody has switched it off.
  if (item.settings.monthlyLimitCents === 0) return { state: 'gvNotOn', tone: 'neutral' }
  if (reached(item)) return { state: 'adLimitReached', tone: 'amber' }
  return item.testOutcome ? { state: 'adWorks', tone: 'teal' } : { state: 'prvNever', tone: 'neutral' }
}

export function failedMailTest(mail: MailSettings) {
  return (mail.configured || mail.connectTest) && mail.test?.state === 'failed' ? mail.test : null
}

export function mailState(mail: MailSettings): Check {
  if (failedMailTest(mail)) return { state: 'adMailFailed', tone: 'amber' }
  if (!mail.configured)
    return mail.kinds.some(({ way }) => way === 'connect')
      ? { state: 'mailViaConnect', tone: 'teal' }
      : { state: 'prvOff', tone: 'neutral' }
  return mail.test?.state === 'sent'
    ? { state: 'adWorks', tone: 'teal' }
    : { state: 'prvNever', tone: 'neutral' }
}

// Why the balance buys nothing now. The Connect page and the overview say the same.
export const linkStops = {
  sales: ['cnSalesOff', 'cnSalesOffText'],
  held: ['cnHeld', 'cnHeldText'],
  debt: ['cnDebt', 'cnDebtText'],
  balance: ['cnEmpty', 'cnEmptyText'],
  month: ['cnMonthFull', 'cnMonthFullText'],
  day: ['cnDayFull', 'cnDayFullText'],
} as const satisfies Record<StopReason, readonly [Label, Label]>
const linkProblems = {
  restored: ['cnRestored', 'cnRestoredText'],
  copied: ['cnCopied', 'cnCopiedText'],
  paused: ['cnPaused', 'cnPausedText'],
} as const satisfies Record<string, readonly [Label, Label]>
export const linkedSource = (connect: ConnectView | undefined) =>
  connect?.sources.data.source === 'connect' && !!connect.link && connect.link.state !== 'ended'
// One entry per cause. Whatever only follows from it stays out.
function serviceProblems(status: Status): AdminProblem[] {
  const problem = (id: string, tone: AdminProblem['tone'], title: Label, effect: Label) => [
    { id, tone, title, effect, section: 'system' as const },
  ]
  if (!status.worker) return problem('worker', 'red', 'adWorkerDown', 'adWorkerDownDo')
  if (!status.browser) return problem('browser', 'red', 'adBrowserDown', 'adBrowserDownDo')
  const { crawls, preview } = serviceViews(status)
  if (crawls.tone === 'amber') return problem('crawls', 'amber', 'syCrawlsOff', 'syCrawlsOffDo')
  return preview.tone === 'red' ? problem('preview', 'amber', 'syPreviewDown', 'syRestart') : []
}
function backupProblems(
  backup: AutomaticBackup | undefined,
  view: BackupView | undefined,
  status: Status | undefined,
): AdminProblem[] {
  // With the worker down as well, one start brings both back.
  if (view?.title === 'sySilent' && status?.worker === false) return []
  if (view?.problem)
    return [
      {
        id: 'backup',
        tone: view.tone === 'red' ? 'red' : 'amber',
        title: view.title,
        effect: view.text,
        section: 'system',
        ...(backup?.futureFile ? { file: backup.futureFile } : {}),
      },
    ]
  // The copy only matters once the backup itself is fine.
  return backup?.copyState === 'failed'
    ? [
        {
          id: 'copy',
          tone: 'amber',
          title: 'syCopyFailed',
          effect: 'syCopyDo',
          section: 'system',
        },
      ]
    : []
}
// Purchases from the balance stand still and somebody can change that.
function linkProblem(connect: ConnectView | undefined): AdminProblem[] {
  const link = linkedSource(connect) ? connect?.link : null
  if (!link || link.state === 'ended') return []
  const labels =
    link.state !== 'active'
      ? linkProblems[link.state]
      : link.stopped && link.stopped !== 'sales' && linkStops[link.stopped]
  if (!labels) return []
  const [title, effect] = labels
  return [{ id: 'connect', tone: 'amber', title, effect, section: 'connect' }]
}

// What the server confirms today, most urgent first. A source that could not be
// read is never counted as healthy.
export function adminChecks(
  {
    status,
    backup,
    providers,
    mail,
    connect,
  }: {
    status: Status | undefined
    backup: AutomaticBackup | undefined
    providers: ProviderSettings | undefined
    mail: MailSettings | undefined
    connect?: ConnectView | undefined
  },
  now: number,
): AdminChecks {
  const kept = backupView(backup, status, now)
  const services = status ? serviceProblems(status) : []
  const problems = [...services, ...backupProblems(backup, kept, status)]
  const market = marketDown(providers)
  if (market)
    problems.push({
      id: 'market',
      tone: 'red',
      title: 'adMarketDown',
      effect: market === 'stopped' ? 'adMarketStopped' : 'adMarketMissing',
      section: 'providers',
    })
  const linked = linkProblem(connect)
  problems.push(...linked)
  let disturbed = !!market || linked.length > 0
  for (const item of providers?.items ?? []) {
    const failed = outcomeOf(item)
    const full = reached(item)
    if (failed)
      problems.push({
        id: item.kind,
        tone: 'amber',
        title: failed[0],
        effect: failed[1],
        section: 'providers',
        provider: item.kind,
        ...(item.testedAt ? { at: item.testedAt } : {}),
      })
    if (full)
      problems.push({
        id: item.kind + '-limit',
        tone: 'amber',
        title: full.title,
        effect: 'adLimitDo',
        section: 'providers',
        provider: item.kind,
        used: full.used,
        limit: full.limit,
      })
    disturbed ||= !!failed || !!full
  }
  const failedTest = mail && failedMailTest(mail)
  if (failedTest)
    problems.push({
      id: 'mail',
      tone: 'amber',
      title: 'adMailBroken',
      effect: 'adMailBrokenDo',
      section: 'providers',
      at: failedTest.finishedAt ?? failedTest.createdAt,
    })
  const known =
    (providers?.items.length ?? 0) + (providers?.fallback.length ?? 0) + (linkedSource(connect) ? 1 : 0)
  return {
    services: !status
      ? unread
      : !services[0]
        ? { state: 'readyService', tone: 'teal' }
        : services[0].tone === 'red'
          ? { state: 'adSilent', tone: 'red' }
          : { state: 'adDisturbed', tone: 'amber' },
    backup: kept ?? unread,
    providers: !providers
      ? unread
      : disturbed
        ? { state: 'adDisturbed', tone: 'amber' }
        : known
          ? { state: 'adNoProblem', tone: 'teal' }
          : { state: 'prvOff', tone: 'neutral' },
    mail: mail ? mailState(mail) : unread,
    problems: problems.sort((a, b) => Number(b.tone === 'red') - Number(a.tone === 'red')),
    complete: !!status && !!kept && !!providers && !!mail,
  }
}

export function githubState({ steps: [app] }: GithubSetup): Check {
  if (app?.state === 'done') return { state: 'adWorks', tone: 'teal' }
  return { state: app?.reason ? 'gxHubOff' : 'prvOff', tone: 'neutral' }
}
