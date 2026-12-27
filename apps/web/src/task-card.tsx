import { useState, type ReactNode } from 'react'
import type { Operation } from '@crawlfoundry/contracts/audit'
import type { ActionPackage, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { Requester } from '@crawlfoundry/contracts/agents'
import {
  deadline,
  requesterOf,
  startable,
  taskSource,
  type AnyTask,
  type FreeTask,
} from '@crawlfoundry/contracts/task-work'
import { ActionMenu, Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { stateText, stateTitle } from './agent-reasons.ts'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { useCommand, useExpired } from './evidence.tsx'
import { finding } from './action-data.ts'
import { liveState, MakerLine } from './action-live.tsx'
import type { Publication } from './repository-api.ts'
import { initials, requesterName, when } from './agents-labels.ts'
import { dataReading, dataTitle } from './create-work.tsx'
import { TaskDialogs, type TaskDialog } from './task-dialogs.tsx'
import type { Label, Translate } from './messages.ts'

type Work = AnyTask
type Tone = 'warn' | 'info' | 'good' | 'quiet' | 'bad'
export type CardState = { label: string; tone: Tone; icon: SymbolName }

// Expired evidence no longer names its page, query or link.
export function taskTitle(t: Translate, task: Work) {
  const named = describe(t, task)
  return task.state === 'expired' ? { ...named, detail: null } : named
}
// Title and subject in one line, for a place without the card.
export function taskLine(t: Translate, task: Work) {
  const { title, detail } = taskTitle(t, task)
  return detail ? title + ' · ' + detail : title
}
function describe(t: Translate, task: Work) {
  if (!('workspaceId' in task)) return { title: task.goal ?? t('acTask'), detail: task.pages[0] ?? null }
  if (task.kind === 'data') {
    const value = task.before.state === 'retained' ? task.before.snapshot : null
    const subject =
      value?.source === 'link'
        ? value.url
        : value?.source === 'spam'
          ? value.domain
          : value
            ? value.keyword
            : null
    return { title: t(dataTitle[task.source]), detail: subject }
  }
  if (task.kind === 'search') {
    const value = task.before.state === 'retained' ? task.before.snapshot : null
    return {
      title: t(value?.criterion === 'position' ? 'acLostPosition' : 'acLostClicks'),
      detail: value ? (value.query ?? value.url) : null,
    }
  }
  const current = finding(task)
  return { title: current ? t(current.rule) : t('singlePackage'), detail: current?.path ?? null }
}

// What the work of the agents says about the task, before its own state counts.
function agentCard(t: Translate, locale: Parameters<typeof when>[1], task: Work): CardState | undefined {
  const work = task.agentWork
  // A start that waits or a run nobody could settle is no work under way.
  const held =
    work?.startReason !== 'busy' && work?.startReason !== 'review' ? work?.startReason : undefined
  if (work && held && (work.lane === 'working' || work.lane === 'planned')) {
    return {
      label: stateTitle(t, held),
      ...('then' in stateText(held)
        ? ({ tone: 'quiet', icon: 'clock' } as const)
        : ({ tone: 'warn', icon: 'warning' } as const)),
    }
  }
  if (work?.lane === 'planned' && work.plannedAt)
    return {
      label: t('acStarts', { time: when(t, locale, work.plannedAt) }),
      tone: 'quiet',
      icon: 'clock',
    }
  if (work?.lane === 'working') return { label: t('acWorkingNow'), tone: 'info', icon: 'activity' }
  if (work?.lane === 'review') {
    const approved = 'assignment' in task && task.assignment?.approvedAt
    return work.proposed || approved
      ? { label: t('acApproveResultShort'), tone: 'warn', icon: 'check' }
      : work.asks
        ? { label: t('acQuestionShort'), tone: 'warn', icon: 'help' }
        : { label: t('acApproveStartShort'), tone: 'warn', icon: 'play' }
  }
  return undefined
}

// One short line per state: an amber call to act, blue work under way, green live.
export function cardState(
  t: Translate,
  locale: Parameters<typeof when>[1],
  task: Work,
  run?: Operation,
): CardState {
  if (task.state === 'expired') return { label: t('expired'), tone: 'quiet', icon: 'clock' }
  if (task.state === 'declined') return { label: t('acRemoved'), tone: 'quiet', icon: 'close' }
  const agent = agentCard(t, locale, task)
  if (agent) return agent
  if (run?.status === 'queued' || run?.status === 'running')
    return { label: t('acRecheckRunning'), tone: 'info', icon: 'activity' }
  if (run && run.status !== 'completed') return { label: t(run.status), tone: 'bad', icon: 'warning' }
  switch (task.state) {
    case 'open':
      if ('assignment' in task && task.assignment && !task.assignment.approvedAt)
        return { label: t('acApproveStartShort'), tone: 'warn', icon: 'play' }
      return 'assignment' in task && task.assignment
        ? { label: t('acYourTurn'), tone: 'warn', icon: 'user' }
        : { label: t('acWaitingStart'), tone: 'warn', icon: 'clock' }
    case 'waiting':
      return { label: t('acWaitingCrawl'), tone: 'quiet', icon: 'clock' }
    case 'done':
      return { label: t('acDone'), tone: 'good', icon: 'check' }
    case 'fixed':
    case 'improved':
      return {
        label: t(task.state === 'fixed' ? 'fixed' : 'acDataImproved'),
        tone: 'good',
        icon: 'check',
      }
    case 'still_present':
    case 'worse':
      return {
        label: t(task.state === 'worse' ? 'acDataWorse' : 'still_present'),
        tone: 'bad',
        icon: 'error',
      }
    case 'unchanged':
      return { label: t('acDataUnchanged'), tone: 'quiet', icon: 'list' }
    case 'not_checked':
    case 'not_comparable':
      return { label: t(task.state), tone: 'quiet', icon: 'list' }
  }
}

export function StateLine({ state }: { state: CardState }) {
  return (
    <span className={'ac-state ' + state.tone}>
      <Icon name={state.icon} />
      {state.label}
    </span>
  )
}

export function RequesterLine({
  task,
  requester = requesterOf(task),
}: {
  task: Work
  requester?: Requester
}) {
  const { t } = usePage()
  const name = requesterName(t, requester)
  return (
    <span className="ac-by">
      <span className={'ac-mark ' + requester.kind} aria-hidden="true">
        {requester.kind === 'agent' ? (
          initials(name)
        ) : (
          <Icon
            name={
              requester.kind === 'user' ? 'user' : requester.kind === 'connection' ? 'plug' : 'audit'
            }
          />
        )}
      </span>
      {name}
    </span>
  )
}

type Item = { label: Label; icon: SymbolName; act: () => void; danger?: boolean }
function Menu({ label, items }: { label: string; items: Item[] }) {
  const { t } = usePage()
  return (
    <ActionMenu
      label={t('acMore', { task: label })}
      hint={t('acMoreShort')}
      items={items.map((item) => ({ ...item, id: item.label, label: t(item.label) }))}
    />
  )
}

function Card({
  label,
  detail,
  reading,
  by,
  state,
  open,
  row,
  current = false,
  menu,
  action,
}: {
  label: string
  detail: string | null
  // The key of a row that opens beside the list.
  row?: string | undefined
  current?: boolean | undefined
  reading?: string | null | undefined
  by: ReactNode
  state: ReactNode
  open?: (() => void) | undefined
  menu?: ReactNode
  action?: ReactNode
}) {
  const text = (
    <>
      <strong>{label}</strong>
      {detail && <bdi className="url-path">{detail}</bdi>}
      {reading && <span className="sub">{reading}</span>}
    </>
  )
  return (
    <article className="ac-card task-card" data-current={current || undefined}>
      {open ? (
        <Button variant="row" className="ac-open" data-row={row} aria-current={current} onClick={open}>
          {text}
        </Button>
      ) : (
        <span className="ac-open">{text}</span>
      )}
      {menu}
      {by}
      {state}
      {action}
    </article>
  )
}

// The next step of a card, in plain sight: start the agent or review its result.
function NextStep({
  task,
  title,
  show,
}: {
  task: Work
  title: string
  show: (dialog: TaskDialog) => void
}) {
  const { t, data, site } = usePage()
  if (!site.canStart) return null
  if (startable(task))
    return (
      <Button
        className="ac-next"
        icon="play"
        aria-label={t('acStartAgentOf', { task: title })}
        onClick={() => show('start')}
      >
        {t('acStartAgent')}
      </Button>
    )
  if (taskSource(task) === 'audit' || taskSource(task) === 'search') return null
  if (!task.agentWork?.proposed || !managesSite(data, site)) return null
  return (
    <Button
      className="ac-next"
      variant="primary"
      icon="check"
      aria-label={t('acReviewResultOf', { task: title })}
      onClick={() => show('approve')}
    >
      {t('acReviewResult')}
    </Button>
  )
}

// A finished change on its way to the live website, or already found there.
type Live = { change?: Publication | undefined; review: () => void }
// Opens the task beside the list.
type Opens = { open: () => void; current: boolean }
const goesLive = (task: Work, { change }: Live) =>
  task.agentWork?.lane === 'live' || (change?.stage === 'live' && task.state !== 'declined')
// An approved change is on its way. Until then it can still be reworked or removed.
const undecided = ({ change }: Live) => change?.stage === 'ready' || change?.stage === 'stopped'

function LiveLines({ task, change }: { task: Work; change: Publication | undefined }) {
  const maker = task.agentWork?.assignment?.agent
  if (!maker) return <RequesterLine task={task} />
  return <MakerLine agentId={maker} cents={change?.spentCents ?? null} />
}

// Somebody works on it, for the team or through a connection.
const stoppable = (task: Work) => task.agentWork?.lane === 'working'
const stopItem = (act: () => void): Item => ({ label: 'acStopRun', icon: 'close', act })
export function TaskCard({
  task,
  run,
  open,
  current,
  ...live
}: { task: ActionPackage | FreeTask; run?: Operation | undefined } & Live & Opens) {
  const { t, locale, data, site, openSite } = usePage()
  const page = () => openSite(site, '/action', { task: task.packageId })
  const [dialog, show] = useState<TaskDialog>()
  const { title, detail } = taskTitle(t, task)
  const goes = goesLive(task, live)
  const active =
    site.canStart &&
    (goes ? undecided(live) : !['expired', 'declined', 'fixed', 'done'].includes(task.state))
  const removal: Item = {
    label: 'acRemoveMenu',
    icon: 'close',
    act: () => show('remove'),
    danger: true,
  }
  const items: Item[] = [
    ...(goes ? [{ label: 'acOpenTask', icon: 'list', act: page } as const] : []),
    ...(active
      ? [{ label: 'acAddInstruction', icon: 'edit', act: () => show('instruction') } as const]
      : []),
    ...(stoppable(task) && site.canStart ? [stopItem(() => show('stop'))] : []),
    ...(active && managesSite(data, site) ? [removal] : []),
  ]
  return (
    <>
      <Card
        label={(goes && live.change?.summary) || title}
        detail={detail}
        by={goes ? <LiveLines task={task} change={live.change} /> : <RequesterLine task={task} />}
        state={<StateLine state={goes ? liveState(t, live.change) : cardState(t, locale, task, run)} />}
        open={goes ? live.review : open}
        row={task.packageId}
        current={current}
        menu={<Menu label={title} items={items} />}
        action={!goes && <NextStep task={task} title={title} show={show} />}
      />
      <TaskDialogs open={dialog} task={task} title={title} close={() => show(undefined)} />
    </>
  )
}

// A card of stored data work carries every action. Its page shows the history.
export function DataTaskCard({
  task,
  open,
  current,
  ...live
}: { task: DataWorkPackage } & Live & Opens) {
  const { t, locale, data, site, client } = usePage()
  const [dialog, show] = useState<TaskDialog>()
  const command = useCommand('data-' + task.packageId)
  const expired = useExpired(deadline(task))
  const shown: DataWorkPackage = expired ? { ...task, state: 'expired' } : task
  const { title, detail } = taskTitle(t, shown)
  const reading = shown.state === 'expired' ? null : dataReading(t, locale, task)
  const change = (action: 'applied' | 'measure') =>
    command.run(() => client.changeDataWork(task.packageId, { action, revision: task.revision }))
  const goes = goesLive(shown, live)
  const active =
    site.canStart && (goes ? undecided(live) : shown.state !== 'expired' && shown.state !== 'declined')
  const removal: Item[] = managesSite(data, site)
    ? [{ label: 'acRemoveMenu', icon: 'close', act: () => show('remove'), danger: true }]
    : []
  const items: Item[] = !active
    ? []
    : goes
      ? [{ label: 'acAddInstruction', icon: 'edit', act: () => show('instruction') }, ...removal]
      : shown.state === 'open'
        ? [
            { label: 'acAddInstruction', icon: 'edit', act: () => show('instruction') },
            ...(stoppable(shown) ? [stopItem(() => show('stop'))] : []),
            { label: 'manual', icon: 'check', act: () => change('applied') },
            ...removal,
          ]
        : shown.state === 'improved'
          ? []
          : [{ label: 'recheck', icon: 'audit', act: () => change('measure') }]
  return (
    <>
      <Card
        label={(goes && live.change?.summary) || title}
        detail={detail}
        reading={reading}
        by={goes ? <LiveLines task={task} change={live.change} /> : <RequesterLine task={task} />}
        open={goes ? live.review : open}
        row={task.packageId}
        current={current}
        state={
          command.error !== undefined ? (
            <span className="ac-state bad" role="alert">
              <Icon name="warning" />
              {t(
                command.error instanceof RequestError && command.error.code === 'conflict'
                  ? 'acDataMissing'
                  : errorLabel(command.error),
              )}
            </span>
          ) : (
            <StateLine state={goes ? liveState(t, live.change) : cardState(t, locale, shown)} />
          )
        }
        menu={<Menu label={title} items={items} />}
        action={!goes && <NextStep task={shown} title={title} show={show} />}
      />
      <TaskDialogs open={dialog} task={task} title={title} close={() => show(undefined)} />
    </>
  )
}

export function RunCard({ run, open }: { run: Operation; open: () => void }) {
  const { t, locale } = usePage()
  const tone: Tone =
    run.status === 'completed'
      ? 'good'
      : run.status === 'queued' || run.status === 'running'
        ? 'info'
        : run.status === 'cancelled'
          ? 'quiet'
          : 'bad'
  return (
    <Card
      label={t(run.packageId ? 'after' : 'audit')}
      detail={null}
      by={
        <span className="ac-by">
          <span className="ac-mark source" aria-hidden="true">
            <Icon name="audit" />
          </span>
          {t('acSourceAudit')}
        </span>
      }
      state={
        <StateLine
          state={{
            label: t(run.status) + ' · ' + when(t, locale, run.createdAt),
            tone,
            icon: tone === 'good' ? 'check' : tone === 'info' ? 'activity' : 'clock',
          }}
        />
      }
      open={open}
    />
  )
}
