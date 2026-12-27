import type { UrlId } from '@crawlfoundry/contracts/access'
import type { Opportunity, StepAction } from '@crawlfoundry/contracts/agent/content'
import type { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { announce } from './closure-api.ts'
import { useContentApi, useContentChanged } from './content-api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import type { Translate } from './messages.ts'
import { copyText } from './program-copy.tsx'

// A task as text, for an agent a person runs somewhere else.
export function copyTask(t: Translate, text: string) {
  copyText(text)
    .then((done) => announce({ text: t(done ? 'coCopied' : 'coCopyFailed') }))
    .catch(() => undefined)
}

// Whoever may change something here, and whether the action center takes tasks.
export function useContentRights() {
  const { site } = usePage()
  return { writes: site.canStart, tasks: site.canStart && !!site.modules?.includes('agents') }
}

// What a person decides about pages: a task without a start, or leaving them alone.
export function useContentActions() {
  const { t, site, openSite } = usePage()
  const api = useContentApi()
  const changed = useContentChanged()
  const command = useCommand('content')
  const told = (tasks: TaskCreated[]) => {
    const [first] = tasks
    if (!first) return
    const alone = tasks.length === 1
    announce({
      text: alone
        ? t(first.status === 'created' ? 'coTaskNew' : 'coTaskThere')
        : t('coTasksNew', { count: tasks.length }),
      act: {
        text: t('coShow'),
        run: () => openSite(site, '/action', alone ? { task: first.packageId } : {}),
      },
    })
  }
  const decide = (ids: UrlId[], decision: 'leave' | 'open', done?: () => void) =>
    command.run(
      () => api.decide({ target: 'page', ids, decision }),
      () => {
        changed()
        done?.()
        announce(
          decision === 'open'
            ? { text: t('coOpenAgain') }
            : {
                text: t('coLeft', { count: ids.length }),
                act: { text: t('coBringBack'), run: () => decide(ids, 'open') },
              },
        )
      },
    )
  return {
    command,
    decide,
    // One task for each page, one after the other. The same steps stay the same task.
    plan: (pages: { pageId: UrlId; actions?: StepAction[] }[], done?: () => void) =>
      command.run(
        async () => {
          const tasks: TaskCreated[] = []
          for (const page of pages) tasks.push(await api.stepTask(page))
          return tasks
        },
        (tasks) => {
          done?.()
          told(tasks)
        },
      ),
  }
}
export type ContentActions = ReturnType<typeof useContentActions>
// A page has a task only while there is something to do on it.
export const plannable = (row: Opportunity) => row.pageId !== null && row.next !== null
