import { useContext } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Notice } from '@crawlfoundry/ui'
import { Missing } from './action-client.ts'
import { refusedState } from './agent-reasons.ts'
import { AgentStateNotice, type StateActions } from './agent-state.tsx'
import { errorLabel, RequestError } from './api.ts'
import { PageContext, useSessionPage } from './context.ts'
import { ProblemReference } from './evidence.tsx'
import { OwnLimit } from './team-spending-request.tsx'

// A refused or failed command of the agents: the reason, the next step and the reference.
export function AgentProblem({
  error,
  retry,
  act,
}: {
  error: unknown
  // Sends the same request again, so nothing happens twice.
  retry?: (() => void) | undefined
  act?: StateActions | undefined
}) {
  const { t, feed } = useSessionPage()
  const page = useContext(PageContext)
  const cache = useQueryClient()
  if (error === undefined || error === null) return null
  const state = refusedState(error)
  if (state && page) return <AgentStateNotice state={state} error={error} act={act} />
  const gone = error instanceof Missing
  // Someone else changed it. Only a new look at it helps.
  const stale = gone || (error instanceof RequestError && error.code === 'conflict')
  const reload = () => {
    cache.invalidateQueries({ queryKey: ['feature'] }).catch(() => undefined)
    feed.refresh()
  }
  const again = stale ? reload : retry
  return (
    <OwnLimit error={error}>
      <Notice
        tone={stale ? 'amber' : 'red'}
        alert
        title={t(gone ? 'awGone' : errorLabel(error))}
        description={<ProblemReference error={error} />}
        action={
          again && (
            <Button icon="refresh" onClick={again}>
              {t(stale ? 'reload' : 'retry')}
            </Button>
          )
        }
      />
    </OwnLimit>
  )
}
