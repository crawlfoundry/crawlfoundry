import './agent-computer.css'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Button, ChoiceCard, Dialog, Icon, Notice, type SymbolName } from '@crawlfoundry/ui'
import {
  ProgramId,
  useComputerCommands,
  useComputerView,
  type Computer,
  type ComputerView,
  type Issued,
} from './agent-computer-api.ts'
import { AgentProblem } from './agents-dialogs.tsx'
import { when } from './agents-labels.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import type { Label, Translate } from './messages.ts'

const programs = {
  claude: { program: 'Claude Code', maker: 'Anthropic', plan: true },
  codex: { program: 'Codex', maker: 'OpenAI', plan: true },
  gemini: { program: 'Gemini CLI', maker: 'Google', plan: false },
} as const satisfies Record<ProgramId, { program: string; maker: string; plan: boolean }>
const names = (program: ProgramId) => ({
  program: programs[program].program,
  maker: programs[program].maker,
})

type State = Computer['state']
type Tone = 'good' | 'warn' | 'bad' | 'quiet'
const states = {
  loading: ['pcLoading', 'quiet'],
  signed_out: ['pcSignedOut', 'bad'],
  ready: ['pcReady', 'good'],
  working: ['pcWorking', 'good'],
  limit: ['pcLimit', 'warn'],
  outdated: ['pcOutdated', 'bad'],
  blocked: ['pcBlocked', 'warn'],
  preview: ['pcPreview', 'warn'],
  error: ['pcBroken', 'bad'],
  silent: ['pcSilent', 'bad'],
} as const satisfies Record<State, [Label, Tone]>
// What the person has to do on the computer, and the command that does it.
const repairs = {
  signed_out: ['pcSignInAgain', 'user', 'login'],
  preview: ['pcSignInAgain', 'user', 'login'],
  blocked: ['pcSignInAgain', 'user', 'login'],
  outdated: ['pcUpdate', 'refresh', 'start'],
  error: ['pcRepair', 'refresh', 'login'],
  silent: ['pcCheck', 'monitor', 'start'],
} as const satisfies Partial<Record<State, [Label, SymbolName, keyof ComputerView['commands']]>>
const repairOf = (state: State) =>
  state in repairs ? repairs[state as keyof typeof repairs] : undefined
const platforms = { windows: 'pcWindows', macos: 'pcMac', linux: 'pcLinux' } as const
const methods = { key: 'pcKey', subscription: 'pcPlan', other: 'pcOther' } as const

// The panel picks the program and the dialog connects it. They only share this.
const picks = new Map<string, ProgramId>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function usePick() {
  const { site } = usePage()
  const value = useSyncExternalStore(subscribe, () => picks.get(site.organizationId) ?? 'claude')
  return [
    value,
    (next: ProgramId) => {
      picks.set(site.organizationId, next)
      for (const listener of listeners) listener()
    },
  ] as const
}

const stateText = (t: Translate, { state, program }: Computer) => t(states[state][0], names(program))

// What the setup needs to know. `computer` is null on a server without this route.
export function useComputer(enabled = true): {
  computer: ComputerView | null
  pending: boolean
  ready: boolean
  status: { text: string; tone: Tone }
  next?: { label: string; icon: SymbolName }
} {
  const { t } = usePage()
  const query = useComputerView(enabled)
  const view = query.data?.view ?? null
  const computer = view?.computer
  const base = { computer: view, pending: query.isLoading }
  if (!computer) {
    const missing = { ...base, ready: false, status: { text: t('pcMissing'), tone: 'quiet' as const } }
    return view?.canManage ? { ...missing, next: { label: t('pcConnect'), icon: 'monitor' } } : missing
  }
  const { state } = computer
  const status = { text: stateText(t, computer), tone: states[state][1] }
  const repair = repairOf(state)
  const ready = !repair && state !== 'loading'
  if (ready || !view.canManage) return { ...base, ready, status }
  const [label, icon] = repair ?? (['pcConnect', 'monitor'] as const)
  return { ...base, ready, status, next: { label: t(label), icon } }
}

function Command({ title, value, copied }: { title: string; value: string; copied?: () => void }) {
  const { t } = usePage()
  const [result, set] = useState<'copied' | 'failed'>()
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => {
        set('copied')
        copied?.()
      },
      () => set('failed'),
    )
  return (
    <>
      <div className="pc-command">
        <header>
          <span>{title}</span>
          <Button
            variant="ghost"
            icon={result === 'copied' ? 'check' : 'copy'}
            onClick={() => {
              copy().catch(() => set('failed'))
            }}
          >
            {t(result === 'copied' ? 'copied' : 'pcCopy')}
          </Button>
        </header>
        <code tabIndex={0}>{value}</code>
      </div>
      {result === 'failed' && (
        <p className="sub pc-text" role="status">
          {t('pcCopyFailed')}
        </p>
      )}
    </>
  )
}

// Connect, load, sign in. The computer reports each step on its own.
function Progress({ program, computer }: { program: ProgramId; computer: Computer | null }) {
  const { t } = usePage()
  const name = names(program)
  const at = !computer ? 0 : computer.version === null ? 1 : computer.signIn.state === 'in' ? 3 : 2
  const failed = computer?.state === 'error'
  const lines: [open: string, done: string, now: string][] = [
    [t('pcConnect'), t('pcLinked'), t('pcLinkedWait')],
    [
      t('pcLoad', name),
      t('pcLoaded', { ...name, version: computer?.version ?? '' }),
      failed ? t('pcSignInWait') : t('pcLoadWait', name),
    ],
    [t('pcSignIn', name), t('pcSignedIn', name), t('pcSignInWait')],
  ]
  return (
    <ol className="pc-lines" aria-live="polite">
      {lines.map(([open, done, now], i) => {
        const state = i < at ? 'done' : i > at ? 'next' : failed ? 'bad' : 'now'
        return (
          <li key={open} data-state={state}>
            {state === 'next' ? (
              <span className="pc-num">{i + 1}</span>
            ) : (
              <Icon name={state === 'done' ? 'check' : state === 'bad' ? 'error' : 'loading'} />
            )}
            <span>{state === 'done' ? done : open}</span>
            <span className="sub">{state === 'now' || state === 'bad' ? now : ''}</span>
          </li>
        )
      })}
    </ol>
  )
}

function Programs({ subscription, disabled }: { subscription: boolean; disabled: boolean }) {
  const { t } = usePage()
  const [picked, pick] = usePick()
  return (
    <div className="pc-programs">
      <h3>{t('pcProgram')}</h3>
      <fieldset className="pc-choices" disabled={disabled}>
        <legend className="sr">{t('pcProgram')}</legend>
        {ProgramId.options.map((id) => (
          <ChoiceCard
            key={id}
            name="agent-computer-program"
            icon="bot"
            title={programs[id].program}
            description={t(subscription && programs[id].plan ? 'pcByPlan' : 'pcByKey', names(id))}
            checked={picked === id}
            change={() => pick(id)}
          />
        ))}
      </fieldset>
      {!subscription && <p className="sub pc-text">{t('pcPreviewOff')}</p>}
    </div>
  )
}

function Details({ computer }: { computer: Computer }) {
  const { t, locale } = usePage()
  const name = names(computer.program)
  const { method, state } = computer.signIn
  const rows: [Label, ReactNode][] = [
    [
      'pcComputer',
      <span key="computer" className="pc-both">
        {t(platforms[computer.platform])}
        <span className={'ac-state ' + states[computer.state][1]}>{stateText(t, computer)}</span>
      </span>,
    ],
    ['pcProgramRow', computer.version ? name.program + ' ' + computer.version : name.program],
    ['pcSignInRow', t(state === 'in' ? methods[method ?? 'other'] : 'pcNone')],
    [
      'pcModels',
      computer.models.map((model) => model.label).join(', ') || t('pcAuto', { program: name.program }),
    ],
    ['pcSeen', when(t, locale, computer.lastSeenAt)],
  ]
  if (computer.owner) rows.push(['pcOwner', computer.owner.me ? t('pcMe') : computer.owner.name])
  return (
    <>
      <dl className="ac-rows">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {computer.unsuited > 0 && (
        <p className="pc-text">{t('pcUnsuited', { count: computer.unsuited })}</p>
      )}
    </>
  )
}

// Below the question where the team works. `manage` adds the way to connect
// where no other button on the page offers it.
export function ComputerPanel({
  disabled = false,
  manage = false,
}: {
  disabled?: boolean
  manage?: boolean
}) {
  const { t } = usePage()
  const view = useComputerView(true).data?.view
  const [open, show] = useState(false)
  if (!view) return null
  const { computer, canManage } = view
  const button = (label: Label, icon: SymbolName) => (
    <Button icon={icon} disabled={disabled} onClick={() => show(true)}>
      {t(label)}
    </Button>
  )
  return (
    <div className="pc-panel">
      {computer ? (
        <>
          <h3>{t('pcTitle')}</h3>
          <Details computer={computer} />
          {canManage && button('pcManage', 'settings')}
        </>
      ) : canManage ? (
        <>
          <Programs subscription={view.subscription} disabled={disabled} />
          {manage && button('pcConnect', 'monitor')}
        </>
      ) : (
        <p className="sub pc-text">{t('pcAskAdmin')}</p>
      )}
      {open && <ComputerDialog close={() => show(false)} />}
    </div>
  )
}

function Connect({ program, children }: { program: ProgramId; children: ReactNode }) {
  const { t, locale } = usePage()
  const { issue } = useComputerCommands()
  const [round, again] = useState(0)
  const [answer, set] = useState<{ round: number; issued?: Issued; error?: unknown }>()
  const [expired, expire] = useState(0)
  const now = answer?.round === round ? answer : undefined
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    issue({ program, language: locale }, abort.signal).then(
      (issued) => {
        if (abort.signal.aborted) return
        set({ round, issued })
        timer = setTimeout(() => expire(issued.expiresAt), Math.max(0, issued.expiresAt - Date.now()))
      },
      (error: unknown) => {
        if (!abort.signal.aborted) set({ round, error })
      },
    )
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
    // One code per opened dialog and per press on the button, never per render.
  }, [program, round])
  if (now?.error !== undefined)
    return (
      <>
        <AgentProblem error={now.error} />
        <Button icon="refresh" onClick={() => again(round + 1)}>
          {t('retry')}
        </Button>
      </>
    )
  if (now?.issued && expired === now.issued.expiresAt)
    return (
      <>
        <Notice
          alert
          icon="clock"
          tone="amber"
          title={t('pcExpired')}
          description={t('pcExpiredHint')}
        />
        <Button variant="primary" icon="refresh" onClick={() => again(round + 1)}>
          {t('pcNewCommand')}
        </Button>
      </>
    )
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  return (
    <>
      <p className="pc-text">{t('pcOpenTerminal')}</p>
      {now?.issued ? (
        <Command
          key={now.issued.command}
          title={t('pcValidUntil', { time: clock.format(now.issued.expiresAt) })}
          value={now.issued.command}
        />
      ) : (
        <div className="pc-command" aria-busy="true">
          <header>{t('pcPreparing')}</header>
          <code />
        </div>
      )}
      <p className="sub pc-text">
        {t('pcDocker')}{' '}
        <a
          className="btn link"
          href="https://docs.docker.com/get-started/get-docker/"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('pcGetDocker')}
        </a>
      </p>
      {children}
    </>
  )
}

function Repair({ computer, commands }: { computer: Computer; commands: ComputerView['commands'] }) {
  const { t } = usePage()
  const repair = repairOf(computer.state)
  if (!repair) return null
  const [label, , command] = repair
  const silent = computer.state === 'silent'
  return (
    <>
      <p className="pc-text">
        <ProblemText computer={computer} /> {t(silent ? 'pcStillSilent' : 'pcRunThere')}
      </p>
      <Command title={t(silent ? 'pcStart' : label)} value={commands[command]} />
      {command === 'login' && <p className="sub pc-text">{t('pcSafe', names(computer.program))}</p>}
    </>
  )
}

// The command stays visible after disconnecting, because it comes second.
function Remove({
  view,
  computer,
  back,
  close,
}: {
  view: ComputerView
  computer: Computer
  back: () => void
  close: () => void
}) {
  const { t } = usePage()
  const { disconnect } = useComputerCommands()
  const command = useCommand('agent-computer')
  const [done, finish] = useState(false)
  return (
    <>
      {done ? (
        <Notice icon="check" tone="teal" title={t('pcRemoved')} />
      ) : (
        <p className="pc-text">{t('pcRemoveHint')}</p>
      )}
      <Command title={t('pcRemoveThere')} value={view.commands.remove} />
      <p className="sub pc-text">{t('pcRemoveNote', names(computer.program))}</p>
      <AgentProblem error={command.error} />
      <div className="actions end">
        {done ? (
          <Button variant="primary" icon="check" onClick={close}>
            {t('pcDone')}
          </Button>
        ) : (
          <>
            <Button disabled={command.busy} onClick={back}>
              {t('back')}
            </Button>
            <Button
              variant="primary"
              icon="trash"
              disabled={command.busy}
              onClick={() =>
                command.run(
                  () => disconnect(computer.computerId),
                  () => finish(true),
                )
              }
            >
              {t('pcDisconnect')}
            </Button>
          </>
        )}
      </div>
    </>
  )
}

// One dialog for the whole life of the connection: it always shows the command
// that helps in the present state.
export function ComputerDialog({ close }: { close: () => void }) {
  const { t } = usePage()
  const view = useComputerView(true, 3000).data?.view
  const [picked] = usePick()
  const [connect, start] = useState(false)
  const [leaving, leave] = useState<Computer>()
  if (!view) return null
  const { computer } = view
  // Whoever opens this while connecting stays with the three steps.
  if (!connect && !leaving && (!computer || computer.state === 'loading')) start(true)
  const program = computer?.program ?? picked
  const name = names(program)
  const connecting = connect && (!computer || !repairOf(computer.state) || onTheWay(computer))
  const usable = !!computer && !repairOf(computer.state) && computer.state !== 'loading'
  const title = leaving ? 'pcRemoveTitle' : connecting ? 'pcConnect' : 'pcTitle'
  const progress = (
    <>
      <Progress program={program} computer={computer} />
      <p className="sub pc-text">{t('pcSafe', name)}</p>
    </>
  )
  return (
    <Dialog title={t(title)} closeLabel={t('close')} close={close}>
      <div className="stack pc-dialog">
        {leaving ? (
          <Remove view={view} computer={leaving} back={() => leave(undefined)} close={close} />
        ) : connecting ? (
          <>
            {!computer ? (
              <Connect program={program}>{progress}</Connect>
            ) : usable ? (
              <Notice
                icon="check"
                tone="teal"
                title={t('pcConnected')}
                description={t('pcConnectedHint', { ...name, version: computer.version ?? '' })}
              />
            ) : (
              progress
            )}
            <div className="actions end">
              <Button {...(usable && { variant: 'primary', icon: 'check' })} onClick={close}>
                {t(usable ? 'pcDone' : 'pcLater')}
              </Button>
            </div>
          </>
        ) : (
          computer && (
            <>
              {repairOf(computer.state) ? (
                <>
                  <Details computer={computer} />
                  <Repair computer={computer} commands={view.commands} />
                </>
              ) : (
                <>
                  <p className="pc-text">{t('pcRunThese')}</p>
                  <Command title={t('pcSignInAgain')} value={view.commands.login} />
                  <Command title={t('pcUpdate')} value={view.commands.start} />
                </>
              )}
              <div className="actions end">
                <Button icon="trash" onClick={() => leave(computer)}>
                  {t('pcRemove')}
                </Button>
                <Button variant="primary" icon="check" onClick={close}>
                  {t('pcDone')}
                </Button>
              </div>
            </>
          )
        )}
      </div>
    </Dialog>
  )
}
// While connecting, a missing sign-in or a failed download is not a fault yet.
const onTheWay = (computer: Computer) =>
  computer.state === 'signed_out' || (computer.state === 'error' && computer.version === null)

function ProblemText({ computer }: { computer: Computer }) {
  const { t, locale } = usePage()
  const name = names(computer.program)
  switch (computer.state) {
    case 'signed_out':
      return t('pcSignedOutHint')
    case 'limit':
      return computer.until === null
        ? t('pcLimitHint', name)
        : t('pcLimitUntil', { time: when(t, locale, computer.until) })
    case 'outdated':
      return t('pcOutdatedHint')
    case 'blocked':
      return t('pcBlockedHint')
    case 'preview':
      return t('pcPreviewHint')
    case 'error':
      return t('pcBrokenHint')
    case 'silent':
      return t('pcSilentHint', { time: when(t, locale, computer.lastSeenAt) })
    case 'loading':
    case 'ready':
    case 'working':
      return null
  }
}

const problems = {
  signed_out: ['pcSignedOutTitle', 'error', 'red'],
  limit: ['pcLimitTitle', 'clock', 'amber'],
  outdated: ['pcOutdatedTitle', 'error', 'red'],
  blocked: ['pcBlockedTitle', 'shield', 'amber'],
  preview: ['pcPreviewTitle', 'info', 'amber'],
  error: ['pcBrokenTitle', 'error', 'red'],
  silent: ['pcSilentTitle', 'error', 'red'],
} as const satisfies Partial<Record<State, [Label, SymbolName, 'red' | 'amber']>>

// One notice with the reason and at most one next step, or nothing.
export function ComputerProblem() {
  const { t } = usePage()
  const view = useComputerView(true).data?.view
  const [open, show] = useState(false)
  const computer = view?.computer
  if (!computer || !(computer.state in problems)) return null
  const [title, icon, tone] = problems[computer.state as keyof typeof problems]
  const repair = repairOf(computer.state)
  return (
    <div className="panel pc-problem">
      <Notice
        alert
        icon={icon}
        tone={tone}
        title={t(title, names(computer.program))}
        description={<ProblemText computer={computer} />}
        action={
          repair &&
          view.canManage && (
            <Button icon={repair[1]} onClick={() => show(true)}>
              {t(repair[0])}
            </Button>
          )
        }
      />
      {open && <ComputerDialog close={() => show(false)} />}
    </div>
  )
}
