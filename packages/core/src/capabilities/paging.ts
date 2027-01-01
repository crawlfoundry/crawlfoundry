import {
  answerSizes,
  choosePeriod,
  type Comparison,
  type Interval,
  type Period,
  type PeriodLimit,
  type PeriodName,
} from '@crawlfoundry/contracts/agent/common'
import { windowLimit } from '@crawlfoundry/contracts/analytics'
import type { FieldIssue } from '@crawlfoundry/contracts/errors'
import { reportDays } from '@crawlfoundry/contracts/periods'
import { maxPeriodDays, rankingSince } from '@crawlfoundry/contracts/rankings'
import { Fault } from '../index.ts'
import { wrong } from './execute.ts'
import type { Call, Channel, Reach } from './registry.ts'

type Page = Call<Reach>['page']
// Lists of the services count rows. after is the number of rows already read.
export function offset({ after }: Page, maximum = 999_999_999) {
  if (after === null) return 0
  if (!/^\d{1,9}$/.test(after) || Number(after) > maximum) throw wrong('cursor', 'invalid_value')
  return Number(after)
}
export function nextPage(page: Page, total: number) {
  const end = offset(page) + page.limit
  return end < total ? String(end) : null
}
// Services answer numbered pages of `least` to `most` rows. A larger request joins several.
export async function pages<T>(
  page: Page,
  most: number,
  load: (page: number, size: number) => Promise<{ items: T[]; total: number }>,
  least = 5,
  lastPage = Infinity,
): Promise<{ items: T[]; total: number; next: string | null }> {
  const start = offset(page)
  // Usually the page asked for is a page of the service.
  const fits =
    page.limit >= least &&
    page.limit <= most &&
    start % page.limit === 0 &&
    start < lastPage * page.limit
  const size = fits ? page.limit : most
  let number = Math.floor(start / size) + 1
  if (number > lastPage) throw wrong('cursor', 'invalid_value')
  const { items: first, total } = await load(number, size)
  const items = [...first]
  while (number * size < Math.min(start + page.limit, total)) {
    if (number >= lastPage) throw wrong('cursor', 'invalid_value')
    items.push(...(await load(++number, size)).items)
  }
  const from = start % size
  return { items: items.slice(from, from + page.limit), total, next: nextPage(page, total) }
}
// The same for a service that answers everything at once.
export function slice<T>(page: Page, rows: readonly T[]) {
  const start = offset(page)
  return {
    items: rows.slice(start, start + page.limit),
    total: rows.length,
    next: nextPage(page, rows.length),
  }
}
// Lists inside an answer without pages. A tool shows as many rows of each as fit, one at least,
// and the answer says how many there are or where to read them all.
export function fitted<T>(
  channel: Channel,
  size: keyof typeof answerSizes,
  most: number,
  build: (rows: number) => T,
) {
  // The frame around the data has room of its own.
  const room = answerSizes[size] - 1000
  let rows = most
  let data = build(rows)
  while (channel === 'mcp' && rows > 1 && JSON.stringify(data).length > room) data = build(--rows)
  return data
}

// Programs find rows with search everywhere. The services have names of their own for it.
type Found<T, K extends string> = Omit<T, 'search'> & { [name in K]?: string }
export function searching<T extends { search?: string | undefined }, const K extends string>(
  { search, ...rest }: T,
  name: K,
) {
  return { ...rest, ...(search !== undefined && { [name]: search }) } as Found<T, K>
}

type PeriodInput = {
  period?: PeriodName | undefined
  from?: string | undefined
  to?: string | undefined
  compare?: Comparison | undefined
  interval?: Interval | undefined
}
// What the services behind the views read at once.
export const reach = {
  usual: { days: reportDays },
  // Single days of places.
  ranks: { days: maxPeriodDays, since: rankingSince },
  // Answers, clicks, visits and saved figures of a domain.
  window: { days: windowLimit },
  // Few rows over any time.
  open: {},
} as const satisfies Record<string, PeriodLimit>
const refused = (field: FieldIssue) => new Fault('invalid_request', { fields: [field] })
export function periodOf(
  { through }: Pick<Call<Reach>, 'through'>,
  input: PeriodInput,
  usual: PeriodName,
  limit: PeriodLimit = reach.usual,
): { period: Period; compare: Period | null; interval?: Interval } {
  const chosen = choosePeriod(input, usual, through, limit)
  if ('wrong' in chosen) throw refused(chosen.wrong)
  return { ...chosen, ...(input.interval && { interval: input.interval }) }
}
// The two ends of a list, where either may be left out.
export function ordered(from: string | undefined, to: string | undefined) {
  if (from && to && from > to) throw refused({ path: 'from', issue: 'after_to', maximum: to })
}
