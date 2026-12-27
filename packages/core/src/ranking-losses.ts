import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  LossDetail,
  LossDetailQuery,
  LossQuery,
  RankingLoss,
  RankingLosses,
  type DiagnosisGap,
  type RankingRow,
} from '@crawlfoundry/contracts/rankings'
import {
  rankingLosses,
  rankings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { diagnose, lossCauses, lossMoments, withLinks } from './ranking-diagnosis.ts'
import { traffic, type Query } from './rankings-depth.ts'

type Row = z.input<typeof RankingRow>
// Volume, Search Console and sparkline points of rows (rankings.ts).
type Enrich = (tx: Tx, s: Scope, period: LossQuery['period'], raws: rankings.RawRow[]) => Promise<Row[]>
const columns = Object.keys(RankingLoss.shape)
type LossRow = Awaited<ReturnType<typeof rankingLosses.lossRow>> & object
// Why a keyword has no loss to look at.
function noLoss({ day, bday, measurement }: LossRow): DiagnosisGap {
  if (day === null) return 'noMeasurementAfter'
  if (measurement === 'unconfirmed') return 'unconfirmed'
  return bday === null ? 'noMeasurementBefore' : 'noLoss'
}

// The view "Losses": the keywords that lost places and everything about one of them.
export const lossQueries = (db: Database, query: Query, enrich: Enrich) => ({
  losses(actor: Principal, id: WorkspaceId, input: z.input<typeof LossQuery>) {
    const q = LossQuery.parse(input)
    return query(actor, id, RankingLosses, async (tx, s) => {
      const { rows, kinds, compared, unconfirmed } = await rankingLosses.losses(tx, s, q)
      const full = await enrich(tx, s, q.period, rows)
      const spans = rows.map(({ id, bday, day }) => ({ id, from: bday ?? day, to: day }))
      const causes = await lossCauses(tx, s, spans)
      return {
        workspaceId: s.site,
        ...{ period: q.period, baseline: q.baseline, page: q.page, pageSize: q.pageSize },
        ...{ total: kinds[q.kind ?? 'all'], kinds, compared, unconfirmed },
        items: rows.map(({ id, loss, twin }, i) => {
          const row = Object.entries(full[i]!).filter(([name]) => columns.includes(name))
          return {
            ...(Object.fromEntries(row) as Row),
            ...{ loss: Math.min(loss, 100), twin, cause: causes.get(id) ?? null },
          }
        }),
      }
    })
  },
  lossDetail(actor: Principal, id: WorkspaceId, input: z.input<typeof LossDetailQuery>) {
    const q = LossDetailQuery.parse(input)
    const detail = query(actor, id, LossDetail, async (tx, s) => {
      const found = await rankingLosses.lossRow(tx, s, q, q)
      if (!found) throw new Fault('not_found')
      const { id, day, bday, loss, twin } = found
      const { from, to } = rankings.span(q.period)
      const [moment] =
        loss === null || day === null
          ? []
          : await lossMoments(tx, s, [{ id, from: bday ?? day, to: day }])
      const [row] = await enrich(tx, s, q.period, [found])
      const diagnosis = await diagnose(tx, s, {
        ...{ ids: [id], detected: moment !== undefined, days: 28, from, to },
        at: moment ? { day: moment.day, days: moment.days } : noLoss(found),
      })
      // The cause can refer to an earlier dip. The estimate compares the displayed positions.
      const estimate =
        diagnosis.estimate && row?.baseline && row.measuredAt !== null
          ? {
              volume: diagnosis.estimate.volume,
              before: traffic(diagnosis.estimate.volume, row.baseline.position, true)!,
              after: traffic(diagnosis.estimate.volume, row.position, true)!,
            }
          : null
      return { workspaceId: s.site, row: row!, twin, diagnosis: { ...diagnosis, estimate } }
    })
    return detail.then(async (value) => ({
      ...value,
      diagnosis: await withLinks(db, actor, id, value.diagnosis),
    }))
  },
})
