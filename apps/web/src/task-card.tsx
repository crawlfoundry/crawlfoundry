import { useId, useState, type ReactNode } from 'react'
import type { Operation } from '@crawlfoundry/contracts/audit'
import type { ActionPackage, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { Requester } from '@crawlfoundry/contracts/agents'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand, useExpired } from './evidence.tsx'
import { finding, requesterOf } from './action-data.ts'
import { initials, requesterName, when } from './agents-labels.ts'
import { dataDeadline, dataReading, sourceLabel } from './create-work.tsx'
import { TaskDialogs, type TaskDialog } from './task-dialogs.tsx'
import type { Label, Translate } from './messages.ts'

type Work = ActionPackage | DataWorkPackage
type Tone = 'warn' | 'info' | 'good' | 'quiet' | 'bad'
export type CardState = { label: string; tone: Tone; icon: SymbolName }

// Expired evidence no longer names its page, query or link.
export function taskTitle(t: Translate, task: Work) {
  const named = describe(t, task)
  return task.state === 'expired' ? { ...named, detail: null } : named
}
function describe(t: Translate, task: Work) {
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
    return { title: t(sourceLabel[task.source]), detail: subject }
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

// One short line per state: an amber call to act, blue work under way, green live.
export function cardState(
  t: Translate,
  locale: Parameters<typeof when>[1],
  task: Work,
  run?: Operation,
): CardState {
  if (task.state === 'expired') return { label: t('expired'), tone: 'quiet', icon: 'clock' }
  if (task.state === 'declined') return { label: t('acRemoved'), tone: 'quiet', icon: 'close' }
  const work = task.agentWork
  if (work?.lane === 'planned' && work.plannedAt)
    return {
      label: t('acStarts', { time: when(t, locale, work.plannedAt) }),
      tone: 'quiet',
      icon: 'clock',
    }
  if (work?.lane === 'working') return { label: t('acWorkingNow'), tone: 'info', icon: 'activity' }
  if (work?.lane === 'review') {
    const approved = 'assignment' in task && task.assignment?.approvedAt
    return approved
      ? { label: t('acApproveResultShort'), tone: 'warn', icon: 'check' }
      : { label: t('acApproveStartShort'), tone: 'warn', icon: 'play' }
  }
  if (run?.status === 'queued' || run?.status === 'running')
    return { label: t('acRecheckRunning'), tone: 'info', icon: 'activity' }
  if (run && run.status !== 'completed') return { label: t(run.status), tone: 'bad', icon: 'warning' }
  switch (task.state) {
    case 'open':
      if ('assignment' in task && task.assignment && !task.assignment.approvedAt)
        return { label: t('acApproveStartShort'), tone: 'warn', icon: 'play' }
      return { label: t('acYourTurn'), tone: 'warn', icon: 'edit' }
    case 'waiting':
      return { label: t('acWaitingCrawl'), tone: 'quiet', icon: 'clock' }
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
          <Icon name={requester.kind === 'user' ? 'user' : 'audit'} />
        )}
      </span>
      {name}
    </span>
  )
}

type Item = { label: Label; icon: SymbolName; act: () => void; danger?: boolean }
// The card menu "⋯" uses the platform popover: light dismiss, Escape and focus return.
function Menu({ label, items }: { label: string; items: Item[] }) {
  const id = useId()
  const { t } = usePage()
  if (!items.length) return null
  return (
    <>
      <Button
        variant="ghost"
        icon="more"
        className="ac-more"
        aria-label={t('acMore', { task: label })}
        title={t('acMoreShort')}
        popoverTarget={id}
      />
      <div
        id={id}
        popover="auto"
        role="menu"
        className="ac-menu"
        onToggle={(event) => {
          const menu = event.currentTarget
          const anchor = menu.previousElementSibling?.getBoundingClientRect()
          if (!anchor || !menu.matches(':popover-open')) return
          const width = menu.offsetWidth
          menu.style.top = Math.min(anchor.bottom + 4, innerHeight - menu.offsetHeight - 8) + 'px'
          menu.style.left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8)) + 'px'
          menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
        }}
      >
        {items.map((item) => (
          <Button
            key={item.label}
            variant="ghost"
            icon={item.icon}
            role="menuitem"
            className={item.danger ? 'danger' : ''}
            popoverTarget={id}
            popoverTargetAction="hide"
            onClick={item.act}
          >
            {t(item.label)}
          </Button>
        ))}
      </div>
    </>
  )
}

function Card({
  label,
  detail,
  by,
  state,
  open,
  menu,
}: {
  label: string
  detail: string | null
  by: ReactNode
  state: ReactNode
  open?: (() => void) | undefined
  menu?: ReactNode
}) {
  return (
    <article className="panel ac-card task-card">
      {open ? (
        <Button variant="row" className="ac-open" onClick={open}>
          <strong>{label}</strong>
          {detail && <bdi className="url-path">{detail}</bdi>}
        </Button>
      ) : (
        <span className="ac-open">
          <strong>{label}</strong>
          {detail && <bdi className="url-path">{detail}</bdi>}
        </span>
      )}
      {menu}
      {by}
      {state}
    </article>
  )
}

export function TaskCard({ task, run }: { task: ActionPackage; run?: Operation | undefined }) {
  const { t, locale, site, search, openSite } = usePage()
  const [dialog, show] = useState<TaskDialog>()
  const { title, detail } = taskTitle(t, task)
  const active =
    site.canStart && task.state !== 'expired' && task.state !== 'declined' && task.state !== 'fixed'
  return (
    <>
      <Card
        label={title}
        detail={detail}
        by={<RequesterLine task={task} />}
        state={<StateLine state={cardState(t, locale, task, run)} />}
        open={() => openSite(site, '/action', { task: task.packageId, action: search.action })}
        menu={
          active && (
            <Menu
              label={title}
              items={[
                { label: 'acStartNow', icon: 'play', act: () => show('start') },
                { label: 'acAddInstruction', icon: 'edit', act: () => show('instruction') },
                { label: 'acRemoveMenu', icon: 'close', act: () => show('remove'), danger: true },
              ]}
            />
          )
        }
      />
      <TaskDialogs open={dialog} task={task} title={title} close={() => show(undefined)} />
    </>
  )
}

// Stored data work has no page of its own. Its card carries the actions in its menu.
export function DataTaskCard({ task }: { task: DataWorkPackage }) {
  const { t, locale, site, client } = usePage()
  const [dialog, show] = useState<TaskDialog>()
  const command = useCommand('data-' + task.packageId)
  const expired = useExpired(dataDeadline(task))
  const shown: DataWorkPackage = expired ? { ...task, state: 'expired' } : task
  const { title, detail } = taskTitle(t, shown)
  const reading = shown.state === 'expired' ? null : dataReading(t, locale, task)
  const change = (action: 'applied' | 'measure') =>
    command.run(() => client.changeDataWork(task.packageId, { action, revision: task.revision }))
  const active = site.canStart && shown.state !== 'expired' && shown.state !== 'declined'
  const items: Item[] = !active
    ? []
    : shown.state === 'open'
      ? [
          { label: 'manual', icon: 'check', act: () => change('applied') },
          { label: 'acRemoveMenu', icon: 'close', act: () => show('remove'), danger: true },
        ]
      : shown.state === 'improved'
        ? []
        : [{ label: 'recheck', icon: 'audit', act: () => change('measure') }]
  return (
    <>
      <Card
        label={title}
        detail={[detail, reading].filter(Boolean).join(' · ') || null}
        by={<RequesterLine task={task} />}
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
            <StateLine state={cardState(t, locale, shown)} />
          )
        }
        menu={<Menu label={title} items={items} />}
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
