import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Check, Icon, Loading, Notice } from '@crawlfoundry/ui'
import { importLimit, type Market } from '@crawlfoundry/contracts/keywords'
import { marketKey } from '@crawlfoundry/contracts/domain-profile'
import { usePage } from './context.ts'
import { useProfileApi } from './domain-profile-api.ts'
import type { Rankings } from './rankings-data.ts'
import { suggestionsOf, type Suggestion } from './rankings-suggestions-data.ts'

// Keywords the website already ranks for, from the saved domain profile. Reading
// them is free and buys nothing.
const limit = 200
const preselected = 20

export function useSuggestions(r: Rankings, markets: Market[] | undefined) {
  const { client, site } = usePage()
  const api = useProfileApi()
  const market = markets?.[0]
  const key = market && marketKey({ ...market, device: 'desktop', location: null })
  const list = useQuery({
    queryKey: [...r.scope, 'suggestions', site.domain, key],
    queryFn: ({ signal }) =>
      api.entities(
        {
          domain: site.domain,
          kind: 'keyword',
          ...(key && { market: key }),
          sort: 'traffic',
          state: 'current',
          pageSize: limit,
        },
        signal,
      ),
    enabled: key !== undefined,
    retry: false,
  })
  const found = useMemo(() => suggestionsOf(list.data?.rows ?? []), [list.data])
  // Observed only when every chosen device is observed at this place.
  const marks = useQuery({
    queryKey: [...r.scope, 'suggestions-tracked', site.revision, markets, found.map((s) => s.key)],
    queryFn: async ({ signal }) => {
      const parts: string[][] = []
      for (let i = 0; i < found.length; i += importLimit)
        parts.push(found.slice(i, i + importLimit).map((s) => s.phrase))
      const each = await Promise.all(
        (markets ?? []).map(async (target) => {
          const answers = await Promise.all(
            parts.map((phrases) => client.lookupKeywords({ ...target, phrases }, signal)),
          )
          return answers.flatMap((a) => a.ids.map((id, i) => id !== null && a.tracked?.[i] === true))
        }),
      )
      return found.map((_, i) => each.every((tracked) => tracked[i] === true))
    },
    enabled: found.length > 0 && !!markets?.length,
    retry: false,
  })
  const items = useMemo(() => {
    if (!marks.data) return found.length ? undefined : []
    const all = found.map((s, i) => ({ ...s, tracked: marks.data[i] ?? false }))
    return [...all.filter((s) => !s.tracked), ...all.filter((s) => s.tracked)]
  }, [found, marks.data])
  return {
    items: list.data ? items : undefined,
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
    asOf:
      list.data?.rows.reduce((day, row) => (row.lastSeen > day ? row.lastSeen : day), '') || undefined,
    error: list.error ?? marks.error,
    again: () => {
      ;(list.isError ? list : marks).refetch().catch(() => undefined)
    },
  }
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
          {items.map((s) =>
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
