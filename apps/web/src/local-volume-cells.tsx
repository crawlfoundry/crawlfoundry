import type { ReactNode } from 'react'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import { SourcedValue } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { sourced, useCompared } from './supplied-figures.ts'

// The town whose figures the table shows. loading: an order for it is on its way.
export type ShownTown = { name: string; country: string; loading: boolean }

// Long names shorten in the head of a column. Its title names the whole place.
export const shortTown = (name: string) => (name.length > 12 ? name.slice(0, 11) + '…' : name)

export function LocalValue({ row, town }: { row: Pick<KeywordRow, 'local'>; town: ShownTown }) {
  const { t, locale } = usePage()
  const local = row.local
  if (!local || local.state === 'open')
    return <span className="kt-nil">{t(town.loading ? 'lvLoading' : 'lvOpen')}</span>
  if (local.state === 'refused')
    return (
      <span className="kt-nil" title={t('lvUnfitHint')}>
        {t('lvUnfit')}
      </span>
    )
  if (local.state !== 'value' || local.volume === null)
    return (
      <span
        className="kt-nil"
        title={local.state === 'omitted' ? t('lvOmittedHint') : t('lvNoneHint', { place: town.name })}
      >
        {t(local.state === 'omitted' ? 'lvOmitted' : 'lvNone')}
      </span>
    )
  const shared = local.shared ? t('lvSharedHint', { count: local.shared }) : undefined
  const volume = local.volume.toLocaleString(locale)
  return (
    <LocalSource
      title={t('lvVolume', { place: town.name })}
      value={volume}
      at={local.observedAt}
      note={shared}
    >
      {volume}
      {shared && <span className="sub"> {t('lvShared')}</span>}
    </LocalSource>
  )
}

// A figure of the town with its source. Only the first supplier measures towns.
export function LocalSource({
  title,
  value,
  at,
  note,
  children,
}: {
  title: string
  value: ReactNode
  at: number | null | undefined
  note?: string | undefined
  children: ReactNode
}) {
  const { tip } = useCompared()
  if (typeof value !== 'string') return <>{children}</>
  return (
    <SourcedValue
      mark={value.endsWith(' USD')}
      tip={tip(title, [sourced('dataforseo', 0, value, at ?? Number.NaN)], note)}
    >
      {children}
    </SourcedValue>
  )
}
