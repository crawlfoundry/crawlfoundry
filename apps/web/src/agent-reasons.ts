import {
  AgentStartReason,
  type agentStartFamily,
  type StartDetails,
} from '@crawlfoundry/contracts/reasons'
import type { AgentRow, AgentSchedule, AgentStart, Environment } from '@crawlfoundry/contracts/agents'
import { RequestError } from './api-response.ts'
import type { Readiness } from './action-api.ts'
import type { Label, Translate } from './messages.ts'

// Why an agent can or cannot work, in one table for the plan, the start window, the team
// and the settings. Every reason names the text and the one step that settles it.

// Where the button leads or what it does on the spot (agent-state.tsx).
export type Fix =
  | 'setup'
  | 'add'
  | 'model'
  | 'resume'
  | 'budget'
  | 'computer'
  | 'work'
  | 'task'
  | 'restore'
  | 'plan'
  | 'price'
  | 'start'
  | 'schedule'
  | 'modules'
  | 'access'
  | 'members'
  | 'archive'
  | 'funds'
  | 'cap'
  | 'spending'
  | 'key'
  | 'credits'
  | 'account'
  | 'providers'
  | 'connect'
  | 'system'
  | 'runs'
// Who may use the button. Everyone else reads who can.
export type Helper = 'anyone' | 'work' | 'team' | 'member' | 'admin' | 'operator'
export const helperOf = {
  setup: 'team',
  add: 'team',
  model: 'team',
  resume: 'team',
  budget: 'team',
  computer: 'team',
  schedule: 'team',
  work: 'work',
  restore: 'work',
  start: 'work',
  task: 'anyone',
  plan: 'anyone',
  price: 'anyone',
  access: 'member',
  spending: 'member',
  modules: 'admin',
  members: 'admin',
  archive: 'admin',
  funds: 'admin',
  cap: 'team',
  key: 'operator',
  credits: 'operator',
  account: 'operator',
  providers: 'operator',
  connect: 'operator',
  system: 'operator',
  runs: 'operator',
} as const satisfies Record<Fix, Helper>

type Reasons<F extends string> = {
  [K in AgentStartReason]: (typeof agentStartFamily)[K] extends F ? K : never
}[AgentStartReason]
type Transient = Reasons<'transient'>
// It goes on by itself. No button, only when.
type Waiting = { title: Label; then: Label }
type Solvable = {
  title: Label
  // A fact everybody needs.
  hint?: Label
  // What to do, for the one who may.
  how?: Label
  fix: Fix
  button: Label
}
export const agentStates = {
  no_agent: { title: 'awNoAgent', fix: 'setup', button: 'agSetUp' },
  no_match: { title: 'awNoMatch', fix: 'add', button: 'agAdd' },
  model_missing: { title: 'awModelMissing', fix: 'model', button: 'awOtherModel' },
  model_blocked: { title: 'awModelBlocked', fix: 'model', button: 'awOtherModel' },
  too_expensive: { title: 'awTooExpensive', fix: 'model', button: 'awOtherModel' },
  device_never: {
    title: 'awDeviceNever',
    hint: 'awDeviceNeverHint',
    fix: 'computer',
    button: 'pcConnect',
  },
  device_silent: {
    title: 'pcSilentTitle',
    how: 'awDeviceSilentHow',
    fix: 'computer',
    button: 'pcCheck',
  },
  device_signed_out: {
    title: 'pcSignedOutTitle',
    hint: 'pcSignedOutHint',
    fix: 'computer',
    button: 'pcSignInAgain',
  },
  device_outdated: {
    title: 'pcOutdatedTitle',
    how: 'pcOutdatedHint',
    fix: 'computer',
    button: 'pcUpdate',
  },
  device_blocked: {
    title: 'pcBlockedTitle',
    how: 'pcBlockedHint',
    fix: 'computer',
    button: 'pcSignInAgain',
  },
  device_preview: {
    title: 'pcPreviewTitle',
    how: 'pcPreviewHint',
    fix: 'computer',
    button: 'awSignInKey',
  },
  device_error: {
    title: 'pcBrokenTitle',
    how: 'pcBrokenHint',
    fix: 'computer',
    button: 'pcRepair',
  },
  device_unsuited: { title: 'awDeviceUnsuited', fix: 'model', button: 'awOtherModel' },
  paused: { title: 'awPaused', fix: 'resume', button: 'agResumeShort' },
  agent_budget: {
    title: 'awAgentBudget',
    how: 'awAgentBudgetHow',
    fix: 'budget',
    button: 'awChangeBudget',
  },
  nothing_to_do: { title: 'awNothingToDo', fix: 'work', button: 'awNewTask' },
  review: { title: 'awReview', fix: 'task', button: 'awCheckResult' },
  deferred: { title: 'awDeferred', fix: 'restore', button: 'awRestore' },
  task_removed: { title: 'awTaskRemoved', fix: 'plan', button: 'awToPlan' },
  preview_outdated: { title: 'awPreviewOutdated', fix: 'price', button: 'awNewPrice' },
  preview_expired: { title: 'awPreviewExpired', fix: 'price', button: 'awReloadPrice' },
  repository_changed: { title: 'awRepository', fix: 'price', button: 'awNewPrice' },
  off: { title: 'awOff', hint: 'awOffHint', fix: 'schedule', button: 'awSwitchOn' },
  changed: { title: 'awChanged', fix: 'schedule', button: 'awConfirmAgain' },
  stopped: { title: 'awStopped', fix: 'start', button: 'awStartAgain' },
  budget_exhausted: { title: 'awRunBudget', fix: 'start', button: 'awStartAgain' },
  time_limit: { title: 'awTimeLimit', how: 'awTimeLimitHow', fix: 'task', button: 'awInstruct' },
  module_disabled: { title: 'awModule', fix: 'modules', button: 'awModules' },
  start_forbidden: { title: 'awStartForbidden', fix: 'access', button: 'rqAskTitle' },
  costs_forbidden: { title: 'awCostsForbidden', fix: 'access', button: 'rqAskTitle' },
  archived: { title: 'awArchived', fix: 'archive', button: 'awUnarchive' },
  operator_not_owner: {
    title: 'awOperatorOwner',
    hint: 'awOperatorOwnerHint',
    fix: 'members',
    button: 'acOpenTeam',
  },
  storage_changed: { title: 'awStorage', fix: 'model', button: 'awCheckStorage' },
  no_model: { title: 'awNoModel', fix: 'setup', button: 'awChooseModels' },
  connect_balance: { title: 'awConnectBalance', fix: 'connect', button: 'awCheckBalance' },
  wallet_balance: { title: 'awWallet', fix: 'funds', button: 'awTopUp' },
  site_cap: { title: 'awSiteCap', fix: 'cap', button: 'awChangeLimit' },
  organization_limit: {
    title: 'awOrgLimit',
    how: 'awOrgLimitHow',
    fix: 'funds',
    button: 'awCheckLimit',
  },
  spending: { title: 'awSpending', fix: 'spending', button: 'awAskMore' },
  approver: {
    title: 'awApprover',
    hint: 'awApproverHint',
    fix: 'schedule',
    button: 'awTakeOver',
  },
  installation_disabled: { title: 'awInstallationOff', fix: 'system', button: 'awModules' },
  installation_paused: { title: 'awInstallationPaused', fix: 'system', button: 'awSystem' },
  key_missing: { title: 'awKeyMissing', fix: 'key', button: 'awSetUpKey' },
  key_untested: { title: 'awKeyUntested', fix: 'key', button: 'awCheckKey' },
  // The provider also answers this way when a permission is missing.
  provider_access: {
    title: 'awProviderAccess',
    how: 'awProviderAccessHow',
    fix: 'key',
    button: 'awCheckKey',
  },
  provider_balance: { title: 'awProviderBalance', fix: 'credits', button: 'awTopUp' },
  provider_limit: { title: 'awProviderLimit', fix: 'account', button: 'awCheckLimit' },
  key_limit: { title: 'awKeyLimit', hint: 'awKeyLimitHint', fix: 'key', button: 'awChangeLimit' },
  operator_only: { title: 'amOperatorOnly', fix: 'providers', button: 'agOpenProviders' },
  wallet_in_use: {
    title: 'awWalletInUse',
    hint: 'awWalletInUseHint',
    fix: 'funds',
    button: 'awBilling',
  },
  rate_missing: { title: 'awRateMissing', fix: 'key', button: 'awComplete' },
  limit_missing: { title: 'awLimitMissing', fix: 'key', button: 'awComplete' },
  settings_invalid: { title: 'awSettingsInvalid', fix: 'key', button: 'awComplete' },
  model_price: { title: 'aiModelPrice', fix: 'model', button: 'aiPricePreview' },
  model_price_changed: { title: 'awPriceChanged', fix: 'providers', button: 'awCheckPrice' },
  service_never: { title: 'awServiceNever', fix: 'system', button: 'awSystem' },
  service_silent: { title: 'agBlockService', fix: 'system', button: 'awSystem' },
  service_key: { title: 'awServiceKey', how: 'awServiceKeyHow', fix: 'key', button: 'awSaveKey' },
  // The operator allows it. Until then the team works on this server.
  computer_disabled: { title: 'agBlockComputer', fix: 'setup', button: 'awOtherPlace' },
  not_bound: { title: 'awNotBound', fix: 'connect', button: 'awConnect' },
  not_paired: { title: 'awNotPaired', fix: 'connect', button: 'awPair' },
  pairing_expired: { title: 'awPairingExpired', fix: 'connect', button: 'awRenew' },
  // Also stands for every detail of the account that only the operator may see.
  payer: { title: 'awPayer', fix: 'key', button: 'awCheckKey' },
  acceptance_unknown: { title: 'awUnknown', hint: 'awUnknownHint', fix: 'runs', button: 'awSeeRuns' },
  catalog_missing: { title: 'awCatalog', then: 'awCatalogThen' },
  provider_busy: { title: 'awProviderBusy', then: 'awSoonThen' },
  model_unavailable: { title: 'awModelSilent', then: 'awModelSilentThen' },
  service_busy: { title: 'awServiceBusy', then: 'awServiceBusyThen' },
  waiting: { title: 'awWaiting', then: 'awWaitingThen' },
  device_loading: { title: 'awDeviceLoading', then: 'awDeviceLoadingThen' },
  device_limit: { title: 'pcLimitTitle', then: 'pcLimitHint' },
  own_computer: { title: 'awOwnComputer', then: 'awOwnComputerThen' },
  cloud_unreleased: { title: 'awCloudLater', then: 'awCloudLaterThen' },
  connect_unreleased: { title: 'awConnectLater', then: 'awConnectLaterThen' },
  relay_unavailable: { title: 'awRelay', then: 'awSoonThen' },
  agent_reserved: { title: 'awReserved', then: 'awReservedThen' },
  busy: { title: 'awBusy', then: 'awBusyThen' },
  refused: { title: 'awRefused', then: 'awRefusedThen' },
  unavailable: { title: 'awUnavailable', then: 'awSoonThen' },
} as const satisfies Record<Transient, Waiting> & Record<Exclude<AgentStartReason, Transient>, Solvable>

export type AgentState = { reason: AgentStartReason } & StartDetails
// A pause by a person lasts until somebody ends it, one for the budget only until next month.
export const pauseState = ({ agentId, pausedBy }: AgentRow): AgentState => ({
  reason: pausedBy === 'budget' ? 'agent_budget' : 'paused',
  agentId,
})
export const stateText = (reason: AgentStartReason): Waiting | Solvable => agentStates[reason]
// The reason in one line, for a row that needs no button.
export const stateTitle = (t: Translate, reason: AgentStartReason, agent = t('awThisAgent')) =>
  t(stateText(reason).title, { agent, program: t('awYourProgram'), maker: t('awYourProvider') })

// Codes of the older parts of the answer, by the place or the source they belong to.
const older: Record<string, AgentStartReason> = {
  device_lost: 'device_silent',
  limit: 'key_limit',
  balance: 'wallet_balance',
}
function known(code: string, source: string): AgentStartReason {
  if (code === 'not_released') return source === 'connect' ? 'connect_unreleased' : 'cloud_unreleased'
  if (code === 'balance' && source === 'connect') return 'connect_balance'
  const parsed = AgentStartReason.safeParse(older[code] ?? code)
  // A newer server may name more. Its request still did not get through.
  return parsed.success ? parsed.data : 'unavailable'
}

// The first thing that keeps this agent, or else the whole team, from working. Null means it
// can work, undefined that the server does not say.
export function reasonOf(
  readiness: Readiness | null | undefined,
  agentId?: string,
): AgentStartReason | null | undefined {
  if (!readiness) return undefined
  const { source, place, reason, checks } = readiness
  const team = () => {
    // A silent service also closes the Cloud sale.
    const service = place.blockedBy[0]
    if (reason === 'cloud_unreleased' && (service === 'service_silent' || service === 'service_never'))
      return service
    if (reason) return known(reason, source.kind)
    if (reason === null) return null
    const option =
      place.kind === 'crawlfoundry' && source.options.find((row) => row.kind === source.kind)
    const code = (option && option.blockedBy[0]) || place.blockedBy[0]
    return code ? known(code, source.kind) : null
  }
  const own = agentId && checks?.find((row) => row.agentId === agentId)?.reason
  // With every agent blocked the team only repeats the reason of its first one.
  const first = checks?.every((row) => row.reason) && checks[0]?.reason === reason
  if (own && first) return known(own, source.kind)
  return team() ?? (own ? known(own, source.kind) : null)
}

// Why the last planned start brought nothing. Null when it brought a run.
export function attemptReason(
  { outcome, reason }: NonNullable<AgentStart['last']>,
  source: AgentSchedule['source'],
): AgentStartReason | null {
  return reason ?? (outcome === 'started' ? null : known(outcome, source ?? 'own_key'))
}

// What the connected computer itself reports.
export type ComputerState =
  | 'none'
  | 'loading'
  | 'signed_out'
  | 'ready'
  | 'working'
  | 'limit'
  | 'outdated'
  | 'blocked'
  | 'preview'
  | 'error'
  | 'silent'
export const computerReason = {
  none: 'device_never',
  loading: 'device_loading',
  signed_out: 'device_signed_out',
  ready: null,
  working: null,
  limit: 'device_limit',
  outdated: 'device_outdated',
  blocked: 'device_blocked',
  preview: 'device_preview',
  error: 'device_error',
  silent: 'device_silent',
} as const satisfies Record<ComputerState, AgentStartReason | null>

// The same for a place the team may move to, while it is being set up. What only concerns
// single agents or the missing team does not count there.
export function placeReason(
  place: Environment,
  readiness: Readiness | null | undefined,
  computer: ComputerState | undefined,
): AgentStartReason | null {
  if (place === 'own_computer' && computer) return computerReason[computer]
  if (!readiness) return null
  const { source, checks, reason } = readiness
  const here = readiness.place.kind === place
  const single = !reason || reason === 'no_agent' || checks?.some((row) => row.reason === reason)
  if (here && !single) return known(reason, source.kind)
  const option =
    place === 'crawlfoundry' && source.options.find((row) => row.kind === source.kind)?.blockedBy[0]
  const code = option || (here && readiness.place.blockedBy[0])
  if (code) return known(code, source.kind)
  return here || place === 'crawlfoundry' ? null : 'computer_disabled'
}

// All places of the service are taken. That is waiting time, no obstacle.
export const slotsTaken = (readiness: Readiness | null | undefined) =>
  !!readiness?.place.slots && readiness.place.busy === readiness.place.slots

// The reason of a refused request, with what the server added to it.
export function refusedState(error: unknown): AgentState | undefined {
  if (!(error instanceof RequestError)) return undefined
  const reason = AgentStartReason.safeParse(error.reason)
  return reason.success ? { reason: reason.data, ...error.start } : undefined
}
