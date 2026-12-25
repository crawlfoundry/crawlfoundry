import type { IndexPage } from '@crawlfoundry/contracts/index-monitor'
import { usePage } from './context.ts'
import type { Locale } from './messages.ts'

const day = 86_400_000

export const shortDay = (at: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: '2-digit' }).format(at)

// Whole calendar days, for example "Heute" or "Vor 3 Tagen".
export function useAgo() {
  const { locale } = usePage()
  const words = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0)
  return (at: number) => {
    const text = words.format(
      Math.min(0, Math.round((midnight(at) - midnight(Date.now())) / day)),
      'day',
    )
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)
  }
}

// `moved`: the table names the earlier status and the day in columns of their own.
export function StatusText({ row, moved = false }: { row: IndexPage; moved?: boolean }) {
  const { t, locale } = usePage()
  const { move } = row
  const pending = move?.kind === 'pending'
  const state = pending ? 'discovered' : (row.status ?? 'unchecked')
  return (
    <span className="ix-status">
      <i className="ix-mark" data-state={state} />
      <span>
        {t(
          pending
            ? moved
              ? 'ixMove_pending'
              : 'ixPendingStatus'
            : `ixStatus_${row.status ?? 'unchecked'}`,
        )}
      </span>
      {move && !pending && !moved && (
        <span className="sub" data-move={move.kind}>
          {t(move.kind === 'dropped' ? 'ixDroppedSince' : 'ixGainedSince', {
            date: shortDay(move.at, locale),
          })}
        </span>
      )}
      {move && moved && (
        <span className="ix-short sub">
          {t('ixBeforeSince', { status: t(`ixStatus_${move.was}`), date: shortDay(move.at, locale) })}
        </span>
      )}
      {!row.status && row.impressions > 0 && <span className="sub">{t('ixSeen')}</span>}
    </span>
  )
}
