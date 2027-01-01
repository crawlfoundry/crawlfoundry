import './admin-board.css'
import { useState } from 'react'
import type { OperatorBoard } from '@crawlfoundry/contracts/operator-board'
import { Button, Dialog, EmptyState, Field, Icon, Loading, type SymbolName } from '@crawlfoundry/ui'
import { AmountField, amountText, plainEuro } from './admin-amount.tsx'
import { Broken, Failure, sells } from './admin-board-parts.tsx'
import { LimitUse } from './admin-desk-panes.tsx'
import type { Admin } from './admin-state.ts'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { useBoard, useBoardActions } from './operator-board-api.ts'
import { euro, parseEurCents } from './order-money.tsx'
import { CommandLines } from './server-command.tsx'
import { SettingsSection } from './site-settings-form.tsx'

const suppliers = [
  { id: 'dataforseo', name: 'prvDataforseo', what: 'obForSearch' },
  { id: 'seranking', name: 'prvSeranking', what: 'obForDomains' },
  { id: 'openrouter', name: 'prvOpenrouter', what: 'obForModels' },
] as const satisfies readonly { id: string; name: Label; what: Label }[]
const channels = [
  { id: 'cloud', name: 'obCloud', text: 'obCloudText', stop: 'obStopCloud' },
  { id: 'connect', name: 'obConnect', text: 'obConnectText', stop: 'obStopConnect' },
] as const satisfies readonly { id: string; name: Label; text: Label; stop: Label }[]
type Channel = (typeof channels)[number]['id']
type Supplier = (typeof suppliers)[number]['id']
type Attention = OperatorBoard['attention']
type Open =
  | { kind: 'stop'; channel?: Channel; supplier?: Supplier }
  | { kind: 'open'; channel: Channel; supplier?: Supplier }
  | { kind: 'limit' }

// Selling can be stopped here at once. It only opens on the server, so nobody can release it
// with the browser of the operator.
export function AdminSales({
  admin,
  factor,
}: {
  admin: Admin
  // Whether the account of the operator has a second step, known by the area.
  factor: boolean
}) {
  const { t, go, href } = useSessionPage()
  const board = useBoard()
  const [open, setOpen] = useState<Open>()
  const close = () => setOpen(undefined)
  if (board.isPending) return <Loading label={t('loading')} />
  if (!board.data)
    return (
      <SettingsSection title={t('obSelling')}>
        <Broken title="obSalesFailed" text="obSalesFailedText" query={board} />
        <div className="ob-block">
          <CommandLines
            commands={channels.flatMap((channel) =>
              suppliers.map((supplier) => command('close', channel.id, supplier.id)),
            )}
            guide="sales"
          />
        </div>
      </SettingsSection>
    )
  const { attention } = board.data
  const closed =
    attention.sales.length === channels.length * suppliers.length &&
    attention.sales.every((item) => !item.open)
  const shops = (
    <div className="ob-pair">
      {channels.map((channel) => (
        <Shop key={channel.id} channel={channel} sales={attention.sales} ask={setOpen} />
      ))}
    </div>
  )
  if (!sells({ cloud: !!admin.providers?.cloudMarket, board: board.data }))
    return (
      <SettingsSection title={t('obSelling')}>
        <EmptyState
          state="empty"
          backdrop={shops}
          title={t('obNoShop')}
          note={t('obNoShopText')}
          action={
            <Button
              variant="primary"
              href={href('/betreiber', { s: 'providers' })}
              onClick={() => go('/betreiber', { s: 'providers' })}
            >
              {t('obOwnLimit')}
            </Button>
          }
        />
      </SettingsSection>
    )
  return (
    <>
      <section className="panel site-setting" aria-label={t('obBrake')}>
        <header className="site-setting-head">
          <div>
            <h2>{t('obBrake')}</h2>
            <p>{t('obBrakeText')}</p>
          </div>
          {closed ? (
            <span className="state-text red" title={t('obStoppedText')}>
              {t('obAllStopped')}
            </span>
          ) : (
            <Button className="danger" icon="pause" onClick={() => setOpen({ kind: 'stop' })}>
              {t('obStopAll')}
            </Button>
          )}
        </header>
      </section>
      {shops}
      <Limit attention={attention} change={() => setOpen({ kind: 'limit' })} />
      {open?.kind === 'stop' && <Stop {...open} close={close} />}
      {open?.kind === 'open' && <Reopen {...open} close={close} />}
      {open?.kind === 'limit' && <LimitDialog attention={attention} factor={factor} close={close} />}
    </>
  )
}

const command = (action: 'open' | 'close', channel: Channel, supplier: Supplier) =>
  `${action}-sales --channel ${channel} --supplier ${supplier} --confirm`
const nameOf = (
  t: ReturnType<typeof useSessionPage>['t'],
  channel: Channel | undefined,
  supplier: Supplier | undefined,
) => {
  const shop = channels.find(({ id }) => id === channel)
  const source = suppliers.find(({ id }) => id === supplier)
  return [t(shop ? shop.name : 'obBoth'), source && t(source.name)].filter(Boolean).join(', ')
}

function Shop({
  channel: { id, name, text, stop },
  sales,
  ask,
}: {
  channel: (typeof channels)[number]
  sales: Attention['sales']
  ask: (open: Open) => void
}) {
  const { t } = useSessionPage()
  const states = suppliers.map(
    (supplier) =>
      sales.find((item) => item.channel === id && item.supplier === supplier.id)?.open ?? null,
  )
  const shut = states.every((open) => open === false)
  return (
    <SettingsSection title={t(name)} subtitle={t(text)}>
      <ul className="ob-shop">
        {suppliers.map((supplier, index) => {
          const open = states[index]
          const source = `${t(name)}, ${t(supplier.name)}`
          return (
            <li key={supplier.id}>
              <span className="ob-grow">
                <strong>{t(supplier.name)}</strong>
                <span className="sub">{t(supplier.what)}</span>
              </span>
              {open === null ? (
                <span className="state-text neutral" title={t('obNoSwitchText')}>
                  {t('obNoSwitch')}
                </span>
              ) : (
                <span
                  className={'state-text ' + (open ? 'teal' : 'red')}
                  title={t(open ? 'obOnSaleText' : 'obStoppedText')}
                >
                  {t(open ? 'obOnSale' : 'obStopped')}
                </span>
              )}
              {open === false ? (
                <Button
                  aria-label={t('obReopenOf', { name: source })}
                  onClick={() => ask({ kind: 'open', channel: id, supplier: supplier.id })}
                >
                  {t('obReopen')}
                </Button>
              ) : (
                <Button
                  className="danger"
                  aria-label={t('obStopOf', { name: source })}
                  onClick={() => ask({ kind: 'stop', channel: id, supplier: supplier.id })}
                >
                  {t('obStop')}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <footer className="site-setting-foot">
        <span className="sub ob-grow">{t(shut ? 'obNobodyBuys' : 'obStillDone')}</span>
        {shut ? (
          <Button onClick={() => ask({ kind: 'open', channel: id })}>{t('obOpenAgain')}</Button>
        ) : (
          <Button className="danger" icon="pause" onClick={() => ask({ kind: 'stop', channel: id })}>
            {t(stop)}
          </Button>
        )}
      </footer>
    </SettingsSection>
  )
}

function Limit({ attention, change }: { attention: Attention; change: () => void }) {
  const { t } = useSessionPage()
  const { connectUsedCents: used, connectLimitCents: limit, connectRefused } = attention
  return (
    <SettingsSection
      title={t('obLimit')}
      subtitle={t('obLimitWhat')}
      tools={
        <Button icon="sliders" onClick={change}>
          {t(limit === null ? 'obLimitSet' : 'obLimitChange')}
        </Button>
      }
    >
      <div className="ob-block">
        {limit === null ? (
          <p>{t(attention.connectMissing ? 'obLimitNoneText' : 'obLimitUnset')}</p>
        ) : (
          <>
            <LimitUse used={used} limit={limit} refused={connectRefused} />
            <p className="sub">
              {t(
                connectRefused || used >= limit
                  ? 'obLimitStops'
                  : used >= limit * 0.8
                    ? 'obLimitTight'
                    : 'obLimitMail',
              )}
            </p>
          </>
        )}
      </div>
    </SettingsSection>
  )
}

// ---------- Stop and open ----------
const effects = [
  ['close', 'obEffectNew', 'obEffectNewText'],
  ['clock', 'obEffectRunning', 'obEffectRunningText'],
  ['eye', 'obEffectCustomers', 'obEffectCustomersText'],
  // The crawler is our own and a top-up buys nothing from a supplier. Connect sells neither.
  ['audit', 'obEffectStays', 'obEffectStaysText'],
  ['monitor', 'obEffectOpen', 'obEffectOpenText'],
] as const satisfies readonly (readonly [SymbolName, Label, Label])[]
function Stop({
  channel,
  supplier,
  close,
}: {
  channel?: Channel
  supplier?: Supplier
  close: () => void
}) {
  const { t } = useSessionPage()
  const { stop, stopAll, refresh } = useBoardActions()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Label>()
  const shown = effects.filter(([, top]) => channel !== 'connect' || top !== 'obEffectStays')
  const run = async () => {
    if (!channel) return stopAll()
    // One switch after the other. Stopping again what is already stopped changes nothing.
    for (const { id } of suppliers)
      if (!supplier || supplier === id) await stop({ channel, supplier: id, confirmed: true })
    return undefined
  }
  const send = () => {
    setBusy(true)
    setFailure(undefined)
    run()
      .then(close)
      .catch((error: unknown) => {
        setFailure(errorLabel(error))
        refresh().catch(() => undefined)
      })
      .finally(() => setBusy(false))
  }
  return (
    <Dialog
      title={t('obStopOf', { name: nameOf(t, channel, supplier) })}
      close={() => {
        if (!busy) close()
      }}
      closeLabel={t('close')}
      settled
    >
      <div className="stack">
        <ul className="ob-effects">
          {shown.map(([icon, top, text]) => (
            <li key={top}>
              <Icon name={icon} />
              <span>
                <strong>{t(top)}</strong> {t(text)}
              </span>
            </li>
          ))}
        </ul>
        <Failure label={failure} />
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button className="ob-danger" icon="pause" disabled={busy} onClick={send}>
            {t('obStopNow')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function Reopen({
  channel,
  supplier,
  close,
}: {
  channel: Channel
  supplier?: Supplier
  close: () => void
}) {
  const { t } = useSessionPage()
  return (
    <Dialog
      title={t('obReopenOf', { name: nameOf(t, channel, supplier) })}
      close={close}
      closeLabel={t('close')}
      dismissible
      settled
    >
      <div className="stack">
        <p>{t('obReopenText')}</p>
        <CommandLines
          commands={suppliers
            .filter(({ id }) => !supplier || supplier === id)
            .map(({ id }) => command('open', channel, id))}
          guide="sales"
        />
        <div className="actions end">
          <Button variant="primary" onClick={close}>
            {t('vaFinish')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// ---------- The limit ----------
const usual = [30_000, 45_000, 75_000, 100_000]
const maximumCents = 100_000_000
const refusals: Partial<Record<RequestError['code'], Label>> = {
  forbidden: 'obProofWrong',
  conflict: 'obLimitMoved',
  not_configured: 'obLimitElsewhere',
}
function LimitDialog({
  attention,
  factor,
  close,
}: {
  attention: Attention
  factor: boolean
  close: () => void
}) {
  const { t, locale } = useSessionPage()
  const { limit: save } = useBoardActions()
  const { connectUsedCents: used } = attention
  // The state the change was asked about. A later change ends in a conflict.
  const [before] = useState(attention.connectLimitCents)
  const [amount, setAmount] = useState(before === null ? '' : amountText(before, locale))
  const [proving, prove] = useState(false)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Label>()
  const typed = parseEurCents(amount, maximumCents) ?? 0
  const cents = typed >= 100 ? typed : 0
  // Without a limit so far every amount is new money.
  const up = before === null || cents > before
  const name = plainEuro(cents, locale)
  const ready = proving ? !!password && (!factor || code.length === 6) : cents > 0 && cents !== before
  const send = () => {
    if (busy || !ready) return
    if (up && !proving) {
      prove(true)
      return
    }
    setBusy(true)
    setFailure(undefined)
    save({
      confirmed: true,
      cents,
      expectedCents: before,
      ...(up ? { password, ...(factor ? { code } : {}) } : {}),
    })
      .then(close)
      .catch((error: unknown) => {
        const known = error instanceof RequestError ? refusals[error.code] : undefined
        setFailure(known ?? errorLabel(error))
        setCode('')
      })
      .finally(() => setBusy(false))
  }
  const say = () => {
    if (!cents) return t('obAmountMissing')
    if (cents === before) return t('obAmountSame')
    if (cents <= used) return t('obAmountUsed', { used: euro(used, locale) })
    if (up) return t('obAmountUp')
    return t('obAmountDown', { rest: euro(cents - used, locale) })
  }
  return (
    <Dialog
      title={t(proving ? (before === null ? 'obLimitSet' : 'obLimitRaise') : 'obLimit')}
      close={() => {
        if (!busy) close()
      }}
      closeLabel={t('close')}
    >
      <form
        className="stack ob-limit"
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
      >
        <fieldset className="stack form-fields" disabled={busy}>
          {proving ? (
            <>
              <p>
                {before === null
                  ? t('obProveFirst', { to: name })
                  : t('obProve', { from: plainEuro(before, locale), to: name })}
              </p>
              <Field
                type="password"
                label={t('obPassword')}
                autoComplete="current-password"
                value={password}
                change={setPassword}
              />
              {factor && (
                <Field
                  type="text"
                  label={t('obCode')}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  value={code}
                  change={(next) => setCode(next.replace(/\D/g, '').slice(0, 6))}
                  maxLength={9}
                />
              )}
            </>
          ) : (
            <>
              <AmountField
                label={t('obNewLimit')}
                value={amount}
                change={setAmount}
                cents={cents}
                picks={usual}
              />
              {cents > 0 && <LimitUse used={used} limit={cents} />}
              <p className="sub">{say()}</p>
            </>
          )}
        </fieldset>
        <Failure label={failure} />
        <div className="actions end">
          <Button
            disabled={busy}
            onClick={() => {
              if (!proving) return close()
              setFailure(undefined)
              prove(false)
            }}
          >
            {t(proving ? 'back' : 'cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !ready}>
            {!proving && (up || !cents)
              ? t('next')
              : t(up ? (before === null ? 'obSetTo' : 'obRaiseTo') : 'obLowerTo', { amount: name })}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
