import './ai-connect.css'
import { useEffect, useRef, useState } from 'react'
import type { PersonalAi } from '@crawlfoundry/contracts/ai-payer'
import { Button } from '@crawlfoundry/ui'
import { AiWindow } from './ai-connect.tsx'
import { useAiControl } from './ai-connect-control.ts'
import { connectedAny, names, payerOf } from './ai-connect-state.ts'
import { aiPayerApi, useStarter } from './ai-payer-api.ts'
import { AiSign, Two } from './ai-sign.tsx'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import type { Label } from './messages.ts'

// Who writes a text, wherever one is written: the own AI, or once the balance after an own click.
// Every place that orders a text asks this and adds only its own button and price.

const fails: Record<string, Label> = {
  cancelled: 'myFailCancelled',
  expired: 'myFailExpired',
  interrupted: 'myFailInterrupted',
  unavailable: 'myFailUnavailable',
}
function ConnectButton({
  view,
  own,
  ready,
  open,
}: {
  view: PersonalAi
  own: boolean
  ready: boolean
  open: () => void
}) {
  const { t } = usePage()
  const connected = connectedAny(view)
  return (
    <Button variant={own && ready ? 'link' : 'plain'} onClick={open}>
      {t(!connected ? 'myConnect' : own && !ready ? 'myFix' : 'myChange')}
    </Button>
  )
}
function FromBalance({
  name,
  chosen,
  choose,
}: {
  name: string
  chosen: boolean
  choose: (balance: boolean) => void
}) {
  const { t } = usePage()
  return (
    <Button
      variant={chosen ? 'link' : 'plain'}
      title={chosen ? undefined : t('myBalanceTip')}
      onClick={() => choose(!chosen)}
    >
      {chosen ? t('myBalanceBack', { name }) : t('myBalanceShort')}
    </Button>
  )
}

// busy: a text is being written. changed: what the server offers may be another one now.
export function useAiText({
  enabled = true,
  busy,
  changed,
}: {
  enabled?: boolean
  busy: boolean
  changed: () => unknown
}) {
  const { t, data, site } = usePage()
  const control = useAiControl(site, enabled)
  const { view, state, open, show, error } = control
  const [balance, pay] = useState(false)
  const payer = view && payerOf(view, 'text')
  const own = (!balance && payer?.own) || null
  const computer = own === 'claude_computer'
  const starter = useStarter(site, enabled && computer, busy)
  const command = useCommand('ai-orders')

  const tell = useRef(changed)
  useEffect(() => {
    tell.current = changed
  })
  const known = useRef(state)
  useEffect(() => {
    if (known.current && state && known.current !== state) {
      pay(false)
      void tell.current()
    }
    known.current = state
  }, [state])

  const here = <T extends { workspaceId: string }>(list: T[] | undefined) =>
    list?.filter((item) => item.workspaceId === site.workspaceId) ?? []
  const orders = here(starter.data?.orders).filter(({ kind }) => kind === 'text')
  // Failures from before this text say nothing about it.
  const past = useRef<ReadonlySet<string>>(new Set())
  const failure = here(starter.data?.failures).find(({ id }) => !past.current.has(id))
  const runs = orders.some((order) => order.state === 'running')
  const cancel = () =>
    command.run(
      async () => {
        const api = aiPayerApi(data.identity.session, site)
        for (const order of orders) await api.cancelOrder(order)
      },
      () => {
        starter.refetch().catch(() => undefined)
      },
    )
  const ready = payer?.ready === true
  return {
    // A server without this answer writes as before.
    unknown: !view && !!error,
    // Undefined until the server said who writes.
    payer: balance ? undefined : payer,
    own,
    // The own AI is chosen and cannot write now. Nothing else writes by itself.
    stuck: !!own && !ready,
    payWith: balance ? ('wallet' as const) : undefined,
    connect: view && !balance && (
      <ConnectButton view={view} own={!!own} ready={ready} open={() => show('window')} />
    ),
    other: (balance || (own && !ready && view?.wallet)) && (
      <FromBalance name={payer?.own ? names[payer.own] : ''} chosen={balance} choose={pay} />
    ),
    // What is known while the own computer writes, and the way out of the line.
    line: computer && orders.length ? t(runs ? 'myQueueRuns' : 'myQueue') : undefined,
    stop: computer && orders.length > 0 && (
      <Button icon={command.pending ? 'loading' : undefined} disabled={command.pending} onClick={cancel}>
        {orders.length > 1 ? t('myQueueStopAll', { count: orders.length }) : t('myQueueStop')}
      </Button>
    ),
    begin: () => {
      past.current = new Set(here(starter.data?.failures).map(({ id }) => id))
    },
    // Reads why a text of the own computer did not arrive.
    ended: () => (computer ? starter.refetch() : undefined),
    failed: computer && failure ? t(fails[failure.reason] ?? 'myFailUnavailable') : undefined,
    window: open && <AiWindow control={control} close={() => show(undefined)} />,
  }
}
export type AiText = ReturnType<typeof useAiText>

// Who writes, as a row of its own above the sources of a text.
export function AiTextRow({ ai, busy, failed }: { ai: AiText; busy: boolean; failed: boolean }) {
  const { t, site } = usePage()
  const { payer, own } = ai
  const waits = busy && ai.line
  const why = failed && ai.failed
  if (ai.unknown) return null
  return (
    <div className="ai-row">
      <span className="ai-tile">
        <AiSign way={own ?? undefined} />
      </span>
      {payer ? (
        <Two
          who={t(payer.who)}
          state={waits || why || t(payer.state)}
          tone={waits ? '' : why ? 'warn' : payer.tone}
        />
      ) : ai.payWith ? (
        <Two who={t('myOverBalance')} state={site.organization} />
      ) : (
        <span />
      )}
      <div>
        {busy ? (
          ai.stop
        ) : (
          <>
            {ai.other}
            {ai.connect}
          </>
        )}
      </div>
      {ai.window}
    </div>
  )
}
