import { run, type Child } from './dom.ts'
import { button, choice, refused, type Column } from './parts.ts'
import type { Answer, Input, Paint, Reply, View } from './spec.ts'

// Asks a tool and shows its answer. swap replaces what is shown, such as for another period,
// everything else gets a way back. readAll reads the pages of a long answer to the end.
export type Go = (tool: string, input: Input, how?: 'swap' | typeof readAll) => Promise<void>
const mostPages = 5
export async function readAll<T extends { items: unknown[] }>(
  { call }: Pick<View, 'call'>,
  tool: string,
  input: Input,
): Promise<Reply<T>> {
  const first = await call<T>(tool, { ...input, limit: 100 })
  if (first.refusal) return first
  let { answer } = first
  for (let page = 1; page < mostPages && answer.page?.next; page++) {
    const next = await call<T>(tool, { ...input, limit: 100, cursor: answer.page.next })
    if (next.refusal) return next
    const items = [...answer.data.items, ...next.answer.data.items]
    answer = { ...next.answer, data: { ...answer.data, items } }
  }
  return { answer }
}
export function walk<K extends string>(
  first: Answer,
  view: View<K>,
  pick: (answer: Answer, view: View<K>, go: Go) => Paint,
): Paint {
  let failure: Child
  let asked: symbol | undefined
  const go: Go = async (tool, input, how) => {
    const ask = Symbol(tool)
    asked = ask
    const reply: Reply<Answer['data']> = await (typeof how === 'function'
      ? how(view, tool, input)
      : view.call<Answer['data']>(tool, input))
    // Whoever pressed twice sees the later answer only.
    if (asked !== ask) return
    failure = reply.refusal && refused(view, reply.refusal)
    if (!reply.refusal) {
      if (how === 'swap') way.pop()
      way.push(pick(reply.answer, { ...view, tool, input }, go))
    }
    view.draw()
  }
  const way = [pick(first, view, go)]
  return () => [
    way.length > 1 &&
      button(
        '← ' + view.t('back'),
        () => {
          way.pop()
          failure = undefined
          view.draw()
        },
        { kind: 'link', key: 'back' },
      ),
    failure,
    way.at(-1)?.(),
  ]
}

// The question without some of its fields.
export const without = (input: Input, ...names: string[]): Input =>
  Object.fromEntries(Object.entries(input).filter(([name]) => !names.includes(name)))

const periods = { '1m': 'month', '3m': 'quarter', '12m': 'year' } as const
type PeriodOption = keyof typeof periods
// The period of the answer. Another one asks the same question again. usual is what the tool
// takes without a period.
export function periodChoice<K extends string>(
  view: View<K>,
  go: Go,
  offered: readonly PeriodOption[] = ['1m', '3m', '12m'],
  usual?: PeriodOption,
) {
  const { t, can, tool, input } = view
  if (!can(tool)) return null
  const { period = input.from === undefined ? usual : undefined } = input
  return choice(
    t('period'),
    offered.map((value) => ({ value, text: t(periods[value]) })),
    offered.find((value) => value === period),
    (value) => go(tool, { ...without(input, 'from', 'to', 'cursor'), period: value }, 'swap'),
  )
}

type Listing<T> = {
  answer: Answer<{ items: T[] }>
  rows: T[]
  sort: string
  busy: boolean
  failure: Child
  load: (sort?: string, cursor?: string) => Promise<void>
  more: () => Child
}
// The rows of a tool that answers in pages, with more of them and another order on request.
export function listing<T extends object>(view: View, first: Answer<{ items: T[] }>, usual = '') {
  const { t, call, can, draw, tool, input } = view
  const { sort: asked } = input
  const question = without(input, 'cursor', 'sort')
  const list: Listing<T> = {
    answer: first,
    rows: first.data.items,
    sort: typeof asked === 'string' ? asked : usual,
    busy: false,
    failure: undefined,
    async load(sort = list.sort, cursor) {
      list.busy = true
      draw()
      const next = { ...question, ...(sort && { sort }), ...(cursor && { cursor }) }
      const reply = await call<{ items: T[] }>(tool, next)
      list.busy = false
      list.failure = reply.refusal && refused(view, reply.refusal)
      if (reply.answer) {
        const { items } = reply.answer.data
        list.answer = reply.answer
        list.rows = cursor ? [...list.rows, ...items] : items
        list.sort = sort
      }
      draw()
    },
    more() {
      const next = list.answer.page?.next
      return (
        next &&
        can(tool) &&
        button(t(list.busy ? 'loading' : 'more'), () => list.load(list.sort, next), {
          disabled: list.busy,
          key: 'more',
        })
      )
    },
  }
  return list
}

// Only rankings and keywords have sortable columns.
export function sorter<T>({ can, tool }: View, list: Listing<T>) {
  return (key: string, falling = false): Pick<Column<T>, 'sort'> => {
    if (!can(tool)) return {}
    const desc = list.sort.startsWith('-')
    const same = (desc ? list.sort.slice(1) : list.sort) === key
    const next = (same ? desc : !falling) ? key : `-${key}`
    return {
      sort: {
        order: !same ? 'none' : desc ? 'descending' : 'ascending',
        press: () => !list.busy && list.load(next),
      },
    }
  }
}

// Ask for missing columns only when the person did not choose the fields.
export function detailedListing<T extends object>(
  view: View,
  first: Answer<{ items: T[] }>,
  usual: string,
  fields: readonly (keyof T & string)[],
) {
  const { input, can, tool, call, draw } = view
  if (input.fields !== undefined || !can(tool)) return listing(view, first, usual)
  const question = { ...input, fields }
  const list = listing({ ...view, input: question }, first, usual)
  if (first.data.items.some((row) => fields.some((field) => !(field in row)))) run(complete)

  // The rows are there already, so the rest of their columns follows without a word.
  async function complete() {
    const found = new Map<unknown, T>()
    let next = input.cursor
    for (let page = 0; page < mostPages && found.size < first.data.items.length; page++) {
      const cut = { limit: first.data.items.length, ...(next !== undefined && { cursor: next }) }
      const { answer } = await call<{ items: T[] }>(tool, { ...question, ...cut })
      if (!answer) break
      for (const row of answer.data.items) found.set(idOf(row), row)
      const { coverage = null, missing = [] } = answer
      if (!page && list.answer === first) list.answer = { ...first, coverage, missing }
      next = answer.page?.next ?? undefined
      if (next === undefined) break
    }
    // What a person changed here in the meantime stays.
    list.rows = list.rows.map((row) => ({ ...found.get(idOf(row)), ...row }))
    draw()
  }
  return list
}
const idOf = (row: object) => ('id' in row ? row.id : undefined)
