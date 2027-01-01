import {
  comparisonAgentInput,
  comparisonKind,
  ComparisonView,
} from '@crawlfoundry/contracts/content-comparison'
import { contentComparison, type Database } from '@crawlfoundry/database'
import { actionExports } from './action-exports.ts'
import { honest } from './comparison-honest.ts'
import { columnsOf, pagesOf } from './export-columns.ts'
import { exportSource, siteOf, type ExportSource } from './exports.ts'
import { moduleQuery } from './modules.ts'
import { aiCheckExports } from './ai-check-report.ts'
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

function comparisonExports(db: Database): ExportSource[] {
  const column = columnsOf<ComparisonView>()
  return [
    exportSource({
      kind: comparisonKind,
      filter: comparisonAgentInput.read,
      open: ({ actor, owner, filter }) => ({
        columns: [
          column('number', ['Nummer', 'Number'], 'number', (row) => row.number),
          column('phrase', ['Suche', 'Search'], 'text', (row) => row.phrase),
          column('market', ['Land', 'Country'], 'text', (row) => row.market),
          column('language', ['Sprache', 'Language'], 'text', (row) => row.language),
          column('device', ['Gerät', 'Device'], 'text', (row) => row.device),
          column('location', ['Ort', 'Location'], 'text', (row) => row.location),
          column('state', ['Stand', 'State'], 'text', (row) => row.state),
          column('reason', ['Grund', 'Reason'], 'text', (row) => row.reason),
          column('method', ['Methode', 'Method'], 'text', (row) => row.method),
          column(
            'chargedCents',
            ['Kosten in Cent', 'Cost in cents'],
            'number',
            (row) => row.chargedCents,
          ),
          column('own', ['Eigene Seite', 'Own page'], 'text', (row) => JSON.stringify(row.own)),
          column('entries', ['Angaben', 'Entries'], 'text', (row) => JSON.stringify(row.entries)),
          column('result', ['Ergebnis', 'Result'], 'text', (row) => JSON.stringify(row.result)),
        ],
        json: (row: ComparisonView) => row,
        pages: pagesOf(async function* () {
          yield [
            honest(
              await moduleQuery('content', db, actor, siteOf(owner), ComparisonView, (tx, scope) =>
                contentComparison.forExport(tx, scope, 'read', filter),
              ),
            ),
          ]
        }),
      }),
    }),
  ]
}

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
  comparisonExports,
  auditExports,
  measurementExports,
  reportSources,
  aiCheckExports,
  runExports,
  actionExports,
  teamExports,
]
export const exportSources = (db: Database) => areas.flatMap((sources) => sources(db))
