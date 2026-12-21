import type { Client } from 'pg'
import { z } from 'zod'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'

// The unedited three-page sample used by the live, fallback and queue probes.
export const expectedSample = {
  source: 'sample',
  coverage: 'complete',
  pagesChecked: 3,
  warningCount: 20,
  findingCount: 21,
} as const satisfies Partial<AuditSummary>

const completed = z.array(
  z.object({
    id: z.uuid(),
    site: z.uuid(),
    audit: z.uuid(),
    revision: z.int(),
    wait: z.coerce.number().nonnegative(),
    finished: z.coerce.number().nonnegative(),
  }),
)

export async function completedSamples(db: Client) {
  const { source, coverage, pagesChecked, warningCount, findingCount } = expectedSample
  const result = await db.query(
    `SELECT j.id,j.workspace_id AS site,a.id AS audit,a.revision,
       j.started_at-j.created_at AS wait,t.resolved_at-j.created_at AS finished
     FROM jobs.operation j
     JOIN data.audit a ON j.result_id=a.id AND j.workspace_id=a.workspace_id AND a.operation_id=j.id
     JOIN jobs.intent t ON t.operation_id=j.id AND t.resolved_at IS NOT NULL AND t.receipt IS NOT NULL AND t.attempts=1
     JOIN billing.journal x ON x.operation_id=j.id AND x.entry='capture' AND x.amount=0
     WHERE j.status='completed' AND j.generation=1 AND a.source=$1 AND a.coverage=$2
       AND a.pages_checked=$3 AND a.warning_count=$4 AND a.finding_count=$5
     ORDER BY a.revision DESC`,
    [source, coverage, pagesChecked, warningCount, findingCount],
  )
  return completed.parse(result.rows)
}
