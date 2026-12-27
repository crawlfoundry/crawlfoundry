import { useState } from 'react'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { conflict, keyOf, useKnowledgeRoute, type Decision, type State } from './knowledge-brief-api.ts'
import type { Told } from './knowledge-brief-parts.tsx'
import type { Mark, Row } from './knowledge-brief-view.ts'
import { plainKey } from './knowledge-confirm.ts'

type Change = Omit<Decision, 'id' | 'field' | 'version'>
// Every decision shows at once. The server has the last word, and a refused one is taken back.
export function useDecisions(say: (told: Told) => void) {
  const { t, feed } = usePage()
  const { review, refresh, list } = useKnowledgeRoute()
  const [marks, set] = useState<ReadonlyMap<string, Mark>>(new Map())
  const fail = (error: unknown) => {
    if (conflict(error)) {
      say({ text: t('kxConflict'), bad: true })
      refresh().catch(() => undefined)
    } else if (
      error instanceof RequestError &&
      ['unauthorized', 'forbidden', 'not_found'].includes(error.code)
    )
      feed.restart()
    else say({ text: t(errorLabel(error)), bad: true })
  }
  const act = (row: Row, change: Change, mark: Omit<Mark, 'version'>, told?: Told) => {
    const key = keyOf(row)
    set((now) => new Map(now).set(key, { ...mark, version: row.version }))
    review([{ ...plainKey(row), ...change }])
      .then(() => {
        if (told) say(told)
        return refresh()
      })
      .catch((error: unknown) => {
        set((now) => new Map([...now].filter(([other]) => other !== key)))
        fail(error)
      })
  }
  async function find({ id, area }: Row, state: State) {
    const { items } = await list({ area, state, limit: 100 })
    const row = items.find((item) => item.id === id && !item.field)
    if (!row) throw new RequestError('conflict')
    return plainKey(row)
  }
  // A rejection opens it again. What was confirmed before is confirmed once more.
  async function reopened(row: Row) {
    await review([{ ...(await find(row, 'rejected')), action: 'reopen' }])
    if (row.state === 'confirmed')
      await review([{ ...(await find(row, 'proposed')), action: 'confirm' }])
    await refresh()
  }
  const restore = (row: Row) => {
    reopened(row).catch(fail)
  }
  return { marks, act, fail, restore }
}
