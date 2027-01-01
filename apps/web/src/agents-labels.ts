import type {
  AgentRole,
  AgentType,
  ChosenBy,
  DismissalCode,
  Environment,
  ModelProvider,
  OriginKind,
  Pace,
  Requester,
  ResultKind,
  TaskLinkKind,
  TaskPriority,
} from '@crawlfoundry/contracts/agents'
import type { TextPreview } from '@crawlfoundry/contracts/connect-installation'
import type { Label, Locale, Translate } from './messages.ts'

// Plain names of the catalog. The card names the requester, the detail the worker.
// The words the server writes itself. People and agents write the others.
export const stepLabels: Partial<Record<string, Label>> = {
  'Result approved': 'acStepApproved',
  'Start approved': 'acStepStartApproved',
  'Task confirmed': 'acStepConfirmed',
  'Marked as done': 'acStepApplied',
  'Opened again': 'acStepReopened',
  'Opened from stored evidence': 'acStepOpened',
  Stopped: 'acStepStopped',
  Released: 'acStepReleased',
  'Gave up': 'acStepReleased',
  'Claim expired': 'acStepExpired',
  'Permission revoked': 'acStepRevoked',
  'Publication approved': 'acStepChangeApproved',
  'Publication needs review': 'acStepChangeReview',
  'Draft opened': 'acStepPullOpened',
  'Merged, awaiting deployment': 'acStepMerged',
  'Live site rechecked': 'acStepLive',
}
export const dismissalLabels = {
  not_relevant: ['acNotRelevant', 'acNotRelevantHint'],
  already_done: ['acAlreadyDone', 'acAlreadyDoneHint'],
  wrong_finding: ['acWrongFinding', 'acWrongFindingHint'],
  not_now: ['acNotNow', 'acNotNowHint'],
} as const satisfies Record<DismissalCode, [Label, Label]>
export const agentName = {
  strategist: 'agStrategist',
  watcher: 'agWatcher',
  content_maker: 'agContentMaker',
  technical_maker: 'agTechnicalMaker',
  reviewer: 'agReviewer',
  link_builder: 'agLinkBuilder',
  internal_linker: 'agInternalLinker',
  snippet_specialist: 'agSnippet',
  content_refresher: 'agRefresher',
  topics_writer: 'agTopics',
  local_seo: 'agLocal',
  ai_visibility: 'agAiVisibility',
  keyword_researcher: 'agKeywords',
  competitor_watcher: 'agCompetitors',
  international: 'agInternational',
  relaunch_guard: 'agRelaunch',
  measurement_engineer: 'agMeasurement',
  reporter: 'agReporter',
  custom: 'agCustom',
} as const satisfies Record<AgentType, Label>
export const displayName = (t: Translate, agent: { name: string | null; type: AgentType }) =>
  agent.name ?? t(agentName[agent.type])

export const agentRole = {
  strategist: 'agStrategistRole',
  watcher: 'agWatcherRole',
  content_maker: 'agContentMakerRole',
  technical_maker: 'agTechnicalMakerRole',
  reviewer: 'agReviewerRole',
  link_builder: 'agLinkBuilderRole',
  internal_linker: 'agInternalLinkerRole',
  snippet_specialist: 'agSnippetRole',
  content_refresher: 'agRefresherRole',
  topics_writer: 'agTopicsRole',
  local_seo: 'agLocalRole',
  ai_visibility: 'agAiVisibilityRole',
  keyword_researcher: 'agKeywordsRole',
  competitor_watcher: 'agCompetitorsRole',
  international: 'agInternationalRole',
  relaunch_guard: 'agRelaunchRole',
  measurement_engineer: 'agMeasurementRole',
  reporter: 'agReporterRole',
  custom: 'agCustomRole',
} as const satisfies Record<AgentType, Label>

// What a role may do, in everyday words. Watchers and reviewers only look, the
// strategist suggests, makers prepare work and ask before anything goes live.
export const rights = {
  strategist: 'suggests',
  watcher: 'looks',
  reviewer: 'looks',
  maker: 'asks',
} as const satisfies Record<AgentRole, 'looks' | 'suggests' | 'asks'>
export const rightLevels = ['looks', 'suggests', 'asks'] as const
export const rightLabel = {
  looks: ['agOnlyLooks', 1],
  suggests: ['agSuggests', 2],
  asks: ['agAsksFirst', 3],
} as const satisfies Record<(typeof rightLevels)[number], [Label, number]>

export const paceLabel = {
  twice_daily: 'agTwiceDaily',
  daily: 'agDaily',
  every_2_days: 'agEvery2Days',
  weekly: 'agWeekly',
} as const satisfies Record<Pace, Label>

export const environmentLabel = {
  crawlfoundry: ['agEnvCloud', 'agEnvCloudHint', 'globe'],
  own_computer: ['agEnvComputer', 'agEnvComputerHint', 'monitor'],
  own_server: ['agEnvServer', 'agEnvServerHint', 'plug'],
} as const satisfies Record<Environment, [Label, Label, 'globe' | 'monitor' | 'plug']>

export const providerLabel = {
  crawlfoundry: 'agOurAgent',
  anthropic: 'agClaude',
  openai: 'agChatGpt',
  google: 'agGemini',
} as const satisfies Record<ModelProvider, Label>

export const chosenLabel = {
  strategist: 'agChosenStrategist',
  user: 'agChosenYou',
  fixed: 'agChosenFixed',
  fallback: 'agChosenFallback',
} as const satisfies Record<ChosenBy, Label>

export const sourceName = {
  strategist: 'agStrategist',
  watcher: 'agWatcher',
  agent: 'agAgent',
  site_audit: 'acSourceAudit',
  search_console: 'agSearchConsole',
  rankings: 'rankings',
  competitors: 'agCompetitorsSource',
  backlinks: 'blTitle',
  market: 'acSourceMarket',
  answer_lab: 'acSourceLab',
  comparison: 'odContentComparison',
  user: 'agAddedByYou',
} as const satisfies Record<OriginKind, Label>

export const resultLabel = {
  instruction: 'acResultInstruction',
  research: 'acResultResearch',
  artifact: 'acResultArtifact',
  pull_request: 'acResultPullRequest',
  implemented: 'acResultImplemented',
} as const satisfies Record<ResultKind, Label>
export const linkLabel = {
  list: 'acLinkList',
  report: 'acLinkReport',
  document: 'acLinkDocument',
  order: 'acLinkOrder',
} as const satisfies Record<TaskLinkKind, Label>
export const priorityLabel = {
  high: 'acPriorityHigh',
  normal: 'acPriorityNormal',
  low: 'acPriorityLow',
} as const satisfies Record<TaskPriority, Label>

export function requesterName(t: Translate, requester: Requester) {
  switch (requester.kind) {
    case 'agent':
      return t(agentName[requester.type])
    case 'source':
      return t(sourceName[requester.source])
    case 'user':
      return t(requester.mine ? 'agAddedByYou' : 'agAddedByTeam')
    case 'connection':
      return t('acConnectedAgent')
  }
}

// Two letters for the agent tile, as in "Cm" for Content maker.
export function initials(name: string) {
  const words = name.split(/\s+/).filter(Boolean)
  const first = words[0] ?? '?'
  return words.length > 1
    ? first[0]!.toUpperCase() + words[1]![0]!.toLowerCase()
    : first[0]!.toUpperCase()
}

export function euro(locale: Locale, cents: number) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)
}

export function connectTextPrice(t: Translate, locale: Locale, offer: TextPreview) {
  return t('abConnect', {
    payer: offer.payer,
    price: euro(locale, offer.unitCents),
    budget: euro(locale, offer.availableCents),
    until: new Date(offer.expiresAt).toLocaleTimeString(locale),
  })
}
export function textConsent({ request, proof, expiresAt }: TextPreview) {
  return { request, connect: { proof, expiresAt, confirmed: true as const } }
}

// "January 1": the day a budget pause ends, in the viewer's time zone and never broken in two.
// The worker ends it within minutes, so a day that has passed names nothing anymore.
export function pauseEnd(locale: Locale, until: number | null | undefined, now = Date.now()) {
  return until && until > now
    ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' })
        .format(until)
        .replaceAll(' ', '\u00a0')
    : undefined
}

// "Mon 06:00", "Today 18:00" or "Tomorrow 06:00" in the viewer's time zone.
export function when(t: Translate, locale: Locale, time: number, now = Date.now()) {
  const day = (value: number) => new Date(value).toDateString()
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(time)
  if (day(time) === day(now)) return t('agToday', { time: clock })
  if (day(time) === day(now + 86_400_000)) return t('agTomorrow', { time: clock })
  if (Math.abs(time - now) < 6 * 86_400_000)
    return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(time) + ' ' + clock
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(time)
}
