import { comparisonSource } from './content-comparison.ts'
import { agentStart, answerDraft, companyDraft } from './model-orders.ts'
import { studyTextSource } from '../competitor-study-text.ts'
import { analysisSource } from '../knowledge-analysis.ts'
import { labSource } from '../answer-lab-orders.ts'
import { questionCheck } from './ai-checks.ts'
import { domainCheck } from './checks.ts'
import { siteCrawls } from './crawls.ts'
import { businessListings, businessOpinions, searchCourses, targetFigures } from './evaluations.ts'
import { keywordData } from './keywords.ts'
import { businessSearch, localGrid, localSchedule } from './local.ts'
import { keywordLocalVolume, researchLocalVolume } from './local-volume.ts'
import { ownModels, savedQuestions } from './questions.ts'
import { rankingMeasurement } from './rankings.ts'
import { marketSources } from './market.ts'
import { researchData } from './research.ts'
import { scheduledRuns } from './schedules.ts'
import { resultHistory, resultPages } from './serps.ts'
import type { PurchaseDeps, PurchaseSource } from './source.ts'

// Everything a program can buy. An area adds its line here.
const all: ((deps: PurchaseDeps) => PurchaseSource)[] = [
  keywordData,
  keywordLocalVolume,
  localGrid,
  localSchedule,
  businessSearch,
  rankingMeasurement,
  savedQuestions,
  ownModels,
  questionCheck,
  researchData,
  researchLocalVolume,
  resultPages,
  resultHistory,
  searchCourses,
  targetFigures,
  businessListings,
  businessOpinions,
  scheduledRuns,
  ...marketSources,
  domainCheck,
  siteCrawls,
  analysisSource,
  labSource,
  comparisonSource,
  studyTextSource,
  agentStart,
  answerDraft,
  companyDraft,
]

export function purchaseSources(deps: PurchaseDeps): ReadonlyMap<string, PurchaseSource> {
  return new Map(all.map((create) => create(deps)).map((source) => [source.kind, source]))
}
