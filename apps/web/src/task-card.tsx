import { useState, type ReactNode } from 'react'
import type { Operation } from '@crawlfoundry/contracts/audit'
import type { ActionPackage, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { Lane, Requester } from '@crawlfoundry/contracts/agents'
import {
  deadline,
  requesterOf,
  startable,
  taskLane,
  taskSource,
  taskSubject,
  type AnyTask,
  type FreeTask,
} from '@crawlfoundry/contracts/task-work'
import { ActionMenu, Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { stateText, stateTitle } from './agent-reasons.ts'
import { managesSite } from './automation-api.ts'
import { useAi } from './ai-display.ts'
import { usePage } from './context.ts'
import { useCommand, useExpired } from './evidence.tsx'
import { pagePath } from './export-values.ts'
import { finding } from './action-data.ts'
import { liveState, MakerLine } from './action-live.tsx'
import type { Publication } from './repository-api.ts'
import { initials, requesterName, when } from './agents-labels.ts'
import { ideaTitle, pathOf } from './competitor-study-words.ts'
import { dataReading } from './create-work.tsx'
import { dataTitle } from './work-labels.ts'
import { StillNeeded } from './obsolete-task.tsx'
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
export function GroupFinding({ task, detail }: { task: Work; detail: string | null }) {
  const { t, site, href, openSite } = usePage()
  if (!('workspaceId' in task) || task.state === 'expired' || task.before.state !== 'retained')
    return null
  const { before } = task
  if (!('group' in before) || !before.group || !before.snapshot) return null
  const audit = { ansicht: 'findings' as const, report: before.auditId, rule: before.snapshot.rule }
  return (
    <div className="stack compact">
      {detail && <bdi className="url-path">{detail}</bdi>}
      <Button
        variant="link"
        href={href('/audit', { site: site.workspaceId, ...audit })}
        onClick={() => openSite(site, '/audit', audit)}
      >
        {t('sgAuditFinding')}
      </Button>
    </div>
  )
}
function describe(t: Translate, task: Work) {
  if (!('workspaceId' in task)) return { title: task.goal ?? t('acTask'), detail: task.pages[0] ?? null }
  if (task.kind === 'data') {
    const value = task.before.state === 'retained' ? task.before.snapshot : null
    // The idea says what to do. The website it comes from stands in the line below the page.
    if (value?.source === 'study')
      return { title: ideaTitle(t, value.strategy, value.subject), detail: pathOf(value.url) }
    return { title: t(dataTitle[task.source]), detail: taskSubject(task) }
  }
  if (task.kind === 'search') {
    const value = task.before.state === 'retained' ? task.before.snapshot : null
    return {
      title: t(value?.criterion === 'position' ? 'acLostPosition' : 'acLostClicks'),
      detail: value ? (value.query ?? value.url) : null,
    }
  }
  const current = finding(task)
  const group = task.before.state === 'retained' && task.before.group
  if (current && group && task.state !== 'expired') {
    const more = group.pageCount - group.pages.length
    const title = t('reviewIssue', { rule: t(current.rule), pages: group.pageCount })
    return {
      title: group.remaining ? title + ' · ' + t('sgRemaining', { count: group.remaining }) : title,
      detail: group.pages.join(', ') + (more ? ' ' + t('sgMoreAffected', { count: more }) : ''),
    }
  }
  return { title: current ? t(current.rule) : t('singlePackage'), detail: current?.path ?? null }
}

// A task somebody wrote down and no agent got. It waits for nobody and asks for no approval.
const plain = (task: Work) =>
  !('workspaceId' in task) &&
  requesterOf(task).kind === 'user' &&
  !task.agentWork?.assignment &&
  !task.agentWork?.returned &&
  startable(task)

// What the work of the agents says about the task, before its own state counts.
function agentCard(
  t: Translate,
  locale: Parameters<typeof when>[1],
  task: Work,
  ai: boolean,
): CardState | undefined {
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
      label: t(work.returned ? 'acReturnedStarts' : 'acStarts', {
        time: when(t, locale, work.plannedAt),
      }),
      tone: 'quiet',
      icon: 'clock',
    }
  if (work?.lane === 'working') return { label: t('acWorkingNow'), tone: 'info', icon: 'activity' }
  // Once it is marked as done, only the next crawl counts.
  if (work?.lane === 'review' && taskLane(task) === 'review') {
    const approved = 'assignment' in task && task.assignment?.approvedAt
    if (work.returned && !work.asks) return { label: t('acReturned'), tone: 'warn', icon: 'left' }
    return work.proposed || approved
      ? { label: t('acApproveResultShort'), tone: 'warn', icon: 'check' }
      : work.asks
        ? { label: t('acQuestionShort'), tone: 'warn', icon: 'help' }
        : ai
          ? { label: t('acApproveStartShort'), tone: 'warn', icon: 'play' }
          : { label: t('open'), tone: 'quiet', icon: 'list' }
  }
  return undefined
}

export const waitingLabel = (task: AnyTask) =>
  taskSource(task) === 'search' ? 'acWaitingSearch' : 'acWaitingCrawl'

// One short line per state: an amber call to act, blue work under way, green live.
export function cardState(
  t: Translate,
  locale: Parameters<typeof when>[1],
  task: Work,
  run: Operation | undefined,
  // Who hides AI starts no agent. A task without one is simply open then.
  ai: boolean,
): CardState {
  if ('review' in task && task.review === 'obsolete')
    return { label: t('acObsolete'), tone: 'quiet', icon: 'close' }
  if ('review' in task && task.review === 'changed')
    return { label: t('acStillNeeded'), tone: 'warn', icon: 'help' }
  if (task.state === 'expired') return { label: t('expired'), tone: 'quiet', icon: 'clock' }
  if (task.state === 'declined') return { label: t('acRemoved'), tone: 'quiet', icon: 'close' }
  const agent = agentCard(t, locale, task, ai)
  if (agent && !(task.agentWork?.lane === 'review' && plain(task))) return agent
  if (run?.status === 'queued' || run?.status === 'running')
    return { label: t('acRecheckRunning'), tone: 'info', icon: 'activity' }
  if (run && run.status !== 'completed') return { label: t(run.status), tone: 'bad', icon: 'warning' }
  switch (task.state) {
    case 'open':
      // An approved result waits for nobody.
      if (task.agentWork?.lane === 'done')
        return { label: t('acResultApproved'), tone: 'good', icon: 'check' }
      if ('assignment' in task && task.assignment && !task.assignment.approvedAt)
        return { label: t('acApproveStartShort'), tone: 'warn', icon: 'play' }
      if (plain(task)) return { label: t('open'), tone: 'quiet', icon: 'list' }
      return 'assignment' in task && task.assignment
        ? { label: t('acYourTurn'), tone: 'warn', icon: 'user' }
        : ai
          ? { label: t('acWaitingStart'), tone: 'warn', icon: 'clock' }
          : { label: t('open'), tone: 'quiet', icon: 'list' }
    case 'waiting':
      return { label: t(waitingLabel(task)), tone: 'quiet', icon: 'clock' }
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

// Columns a card may be pulled into, each with the window its button opens as well.
export type Moves = Partial<Record<Lane, () => void>>

function Card({
  label,
  detail,
  reading,
  by,
  state,
  open,
  href,
  row,
  current = false,
  moves,
  drag,
  menu,
  action,
}: {
  label: string
  detail: string | null
  // The key of a task that opens beside the list or on its page.
  row?: string | undefined
  current?: boolean | undefined
  // The page the card opens.
  href?: string | undefined
  moves?: Moves
  drag?: ((moves: Moves | undefined) => void) | undefined
  reading?: string | null | undefined
  by: ReactNode
  state: ReactNode
  open?: (() => void) | undefined
  menu?: ReactNode
  action?: ReactNode
}) {
  const { site } = usePage()
  const text = (
    <>
      <strong>{label}</strong>
      {detail && (
        <bdi className="url-path">
          {/^https?:\S+$/.test(detail) ? pagePath(detail, site.domain) : detail}
        </bdi>
      )}
      {reading && <span className="sub">{reading}</span>}
    </>
  )
  const pull = drag && moves && (() => drag(moves))
  return (
    <article
      className="ac-card task-card"
      data-current={current || undefined}
      draggable={!!pull || undefined}
      onDragStart={
        pull &&
        ((event) => {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', label)
          pull()
        })
      }
      onDragEnd={pull && (() => drag(undefined))}
    >
      {open ? (
        <Button
          variant="row"
          className="ac-open"
          data-row={row}
          aria-current={current || undefined}
          href={href}
          // The card is pulled, not its address.
          draggable={false}
          onClick={open}
        >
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

// The next step of a card, in plain sight: start the agent or review its result. Pulling the card
// into the column where the step leads opens the same window as the button.
function useNextStep(
  task: Work,
  title: string,
  show: (dialog: TaskDialog) => void,
): { action?: ReactNode; moves?: Moves } {
  const { t, data, site } = usePage()
  const ai = useAi()
  if (!site.canStart) return {}
  if ('review' in task && task.review === 'changed')
    return { action: <StillNeeded task={task} title={title} /> }
  if (startable(task)) {
    if (!ai) return {}
    const start = () => show('start')
    // Nobody waits for it, so its start stands in the menu.
    if (plain(task)) return { moves: { working: start } }
    return {
      moves: { working: start },
      action: (
        <Button
          className="ac-next"
          icon="play"
          aria-label={t('acStartAgentOf', { task: title })}
          onClick={start}
        >
          {t('acStartAgent')}
        </Button>
      ),
    }
  }
  if (taskSource(task) === 'audit' || taskSource(task) === 'search') return {}
  if (!task.agentWork?.proposed || !managesSite(data, site)) return {}
  const approve = () => show('approve')
  return {
    moves: { done: approve },
    action: (
      <Button
        className="ac-next"
        icon="check"
        aria-label={t('acReviewResultOf', { task: title })}
        onClick={approve}
      >
        {t('acReviewResult')}
      </Button>
    ),
  }
}

// A finished change on its way to the live website, or already found there.
type Live = { change?: Publication | undefined; review: () => void }
// Opens the task beside the list or on its page. On the board a card can be pulled.
export type Opens = {
  open: () => void
  current?: boolean
  href?: string
  drag?: (moves: Moves | undefined) => void
}
const goesLive = (task: Work, change: Live['change']) =>
  task.agentWork?.lane === 'live' || (change?.stage === 'live' && task.state !== 'declined')
// An approved change is on its way. Until then it can still be reworked or removed.
const undecided = (change: Live['change']) => change?.stage === 'ready' || change?.stage === 'stopped'

function LiveLines({ task, change }: { task: Work; change: Publication | undefined }) {
  const maker = task.agentWork?.assignment?.agent
  if (!maker) return <RequesterLine task={task} />
  return <MakerLine agentId={maker} cents={change?.spentCents ?? null} />
}

// Somebody works on it, for the team or through a connection.
const stoppable = (task: Work) => task.agentWork?.lane === 'working'
// A note the agent reads before it goes on.
const instructItem = (act: () => void): Item => ({ label: 'acAddInstruction', icon: 'edit', act })
const stopItem = (act: () => void): Item => ({ label: 'acStopRun', icon: 'close', act })
export function TaskCard({
  task,
  run,
  change,
  review,
  ...opens
}: { task: ActionPackage | FreeTask; run?: Operation | undefined } & Live & Opens) {
  const { t, locale, data, site, openSite } = usePage()
  const page = () => openSite(site, '/action', { task: task.packageId })
  const [dialog, show] = useState<TaskDialog>()
  const ai = useAi()
  const { title, detail } = taskTitle(t, task)
  const next = useNextStep(task, title, show)
  const goes = goesLive(task, change)
  const active =
    site.canStart &&
    (goes ? undecided(change) : !['expired', 'declined', 'fixed', 'done'].includes(task.state))
  const removal: Item = {
    label: 'acRemoveMenu',
    icon: 'close',
    act: () => show('remove'),
    danger: true,
  }
  const items: Item[] = [
    ...(goes ? [{ label: 'acOpenTask', icon: 'list', act: page } as const] : []),
    ...(active && ai && !goes && plain(task)
      ? [{ label: 'acStartAgent', icon: 'play', act: () => show('start') } as const]
      : []),
    ...(active && ai ? [instructItem(() => show('instruction'))] : []),
    ...(stoppable(task) && site.canStart ? [stopItem(() => show('stop'))] : []),
    ...(active && managesSite(data, site) ? [removal] : []),
  ]
  return (
    <>
      <Card
        label={(goes && change?.summary) || title}
        detail={detail}
        by={goes ? <LiveLines task={task} change={change} /> : <RequesterLine task={task} />}
        state={<StateLine state={goes ? liveState(t, change) : cardState(t, locale, task, run, ai)} />}
        row={task.packageId}
        menu={<Menu label={title} items={items} />}
        {...opens}
        {...(goes ? { open: review, href: undefined } : next)}
      />
      <TaskDialogs open={dialog} task={task} title={title} close={() => show(undefined)} />
    </>
  )
}

// A card of stored data work carries every action. Its page shows the history.
export function DataTaskCard({
  task,
  change: publication,
  review,
  ...opens
}: { task: DataWorkPackage } & Live & Opens) {
  const { t, locale, data, site, client } = usePage()
  const [dialog, show] = useState<TaskDialog>()
  const ai = useAi()
  const command = useCommand('data-' + task.packageId)
  const expired = useExpired(deadline(task))
  const shown: DataWorkPackage = expired ? { ...task, state: 'expired' } : task
  const { title, detail } = taskTitle(t, shown)
  const reading = shown.state === 'expired' ? null : dataReading(t, locale, task)
  const change = (action: 'applied' | 'measure') =>
    command.run(() => client.changeDataWork(task.packageId, { action, revision: task.revision }))
  const next = useNextStep(shown, title, show)
  const goes = goesLive(shown, publication)
  const active =
    site.canStart &&
    (goes ? undecided(publication) : shown.state !== 'expired' && shown.state !== 'declined')
  const removal: Item[] = managesSite(data, site)
    ? [{ label: 'acRemoveMenu', icon: 'close', act: () => show('remove'), danger: true }]
    : []
  const instruct: Item[] = ai ? [instructItem(() => show('instruction'))] : []
  const items: Item[] = !active
    ? []
    : goes
      ? [...instruct, ...removal]
      : shown.state === 'open'
        ? [
            ...instruct,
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
        label={(goes && publication?.summary) || title}
        detail={detail}
        reading={reading}
        by={goes ? <LiveLines task={task} change={publication} /> : <RequesterLine task={task} />}
        row={task.packageId}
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
            <StateLine
              state={goes ? liveState(t, publication) : cardState(t, locale, shown, undefined, ai)}
            />
          )
        }
        menu={<Menu label={title} items={items} />}
        {...opens}
        {...(goes ? { open: review, href: undefined } : next)}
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
