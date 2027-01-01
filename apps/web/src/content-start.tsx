import { useRef, useState } from 'react'
import type { PackageId, UrlId } from '@crawlfoundry/contracts/access'
import { BriefId, type BriefRequest, type StepAction } from '@crawlfoundry/contracts/agent/content'
import type { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { useAi } from './ai-display.ts'
import { announce } from './closure-api.ts'
import { useContentRights } from './content-actions.ts'
import { useContentApi, useContentChanged } from './content-api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { StartNow } from './task-start.tsx'

// "Give it to an agent": the free task first, then the one window with its price and one
// confirmation (task-dialogs.tsx). Closing it leaves the task in the action center.
export function useAgentStart() {
  const { tasks } = useContentRights()
  const ai = useAi()
  const api = useContentApi()
  const changed = useContentChanged()
  const command = useCommand('content-start')
  const [job, setJob] = useState<{ packageId: PackageId; title: string }>()
  const attempt = useRef<
    | {
        key: string
        id: BriefId
        saved: boolean
        task?: TaskCreated
      }
    | undefined
  >(undefined)
  const begin = (create: () => Promise<TaskCreated>, title: string) =>
    command.run(create, ({ packageId }) => setJob({ packageId, title }))
  return {
    allowed: tasks && ai,
    pending: command.pending,
    problem: command.problem,
    job,
    close: () => setJob(undefined),
    page: (pageId: UrlId, title: string, actions?: StepAction[]) =>
      begin(() => api.stepTask({ pageId, ...(actions && { actions }) }), title),
    brief: (brief: BriefRequest, title: string, existing: BriefId | undefined, revision: string) =>
      begin(async () => {
        const key = JSON.stringify(brief) + revision
        if (
          !attempt.current ||
          (existing ? attempt.current.id !== existing : attempt.current.key !== key)
        )
          attempt.current = {
            key,
            id: existing ?? BriefId.parse(crypto.randomUUID()),
            saved: !!existing,
          }
        const current = attempt.current
        if (!current.saved) {
          await api.saveBrief(brief, current.id)
          current.saved = true
        }
        if (!current.task) {
          current.task = await api.briefTask(current.id)
          changed()
        }
        return current.task
      }, title),
  }
}
export type AgentStarter = ReturnType<typeof useAgentStart>
export function AgentStart({ start: { job, close } }: { start: AgentStarter }) {
  const { t, site, openSite } = usePage()
  if (!job) return null
  const { packageId, title } = job
  const look = () => openSite(site, '/action', { task: packageId })
  return (
    <StartNow
      {...{ packageId, title, close }}
      done={() => announce({ text: t('coAgentOn'), act: { text: t('coShow'), run: look } })}
    />
  )
}
