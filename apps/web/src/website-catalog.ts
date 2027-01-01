// Texts of the areas of a website.
import { overviewMessages } from './overview-messages.ts'
import { overviewAiMessages } from './overview-ai-messages.ts'
import { goalMessages } from './goals-messages.ts'
import { dashboardMessages } from './dashboard-messages.ts'
import { auditMessages } from './audit-messages.ts'
import { ruleMessages } from '@crawlfoundry/contracts/audit-export'
import { auditStatisticsMessages } from './audit-statistics-messages.ts'
import { auditAlertMessages } from './audit-alert-messages.ts'
import { auditPerformanceMessages } from './audit-performance-messages.ts'
import { webmasterMessages } from './webmaster-messages.ts'
import { siteComparisonMessages } from './site-comparison-messages.ts'
import { auditCrawlMessages } from './audit-crawl-messages.ts'
import { auditCheckMessages } from './audit-check-messages.ts'
import { auditDeviceMessages } from './audit-device-messages.ts'
import { auditProofMessages } from './audit-proof-messages.ts'
import { auditFindingMessages } from './audit-finding-messages.ts'
import { firstAuditMessages } from './first-audit-messages.ts'
import { domainInputMessages } from './domain-input-messages.ts'
import { targetMessages } from './target-messages.ts'
import { actionMessages } from './action-messages.ts'
import { keywordOrderMessages } from './keyword-orders-messages.ts'
import { keywordLibraryMessages } from './keyword-library-messages.ts'
import { keywordResearchMessages } from './keyword-research-messages.ts'
import { keywordDiscoveryMessages } from './keyword-discovery-messages.ts'
import { keywordTopicMessages } from './keyword-topics-messages.ts'
import { googleMessages } from './google-messages.ts'
import { siteGuideMessages } from './site-guide-messages.ts'
import { googleIndexMessages } from './google-index-messages.ts'
import { indexMonitorMessages } from './index-monitor-messages.ts'
import { domainsMessages } from './domains-messages.ts'
import { competitorStudyMessages } from './competitor-study-messages.ts'
import { competitorsMessages } from './competitors-messages.ts'
import { competitorsWordsMessages } from './competitors-words-messages.ts'
import { contentMessages } from './content-messages.ts'
import { contentPageMessages } from './content-page-messages.ts'
import { contentWorkMessages } from './content-work-messages.ts'
import { backlinksMessages } from './backlinks-messages.ts'
import { contentComparisonMessages } from './content-comparison-messages.ts'
import { knowledgeBriefMessages } from './knowledge-brief-messages.ts'
import { backlinksWords } from './backlinks-words.ts'
import { knowledgeMessages } from './knowledge-messages.ts'
import { reportsMessages } from './reports-messages.ts'
import { behaviorMessages } from './behavior-messages.ts'
import { brandCheckMessages } from './brand-check-messages.ts'
import { checksMessages } from './checks-messages.ts'
import { toolsMessages } from './tools-messages.ts'
import { ownModelMessages } from './own-models-messages.ts'
import { visibilityAreaMessages } from './visibility-area-messages.ts'
import { visibilityFindMessages } from './visibility-find-messages.ts'
import { visibilityMessages } from './visibility-messages.ts'
import { visibilityTopicMessages } from './visibility-topics-messages.ts'
import { visibilityScheduleMessages } from './visibility-schedule-messages.ts'
import { analyticsMessages } from './analytics-messages.ts'
import { searchFieldMessages } from './search-field-messages.ts'
import { sideDockMessages } from './side-dock-messages.ts'
import { aiConnectMessages } from './ai-connect-messages.ts'
import { chatMessages } from './chat-messages.ts'
import { searchPerformanceMessages } from './search-performance-messages.ts'
import { visitorVitalsMessages } from './visitor-vitals-messages.ts'
import { marketMessages } from './market-messages.ts'
import { exportMessages } from './export-messages.ts'
import { citationMessages } from './citations-messages.ts'
import { evaluationMessages } from './evaluations-messages.ts'
import { bulkCheckMessages } from './bulk-checks-messages.ts'
import { businessProfileMessages } from './business-profiles-messages.ts'
import { trendMessages } from './search-trends-messages.ts'
import { marketReportMessages } from './market-report-messages.ts'
import { documentRemovalMessages } from './document-removal-messages.ts'
import { marketLibraryMessages } from './market-library-messages.ts'
import { placeMessages } from './place-messages.ts'
import { localVolumeMessages } from './local-volume-messages.ts'
import { domainOverviewMessages } from './domain-overview-messages.ts'
import { domainViewMessages } from './domain-view-messages.ts'
import { marketSeriesMessages } from './market-series-messages.ts'
import { rankingMessages } from './ranking-messages.ts'
import { rankingsMessages } from './rankings-messages.ts'
import { rankingLossMessages } from './rankings-losses-messages.ts'
import { areaMessages } from './area-messages.ts'
import { areaViewMessages } from './area-view-messages.ts'
import { rankCampaignMessages } from './rank-campaign-messages.ts'
import { rankFeatureMessages } from './rank-features-messages.ts'
import { researchMessages } from './research-messages.ts'
import { resultPagesMessages } from './result-pages-messages.ts'
import { changeReportMessages } from './change-report-messages.ts'
import { searchBesideMessages } from './search-beside-messages.ts'

export const websiteCatalog = {
  ...overviewMessages,
  ...overviewAiMessages,
  ...goalMessages,
  ...dashboardMessages,
  ...auditMessages,
  ...ruleMessages,
  ...auditStatisticsMessages,
  ...auditAlertMessages,
  ...auditPerformanceMessages,
  ...webmasterMessages,
  ...siteComparisonMessages,
  ...auditCrawlMessages,
  ...auditCheckMessages,
  ...auditDeviceMessages,
  ...auditProofMessages,
  ...auditFindingMessages,
  ...firstAuditMessages,
  ...domainInputMessages,
  ...targetMessages,
  ...actionMessages,
  ...keywordOrderMessages,
  ...keywordLibraryMessages,
  ...keywordResearchMessages,
  ...keywordDiscoveryMessages,
  ...keywordTopicMessages,
  ...googleMessages,
  ...siteGuideMessages,
  ...googleIndexMessages,
  ...indexMonitorMessages,
  ...domainsMessages,
  ...competitorsMessages,
  ...competitorStudyMessages,
  ...competitorsWordsMessages,
  ...contentMessages,
  ...contentWorkMessages,
  ...contentPageMessages,
  ...backlinksMessages,
  ...backlinksWords,
  ...knowledgeMessages,
  ...contentComparisonMessages,
  ...knowledgeBriefMessages,
  ...reportsMessages,
  ...behaviorMessages,
  ...brandCheckMessages,
  ...checksMessages,
  ...toolsMessages,
  ...ownModelMessages,
  ...visibilityMessages,
  ...visibilityAreaMessages,
  ...visibilityFindMessages,
  ...visibilityTopicMessages,
  ...visibilityScheduleMessages,
  ...analyticsMessages,
  ...searchFieldMessages,
  ...sideDockMessages,
  ...aiConnectMessages,
  ...chatMessages,
  ...searchPerformanceMessages,
  ...visitorVitalsMessages,
  ...marketMessages,
  ...exportMessages,
  ...citationMessages,
  ...evaluationMessages,
  ...bulkCheckMessages,
  ...businessProfileMessages,
  ...trendMessages,
  ...marketReportMessages,
  ...documentRemovalMessages,
  ...marketLibraryMessages,
  ...placeMessages,
  ...localVolumeMessages,
  ...domainOverviewMessages,
  ...domainViewMessages,
  ...marketSeriesMessages,
  ...rankingMessages,
  ...rankingsMessages,
  ...rankingLossMessages,
  ...areaMessages,
  ...areaViewMessages,
  ...rankCampaignMessages,
  ...rankFeatureMessages,
  ...researchMessages,
  ...resultPagesMessages,
  ...changeReportMessages,
  ...searchBesideMessages,
} as const
