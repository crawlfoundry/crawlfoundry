import type { UrlId } from '@crawlfoundry/contracts/access'
import type { Opportunity } from '@crawlfoundry/contracts/agent/content'
import type { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { RequestError } from './api.ts'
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
  const plan = (pageId: UrlId, care?: Opportunity['careAction']) =>
    care ? api.careTask(pageId) : api.stepTask({ pageId })
  const told = (tasks: TaskCreated[]) => {
    const [first] = tasks
    if (!first) return
    if (first.status === 'dismissed') return announce({ text: t('coTaskRemoved', { count: 1 }) })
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
    planMany: (rows: Opportunity[], done: (failed: Opportunity[]) => void) =>
      command.run(
        async () => {
          const failed: Opportunity[] = []
          const tasks: TaskCreated[] = []
          let skipped = 0
          for (const row of rows) {
            if (!row.pageId || !plannable(row)) {
              skipped++
              continue
            }
            try {
              tasks.push(await plan(row.pageId, row.careAction))
            } catch (error) {
              if (error instanceof RequestError && error.code === 'conflict') skipped++
              else failed.push(row)
            }
          }
          return { tasks, skipped, failed }
        },
        ({ tasks, skipped, failed }) => {
          done(failed)
          const created = tasks.filter((task) => task.status === 'created').length
          if (created === rows.length) return told(tasks)
          const removed = tasks.filter((task) => task.status === 'dismissed').length
          const existing = tasks.length - created - removed
          const summary = t('coTaskSummary', { created, existing, skipped, failed: failed.length })
          announce({
            text: removed ? summary + ' ' + t('coTaskRemoved', { count: removed }) : summary,
            ...(created + existing > 0 && {
              act: { text: t('coShow'), run: () => openSite(site, '/action') },
            }),
          })
        },
      ),
    plan: (pageId: UrlId, care?: Opportunity['careAction']) =>
      command.run(
        () => plan(pageId, care),
        (task) => told([task]),
      ),
  }
}
export type ContentActions = ReturnType<typeof useContentActions>
// A page has a task only while there is something to do on it.
export const plannable = (row: Opportunity) =>
  row.pageId !== null && !row.left && (row.next !== null || !!row.careAction)
