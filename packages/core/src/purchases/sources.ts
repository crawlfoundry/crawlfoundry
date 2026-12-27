import { analysisSource } from '../knowledge-analysis.ts'
import { questionCheck } from './ai-checks.ts'
import { domainCheck } from './checks.ts'
import { siteCrawls } from './crawls.ts'
import { businessListings, businessOpinions, searchCourses, targetFigures } from './evaluations.ts'
import { keywordData } from './keywords.ts'
import { businessSearch, localGrid } from './local.ts'
import { keywordLocalVolume, researchLocalVolume } from './local-volume.ts'
import { savedQuestions } from './questions.ts'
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
  businessSearch,
  rankingMeasurement,
  savedQuestions,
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
]

export function purchaseSources(deps: PurchaseDeps): ReadonlyMap<string, PurchaseSource> {
  return new Map(all.map((create) => create(deps)).map((source) => [source.kind, source]))
}
