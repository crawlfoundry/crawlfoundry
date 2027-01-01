import { signalCount, signals } from './admin-desk-data.ts'
import { useAdmin } from './admin-state.ts'
import { useSessionPage } from './context.ts'
import { useBoard, useCauses } from './operator-board-api.ts'

// What waits for the operator, beside the first entry of the group.
export function OperatorCount() {
  const { t } = useSessionPage()
  const admin = useAdmin()
  const board = useBoard().data
  const causes = useCauses().data
  const count = signalCount(
    signals({ problems: admin.checks.problems, board, causes, update: admin.status?.update }),
  )
  if (!count) return null
  return (
    <small className="nav-count" aria-label={t('adOpenProblems', { count })}>
      {count}
    </small>
  )
}
