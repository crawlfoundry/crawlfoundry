import { useState } from 'react'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import {
  agentLimits,
  DismissalCode,
  ResultKind,
  TaskLinkKind,
  TaskPriority,
  type ActorRef,
  type TaskDetail,
  type TaskStep,
} from '@crawlfoundry/contracts/agents'
import { deadline, requesterOf, startable, type AnyTask } from '@crawlfoundry/contracts/task-work'
import {
  Button,
  Dialog,
  Icon,
  Notice,
  PageHeader,
  Panel,
  Select,
  HeadNote,
  type SymbolName,
} from '@crawlfoundry/ui'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { canApply } from './work-assignment.tsx'
import { useWorkPackage } from './agent-plans-package.ts'
import { nextStep } from './agent-plans.ts'
import { withAgentWork } from './action-data.ts'
import { ProblemReference, useExpired } from './evidence.tsx'
import { RequestError } from './api.ts'
import { useAgentCommands, useAgents, useTaskBoard, useTaskDetail } from './action-api.ts'
import {
  agentName,
  chosenLabel,
  dismissalLabels,
  stepLabels,
  euro,
  initials,
  linkLabel,
  priorityLabel,
  providerLabel,
  requesterName,
  resultLabel,
  sourceName,
  when,
} from './agents-labels.ts'
import { AgentStateNotice } from './agent-state.tsx'
import { useAi } from './ai-display.ts'
import { explanation, WorkEvidence } from './packages.tsx'
import { dataReading, useDataWork } from './create-work.tsx'
import { GroupFinding, RequesterLine, taskTitle } from './task-card.tsx'
import { LiveDialog } from './action-live.tsx'
import { StudyExamples, studyOf } from './study-examples.tsx'
import { usePublications } from './repository-api.ts'
import {
  approvable,
  InstructionForm,
  ResultText,
  TaskDialogs,
  type TaskDialog,
} from './task-dialogs.tsx'
import { connectedRun, openQuestion, StageName, Status, type Info } from './task-stage.tsx'
import type { Label, Translate } from './messages.ts'

// Tasks with a page of evidence below the summary. The others show it in one line.
const evident = (task: AnyTask): task is ActionPackage => 'workspaceId' in task && task.kind !== 'data'

// What to do, in one line: the goal somebody planned, the reading or the next step.
function useLead(task: AnyTask, info: Info, told: boolean) {
  const { t, locale, site } = usePage()
  if (!('workspaceId' in task)) return undefined
  if (info?.summary?.goal) return info.summary.goal
  if (task.kind === 'data') return dataReading(t, locale, task)
  const step = nextStep(
    task,
    site.operations.find((job) => job.packageId === task.packageId),
  )
  return told && task.kind !== 'search' && step === explanation[task.state] ? undefined : t(step)
}
export function SummaryBody({
  task,
  info,
  bare = false,
  told = false,
}: {
  task: AnyTask
  info: Info
  // The frame around it already names the task.
  bare?: boolean
  // The same card explains the state of the evidence further down.
  told?: boolean
}) {
  const { t, locale, site, search, openSite } = usePage()
  const expired = useExpired(deadline(task))
  const shown: AnyTask = expired && 'workspaceId' in task ? { ...task, state: 'expired' } : task
  const { title, detail } = taskTitle(t, shown)
  const lead = useLead(shown, info, told)
  const study = expired ? undefined : studyOf(task)
  // Written down by a person or a connected agent, not summed up from evidence.
  const free = !('workspaceId' in task)
  // An agent planned it. Otherwise the words come from the evidence or from whoever wrote the task.
  const planned = !free && /^(agent|proposer):/.test(info?.order?.writer ?? '')
  const summary = info?.summary
  const worker = info?.worker
  const previous = info?.previous
  return (
    <div className="stack ac-summary">
      {!bare && (
        <div className="stack compact">
          <h2>{title}</h2>
          {detail && !free && <bdi className="url-path">{detail}</bdi>}
        </div>
      )}
      {lead && <p className={summary?.goal ? 'ac-lead' : undefined}>{lead}</p>}
      <GroupFinding task={shown} detail={bare ? detail : null} />
      {summary?.rationale && (
        <p className="ac-why">
          <Icon name="target" />
          {summary.rationale}
        </p>
      )}
      {previous && (
        <div className="actions">
          <Button
            variant="link"
            icon="clock"
            onClick={() =>
              openSite(site, '/action', { task: previous.packageId, action: search.action })
            }
          >
            {t('acPrevious', { number: previous.number })}
          </Button>
        </div>
      )}
      {summary && summary.affected.length > 0 && (
        <section className="stack compact">
          <h3 className="sub">{t(free ? 'acPages' : 'acFound')}</h3>
          <div className="ac-found">
            {summary.affected.map((group) => (
              <div key={group.group} className="ac-found-group">
                {!free && <strong>{group.group}</strong>}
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
      {study && <StudyExamples finding={study} />}
      {info && !study && info.stated.length > 0 && (
        <section className="stack compact">
          <h3 className="sub">{t('acStated')}</h3>
          <div className="ac-found-group">
            <ul className="feature-plain">
              {info.stated.map(({ label, value, url }, i) => (
                <li key={i}>
                  {url ? (
                    <a className="ac-out" href={url} target="_blank" rel="noreferrer">
                      {label}
                    </a>
                  ) : (
                    <span>{label}</span>
                  )}
                  {value !== undefined && (
                    <strong>
                      {typeof value === 'number'
                        ? value.toLocaleString(locale, { maximumFractionDigits: 2 })
                        : value}
                    </strong>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {summary && summary.acceptance.length > 0 && (
        <section className="stack compact">
          <h3 className="sub">
            {planned
              ? t('acWillDo', {
                  agent: worker ? (worker.name ?? t(agentName[worker.type])) : t('agAgent'),
                })
              : t('acDoneWhen')}
          </h3>
          <ol className="ac-plan-steps">
            {summary.acceptance.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </section>
      )}
      {summary && planned && (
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
function Summary({ task, info }: { task: AnyTask; info: Info }) {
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

// The order in which agents and people take tasks.
function Priority({ info }: { info: TaskDetail }) {
  const { t, site } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('priority')
  if (!site.canStart || info.lane === 'done') return null
  return (
    <div className="ac-person">
      <span className="sub">{t('acPriority')}</span>
      <Select
        label={t('acPriority')}
        value={info.priority}
        disabled={command.pending}
        change={(priority) => command.run(() => commands.change(info.packageId, { priority }))}
        options={TaskPriority.options.map((value) => ({ value, label: t(priorityLabel[value]) }))}
      />
      {command.problem}
    </div>
  )
}

// What a program wrote is an order for other programs only after a person confirmed it.
function Confirm({ info }: { info: TaskDetail }) {
  const { t, site } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('confirm')
  if (!info.order?.proposed || !site.canStart || info.lane === 'done') return null
  return (
    <div className="stack compact">
      <p className="sub">{t('acConfirmWhy')}</p>
      <div className="actions">
        <Button
          variant="link"
          icon="check"
          disabled={command.pending}
          onClick={() =>
            command.run(() => commands.change(info.packageId, { confirm: info.briefVersion }))
          }
        >
          {t('acConfirmTask')}
        </Button>
      </div>
      {command.problem}
    </div>
  )
}

const lastRun = (info: Info) =>
  info?.runs.reduce<TaskDetail['runs'][number] | undefined>(
    (latest, run) => (latest && latest.createdAt > run.createdAt ? latest : run),
    undefined,
  )

// What the last finished run took from the balance.
function RunPrice({ info }: { info: Info }) {
  const { t, locale } = usePage()
  const cloud = useAgents().data?.view?.channel === 'cloud'
  const last = lastRun(info)
  if (!cloud || last?.runner !== 'platform' || last.provider !== 'crawlfoundry') return null
  if (!last.finishedAt || last.chargedCents === null) return null
  return <span className="sub">{t('acWalletPaid', { price: euro(locale, last.chargedCents) })}</span>
}

export function Who({ task, info }: { task: AnyTask; info: Info }) {
  const { t } = usePage()
  const connected = info && connectedRun(info)
  const requester = info?.requester ?? requesterOf(task)
  const worker = info?.worker
  const person = 'assignment' in task ? task.assignment?.name : undefined
  const done = task.decision === 'applied' || task.state === 'done'
  return (
    <Panel title={t('acWhoWorks')} className="ac-who">
      <div className="stack compact feature-pad">
        <div className="ac-person">
          <span className="sub">{t(requester.kind === 'source' ? 'acFoundBy' : 'acRequestedBy')}</span>
          <RequesterLine task={task} requester={requester} />
          {info && <Confirm info={info} />}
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
          ) : connected ? (
            <>
              <span className="ac-by">
                <span className="ac-mark connection" aria-hidden="true">
                  <Icon name="plug" />
                </span>
                {connected.client}
              </span>
              <span className="sub">
                {connected.model} · {t('acConnectedAgent')}
              </span>
            </>
          ) : (
            <span className="ac-by">
              <span className="ac-mark user" aria-hidden="true">
                <Icon name="user" />
              </span>
              {person ?? t(done || info === null ? 'acDoneByTeam' : 'acNotAssigned')}
            </span>
          )}
          <RunPrice info={info} />
          {!worker && evident(task) && <Assign task={task} />}
        </div>
        {info && <Priority info={info} />}
      </div>
    </Panel>
  )
}

// What belongs to the task: lists, reports and orders made for it.
function Links({ info }: { info: TaskDetail }) {
  const { t, site, openSite, go } = usePage()
  const places: Record<TaskLinkKind, ((target: string) => void) | undefined> = {
    list: () => openSite(site, '/datenbank'),
    report: (entry) => openSite(site, '/berichte', { entry }),
    order: () => go('/dashboard', { ansicht: 'jobs' }),
    document: undefined,
  }
  if (!info.links.length) return null
  return (
    <Panel title={t('acLinks')} className="ac-links">
      <ul className="feature-plain stack compact feature-pad">
        {info.links.map((link) => {
          const open = places[link.kind]
          const title = link.kind === 'order' ? t('acLinkOrder') : link.title
          return (
            <li key={link.linkId} className="cell-label">
              {open ? (
                <Button variant="link" onClick={() => open(link.target)}>
                  {title}
                </Button>
              ) : (
                <strong>{title}</strong>
              )}
              <span className="sub">{t(linkLabel[link.kind])}</span>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

// The history names an instruction and leads to its whole text in "Deine Anweisungen".
const instructionId = (at: number) => 'instruction-' + String(at)
function opening(text: string) {
  const line = text.trim().split('\n')[0]!.trim()
  return line.length > 120 ? line.slice(0, 120).replace(/\s+\S*$/u, '') + '…' : line
}
function Instructions({ task, info }: { task: AnyTask; info: TaskDetail }) {
  const { t, site } = usePage()
  const names = useNames(info)
  const list = info.summary?.userInstructions ?? []
  const ai = useAi()
  if (!ai && !list.length) return null
  return (
    <Panel title={t('acYourInstructions')} className="ac-instructions">
      <div className="stack compact feature-pad">
        {list.map(({ text, by, at }) => (
          <p key={at} id={instructionId(at)} className="ac-quote" tabIndex={-1}>
            {text}
            {!by.startsWith('user:') && <span className="sub"> · {actorName(t, by, '', names)}</span>}
          </p>
        ))}
        {ai && site.canStart && task.state !== 'declined' && task.state !== 'expired' ? (
          <InstructionForm packageId={task.packageId} compact waiting={!!approvable(info)} />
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
  // The whole text stands in "Deine Anweisungen".
  more?: boolean
  result: string | null
  at: number
}
function actorName(t: Translate, actor: ActorRef, me: string, names: Map<string, string>) {
  if (actor === 'system') return 'Crawl Foundry'
  const [kind, id = ''] = actor.split(/:(.*)/s)
  if (kind === 'agent') return names.get(id) ?? t('agAgent')
  if (kind === 'proposer') return names.get(id) ?? t('acConnectedAgent')
  if (kind === 'source') return t(sourceName[id as keyof typeof sourceName] ?? 'acSourceAudit')
  return id === me ? t('acYou') : (names.get(id) ?? t('acTeamMember'))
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
  claimed: ['plug', 'info'],
  noted: ['edit', 'info'],
  asked: ['help', 'warn'],
  answered: ['check', 'info'],
  submitted: ['check', 'good'],
  withdrawn: ['left', 'quiet'],
  linked: ['link', 'quiet'],
  restored: ['refresh', 'quiet'],
} as const satisfies Record<TaskStep['kind'], [SymbolName, Row['tone']]>

// A person approved although the text contradicts the knowledge.
const isException = ({ kind, actor, summary }: TaskStep) =>
  kind === 'decided' && actor.startsWith('user:') && summary === 'Content override'
function stepText(
  t: Translate,
  step: TaskStep,
  instructions: ReadonlyMap<number, string>,
): Pick<Row, 'summary' | 'result' | 'more'> {
  if (step.kind === 'checked' && step.actor === 'source:recheck')
    return {
      summary: t(step.summary === 'No longer needed' ? 'acObsolete' : 'acChangedEvidence'),
      result: null,
    }
  const whole = instructions.get(step.at)
  if ((step.kind === 'instructed' || step.kind === 'answered') && whole) {
    const summary = opening(whole)
    return { summary, more: summary !== whole.trim(), result: null }
  }
  const kind = ResultKind.safeParse(step.result).data
  const result = kind ? t(resultLabel[kind]) : null
  if (step.kind === 'claimed') return { summary: t('acStepClaimed'), result: null }
  if (step.kind === 'submitted') return { summary: step.summary, result }
  if (step.kind === 'withdrawn') return { summary: t('acStepWithdrawn'), result }
  if (step.kind === 'restored') return { summary: t('acStepRestored'), result: null }
  // Its result names the version for the record. Nobody can read that.
  if (isException(step)) return { summary: t('acStepOverride'), result: null }
  if (step.kind === 'linked') {
    const link = TaskLinkKind.safeParse(step.result).data
    const title = link === 'order' ? t('acLinkOrder') : step.summary
    return { summary: t('acStepLinked', { title }), result: link ? t(linkLabel[link]) : null }
  }
  if (step.kind === 'checked' && step.actor === 'source:site_audit')
    return {
      summary: t('acStepChecked'),
      result: t(step.result === 'fixed' ? 'fixed' : 'still_present'),
    }
  if (step.kind === 'removed') {
    const code = DismissalCode.safeParse(step.summary.split(': ', 1)[0]).data
    if (code) {
      const note = step.summary.slice(code.length)
      return { summary: t(dismissalLabels[code][0]) + note, result: null }
    }
  }
  const phrase = Object.hasOwn(stepLabels, step.summary) ? stepLabels[step.summary] : undefined
  // A step keeps only the start of a long text.
  const cut = step.summary.length >= agentLimits.stepSummary ? '…' : ''
  return {
    summary: phrase ? t(phrase) : step.summary + cut,
    result:
      step.kind === 'worked' && step.result === 'File change not tested' ? t('ghUntested') : step.result,
  }
}
// Agents of the team and connected agents by the ID in their steps. Whoever made an
// exception is named too, for those who may see the team.
function useNames(info: Info) {
  const { t } = usePage()
  const agents = useAgents().data?.view?.agents ?? []
  return new Map<string, string>([
    ...agents.map((agent) => [agent.agentId, agent.name ?? t(agentName[agent.type])] as const),
    ...[...(info?.connections ?? []), ...(info?.people ?? [])].map(
      ({ id, name }) => [id, name] as const,
    ),
  ])
}

const resultState = {
  ready: ['acWaitingPublish', 'warn'],
  approved: ['acResultApproved', 'good'],
  returned: ['acReturned', 'quiet'],
  superseded: ['acResultReplaced', 'quiet'],
  withdrawn: ['acResultWithdrawn', 'quiet'],
} as const satisfies Record<TaskDetail['results'][number]['state'], [Label, string]>
// Everything handed in for the task with its decision. Only the latest carries its content.
function Results({ info, pending }: { info: TaskDetail; pending?: string | undefined }) {
  const { t, locale, data } = usePage()
  const names = useNames(info)
  if (!info.results.length) return null
  return (
    <Panel title={t('acResults')} className="ac-results">
      <ul className="feature-plain">
        {info.results.map((result) => {
          const waits = result.proposalId === approvable(info)?.proposalId
          const state = result.state === 'ready' && !waits ? 'superseded' : result.state
          const [label, tone] = resultState[state]
          const current =
            info.proposal?.proposalId === result.proposalId ? info.proposal.instruction : undefined
          return (
            <li key={result.proposalId} className="stack compact">
              <div className="feature-row split">
                <strong>
                  {t(
                    pending === result.proposalId && result.actor.startsWith('agent:')
                      ? 'ghUntested'
                      : resultLabel[result.source],
                  )}
                </strong>
                <span className={'ac-state ' + tone}>{t(label)}</span>
              </div>
              <p className="ac-what">
                {current ? <ResultText summary={result.summary} body={current} /> : result.summary}
              </p>
              <span className="sub">
                {actorName(t, result.actor, data.identity.subject, names)} ·{' '}
                {when(t, locale, result.createdAt)}
              </span>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

function Steps({ task, info }: { task: AnyTask; info: Info }) {
  const { t, locale, data, site } = usePage()
  const names = useNames(info)
  const question = info && site.canStart ? openQuestion(info) : undefined
  const after = 'workspaceId' in task && task.after?.state === 'retained' ? task.after : undefined
  const source = requesterName(t, info?.requester ?? requesterOf(task))
  const instructions = new Map(
    info?.summary?.userInstructions.map(({ at, text }) => [at, text] as const),
  )
  const rows: Row[] = info?.steps.length
    ? info.steps.map((step) => ({
        key: String(step.seq),
        icon: stepLook[step.kind][0],
        tone: stepLook[step.kind][1],
        actor: actorName(t, step.actor, data.identity.subject, names),
        ...(step.model
          ? { model: step.model + (step.provider ? ' · ' + t(providerLabel[step.provider]) : '') }
          : {}),
        ...stepText(t, step, instructions),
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
        ...(after
          ? [
              {
                key: 'checked',
                icon: task.state === 'fixed' || task.state === 'improved' ? 'check' : 'warning',
                tone: task.state === 'fixed' || task.state === 'improved' ? 'good' : 'warn',
                actor: source,
                summary: t('acStepChecked'),
                result: t(task.state === 'done' ? 'fixed' : task.state),
                at: after.checkedAt,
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
            <span className="ac-what">
              {row.summary}
              {row.more && (
                <>
                  {' '}
                  <Button
                    variant="link"
                    onClick={() => {
                      const text = document.getElementById(instructionId(row.at))
                      text?.scrollIntoView({ block: 'center' })
                      text?.focus({ preventScroll: true })
                    }}
                  >
                    {t('acCheckReadOn')}
                  </Button>
                </>
              )}
            </span>
            <span className="ac-result">{row.result}</span>
            <time className="sub" dateTime={new Date(row.at).toISOString()}>
              {when(t, locale, row.at)}
            </time>
            {question && row.key === String(question.seq) && (
              <div className="ac-answer">
                <InstructionForm packageId={task.packageId} question={question} compact />
              </div>
            )}
          </li>
        ))}
      </ol>
    </Panel>
  )
}

// A task without a page of evidence is known from the board. Only the others are read alone.
function useTask() {
  const { search } = usePage()
  const board = useTaskBoard()
  const measured = useDataWork()
  const known = [...(board.data?.free ?? []), ...(measured.data ?? [])].find(
    (task) => task.packageId === search.task,
  )
  const { target, query } = useWorkPackage(!known && !board.isPending && !measured.isPending)
  const found: AnyTask | undefined = known ?? query.data
  const [task] = found ? withAgentWork([found], board.data?.work) : []
  return { target, task, query: { ...query, isError: !known && query.isError, data: task } }
}

// Done outside of Crawl Foundry, open again or back on the board.
function Decide({ task }: { task: AnyTask }) {
  const { t, data, site } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('decide')
  if (!site.canStart) return null
  const button = (label: Label, icon: SymbolName, send: () => Promise<unknown>) => (
    <Button icon={icon} disabled={command.pending} onClick={() => command.run(send)}>
      {t(label)}
    </Button>
  )
  return (
    <>
      {task.state === 'declined'
        ? managesSite(data, site) &&
          button('acRestore', 'refresh', () => commands.restore(task.packageId))
        : !('workspaceId' in task) &&
          (task.state === 'open'
            ? button('acMarkDone', 'check', () => commands.finish(task.packageId, true))
            : button('acReopen', 'refresh', () => commands.finish(task.packageId, false)))}
      <HeadNote>
        {command.error instanceof RequestError && command.error.code === 'limit_reached' ? (
          <Notice
            alert
            tone="red"
            title={t('acOpenLimit')}
            description={<ProblemReference error={command.error} />}
          />
        ) : (
          command.problem
        )}
      </HeadNote>
    </>
  )
}

// Why nobody works on the task, or why its last run ended without a result.
export function TaskReason({ task, info }: { task: AnyTask; info: Info }) {
  const { t } = usePage()
  const ai = useAi()
  const last = lastRun(info)
  const reason = info?.startReason ?? task.agentWork?.startReason ?? last?.reason
  // The lanes and the results below already tell these.
  if (!ai || !reason || reason === 'busy' || reason === 'review') return null
  const run = info?.runs.find((row) => row.reason === reason) ?? last
  const agentId = task.agentWork?.assignment?.agent ?? info?.worker?.agentId
  return (
    <div className="ac-reason">
      <AgentStateNotice
        state={{
          reason,
          ...(agentId ? { agentId } : {}),
          ...(run ? { runId: run.runId } : {}),
        }}
        task={{ packageId: task.packageId, title: taskTitle(t, task).title }}
      />
    </div>
  )
}

// What to do next with the task: start, approve, take back or decide.
export function TaskActions({
  task,
  info,
  quiet,
  show,
}: {
  task: AnyTask
  info: Info
  // Beside the list the main button stays in the head of the plan.
  quiet?: boolean
  show: (dialog: TaskDialog) => void
}) {
  const { t, data, site } = usePage()
  // A connected agent keeps the task while it asks.
  const held = info?.lane === 'working' || !!info?.runs.some((run) => run.state === 'claimed')
  const waits = info?.proposal?.state === 'ready'
  const open =
    site.canStart && !['expired', 'declined', 'fixed', 'improved', 'done'].includes(task.state)
  const start = useAi() && site.canStart && startable(task)
  // A returned result starts again with the button above.
  const approve =
    managesSite(data, site) &&
    info?.lane === 'review' &&
    (waits ? approvable(info) : info.worker && info.proposal?.state !== 'returned')
  return (
    <>
      {start && (
        // A search task has its main action below, next to who implements it.
        <Button
          variant={quiet || ('kind' in task && task.kind === 'search') ? 'plain' : 'primary'}
          icon="play"
          onClick={() => show('start')}
        >
          {t('acStartAgent')}
        </Button>
      )}
      {open && approve && (
        <Button
          variant={quiet || start ? 'plain' : 'primary'}
          icon="check"
          onClick={() => show('approve')}
        >
          {t('acApproveNow')}
        </Button>
      )}
      {open && held && (
        <Button icon="close" onClick={() => show('stop')}>
          {t('acStopRun')}
        </Button>
      )}
      {!held && !waits && <Decide task={task} />}
    </>
  )
}

export function TaskPage() {
  const { t, site, openSite, search, go } = usePage()
  const { target, task, query } = useTask()
  const detail = useTaskDetail(target.success ? target.data : undefined)
  const [dialog, show] = useState<TaskDialog>()
  // A change for the website has its own approval. Both never show together.
  const change = usePublications().data?.get(target.data ?? '')
  const [reviewing, review] = useState(false)
  const info: Info = detail.isError ? null : detail.data?.detail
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
        trail={[
          {
            label: t(search.job ? 'run' : search.from === 'activity' ? 'orgActivity' : 'acTitle'),
            open: back,
          },
        ]}
        title={t('acTask')}
        filters={task && <StageName task={task} info={info} />}
        main={
          !task ? undefined : change ? (
            <Button
              variant={change.canApprove ? 'primary' : 'plain'}
              icon="eye"
              onClick={() => review(true)}
            >
              {t(change.canApprove ? 'acReviewChange' : 'acViewChange')}
            </Button>
          ) : (
            <TaskActions task={task} info={info} show={show} />
          )
        }
      />
      {!target.success ? (
        <Notice title={t('notAvailable')} description={t('wrongTarget')} />
      ) : (
        <ResultPanel query={query}>
          {(task) => (
            <>
              <TaskReason task={task} info={info} />
              <div className="ac-split">
                <div className="stack ac-split-main">
                  {(!evident(task) || task.kind === 'search') && <Summary task={task} info={info} />}
                  {evident(task) && (
                    <WorkEvidence task={task} head={<SummaryBody task={task} info={info} told />} />
                  )}
                  {info && (
                    <Results
                      info={info}
                      pending={change?.stage === 'ready' ? change.proposalId : undefined}
                    />
                  )}
                  <Steps task={task} info={info} />
                </div>
                {/* The side column keeps its natural height. The steps under the
                    evidence balance both columns. */}
                <div className="stack ac-split-side">
                  <Who task={task} info={info} />
                  <Status task={task} info={info} change={change} />
                  {info && <Links info={info} />}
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
