import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Check, Icon, Loading, Notice } from '@crawlfoundry/ui'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Suggestion } from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import type { Rankings } from './rankings-data.ts'

// Keywords the website already ranks for, from the saved domain profile. Reading
// them is free and buys nothing.
const preselected = 20

export function useSuggestions(r: Rankings, markets: Market[] | undefined) {
  const { site } = usePage()
  const list = useQuery({
    queryKey: [...r.scope, 'suggestions', site.domain, site.revision, markets],
    queryFn: ({ signal }) => r.api.suggestions({ markets: markets! }, signal),
    enabled: !!markets?.length,
    retry: false,
  })
  const items = list.data?.items
  return {
    items,
    defaults: useMemo(
      () =>
        new Set(
          (items ?? [])
            .filter((s) => !s.tracked)
            .slice(0, preselected)
            .map((s) => s.key),
        ),
      [items],
    ),
    asOf: list.data?.asOf ?? undefined,
    error: list.error,
    again: () => {
      list.refetch().catch(() => undefined)
    },
  }
}

// Rows of a list in the window. It never scrolls, so a longer list turns its pages.
export const listRows = 4

export function ListTurn({
  page,
  total,
  go,
}: {
  page: number
  total: number
  go: (page: number) => void
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  if (total <= listRows) return null
  const from = (page - 1) * listRows
  return (
    <div className="rk-add-pages">
      <span className="sub rk-num">
        {t('rkRange', { from: n(from + 1), to: n(Math.min(from + listRows, total)), total: n(total) })}
      </span>
      <Button
        variant="ghost"
        className="icon-only"
        icon="left"
        aria-label={t('pagerPrevious')}
        title={t('pagerPrevious')}
        disabled={page <= 1}
        onClick={() => go(page - 1)}
      />
      <Button
        variant="ghost"
        className="icon-only"
        icon="right"
        aria-label={t('pagerNext')}
        title={t('pagerNext')}
        disabled={from + listRows >= total}
        onClick={() => go(page + 1)}
      />
    </div>
  )
}

export function SuggestionList({
  value,
  chosen,
  toggle,
  openDomain,
}: {
  value: ReturnType<typeof useSuggestions>
  chosen: ReadonlySet<string>
  toggle: (key: string, on: boolean) => void
  openDomain: () => void
}) {
  const { t, locale, site } = usePage()
  const { items, asOf } = value
  const [page, setPage] = useState(1)
  if (value.error)
    return (
      <div className="rk-add-list empty">
        <Notice
          tone="red"
          alert
          title={t('rkSuggestFailed')}
          action={
            <Button icon="refresh" onClick={value.again}>
              {t('retry')}
            </Button>
          }
        />
      </div>
    )
  if (!items)
    return (
      <div className="rk-add-list empty">
        <Loading label={t('loading')} />
      </div>
    )
  if (!items.length)
    return (
      <div className="rk-add-list empty">
        <div className="stack compact">
          <strong>{t('rkSuggestEmpty', { domain: site.domain })}</strong>
          <span className="sub">{t('rkSuggestEmptyText')}</span>
          <div>
            <Button onClick={openDomain}>{t('rkSuggestOpen')}</Button>
          </div>
        </div>
      </div>
    )
  const tracked = items.filter((s) => s.tracked).length
  if (tracked === items.length)
    return (
      <div className="rk-add-list empty">
        <span className="sub">{t('rkSuggestAll', { total: items.length })}</span>
      </div>
    )
  const clicks = (s: Suggestion) => (
    <span className={'rk-num' + (s.traffic === null ? ' rk-nil' : '')}>
      <span className="sr">{t('rkSuggestClicks')} </span>
      {s.traffic === null ? '–' : Math.round(s.traffic).toLocaleString(locale)}
    </span>
  )
  return (
    <>
      <div className="rk-add-list">
        <p className="rk-add-summary sub rk-num" aria-live="polite">
          {t('rkSuggestSummary', { total: items.length, tracked, chosen: chosen.size })}
        </p>
        <ul aria-label={t('rkSuggestList')}>
          <li className="rk-add-head" aria-hidden="true">
            <span>{t('rkKeyword')}</span>
            <span>{t('rkPositionShort')}</span>
            <span className="rk-num">{t('rkSuggestClicks')}</span>
          </li>
          {items.slice((page - 1) * listRows, page * listRows).map((s) =>
            s.tracked ? (
              <li key={s.key} className="tracked">
                <span className="rk-add-done">
                  <Icon name="check" />
                  <span>{s.phrase}</span>
                </span>
                <span className="sub rk-add-mark">{t('rkAddAlready')}</span>
                {clicks(s)}
              </li>
            ) : (
              <li key={s.key}>
                <Check label={s.phrase} checked={chosen.has(s.key)} change={(on) => toggle(s.key, on)} />
                <span>
                  <span className="sr">{t('rkPositionShort')} </span>
                  {s.position}
                </span>
                {clicks(s)}
              </li>
            ),
          )}
        </ul>
        <ListTurn page={page} total={items.length} go={setPage} />
      </div>
      {asOf && (
        <span className="sub">
          {t('rkSuggestDate', {
            date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
              Date.parse(asOf),
            ),
          })}
        </span>
      )}
    </>
  )
}
