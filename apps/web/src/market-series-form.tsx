import { useState } from 'react'
import type { MarketSeries, QuoteMarketSeries } from '@crawlfoundry/contracts/market-series'
import { Button, Check, Field, Loading, Notice, Select } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem, useCommand, useDeadlines } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { validOffers } from './market-library-data.ts'
import { matchesPreview, selection, validSeries, type Target } from './market-series-data.ts'
import { SeriesReview, SeriesTarget } from './market-series-review.tsx'
import { MarketRows, validRows } from './market-series-rows.tsx'

export function SeriesForm({
  target,
  previous,
  busy,
  start,
  cancel,
}: {
  target: Target
  previous: MarketSeries | undefined
  busy: boolean
  start: (quote: MarketSeries) => void
  cancel: () => void
}) {
  const { t, client, site } = usePage()
  const [cadence, frequency] = useState<MarketSeries['cadence']>(previous?.cadence ?? 'weekly')
  const [runs, count] = useState(String(previous?.maximumRuns ?? 4))
  const [rows, limit] = useState(previous ? String(previous.rows) : '')
  const [date, schedule] = useState<string | null>(null)
  const [quote, preview] = useState<MarketSeries>()
  const { run, busy: checking, error, dismiss } = useCommand()
  const request = selection(target)
  const offers = useSiteQuery(['market-offers', request], async (signal) => {
    const data = await client.marketOffers(request, signal)
    if (
      !validOffers(data, request, site.workspaceId) ||
      (data.order && (data.order.domain !== request.domain || data.order.kind !== request.kind))
    )
      throw new RequestError('proxy')
    return data
  })
  const source = offers.data?.enabled ? offers.data.purchase : undefined
  const max = source?.maxRows
  const firstAt = date === null ? null : Date.parse(date + 'Z')
  useDeadlines(firstAt ? [firstAt] : [])
  const validTime = firstAt === null || firstAt > Date.now()
  const disabled = busy || checking
  const invalid = !validTime || (max !== undefined && !validRows(rows, max))
  function review() {
    if (!source || disabled || invalid || source.unavailable) return
    const input: QuoteMarketSeries = {
      selection: selection(target),
      maximumRuns: Number(runs),
      firstAt,
      cadence,
      ...(max && rows && { rows: Number(rows) }),
      ...(previous && { replace: { id: previous.id, version: previous.version } }),
    }
    run(async () => {
      const result = await client.previewMarketSeries(input)
      if (
        !validSeries(result, site.workspaceId) ||
        !matchesPreview(result, input) ||
        result.host !== source.host ||
        result.simulated !== source.simulated ||
        !!result.pricing !== !!source.direct ||
        (max !== undefined && result.rows > max)
      )
        throw new RequestError('proxy')
      return result
    }, preview)
  }
  const reasons = {
    area: 'mlNoArea',
    device: 'mlDesktop',
    domain: 'mlNoWww',
    period: 'mlToday',
  } as const
  if (
    quote &&
    source &&
    !source.unavailable &&
    source.simulated === quote.simulated &&
    source.host === quote.host &&
    !!source.direct === !!quote.pricing &&
    !offers.isError
  )
    return (
      <>
        <SeriesReview plan={quote} busy={busy} confirm={() => start(quote)} />
        <Button variant="ghost" disabled={busy} onClick={() => preview(undefined)}>
          {t('back')}
        </Button>
      </>
    )
  return (
    <>
      <SeriesTarget {...target} />
      {offers.isError ? (
        <LoadProblem
          error={offers.error}
          retry={() => {
            offers.refetch().catch(() => undefined)
          }}
        />
      ) : !offers.data ? (
        <Loading label={t('loading')} />
      ) : !source || source.unavailable ? (
        <Notice
          tone="neutral"
          title={t(source?.unavailable ? reasons[source.unavailable] : 'dsUnavailable')}
        />
      ) : (
        <>
          <p>{t('dsIntro')}</p>
          {previous && <Notice tone="amber" title={t('dsReplace')} />}
          <fieldset className="ko-options" disabled={disabled} onChange={dismiss}>
            <legend className="sr">{t('dsNew')}</legend>
            <div className="rc-inputs">
              <div className="field">
                <span>{t('rcCadence')}</span>
                <Select<MarketSeries['cadence']>
                  label={t('rcCadence')}
                  value={cadence}
                  options={[
                    { value: 'weekly', label: t('rcWeekly') },
                    { value: 'monthly', label: t('rcMonthly') },
                  ]}
                  change={frequency}
                />
              </div>
              <div className="field">
                <span>{t('rcRuns')}</span>
                <Select<string>
                  label={t('rcRuns')}
                  value={runs}
                  options={Array.from({ length: 11 }, (_, i) => ({
                    value: String(i + 2),
                    label: String(i + 2),
                  }))}
                  change={count}
                />
              </div>
            </div>
            {max !== undefined && (
              <MarketRows max={max} value={rows} change={limit} disabled={disabled} />
            )}
            <Check
              label={t('rcLater')}
              checked={date !== null}
              change={(later) => schedule(later ? '' : null)}
            />
            {date === null ? (
              <span className="sub">{t('rcNow')}</span>
            ) : (
              <>
                <Field type="datetime-local" label={t('rcStart')} value={date} change={schedule} />
                {!validTime && <Notice tone="amber" title={t('dsDateInvalid')} />}
              </>
            )}
          </fieldset>
          {!!error && (
            <Notice
              alert
              tone="amber"
              title={t(
                error instanceof RequestError && error.code === 'invalid_request'
                  ? 'dsInvalid'
                  : error instanceof RequestError && error.code === 'conflict'
                    ? 'dsChanged'
                    : errorLabel(error),
              )}
            />
          )}
          <Button
            disabled={disabled || invalid || offers.isFetching}
            icon={checking ? 'loading' : 'check'}
            onClick={review}
          >
            {t('dsPreview')}
          </Button>
        </>
      )}
      <Button variant="ghost" disabled={disabled} onClick={cancel}>
        {t('cancel')}
      </Button>
    </>
  )
}
