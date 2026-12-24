import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AnswerExport,
  answerExportLimit,
  AnswerExportQuery,
} from '@crawlfoundry/contracts/visibility-export'
import {
  visibilityExport,
  visibilitySummary,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { moduleQuery } from './modules.ts'

// One page of the answers for a file. The dialog asks for the permission of every id before it writes.
export function readAnswerExport(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: AnswerExportQuery,
) {
  const query = AnswerExportQuery.parse(input)
  const upto = query.upto ?? Date.now()
  return moduleQuery('visibility', db, actor, workspace, AnswerExport, async (tx, s) => {
    const { total, rows } = await visibilityExport.outcomes(tx, s, { ...query, upto })
    if (total > answerExportLimit) throw new Fault('limit_reached')
    const ids = rows.flatMap((row) => (row.state === 'delivered' && row.id ? row.id : []))
    const texts = await visibilityExport.texts(tx, s, ids)
    const evidence = await visibilityExport.evidence(tx, s, ids)
    const names = new Map(
      (await visibilitySummary.around(tx, s)).competition
        ? (await visibilitySummary.competitors(tx, s)).map(({ body }) => [body.domain, body.brand])
        : [],
    )
    const own = new Map(
      (await visibilityExport.brands(tx, s, [...new Set(rows.map((row) => row.prompt))])).map((row) => [
        row.id,
        row.brand,
      ]),
    )
    return {
      workspaceId: s.site,
      upto,
      page: query.page,
      total,
      rows: rows.map((row) => {
        const found = row.id ? evidence.get(row.id) : undefined
        return {
          ...row,
          brands:
            found?.brands.map((domain) =>
              domain === s.domain ? (own.get(row.prompt) ?? domain) : (names.get(domain) ?? domain),
            ) ?? null,
          cited: found?.cited ?? null,
          read: found?.read ?? null,
          response: (row.id && texts.get(row.id)) ?? null,
        }
      }),
    }
  })
}
