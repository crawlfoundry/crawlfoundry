import { useState } from 'react'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import type { ActorRef, TaskDetail, TaskStep } from '@crawlfoundry/contracts/agents'
import {
  Button,
  Dialog,
  Icon,
  Notice,
  PageHeader,
  Panel,
  Select,
  type SymbolName,
} from '@crawlfoundry/ui'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { canApply } from './work-assignment.tsx'
import { useWorkPackage } from './agent-plans-package.ts'
import { nextStep } from './agent-plans.ts'
import { deadline, requesterOf, startable, withAgentWork } from './action-data.ts'
import { useExpired } from './evidence.tsx'
import { useAgents, useTaskBoard, useTaskDetail } from './action-api.ts'
import {
  agentName,
  chosenLabel,
  initials,
  providerLabel,
  requesterName,
  sourceName,
  when,
} from './agents-labels.ts'
import { WorkEvidence } from './packages.tsx'
import { RequesterLine, StateLine, taskTitle } from './task-card.tsx'
import { LiveDialog, liveState } from './action-live.tsx'
import { usePublications, type Publication } from './repository-api.ts'
import { InstructionForm, TaskDialogs, type TaskDialog } from './task-dialogs.tsx'
import type { Label, Translate } from './messages.ts'

type Info = TaskDetail | null | undefined

function SummaryBody({ task, info }: { task: ActionPackage; info: Info }) {
  const { t, site } = usePage()
  const expired = useExpired(deadline(task))
  const { title, detail } = taskTitle(t, expired ? { ...task, state: 'expired' } : task)
  const summary = info?.summary
  const worker = info?.worker
  const run = site.operations.find((job) => job.packageId === task.packageId)
  return (
    <div className="stack ac-summary">
      <div className="stack compact">
        <h2>{title}</h2>
        {detail && <bdi className="url-path">{detail}</bdi>}
      </div>
      {summary?.goal ? <p className="ac-lead">{summary.goal}</p> : <p>{t(nextStep(task, run))}</p>}
      {summary?.rationale && (
        <p className="ac-why">
          <Icon name="target" />
          {summary.rationale}
        </p>
      )}
      {summary && summary.affected.length > 0 && (
        <section className="stack compact">
          <h3 className="sub">{t('acFound')}</h3>
          <div className="ac-found">
            {summary.affected.map((group) => (
              <div key={group.group} className="ac-found-group">
                <strong>{group.group}</strong>
                <ul className="feature-plain">
                  {group.items.map((item) => (
                    <li key={item.target}>
                      <bdi className="url-path">{item.target}</bdi>
                      {item.before !== undefined && item.after !== undefined && (
                        <span className="ac-change">
                          <s>{item.before}</s>
                          <Icon name="right" />
                          <span>{item.after}</span>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}
      {summary && summary.acceptance.length > 0 && (
        <section className="stack compact">
          <h3 className="sub">
            {t('acWillDo', {
              agent: worker ? (worker.name ?? t(agentName[worker.type])) : t('agAgent'),
            })}
          </h3>
          <ol className="ac-plan-steps">
            {summary.acceptance.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </section>
      )}
      {summary && (
        <p className="sub ac-note">
          <Icon name="bot" />
          {t('acSummaryBy')}
          {summary.knowledge.length > 0 && (
            <> · {t('acKnowledgeUsed', { topics: summary.knowledge.join(', ') })}</>
          )}
        </p>
      )}
    </div>
  )
}

// Search tasks keep their own measurement card below the summary.
function Summary({ task, info }: { task: ActionPackage; info: Info }) {
  return (
    <Panel>
      <div className="feature-pad">
        <SummaryBody task={task} info={info} />
      </div>
    </Panel>
  )
}

// The assignee and the approval sit with the person, as one small action.
function Assign({ task }: { task: ActionPackage }) {
  const { t, client, site } = usePage()
  const [open, setOpen] = useState(false)
  const [member, choose] = useState('')
  const command = useCommand()
  const editing = task.state === 'open' && site.canStart && task.kind !== 'search'
  const team = useSiteQuery(['work-team'], (signal) => client.workTeam(signal), editing)
  const assignment = task.assignment
  if (!editing) return null
  const members = team.data?.workspaceId === task.workspaceId ? team.data.members : []
  return (
    <>
      {assignment?.name && !assignment.approvedAt && (
        <span className="ac-state warn">{t('acNeedsApproval')}</span>
      )}
      <div className="actions">
        {members.length > 0 && (
          <Button variant="link" icon="user" onClick={() => setOpen(true)}>
            {t(assignment?.name ? 'acReassignShort' : 'acAssign')}
          </Button>
        )}
        {assignment?.name && !assignment.approvedAt && (
          <Button
            variant="link"
            icon="check"
            disabled={command.pending}
            onClick={() =>
              command.run(() =>
                client.decide(task.packageId, { action: 'approve', revision: task.revision }),
              )
            }
          >
            {t('acApprove')}
          </Button>
        )}
      </div>
      {assignment && !canApply(task) && <p className="sub">{t('acOnlyAssignee')}</p>}
      {!open && command.problem}
      {open && (
        <Dialog
          title={t('acAssign')}
          closeLabel={t('close')}
          close={() => !command.pending && setOpen(false)}
        >
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              if (!member) return
              command.run(
                () =>
                  client.decide(task.packageId, { action: 'assign', member, revision: task.revision }),
                () => {
                  choose('')
                  setOpen(false)
                },
              )
            }}
          >
            <Select
              label={t('acOwner')}
              value={member}
              disabled={command.pending}
              change={choose}
              options={[
                { value: '', label: t('acSelectMember') },
                ...members.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            />
            {command.problem}
            <div className="actions end">
              <Button disabled={command.pending} onClick={() => setOpen(false)}>
                {t('cancel')}
              </Button>
              <Button type="submit" variant="primary" disabled={!member || command.pending}>
                {t('acAssign')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}

function Who({ task, info }: { task: ActionPackage; info: Info }) {
  const { t } = usePage()
  const requester = info?.requester ?? requesterOf(task)
  const worker = info?.worker
  const person = 'assignment' in task ? task.assignment?.name : undefined
  return (
    <Panel title={t('acWhoWorks')} className="ac-who">
      <div className="stack compact feature-pad">
        <div className="ac-person">
          <span className="sub">{t(requester.kind === 'source' ? 'acFoundBy' : 'acRequestedBy')}</span>
          <RequesterLine task={task} requester={requester} />
        </div>
        <Icon name="down" />
        <div className="ac-person">
          <span className="sub">{t('acDoneBy')}</span>
          {worker ? (
            <>
              <span className="ac-by">
                <span className="ac-mark agent" aria-hidden="true">
                  {initials(worker.name ?? t(agentName[worker.type]))}
                </span>
                {worker.name ?? t(agentName[worker.type])}
              </span>
              <span className="sub">
                {worker.model} · {t(providerLabel[worker.provider])} · {t(chosenLabel[worker.chosenBy])}
              </span>
            </>
          ) : (
            <span className="ac-by">
              <span className="ac-mark user" aria-hidden="true">
                <Icon name="user" />
              </span>
              {person ?? t(info === null ? 'acDoneByTeam' : 'acNotAssigned')}
            </span>
          )}
          {!worker && <Assign task={task} />}
        </div>
      </div>
    </Panel>
  )
}

const stages = [
  'acStageFound',
  'acStagePlanned',
  'acStageWorking',
  'acStageChecked',
  'acStageLive',
] as const
function stage(task: ActionPackage, info: Info): { at: number; note?: Label } {
  if (task.state === 'fixed' || task.state === 'improved') return { at: 5 }
  // Agent stages apply once an agent works on the task.
  if (info?.worker) {
    if (info.lane === 'done') return { at: 5 }
    if (info.lane === 'live') return { at: 4 }
    if (info.lane === 'working') return { at: 2 }
    if (info.lane === 'planned') return { at: 1 }
    return info.proposal?.state === 'ready'
      ? { at: 3, note: 'acWaitingPublish' }
      : { at: 1, note: 'acWaitingStart' }
  }
  if (task.state === 'waiting') return { at: 3, note: 'acWaitingCrawl' }
  if (task.state === 'still_present' || task.state === 'worse') return { at: 2, note: 'still_present' }
  if (task.decision === 'applied') return { at: 3 }
  if ('assignment' in task && task.assignment?.approvedAt) return { at: 2, note: 'acYourTurn' }
  return { at: 1, note: 'acWaitingStart' }
}

function Status({
  task,
  info,
  change,
}: {
  task: ActionPackage
  info: Info
  change: Publication | undefined
}) {
  const { t } = usePage()
  const ended = task.state === 'declined' || (task.state === 'expired' && info?.lane !== 'live')
  const { at, note } = ended ? { at: -1 } : stage(task, info)
  return (
    <Panel title={t('status')} className="ac-status">
      {at < 0 ? (
        <p className="feature-pad sub">{t(task.state === 'declined' ? 'acRemoved' : 'expired')}</p>
      ) : (
        <ol className="ac-trail feature-pad">
          {stages.map((label, i) => (
            <li key={label} data-step={i < at ? 'done' : i === at ? 'current' : 'next'}>
              <span className="ac-dot" aria-hidden="true">
                {i < at && <Icon name="check" />}
              </span>
              <span>
                <strong>{t(label)}</strong>
                {i === at && note && <span className="ac-state warn">{t(note)}</span>}
                {i === at && info?.lane === 'live' && <StateLine state={liveState(t, change)} />}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  )
}

function Instructions({ task, info }: { task: ActionPackage; info: TaskDetail }) {
  const { t, site } = usePage()
  const list = info.summary?.userInstructions ?? []
  return (
    <Panel title={t('acYourInstructions')} className="ac-instructions">
      <div className="stack compact feature-pad">
        {list.map((item) => (
          <p key={item.at} className="ac-quote">
            {item.text}
          </p>
        ))}
        {site.canStart && task.state !== 'declined' && task.state !== 'expired' ? (
          <InstructionForm packageId={task.packageId} compact />
        ) : (
          !list.length && <p className="sub">{t('acNoInstructions')}</p>
        )}
      </div>
    </Panel>
  )
}

type Row = {
  key: string
  icon: SymbolName
  tone: 'good' | 'warn' | 'plan' | 'quiet' | 'info'
  actor: string
  model?: string
  summary: string
  result: string | null
  at: number
}
function actorName(t: Translate, actor: ActorRef, me: string, names: Map<string, string>) {
  if (actor === 'system') return 'Crawl Foundry'
  const [kind, id = ''] = actor.split(/:(.*)/s)
  if (kind === 'agent') return names.get(id) ?? t('agAgent')
  if (kind === 'source') return t(sourceName[id as keyof typeof sourceName] ?? 'acSourceAudit')
  return id === me ? t('acYou') : t('acTeamMember')
}
const stepLook = {
  created: ['plus', 'quiet'],
  decided: ['target', 'plan'],
  planned: ['target', 'plan'],
  worked: ['check', 'good'],
  handedBack: ['left', 'warn'],
  checked: ['check', 'good'],
  waitingForUser: ['clock', 'warn'],
  instructed: ['edit', 'info'],
  woken: ['play', 'info'],
  removed: ['close', 'quiet'],
  fallback: ['refresh', 'warn'],
} as const satisfies Record<TaskStep['kind'], [SymbolName, Row['tone']]>

function Steps({ task, info }: { task: ActionPackage; info: Info }) {
  const { t, locale, data } = usePage()
  const agents = useAgents()
  const names = new Map(
    (agents.data?.view?.agents ?? []).map((agent) => [
      agent.agentId as string,
      agent.name ?? t(agentName[agent.type]),
    ]),
  )
  const source = requesterName(t, info?.requester ?? requesterOf(task))
  const rows: Row[] = info?.steps.length
    ? info.steps.map((step) => ({
        key: String(step.seq),
        icon: stepLook[step.kind][0],
        tone: stepLook[step.kind][1],
        actor: actorName(t, step.actor, data.identity.subject, names),
        ...(step.model
          ? { model: step.model + (step.provider ? ' · ' + t(providerLabel[step.provider]) : '') }
          : {}),
        summary: step.summary,
        result: step.result,
        at: step.at,
      }))
    : [
        {
          key: 'created',
          icon: 'plus',
          tone: 'quiet',
          actor: source,
          summary: t('acStepFound'),
          result: null,
          at: task.createdAt,
        },
        ...(task.decision && task.decidedAt
          ? [
              {
                key: 'decided',
                icon: task.decision === 'applied' ? 'check' : 'close',
                tone: task.decision === 'applied' ? 'good' : 'quiet',
                actor: t('acTeam'),
                summary: t(task.decision === 'applied' ? 'acStepApplied' : 'acStepDeclined'),
                result: null,
                at: task.decidedAt,
              } satisfies Row,
            ]
          : []),
        ...(task.after?.state === 'retained'
          ? [
              {
                key: 'checked',
                icon: task.state === 'fixed' || task.state === 'improved' ? 'check' : 'warning',
                tone: task.state === 'fixed' || task.state === 'improved' ? 'good' : 'warn',
                actor: source,
                summary: t('acStepChecked'),
                result: t(task.state === 'expired' ? 'expired' : task.state),
                at: task.after.checkedAt,
              } satisfies Row,
            ]
          : []),
      ]
  return (
    <Panel
      className="ac-steps"
      title={
        <>
          {t('acSteps')}{' '}
          <span className="sub">
            {t('acStepCount', { count: rows.length })}
            {info?.handedBack ? ' · ' + t('acHandedBack', { count: info.handedBack }) : ''}
          </span>
        </>
      }
    >
      <ol className="ac-timeline">
        {rows.map((row) => (
          <li key={row.key} data-tone={row.tone}>
            <span className="ac-dot" aria-hidden="true">
              <Icon name={row.icon} />
            </span>
            <span className="ac-actor">
              <strong>{row.actor}</strong>
              {row.model && <span className="sub">{row.model}</span>}
            </span>
            <span className="ac-what">{row.summary}</span>
            <span className="ac-result">{row.result}</span>
            <time className="sub" dateTime={new Date(row.at).toISOString()}>
              {when(t, locale, row.at)}
            </time>
          </li>
        ))}
      </ol>
    </Panel>
  )
}

export function TaskPage() {
  const { t, data, site, openSite, search, go } = usePage()
  const { target, query } = useWorkPackage()
  const detail = useTaskDetail(target.success ? target.data : undefined)
  const [dialog, show] = useState<TaskDialog>()
  // A change for the website has its own approval. Both never show together.
  const change = usePublications().data?.get(target.data ?? '')
  const [reviewing, review] = useState(false)
  const task = query.data
  const board = useTaskBoard().data
  const start = !!task && site.canStart && withAgentWork([task], board).every(startable)
  const info: Info = detail.isError ? null : detail.data?.detail
  const open =
    !!task && site.canStart && !['expired', 'declined', 'fixed', 'improved'].includes(task.state)
  const back = () =>
    search.job
      ? openSite(site, '/lauf', { ...search, task: undefined })
      : search.from === 'activity'
        ? go('/org/aktivitaet', {
            org: site.organizationId,
            filter: search.filter,
            status: search.status,
          })
        : openSite(site, '/action', {
            action: search.action,
            position: search.position,
            status: search.status,
          })
  const title = task ? taskTitle(t, task).title : ''
  return (
    <div className="stack ac-center ac-task">
      <PageHeader
        lead={
          <Button
            icon="left"
            variant="ghost"
            className="icon-only"
            aria-label={t(search.job ? 'run' : search.from === 'activity' ? 'orgActivity' : 'acTitle')}
            title={t(search.job ? 'run' : search.from === 'activity' ? 'orgActivity' : 'acTitle')}
            onClick={back}
          />
        }
        title={t('acTask')}
        actions={
          change && task ? (
            <Button
              variant={change.canApprove ? 'primary' : 'plain'}
              icon="eye"
              onClick={() => review(true)}
            >
              {t(change.canApprove ? 'acReviewChange' : 'acViewChange')}
            </Button>
          ) : (
            <>
              {start && (
                // A search task has its main action below, next to who implements it.
                <Button
                  variant={task?.kind === 'search' ? 'plain' : 'primary'}
                  icon="play"
                  onClick={() => show('start')}
                >
                  {t('acStartAgent')}
                </Button>
              )}
              {open &&
                managesSite(data, site) &&
                info?.lane === 'review' &&
                (info.worker || info.proposal?.state === 'ready') && (
                  <Button
                    variant={start ? 'plain' : 'primary'}
                    icon="check"
                    onClick={() => show('approve')}
                  >
                    {t('acApproveNow')}
                  </Button>
                )}
            </>
          )
        }
      />
      {!target.success ? (
        <Notice title={t('notAvailable')} description={t('wrongTarget')} />
      ) : (
        <ResultPanel query={query}>
          {(task) => (
            <>
              <div className="ac-split">
                <div className="stack ac-split-main">
                  {task.kind === 'search' && <Summary task={task} info={info} />}
                  <WorkEvidence task={task} head={<SummaryBody task={task} info={info} />} />
                  <Steps task={task} info={info} />
                </div>
                {/* The side column keeps its natural height. The steps under the
                    evidence balance both columns. */}
                <div className="stack ac-split-side">
                  <Who task={task} info={info} />
                  <Status task={task} info={info} change={change} />
                  {info && <Instructions task={task} info={info} />}
                </div>
              </div>
              {reviewing && <LiveDialog task={task} title={title} close={() => review(false)} />}
              <TaskDialogs
                open={dialog}
                task={task}
                title={title}
                detail={info}
                close={() => show(undefined)}
              />
            </>
          )}
        </ResultPanel>
      )}
    </div>
  )
}
