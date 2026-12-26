import type { Database } from '@crawlfoundry/database'
import { actionExports } from './action-exports.ts'
import { aiCheckExports } from './ai-check-report.ts'
import type { ExportSource } from './exports.ts'
import { competitorExports } from './competitor-exports.ts'
import { contentExports } from './content-exports.ts'
import { evaluationExports } from './evaluation-exports.ts'
import { knowledgeExports } from './knowledge.ts'
import { marketExports } from './market-exports.ts'
import { keywordExports } from './keyword-exports.ts'
import { localExports } from './local-exports.ts'
import { rankingExports } from './ranking-exports.ts'
import { visibilityExports } from './visibility-exports.ts'
import { auditExports } from './audit-exports.ts'
import { measurementExports } from './measurement-exports.ts'
import { reportSources } from './report-files.ts'
import { runExports } from './run-exports.ts'
import { benchmarkExports } from './serp-benchmark-exports.ts'
import { lookupExports } from './serp-lookup-exports.ts'
import { teamExports } from './team-exports.ts'

// Every list that can be taken out as a file. An area adds one line with its own sources.
const areas: ((db: Database) => ExportSource[])[] = [
  contentExports,
  knowledgeExports,
  marketExports,
  competitorExports,
  keywordExports,
  lookupExports,
  benchmarkExports,
  evaluationExports,
  localExports,
  rankingExports,
  visibilityExports,
  auditExports,
  measurementExports,
  reportSources,
  aiCheckExports,
  runExports,
  actionExports,
  teamExports,
]
export const exportSources = (db: Database) => areas.flatMap((sources) => sources(db))
