import { auditQueries, type Scope, type Tx } from '@crawlfoundry/database'

export type Run = Awaited<ReturnType<typeof auditQueries.runIndex>>[number]
export const isWhole = ({ coverage, crawlLimits, interrupted }: Run['summary']) =>
  coverage === 'complete' && !crawlLimits && !interrupted
// At most three earlier runs a change may be measured against, newest first.
export async function comparableRuns(tx: Tx, s: Scope, run: Run) {
  return priorRuns(run, await auditQueries.runIndex(tx, s, undefined, run.summary.coverage))
}
function priorRuns(run: Run, recent: Run[]) {
  const current = run.summary
  return recent
    .filter(
      (r) =>
        r.available &&
        r.summary.checkedAt < current.checkedAt &&
        r.summary.domain === current.domain &&
        r.summary.source === current.source &&
        r.summary.coverage === current.coverage &&
        !current.crawlLimits &&
        !r.summary.crawlLimits &&
        !current.interrupted &&
        !r.summary.interrupted &&
        (current.coverage !== 'partial' ||
          current.source !== 'export' ||
          (!!run.selection && run.selection === r.selection)) &&
        r.summary.pageLimit === current.pageLimit &&
        r.normalization === run.normalization &&
        run.ruleVersion != null &&
        r.ruleVersion === run.ruleVersion,
    )
    .slice(0, 3)
}
