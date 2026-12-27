import { useAdmin } from './admin-state.ts'
import { useSessionPage } from './context.ts'

// What waits for the operator, beside the first entry of the group.
export function OperatorCount() {
  const { t } = useSessionPage()
  const count = useAdmin().checks.problems.length
  if (!count) return null
  return (
    <small className="nav-count" aria-label={t('adOpenProblems', { count })}>
      {count}
    </small>
  )
}
