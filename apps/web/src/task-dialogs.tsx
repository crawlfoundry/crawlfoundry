import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  agentLimits,
  DismissalCode,
  type ApproveTask,
  type ResultBody,
  type ResultKind,
  type StartQuote,
  type TaskDetail,
  type TaskStep,
} from '@crawlfoundry/contracts/agents'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { Button, ChoiceCard, Dialog, Icon, Notice, TextArea } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { OwnLimit } from './team-spending-request.tsx'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { Missing, useAgentCommands, useAgents, useTaskDetail } from './action-api.ts'
import { agentName, euro, resultLabel, when } from './agents-labels.ts'
import { blockText, useBlock } from './agents-place.tsx'
import type { Label } from './messages.ts'
import { decimal } from './order-money.tsx'
import { useBinned } from './trash-api.ts'

type Work = AnyTask
export type TaskDialog = 'start' | 'stop' | 'instruction' | 'remove' | 'approve'

function Problem({ error, review }: { error: unknown; review?: boolean }) {
  const { t, site, openSite } = usePage()
  if (error === undefined || error === null) return null
  if (review && error instanceof RequestError && error.code === 'conflict')
    return <Notice tone="amber" alert title={t('conflict')} />
  // Without an agent for the task the server answers conflict.
  if (error instanceof Missing || (error instanceof RequestError && error.code === 'conflict'))
    return (
      <Notice
        tone="amber"
        icon="bot"
        title={t(error instanceof Missing ? 'acNotReady' : 'acNoAgentYet')}
        action={
          <Button onClick={() => openSite(site, '/action', { action: 'einrichtung' })}>
            {t('agSetUp')}
          </Button>
        }
      />
    )
  return (
    <OwnLimit error={error}>
      <Notice tone="red" alert title={t(errorLabel(error))} />
    </OwnLimit>
  )
}

export function Rows({ rows }: { rows: [Label, string][] }) {
  const { t } = usePage()
  return (
    <dl className="ac-rows">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

// Why an agent cannot start, with the place that changes it. The server refuses
// with one code, so the reason comes from the state of the team.
function useStartProblem(error: unknown, agentId: string | undefined) {
  const { t, data, site, go, openSite } = usePage()
  const view = useAgents().data?.view
  const { block, checking } = useBlock()
  const refused = error instanceof RequestError && error.code === 'conflict'
  const operator = !!data.directory?.operator
  const team = view?.agents.filter((row) => row.state !== 'removed') ?? []
  const setUp = (action: 'einrichtung' | 'agenten', label: Label) => (
    <Button onClick={() => openSite(site, '/action', { action })}>{t(label)}</Button>
  )
  if (checking || !view || !team.length) return undefined
  if (block) {
    const [title, hint] = blockText[block]
    return (
      <Notice
        tone="amber"
        icon={block === 'service' ? 'warning' : 'shield'}
        title={t(title)}
        description={t(hint === 'agBlockOperator' && operator ? 'agBlockYou' : hint)}
        action={
          block === 'unconnected' || block === 'device'
            ? setUp('einrichtung', 'agSetUp')
            : operator &&
              (block === 'model' || block === 'connect') && (
                <Button icon="plug" onClick={() => go('/betreiber', { s: 'providers' })}>
                  {t('agOpenProviders')}
                </Button>
              )
        }
      />
    )
  }
  if (view.environment.kind !== 'crawlfoundry')
    return <Notice icon="monitor" title={t('acRunsElsewhere')} description={t('acRunsElsewhereHint')} />
  if (!refused) return undefined
  const paused = team.find((row) => (agentId ? row.agentId === agentId : row.type === 'strategist'))
  return (
    <Notice
      tone="amber"
      icon="bot"
      title={
        paused?.state === 'paused'
          ? t('acAgentPaused', { agent: paused.name ?? t(agentName[paused.type]) })
          : t('acStartBlocked')
      }
      description={t('acStartBlockedHint')}
      action={setUp('agenten', 'acOpenTeam')}
    />
  )
}

export function StartNow({
  packageId,
  title,
  close,
  done,
}: {
  packageId: PackageId
  title: string
  close: () => void
  // After the start, where the page behind does not show the run itself.
  done?: () => void
}) {
  const { t, locale } = usePage()
  const commands = useAgentCommands()
  const agents = useAgents()
  // The cap is asked once per opened dialog and never starts anything.
  const quote = useSiteQuery(['start-quote', packageId], () => commands.quote(packageId))
  const start = useCommand('start')
  const offer: StartQuote | undefined = quote.data
  const [key, renew] = useState(() => crypto.randomUUID())
  const problem = useStartProblem(quote.error, offer?.agentId)
  // The shown terms changed or ran out. Only a new look at them can be confirmed.
  const outdated = start.error instanceof RequestError && start.error.code === 'conflict'
  const terms = offer?.direct ?? offer?.connect
  const agent = agents.data?.view?.agents.find((row) => row.agentId === offer?.agentId)
  const name = agent ? (agent.name ?? t(agentName[agent.type])) : t('agAgent')
  return (
    <Dialog title={t('acStartTitle')} closeLabel={t('close')} close={() => !start.busy && close()}>
      <div className="stack">
        <p className="sub">{title}</p>
        {offer ? (
          <>
            <p>
              {t(offer.plannedAt ? 'acStartText' : 'acStartTextNow', {
                agent: name,
                time: offer.plannedAt ? when(t, locale, offer.plannedAt) : '',
              })}
            </p>
            <Rows
              rows={[
                ['acAgentRow', name],
                ...(terms
                  ? [[offer.direct ? 'acOwnModel' : 'agModel', terms.model] as [Label, string]]
                  : []),
                ...(offer.plannedAt
                  ? [
                      ['acPlannedStart', t('acSkipped', { time: when(t, locale, offer.plannedAt) })] as [
                        Label,
                        string,
                      ],
                    ]
                  : []),
                ['acCostRow', t('acUpTo', { price: euro(locale, offer.maximumCents) })],
              ]}
            />
            {offer.direct && (
              <p className="sub">
                {t('acOwnRate', {
                  input: decimal(offer.direct.inputUsdPer1M, locale),
                  output: decimal(offer.direct.outputUsdPer1M, locale),
                  rate: decimal(offer.direct.eurPerUsd, locale),
                  until: when(t, locale, offer.direct.expiresAt),
                })}
              </p>
            )}
            {offer.connect && (
              <p className="sub">
                {t('acConnectRate', {
                  percent: offer.connect.markupPercent,
                  until: when(t, locale, offer.connect.expiresAt),
                })}
              </p>
            )}
          </>
        ) : (
          !quote.isError && <p className="sub">{t('loading')}</p>
        )}
        {problem ??
          (outdated ? (
            <Notice
              tone="amber"
              alert
              title={t('acOfferChanged')}
              action={
                <Button
                  icon="refresh"
                  onClick={() => {
                    start.dismiss()
                    renew(crypto.randomUUID())
                    quote.refetch().catch(() => undefined)
                  }}
                >
                  {t('acOfferRenew')}
                </Button>
              }
            />
          ) : (
            <Problem error={quote.isError ? quote.error : start.error} />
          ))}
        <div className="actions end">
          <Button disabled={start.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon="play"
            disabled={!offer || !!problem || outdated || start.busy}
            onClick={() =>
              offer &&
              start.run(
                () => commands.start(packageId, key, offer),
                () => {
                  close()
                  done?.()
                },
              )
            }
          >
            {t('acStartNow')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// An instruction for whoever works on the task, or the answer to a question.
export function InstructionForm({
  packageId,
  question,
  done,
  compact = false,
}: {
  packageId: PackageId
  question?: TaskStep
  done?: () => void
  compact?: boolean
}) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('instruction')
  const [text, setText] = useState('')
  const [key, setKey] = useState(() => crypto.randomUUID())
  const value = text.trim()
  const send = (words: string) =>
    command.run(
      () =>
        commands.instruct(packageId, { text: words, key, ...(question && { replyTo: question.seq }) }),
      () => {
        setText('')
        setKey(crypto.randomUUID())
        done?.()
      },
    )
  return (
    <form
      className="stack compact ac-instruction"
      onSubmit={(event) => {
        event.preventDefault()
        if (value) send(value)
      }}
    >
      {question?.options && (
        <div className="actions">
          {question.options.map((option) => (
            <Button key={option} disabled={command.busy} onClick={() => send(option)}>
              {option}
            </Button>
          ))}
        </div>
      )}
      <TextArea
        label={t(question ? 'acAnswerLabel' : 'acInstructionLabel')}
        value={text}
        change={setText}
        rows={compact ? 2 : 3}
        maxLength={agentLimits.instruction}
        {...(!question && { placeholder: t('acInstructionHint') })}
        disabled={command.busy}
      />
      <div className="feature-row split">
        <span className="sub">{t('acInstructionNote')}</span>
        <Button type="submit" icon="check" disabled={!value || command.busy}>
          {t(question ? 'acAnswerSend' : 'save')}
        </Button>
      </div>
      <Problem error={command.error} review={!!question} />
    </form>
  )
}

function Remove({ task, title, close }: { task: Work; title: string; close: () => void }) {
  const { t, client } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('remove')
  const binned = useBinned()
  const [code, choose] = useState<DismissalCode>()
  const [note, write] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const reasons = {
    not_relevant: ['acNotRelevant', 'acNotRelevantHint'],
    already_done: ['acAlreadyDone', 'acAlreadyDoneHint'],
    wrong_finding: ['acWrongFinding', 'acWrongFindingHint'],
    not_now: ['acNotNow', 'acNotNowHint'],
  } as const satisfies Record<DismissalCode, [Label, Label]>
  // Older servers know only "decline". A lasting reason then declines the package.
  const decline = () =>
    'kind' in task && task.kind === 'data'
      ? client.changeDataWork(task.packageId, { action: 'declined', revision: task.revision })
      : client.decide(task.packageId, {
          decision: 'declined',
          ...('assignment' in task && task.assignment ? { revision: task.revision } : {}),
        })
  return (
    <Dialog title={t('acRemoveTitle')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (!code) return
          const body = { code, key, ...(note.trim() ? { note: note.trim() } : {}) }
          command.run(async () => {
            try {
              await commands.remove(task.packageId, body)
              // "Not now" only puts it off, the task comes back on its own.
              if (code !== 'not_now')
                binned({ kind: 'actions.task', items: [task.packageId], name: title })
              return undefined
            } catch (e) {
              if (e instanceof Missing && code !== 'not_now') return decline()
              throw e
            }
          }, close)
        }}
      >
        <p className="sub">{title}</p>
        <fieldset className="ac-reasons">
          <legend className="sr">{t('acRemoveReason')}</legend>
          {DismissalCode.options.map((option) => (
            <ChoiceCard
              key={option}
              name="reason"
              title={t(reasons[option][0])}
              description={t(reasons[option][1])}
              checked={code === option}
              change={() => choose(option)}
            />
          ))}
        </fieldset>
        <TextArea
          label={t('acRemoveNote')}
          value={note}
          change={write}
          rows={2}
          maxLength={agentLimits.dismissalNote}
          placeholder={t('acRemoveNoteHint')}
        />
        <p className="sub ac-learn">
          <Icon name="bot" />
          {t('acRemoveLearn')}
        </p>
        <Problem error={command.error} />
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button type="submit" className="danger" icon="close" disabled={!code || command.busy}>
            {t('acRemoveTask')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

// What a result consists of: its steps or findings, its pages and where it is.
export function ResultText({ summary, body }: { summary: string; body: ResultBody }) {
  const { t } = usePage()
  return (
    <>
      {summary}
      {body.steps.map((line, i) => (
        <Fragment key={i}>
          <br />
          {i + 1}. {line}
        </Fragment>
      ))}
      {body.pages.map(({ url, before, after }, i) => (
        <Fragment key={i}>
          <br />
          {url}
          {before !== undefined && (
            <>
              <br />
              {t('acBefore', { value: before })}
            </>
          )}
          {after !== undefined && (
            <>
              <br />
              {t('acAfter', { value: after })}
            </>
          )}
        </Fragment>
      ))}
      {body.url && (
        <>
          <br />
          <a className="ac-out" href={body.url} target="_blank" rel="noreferrer">
            {body.url}
          </a>
        </>
      )}
      {body.commit && (
        <>
          <br />
          {t('acCommit', { commit: body.commit.slice(0, 12) })}
        </>
      )}
      <br />
    </>
  )
}

// What the approval means depends on what was handed in.
const approvalHint = {
  instruction: 'acApproveResultHint',
  research: 'acApproveFindingsHint',
  artifact: 'acApproveFindingsHint',
  pull_request: 'acApprovePullHint',
  implemented: 'acApproveImplementedHint',
} as const satisfies Record<ResultKind, Label>

// Keep the first view and its receipt together until the dialog is dismissed.
// A refetch must never replace a proposal or renew an expired confirmation.
function useApproval(current: TaskDetail) {
  const { generation, site } = usePage()
  const commands = useAgentCommands()
  const [shown] = useState(() => ({
    detail: current,
    generation,
    stamp: site.accessRevision,
    key: crypto.randomUUID(),
  }))
  const { detail, key } = shown
  const result = detail.proposal?.state === 'ready' ? detail.proposal : undefined
  const request = result && {
    proposalId: result.proposalId,
    briefVersion: detail.briefVersion,
    revision: detail.revision,
  }
  const valid =
    shown.generation === generation &&
    shown.stamp === site.accessRevision &&
    current.packageId === detail.packageId &&
    site.workspaceId === detail.workspaceId
  const review = useQuery({
    queryKey: ['task-approval', key],
    queryFn: () => commands.review(detail.packageId, request!),
    enabled: valid && !!request,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const approval: ApproveTask | undefined = request
    ? review.data && { target: 'result', ...request, ...review.data }
    : { target: 'start', key }
  const submit = valid && approval ? () => commands.approve(detail.packageId, approval) : undefined
  return { detail, result, submit, error: valid ? review.error : new RequestError('conflict') }
}

function Approve({
  detail: current,
  title,
  close,
}: {
  detail: TaskDetail
  title: string
  close: () => void
}) {
  const { t } = usePage()
  const command = useCommand('approve')
  const { detail, result, submit, error } = useApproval(current)
  const checks = detail.steps.filter(
    (step) =>
      step.kind === 'checked' &&
      step.runId === result?.runId &&
      step.briefVersion === result.briefVersion,
  )
  const worker = detail.worker
  const run = result && detail.runs.find((run) => run.runId === result.runId)
  const external = !!run && run.runner !== 'platform'
  return (
    <Dialog
      title={t(result ? 'acApproveResult' : 'acApproveStart')}
      closeLabel={t('close')}
      close={() => !command.busy && close()}
    >
      <div className="stack">
        <p className="sub">{title}</p>
        <dl className="ac-rows">
          <div>
            <dt>{t('acWhoDoes')}</dt>
            <dd>
              {external
                ? (run.client ?? t('acExternalAgent'))
                : worker
                  ? (worker.name ?? t(agentName[worker.type]))
                  : t('agAgent')}
            </dd>
          </div>
          {result && (
            <div>
              <dt>{t('acResult')}</dt>
              <dd>{t(resultLabel[result.source])}</dd>
            </div>
          )}
          {result && (
            <div>
              <dt>{t('acChecked')}</dt>
              <dd className="ac-ticks">
                {checks.length ? (
                  checks.map((step) => (
                    <span key={step.seq}>
                      <Icon name="check" />
                      {step.result ?? step.summary}
                    </span>
                  ))
                ) : (
                  <span className="sub">{t('acNoChecks')}</span>
                )}
              </dd>
            </div>
          )}
        </dl>
        <p className="sub">
          {result && <ResultText summary={result.summary} body={result.instruction} />}
          {t(result ? approvalHint[result.source] : 'acApproveStartHint')}
        </p>
        <Problem error={command.error ?? error} review />
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={!submit || command.busy}
            onClick={() => submit && command.run(submit, close)}
          >
            {t('acApproveNow')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// Stops a run of the team, or takes the task back from a connected agent.
function Stop({ packageId, title, close }: { packageId: PackageId; title: string; close: () => void }) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('stop')
  const [stopping, wait] = useState(false)
  return (
    <Dialog title={t('acStopRun')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <div className="stack">
        <p className="sub">{title}</p>
        <p>{t(stopping ? 'acStopping' : 'acStopHint')}</p>
        <Problem error={command.error} review />
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t(stopping ? 'close' : 'cancel')}
          </Button>
          {!stopping && (
            <Button
              className="danger"
              icon="close"
              disabled={command.busy}
              onClick={() =>
                command.run(
                  () => commands.stop(packageId),
                  ({ status }) => (status === 'stopping' ? wait(true) : close()),
                )
              }
            >
              {t('acStopRun')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

// A card knows only that a result waits. The dialog reads it first.
function ApproveCard({ task, title, close }: { task: Work; title: string; close: () => void }) {
  const { t } = usePage()
  const query = useTaskDetail(task.packageId)
  const detail = query.data?.detail
  if (detail) return <Approve detail={detail} title={title} close={close} />
  return (
    <Dialog title={t('acApproveResult')} closeLabel={t('close')} close={close}>
      {query.isPending ? (
        <p className="sub">{t('loading')}</p>
      ) : (
        <Problem error={query.error ?? new Missing()} />
      )}
    </Dialog>
  )
}

export function TaskDialogs({
  open,
  task,
  title,
  detail,
  close,
}: {
  open: TaskDialog | undefined
  task: Work
  title: string
  detail?: TaskDetail | null | undefined
  close: () => void
}) {
  const { t } = usePage()
  switch (open) {
    case 'start':
      return <StartNow packageId={task.packageId} title={title} close={close} />
    case 'stop':
      return <Stop packageId={task.packageId} title={title} close={close} />
    case 'remove':
      return <Remove task={task} title={title} close={close} />
    case 'approve':
      return detail ? (
        <Approve detail={detail} title={title} close={close} />
      ) : (
        <ApproveCard task={task} title={title} close={close} />
      )
    case 'instruction':
      return (
        <Dialog title={t('acAddInstruction')} closeLabel={t('close')} close={close}>
          <div className="stack">
            <p className="sub">{title}</p>
            <InstructionForm packageId={task.packageId} done={close} />
          </div>
        </Dialog>
      )
    case undefined:
      return null
  }
}
