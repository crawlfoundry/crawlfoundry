import { backupHealth, type OperatorDiagnostics } from '@crawlfoundry/contracts/session'
import type { ConnectView, StopReason } from '@crawlfoundry/contracts/connect-installation'
import type { MailSettings } from '@crawlfoundry/contracts/mail'
import type {
  ProviderKind,
  ProviderSetting,
  ProviderSettings,
} from '@crawlfoundry/contracts/provider-settings'
import type { z } from 'zod'
import type { Label } from './messages.ts'

export type AdminSection =
  'providers' | 'connect' | 'payments' | 'system' | 'users' | 'organizations' | 'registration'
export type CheckTone = 'teal' | 'amber' | 'red' | 'neutral'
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
type Status = z.infer<typeof OperatorDiagnostics>

const unread: Check = { state: 'adUnread', tone: 'amber' }
const backupStates = {
  verified: { state: 'opVerified', tone: 'teal' },
  older_than_a_day: { state: 'opOutdated', tone: 'amber' },
  missing: { state: 'opMissing', tone: 'amber' },
  unverified: { state: 'opUnverified', tone: 'amber' },
  failed: { state: 'opFailed', tone: 'red' },
} as const satisfies Record<ReturnType<typeof backupHealth>['status'], Check>
const backupProblems = {
  older_than_a_day: ['adBackupOld', 'adBackupDo'],
  missing: ['adBackupMissing', 'adBackupDo'],
  unverified: ['adBackupUnverified', 'adBackupTest'],
  failed: ['adBackupFailed', 'adBackupDo'],
} as const satisfies Record<string, readonly [Label, Label]>

export function backupOf(status: Status, now: number) {
  const failure = status.events.find((e) => e.event === 'backup_failed')
  return backupHealth(
    { ...status, failedAt: failure?.at ?? null },
    status.diagnostics?.observedAt ?? now,
  ).status
}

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
  if (item.testOutcome && item.testOutcome !== 'ok')
    return { state: `prvOutcome_${item.testOutcome}`, tone: 'amber' }
  if (reached(item)) return { state: 'adLimitReached', tone: 'amber' }
  return item.testOutcome ? { state: 'adWorks', tone: 'teal' } : { state: 'prvNever', tone: 'neutral' }
}

export function mailState(mail: MailSettings): Check {
  if (!mail.configured) return { state: 'prvOff', tone: 'neutral' }
  if (mail.test?.state === 'failed') return { state: 'adMailFailed', tone: 'amber' }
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
    providers,
    mail,
    connect,
  }: {
    status: Status | undefined
    providers: ProviderSettings | undefined
    mail: MailSettings | undefined
    connect?: ConnectView | undefined
  },
  now: number,
): AdminChecks {
  const problems: AdminProblem[] = []
  if (status) {
    if (!status.worker)
      problems.push({
        id: 'worker',
        tone: 'red',
        title: 'adWorkerDown',
        effect: 'adWorkerDownDo',
        section: 'system',
      })
    // Only a running worker confirms the fetch service.
    else if (!status.browser)
      problems.push({
        id: 'browser',
        tone: 'red',
        title: 'adBrowserDown',
        effect: 'adBrowserDownDo',
        section: 'system',
      })
  }
  const backup = status && backupOf(status, now)
  if (backup && backup !== 'verified') {
    const [title, effect] = backupProblems[backup]
    problems.push({ id: 'backup', tone: backupStates[backup].tone, title, effect, section: 'system' })
  }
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
    const failed = item.testOutcome && item.testOutcome !== 'ok' ? outcomes[item.testOutcome] : undefined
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
  if (mail?.configured && mail.test?.state === 'failed')
    problems.push({
      id: 'mail',
      tone: 'amber',
      title: 'adMailBroken',
      effect: 'adMailBrokenDo',
      section: 'providers',
      at: mail.test.finishedAt ?? mail.test.createdAt,
    })
  const known =
    (providers?.items.length ?? 0) + (providers?.fallback.length ?? 0) + (linkedSource(connect) ? 1 : 0)
  return {
    services: !status
      ? unread
      : status.worker && status.browser
        ? { state: 'readyService', tone: 'teal' }
        : { state: 'adSilent', tone: 'red' },
    backup: backup ? backupStates[backup] : unread,
    providers: !providers
      ? unread
      : disturbed
        ? { state: 'adDisturbed', tone: 'amber' }
        : known
          ? { state: 'adNoProblem', tone: 'teal' }
          : { state: 'prvOff', tone: 'neutral' },
    mail: mail ? mailState(mail) : unread,
    problems: problems.sort((a, b) => Number(b.tone === 'red') - Number(a.tone === 'red')),
    complete: !!status && !!providers && !!mail,
  }
}
