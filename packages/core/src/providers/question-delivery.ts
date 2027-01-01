import { z } from 'zod'
import { units } from '../amount.ts'
import { readStoredAnswers, storedAnswerCost } from './dataforseo-ai-tools.ts'
import { emptyResult, invoiceJson, taskId } from './dataforseo-protocol.ts'
import { toolPaths } from './dataforseo-lookup.ts'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { QuestionPlatform } from '@crawlfoundry/contracts/connect-link'
import { questionRowLimit } from '@crawlfoundry/contracts/domain-checks'

const limit = z.int().min(1).max(questionRowLimit)
const supplied = z.object({ platform: QuestionPlatform })
const result = z.object({
  items_count: z.int().min(0).max(questionRowLimit).optional(),
  total_count: z.int().min(0).max(2147483647).nullish(),
  items: z.array(z.unknown()).max(questionRowLimit).nullable(),
})
const envelope = z.object({
  tasks_count: z.literal(1).optional(),
  tasks_error: z.int().min(0).max(1).optional(),
  status_code: z.literal(20000),
  cost: DecimalAmount,
  tasks: z.tuple([
    z.object({
      id: taskId,
      status_code: z.union([z.literal(20000), z.literal(40102)]),
      cost: DecimalAmount,
      data: z.object({ tag: z.string() }),
      path: z.array(z.string()),
      result_count: z.int().min(0).max(1).optional(),
      result: z.array(z.unknown()).max(1).nullish(),
    }),
  ]),
})

// The relay and the paying installation must agree on empty and unusable deliveries.
export function validQuestions(body: unknown, raw: string) {
  try {
    const [request] = z
      .tuple([
        z.object({
          tag: z.string(),
          limit,
          platform: QuestionPlatform.optional(),
          filters: z.unknown().optional(),
        }),
      ])
      .parse(body)
    if (!request.filters && !request.platform) return true
    const {
      cost,
      tasks_error,
      tasks: [task],
    } = envelope.parse(invoiceJson(raw))
    if (
      task.data.tag !== request.tag ||
      task.path.join('/') !== 'v3/' + toolPaths.storedAnswers ||
      (task.result_count !== undefined && task.result_count !== (task.result?.length ?? 0)) ||
      units(task.cost) !== units(cost)
    )
      return false
    if (task.status_code === 20000 && tasks_error) return false
    if (task.status_code === 40102 || emptyResult(task))
      return !task.result?.length && units(cost) <= units(storedAnswerCost(0))
    const value = task.result?.[0]
    const { items, total_count, items_count } = result.parse(value)
    const rows = items ?? []
    if (
      (items_count !== undefined && items_count !== rows.length) ||
      rows.length > request.limit ||
      (total_count != null && rows.length > total_count) ||
      (!rows.length && total_count) ||
      (request.platform &&
        rows.some((row) => {
          const platform = supplied.safeParse(row).data?.platform
          return platform && platform !== request.platform
        })) ||
      units(cost) > units(storedAnswerCost(rows.length))
    )
      return false
    return !rows.length || readStoredAnswers(value, null, true).report.rows.length > 0
  } catch {
    return false
  }
}
