import { useQueries } from '@tanstack/react-query'
import type { TaskDetail } from '@crawlfoundry/contracts/agents'
import type { DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { FreeTask } from '@crawlfoundry/contracts/task-work'
import { Button } from '@crawlfoundry/ui'
import { useActionClient, useAgentCommands } from './action-api.ts'
import { errorLabel } from './api.ts'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { useBinned } from './trash-api.ts'

type Other = DataWorkPackage | FreeTask
const outdated = (task: Other) => 'review' in task && task.review === 'changed'

// Somebody did something with the task after the recheck, so the question is answered.
function answered({ steps }: TaskDetail) {
  const recheck = steps.findLast(({ actor, kind }) => actor === 'source:recheck' && kind === 'checked')
  return steps.some(({ actor, seq }) => actor.startsWith('user:') && seq > (recheck?.seq ?? 0))
}

// Tasks whose reason is gone while somebody already works on them. Their cards ask whether they
// are still needed, until a person answers. Before that is known they look like every other task.
export function useAnswered<T extends Other>(tasks: T[]): T[] {
  const { site, generation } = usePage()
  const client = useActionClient()
  const asked = tasks.filter(outdated)
  const details = useQueries({
    queries: asked.map(({ packageId }) => ({
      queryKey: [
        ...['feature', generation, site.workspaceId, site.accessRevision, site.revision],
        ...['task', packageId],
      ],
      queryFn: async ({ signal }: { signal: AbortSignal }) => ({
        detail: await client.detail(packageId, signal),
      }),
      retry: false,
      gcTime: 0,
    })),
  })
  const asks = new Set(
    asked.flatMap(({ packageId }, i) => {
      const query = details[i]
      const detail = query?.data?.detail
      return query?.isPending || (detail && answered(detail)) ? [] : packageId
    }),
  )
  return tasks.map((task) =>
    outdated(task) && !asks.has(task.packageId) ? { ...task, review: null } : task,
  )
}

// The one question of such a card. Keeping it is written down in the history of the task.
export function StillNeeded({ task, title }: { task: DataWorkPackage; title: string }) {
  const { t, data, site, openSite } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('needed-' + task.packageId)
  const binned = useBinned()
  const { packageId } = task
  const keep = async () => {
    const detail = await commands.detail(packageId)
    // Words of a program are an order only after a person read them, so they are read first.
    if (detail?.order?.proposed) return openSite(site, '/action', { task: packageId })
    return detail?.briefVersion
      ? commands.change(packageId, { confirm: detail.briefVersion })
      : commands.instruct(packageId, { text: t('acKeptNote'), key: crypto.randomUUID() })
  }
  return (
    <div className="ac-next ac-needed">
      <Button
        aria-label={t('acKeepTaskOf', { task: title })}
        disabled={command.busy}
        onClick={() => command.run<unknown>(keep)}
      >
        {t('acKeepTask')}
      </Button>
      {managesSite(data, site) && (
        <Button
          aria-label={t('acFileTaskOf', { task: title })}
          disabled={command.busy}
          onClick={() =>
            command.run(
              () => commands.remove(packageId, { code: 'already_done', key: crypto.randomUUID() }),
              () => binned({ kind: 'actions.task', items: [packageId], name: title }),
            )
          }
        >
          {t('acFileTask')}
        </Button>
      )}
      {command.error !== undefined && (
        <p className="ac-state bad" role="alert">
          {t(errorLabel(command.error))}
        </p>
      )}
    </div>
  )
}
