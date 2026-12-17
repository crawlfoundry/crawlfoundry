import type { Route, Search } from './context.ts'
import type { helpMessages } from './help-messages.ts'

type Names = keyof typeof helpMessages
type Topic = { [K in Names]: `${K}Text` extends Names ? K : never }[Names]
export type Hint = readonly [selector: string, topic: Topic]

const dashboard: Hint[] = [
  ['.db-board > .page-head .page-actions > .select:first-child select:enabled', 'hpScope'],
  ['.db-board > .page-head .tabs', 'hpDashTabs'],
  ['.db-summaries button.db-metric', 'hpMetrics'],
  ['.db-states button', 'hpStatus'],
  ['.db-tools .search input', 'hpFind'],
  ['.db-matrix .db-service', 'hpMatrix'],
  ['.db-board:not(:has(.db-summaries button.db-metric)) .db-grid:not(.db-matrix) .db-site', 'hpSite'],
]
const overview: Hint[] = [
  ['main .tabs', 'hpOverviewTabs'],
  ['main .page-actions > .badge', 'hpExample'],
  ['button.ov-metric', 'hpOverviewCards'],
  ['button.ov-link', 'hpOverviewTools'],
  ['main [data-help="jobs"]', 'hpJobs'],
]
const settings: Hint[] = [
  ['.settings-nav .btn.active', 'hpSettings'],
  ['.settings-fields .field.text input', 'hpWebsiteFields'],
  ['.settings-fields > .field .select select', 'hpCrawler'],
  ['.site-settings-main .feature-pad .feature-row button', 'hpConnection'],
  ['.site-setting-selection summary', 'hpCurrent'],
]
const actions: Hint[] = [
  ['.ac-center .tabs', 'hpActions'],
  ['.ac-start button', 'hpActionAudit'],
  ['.ac-center .page-actions > .badge, .ac-agents .badge', 'hpExample'],
  ['.ac-board button.ac-card', 'hpWork'],
  ['.ac-center [data-help="jobs"]', 'hpJobs'],
]
const audit: Hint[] = [
  ['.audit-screen .tabs', 'hpAuditTabs'],
  ['.audit-screen .run-picker', 'hpRuns'],
  ['.audit-severity, .audit-chips button', 'hpSeverity'],
  ['.audit-issue-link button', 'hpFinding'],
  ['.audit-screen .page-actions .btn.primary', 'hpAuditStart'],
]
const keywords: Hint[] = [
  ['.kd-search .suggest-field input', 'hpKeyword'],
  ['.kd-cards, .kd-bar', 'hpModes'],
  ['.kd-table tbody button.kd-phrase', 'hpTry'],
]
const database: Hint[] = [
  ['.kl-tools .search input', 'hpFind'],
  ['.kl-pick select', 'hpLists'],
  ['.kl-tools .segment', 'hpPotential'],
  ['.kl-table .kl-name button', 'hpKeywordOpen'],
]
const reports: Hint[] = [
  ['.stack:has(> .rp-index, > .rp-empty) > .page-head .page-actions .btn.primary', 'hpNewReport'],
  ['.rp-index tbody button.link', 'hpReports'],
  ['.rp-index .rp-foot button[aria-expanded]', 'hpMoreReports'],
  ['.rp-option select:has(option[value="quarter"])', 'hpReportDates'],
  ['.rp-choices input[type=checkbox]', 'hpReportSections'],
  ['.rp-composer .field input', 'hpReportSettings'],
]
const knowledge: Hint[] = [
  [
    '.kn-blank button.primary, .stack:has(> .kn-library) > .page-head .page-actions .btn.primary',
    'hpKnowledge',
  ],
  ['.kn-library .segment', 'hpKnowledgeTabs'],
  ['.kn-tools button', 'hpKnowledgeFilter'],
  ['.kn-form fieldset .field input[type=text]', 'hpKnowledgeWrite'],
  ['.kn-status button, .kn-form .check-control input', 'hpKnowledgeReview'],
  ['.kn-preview .actions button, .kn-preview .feature-row button', 'hpKnowledgePreview'],
]
const views: Partial<Record<Route, Hint[]>> = {
  '/dashboard': dashboard,
  '/uebersicht': overview,
  '/einstellungen': settings,
  '/action': actions,
  '/audit': audit,
  '/keywords': keywords,
  '/datenbank': database,
  '/berichte': reports,
  '/wissen': knowledge,
}

export const sharedHints: Hint[] = [
  ['main .tabs', 'hpTabs'],
  ['.active-site button[aria-label], .top > button.mobile[title]:not(.site-title)', 'hpWorkspace'],
  ['.top [data-help="report"]', 'hpReport'],
  ['main h1', 'hpPage'],
]

export function hints(path: Route, tab?: Search['tab']): Hint[] {
  if (path === '/uebersicht' && (tab === 'besucher' || tab === 'google')) {
    const google = tab === 'google'
    return [
      ['.monitor-metrics button', google ? 'hpGoogle' : 'hpVisit'],
      ['.monitor-chart .daily-frame', 'hpDays'],
      google
        ? ['.measure-table .segment', 'hpGoogleGroups']
        : ['.monitor-tables tbody button', 'hpVisitorRows'],
      ['main [data-help="jobs"] + .btn', google ? 'hpConnectGoogle' : 'hpConnectVisit'],
      ['main .page-actions > .badge', 'hpExample'],
    ]
  }
  return views[path] ?? []
}
