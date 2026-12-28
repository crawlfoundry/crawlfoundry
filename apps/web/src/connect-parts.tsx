import './admin.css'
import './connect.css'
import { useState, type ReactNode } from 'react'
import { Button, ChoiceCard, Dialog, Field, Icon, Share, type SymbolName } from '@crawlfoundry/ui'
import type { StopReason } from '@crawlfoundry/contracts/connect-installation'
import { linkStops } from './admin-checks.ts'
import { Two } from './admin-parts.tsx'
import { displayDate, useSessionPage } from './context.ts'
import { monthText } from './funds-data.ts'
import type { Label, Locale } from './messages.ts'
import { euro, parseEurCents } from './order-money.tsx'

export const mostCents = 2_147_483_647
export const amountText = (cents: number) =>
  cents % 100 ? (cents / 100).toFixed(2).replace('.', ',') : String(cents / 100)
export const parseCents = (text: string) => parseEurCents(text.replace(/[\s€]/g, ''), mostCents) ?? 0
// Whole euros of a limit without decimals.
export const limitText = (cents: number, locale: Locale) =>
  cents % 100
    ? euro(cents, locale)
    : new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'EUR',
        maximumFractionDigits: 0,
      }).format(cents / 100)
export const monthOf = (at: number, locale: Locale) => monthText(new Date(at).toISOString(), locale)

export function Box({
  icon,
  tone,
  title,
  text,
  act,
}: {
  icon: 'refresh' | 'warning' | 'wallet'
  tone: 'neutral' | 'amber'
  title: string
  text: string
  act?: ReactNode
}) {
  return (
    <section className="panel ad-calm cn-trouble" role="status">
      <span className={'ad-mark-tone state-text ' + tone}>
        <Icon name={icon} />
      </span>
      <Two top={title} sub={text} />
      {act && <span className="ad-end">{act}</span>}
    </section>
  )
}
// Why the balance buys nothing now and what ends it.
export function StopBox({ reason, act }: { reason: StopReason; act?: ReactNode }) {
  const { t } = useSessionPage()
  const [title, text] = linkStops[reason]
  const icon = reason === 'debt' || reason === 'balance' ? 'wallet' : 'warning'
  return <Box icon={icon} tone="amber" title={t(title)} text={t(text)} act={act} />
}

export function Bar({
  value,
  max,
  label,
  plain,
}: {
  value: number
  max: number
  label: string
  plain?: boolean
}) {
  const share = max > 0 ? value / max : 0
  return (
    <span className="cn-bar" role="img" aria-label={label}>
      <Share value={share * 100} className={!plain && share > 0.8 ? 'near' : ''} />
    </span>
  )
}
export function Figure({
  title,
  icon,
  value,
  note,
  end,
}: {
  title: string
  icon: SymbolName
  value: ReactNode
  note: ReactNode
  end?: ReactNode
}) {
  return (
    <section className="panel cn-figure">
      <div className="metric-label">
        <span className="tile neutral">
          <Icon name={icon} />
        </span>
        {title}
      </div>
      <div className="figure">{value}</div>
      <div className="cn-note">
        <span className="sub">{note}</span>
        {end}
      </div>
    </section>
  )
}
// Seconds and minutes as words, older contacts as a date.
export function useContact() {
  const { t, locale } = useSessionPage()
  return (at: number | null, now: number) => {
    if (at === null) return t('cnNever')
    const minutes = Math.round((now - at) / 60000)
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
    return minutes < 1
      ? relative.format(0, 'second')
      : minutes < 60
        ? relative.format(-minutes, 'minute')
        : displayDate(at, locale)
  }
}
export function ConnectDialog({
  title,
  close,
  busy,
  error,
  children,
  foot,
  save,
}: {
  title: string
  close: () => void
  busy: boolean
  error?: Label | undefined
  children: ReactNode
  foot: ReactNode
  save?: () => void
}) {
  const { t } = useSessionPage()
  return (
    <Dialog
      title={title}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="cn-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy) save?.()
        }}
      >
        {children}
        {error && (
          <p className="sub" role="alert">
            {t(error)}
          </p>
        )}
        <div className="actions end cn-foot">{foot}</div>
      </form>
    </Dialog>
  )
}
export function CutDialog({
  title,
  local = false,
  close,
  busy,
  error,
  cut,
}: {
  title: string
  local?: boolean
  close: () => void
  busy: boolean
  error?: Label | undefined
  cut: () => void
}) {
  const { t } = useSessionPage()
  return (
    <ConnectDialog
      title={title}
      close={close}
      busy={busy}
      error={error}
      save={cut}
      foot={
        <>
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={busy}>
            {t('cnCut')}
          </Button>
        </>
      }
    >
      <ul className="cn-list">
        <li>
          <Icon name="wallet" />
          <span>{t('cnCutBalance')}</span>
        </li>
        <li>
          <Icon name="clock" />
          <span>{t('cnCutRunning')}</span>
        </li>
        <li>
          <Icon name="eye" />
          <span>{t('cnCutData')}</span>
        </li>
        <li>
          <Icon name="chart" />
          <span>
            {t('cnCutTracking')} {t('cnTrackingCleanup')}
          </span>
        </li>
      </ul>
      {local && <p className="sub">{t('cnCutOffline')}</p>}
    </ConnectDialog>
  )
}
// The installation has a purchase limit. An organization must first be granted access.
export function LimitDialog({
  title,
  value,
  most,
  over,
  hint,
  choice = false,
  close,
  busy,
  error,
  save,
}: {
  title: string
  // For organizations null means no grant yet, zero means measurement only.
  value: number | null
  most: number
  over: (limit: string) => string
  hint: string
  choice?: boolean
  close: () => void
  busy: boolean
  error?: Label | undefined
  save: (cents: number) => void
}) {
  const { t, locale } = useSessionPage()
  const [access, setAccess] = useState<'buy' | 'measure' | undefined>(
    !choice || value ? 'buy' : value === 0 ? 'measure' : undefined,
  )
  const [text, setText] = useState(amountText(choice && !value ? Math.min(2000, most) : (value ?? 0)))
  const cents = parseCents(text)
  const tooMuch = access === 'buy' && cents > most
  const valid = access === 'measure' || (access === 'buy' && cents > 0 && !tooMuch)
  return (
    <ConnectDialog
      title={title}
      close={close}
      busy={busy}
      error={error}
      save={() => {
        if (valid) save(access === 'measure' ? 0 : cents)
      }}
      foot={
        <>
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !valid}>
            {t('save')}
          </Button>
        </>
      }
    >
      {choice && (
        <div className="cn-cards">
          <ChoiceCard
            name="may"
            title={t('cnMay')}
            description={t('cnMayText')}
            checked={access === 'buy'}
            disabled={busy}
            change={() => setAccess('buy')}
          />
          <ChoiceCard
            name="may"
            title={t('cnMeasureOnly')}
            description={t('cnMeasureOnlyText')}
            checked={access === 'measure'}
            disabled={busy}
            change={() => setAccess('measure')}
          />
        </div>
      )}
      {choice && <p>{t('cnShareHint')}</p>}
      {access === 'buy' && (
        <Field type="text" label={t('cnLimitField')} maxLength={12} value={text} change={setText} />
      )}
      <p className="sub">{tooMuch ? over(limitText(most, locale)) : hint}</p>
    </ConnectDialog>
  )
}
