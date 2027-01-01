import { useEffect, useState } from 'react'
import { usePage } from './context.ts'

export type PlanView = 'board' | 'list'

// How a person looks at the plan. The board needs no word in the address. The list names itself
// there, and the browser keeps the last choice for the next visit.
export function usePlanView(plan: boolean) {
  const { data, site, search, go } = usePage()
  const key = 'cf.plan.' + data.identity.subject
  const [kept, keep] = useState<PlanView>(() =>
    localStorage.getItem(key) === 'list' ? 'list' : 'board',
  )
  // A task that opens beside its row needs the list.
  const named = search.ansicht === 'list' || !!search.task
  const view: PlanView = named ? 'list' : kept
  const show = (next: PlanView, replace = false) =>
    go(
      '/action',
      {
        site: site.workspaceId,
        action: search.action,
        ansicht: next === 'list' ? 'list' : undefined,
      },
      replace,
    )
  const unnamed = plan && view === 'list' && !named
  useEffect(() => {
    if (unnamed) show('list', true)
  }, [unnamed])
  return {
    view,
    change: (next: PlanView) => {
      localStorage.setItem(key, next)
      keep(next)
      show(next)
    },
  }
}
