import { useState } from 'react'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { Button, Loading } from '@crawlfoundry/ui'
import { useTaskDetail } from './action-api.ts'
import { AgentProblem } from './agent-problem.tsx'
import { BackToList } from './backlinks-duo.tsx'
import { usePage } from './context.ts'
import { taskTitle } from './task-card.tsx'
import { TaskDialogs, type TaskDialog } from './task-dialogs.tsx'
import { SummaryBody, TaskActions, TaskReason, Who } from './task-page.tsx'
import { Status } from './task-stage.tsx'

// The opened task beside the list: what it is about, who works on it and what comes next.
// Evidence, steps and results have their own page.
export function TaskPane({ task, close }: { task: AnyTask; close: () => void }) {
  const { t, site, openSite } = usePage()
  const query = useTaskDetail(task.packageId)
  const info = query.isError ? null : query.data?.detail
  const [dialog, show] = useState<TaskDialog>()
  const { title, detail } = taskTitle(t, task)
  return (
    <aside className="ln-side ac-side" aria-label={title}>
      <header className="ln-side-head">
        <BackToList close={close} />
        <div className="ln-side-name">
          <h2>{title}</h2>
          {detail && <bdi className="url-path">{detail}</bdi>}
        </div>
        <Button
          variant="ghost"
          icon="close"
          className="icon-only ln-shut"
          title={t('close')}
          aria-label={t('close')}
          onClick={close}
        />
      </header>
      <div className="ac-side-body">
        <div className="actions ac-side-acts">
          {!query.isPending && <TaskActions task={task} info={info} quiet show={show} />}
          <Button icon="right" onClick={() => openSite(site, '/action', { task: task.packageId })}>
            {t('acOpenPage')}
          </Button>
        </div>
        {query.isPending ? (
          <Loading label={t('loading')} />
        ) : (
          <>
            <TaskReason task={task} info={info} />
            {query.isError && (
              <AgentProblem
                error={query.error}
                retry={() => void query.refetch().catch(() => undefined)}
              />
            )}
            <SummaryBody task={task} info={info} bare />
            <Who task={task} info={info} />
            <Status task={task} info={info} />
          </>
        )}
      </div>
      <TaskDialogs open={dialog} task={task} title={title} detail={info} close={() => show(undefined)} />
    </aside>
  )
}
