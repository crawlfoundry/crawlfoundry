import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Badge,
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Notice,
  Panel,
  Select,
  TextArea,
} from '@crawlfoundry/ui'
import type { Cents } from '@crawlfoundry/contracts/access'
import {
  AreaGridConfig,
  areaGridSizes,
  areaMaxKeywords,
  areaMaxRuns,
  areaCheckUnits,
  buildAreaPoints,
  gridPointCount,
  projectPoint,
  type AreaGridSize,
  type AreaMeasurement,
  type AreaQuote,
  type AreaSchedule,
  type AreaScheduleCommand,
} from '@crawlfoundry/contracts/documents'
import { Market } from '@crawlfoundry/contracts/keywords'
import { Cadence } from '@crawlfoundry/contracts/rank-campaigns'
import { parseAreaKeywords } from './area-data.ts'
import { errorLabel, RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { localTime } from './delimited.ts'
import { useExpired } from './evidence.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { euro, parseEurCents, usdCeiling } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { intervals, utc } from './series-cadence.tsx'
import { useSiteOptions } from './site-options.ts'
import type { Locale, Translate } from './messages.ts'

const marketOptions = Market.shape.market.options
const languageOptions = Market.shape.language.options
const stateBadge = {
  draft: ['arStateDraft', 'neutral'],
  active: ['rcActive', 'teal'],
  paused: ['rcPaused', 'neutral'],
  blocked: ['koBlocked', 'amber'],
  complete: ['arStateComplete', 'blue'],
  ended: ['rcEnded', 'neutral'],
} as const

// Area schedules accept up to seven digits before the decimal separator.
const areaCapCents = 999_999_999

function formatCentsInput(cents: number | null) {
  if (cents === null) return ''
  return (cents / 100).toFixed(2)
}

function gridLabel(grid: AreaGridSize, t: Translate) {
  return grid === 'ring9' ? t('arGridRing9') : t('arGridSquare', { size: grid, n: gridPointCount(grid) })
}

type FormState = {
  location: string
  market: Market['market']
  language: Market['language']
  lat: string
  lon: string
  radiusM: string
  grid: AreaGridSize
  keywords: string
  mobile: boolean
  desktop: boolean
  depth: 10 | 20 | 30 | 100
  cadence: Cadence
  runs: string
  start: string | null
  capPerRun: string
  capTotal: string
}

function initialForm(
  defaultMarket: Market['market'],
  defaultLanguage: Market['language'],
  schedule?: AreaSchedule,
  body?: AreaMeasurement,
): FormState {
  if (schedule) {
    return {
      location: schedule.config.location,
      market: schedule.config.market,
      language: schedule.config.language,
      lat: String(schedule.config.center.lat),
      lon: String(schedule.config.center.lon),
      radiusM: String(schedule.config.radiusM),
      grid: schedule.config.grid,
      keywords: schedule.config.keywords.join('\n'),
      mobile: schedule.config.devices.includes('mobile'),
      desktop: schedule.config.devices.includes('desktop'),
      depth: schedule.config.depth,
      cadence: schedule.cadence,
      runs: String(schedule.maximumRuns),
      start: schedule.firstAt === null ? null : localTime(schedule.firstAt),
      capPerRun: formatCentsInput(schedule.capPerRunCents),
      capTotal: formatCentsInput(schedule.capTotalCents),
    }
  }
  if (body) {
    const count = body.points.length
    const grid =
      areaGridSizes.find((preset) => gridPointCount(preset) === count && preset !== '3x3') ?? 'ring9'
    return {
      location: body.market.location,
      market: body.market.market,
      language: body.market.language,
      lat: String(body.center.lat),
      lon: String(body.center.lon),
      radiusM: String(Math.max(500, body.radiusM)),
      grid,
      keywords: body.phrase,
      mobile: body.market.device === 'mobile',
      desktop: body.market.device === 'desktop',
      depth: body.depth === 20 || body.depth === 30 ? body.depth : 10,
      cadence: 'weekly',
      runs: '4',
      start: null,
      capPerRun: '',
      capTotal: '',
    }
  }
  return {
    location: '',
    market: defaultMarket,
    language: defaultLanguage,
    lat: '52.51',
    lon: '13.4',
    radiusM: '2000',
    grid: 'ring9',
    keywords: '',
    mobile: true,
    desktop: false,
    depth: 10,
    cadence: 'weekly',
    runs: '4',
    start: null,
    capPerRun: '',
    capTotal: '',
  }
}

function GridPreview({
  center,
  radiusM,
  grid,
}: {
  center: { lat: number; lon: number }
  radiusM: number
  grid: AreaGridSize
}) {
  const { t } = usePage()
  const points = useMemo(() => buildAreaPoints(center, radiusM, grid), [center, radiusM, grid])
  const scale = 180 / radiusM
  const radius = points.length > 100 ? 4 : points.length > 40 ? 6 : 8
  return (
    <div className="ar-chart">
      <svg className="ar-map" viewBox="-210 -210 420 420" role="img" aria-label={t('arMap')}>
        <g className="ar-grid" aria-hidden="true">
          <circle r="180" />
          <circle r="90" strokeDasharray="4 5" />
          <path d="M-180 0h360M0 -180v360" strokeDasharray="4 5" />
          <text y="-192">N</text>
        </g>
        {points.map((pt, i) => {
          const { east, north } = projectPoint(center, pt)
          return (
            <circle
              key={`${pt.lat},${pt.lon}`}
              cx={east * scale}
              cy={-north * scale}
              r={radius}
              className={i === 0 ? 'ar-first' : 'ar-ten'}
              fill="currentColor"
              fillOpacity="0.22"
              stroke="currentColor"
              strokeWidth="1.5"
            />
          )
        })}
      </svg>
      <div className="sub">{t('arProjection')}</div>
    </div>
  )
}

function useAreaConsent(quote: AreaQuote | undefined) {
  const [accepted, accept] = useState<string>()
  const expired = useExpired(quote?.validUntil ?? Infinity)
  return {
    confirmed: Boolean(accepted && accepted === quote?.offerId && !expired),
    setConfirmed: (checked: boolean) => accept(checked && !expired ? quote?.offerId : undefined),
  }
}

function QuoteSummary({ quote, locale }: { quote: AreaQuote; locale: Locale }) {
  const { t, linked } = usePage()
  // The hold per run in euros, with the margin. The balance pays at most this.
  const held = linked ? quote.availability?.budget?.maximumCents : undefined
  if (!quote.priced) {
    return <Notice tone="amber" title={t('arReasonRates')} description={t('arRatesMissing')} />
  }
  const perCheck =
    quote.externalUsd !== null && held === undefined
      ? usdCeiling(quote.externalUsd, locale)
      : euro(held ?? quote.maximumCents ?? 0, locale)
  const totalAmount =
    quote.totalExternalUsd !== null && held === undefined
      ? usdCeiling(quote.totalExternalUsd, locale)
      : euro(held === undefined ? (quote.totalCents ?? 0) : held * quote.maximumRuns, locale)
  return (
    <div className="ko-price stack compact">
      {quote.simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
      <div className="feature-row split">
        <span>{t('arPerRunLabel')}</span>
        <strong>{perCheck}</strong>
      </div>
      <div className="feature-row split">
        <span>
          <strong>{t('arTotalLabel')}</strong> · {t('rcChecks', { count: quote.maximumRuns })}
        </span>
        <strong className="ko-amount">{totalAmount}</strong>
      </div>
      {quote.externalUsd !== null && (
        <div className="sub">{t(held === undefined ? 'odRounding' : 'cnPaidBalance')}</div>
      )}
      {quote.availability && quote.availability.availableCents !== null && (
        <div className="feature-row split">
          <span>{t('arBalance')}</span>
          <span>{euro(quote.availability.availableCents, locale)}</span>
        </div>
      )}
      {quote.reason && (
        <OwnLimit
          needed={
            quote.reason === 'rates'
              ? undefined
              : (quote.availability?.budget?.maximumCents ?? quote.maximumCents ?? undefined)
          }
          available={quote.availability?.availableCents}
        >
          <Notice
            alert
            tone="amber"
            title={t(
              quote.reason === 'budget'
                ? 'arReasonBudget'
                : quote.reason === 'balance'
                  ? 'arReasonBalance'
                  : 'arReasonRates',
            )}
          />
        </OwnLimit>
      )}
      <RunHints quote={quote} locale={locale} />
      {quote.simulated && <span className="sub">{t('koSimulation')}</span>}
    </div>
  )
}

function RunHints({ quote, locale }: { quote: AreaQuote; locale: Locale }) {
  const { t } = usePage()
  if (!quote.start || quote.reason) return null
  const { startsAt, tight, batches } = quote.start
  const cloud = quote.channel === 'cloud'
  const hints = [
    startsAt !== null &&
      t('arStartsLater', {
        time: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(startsAt),
      }),
    tight && t(cloud ? 'arTightCloud' : quote.channel === 'connect' ? 'arTight' : 'arTightOwn'),
    batches > 1 && t(cloud ? 'arPauseCloud' : 'arPauseSent'),
  ].filter((hint) => hint !== false)
  return hints.map((hint) => (
    <div key={hint} className="sub">
      {hint}
    </div>
  ))
}

export function AreaSetupDialog({
  schedule,
  fromBody,
  close,
  saved,
}: {
  schedule?: AreaSchedule | undefined
  fromBody?: AreaMeasurement | undefined
  close: () => void
  saved: () => void
}) {
  const { t, locale, client, site, generation } = usePage()
  const queries = useQueryClient()
  const options = useSiteOptions()
  const defaults = options.data
  const [form, setForm] = useState<FormState>(() =>
    initialForm(defaults?.market ?? 'DE', defaults?.language ?? 'de', schedule, fromBody),
  )
  const [quote, setQuote] = useState<AreaQuote>()
  const { confirmed, setConfirmed } = useAreaConsent(quote)
  const [validationError, setValidationError] = useState<string>()
  const [quoting, setQuoting] = useState(false)
  const { pending, run, problem, clear, retryable } = useCommand()

  const parsedKeywords = useMemo(() => parseAreaKeywords(form.keywords), [form.keywords])

  function buildPayload():
    | {
        ok: true
        config: AreaGridConfig
        cadence: Cadence
        maximumRuns: number
        firstAt: number | null
        capPerRunCents: Cents | null
        capTotalCents: Cents | null
      }
    | { ok: false; message: string } {
    const lat = Number(form.lat.replaceAll(',', '.'))
    const lon = Number(form.lon.replaceAll(',', '.'))
    const radiusM = Number(form.radiusM)
    const runs = Number(form.runs)
    const devices: ('mobile' | 'desktop')[] = [
      ...(form.mobile ? (['mobile'] as const) : []),
      ...(form.desktop ? (['desktop'] as const) : []),
    ]
    const cfg = AreaGridConfig.safeParse({
      location: form.location,
      market: form.market,
      language: form.language,
      engine: 'google',
      center: { lat, lon },
      radiusM,
      grid: form.grid,
      keywords: parsedKeywords,
      devices,
      depth: form.depth,
    })
    if (!cfg.success || !Number.isInteger(runs) || runs < 1 || runs > areaMaxRuns) {
      return { ok: false, message: t('arInvalidGridInput') }
    }
    const capPerRunCents = parseEurCents(form.capPerRun, areaCapCents)
    const capTotalCents = parseEurCents(form.capTotal, areaCapCents)
    if (
      (form.capPerRun.trim() && capPerRunCents === null) ||
      (form.capTotal.trim() && capTotalCents === null) ||
      (capPerRunCents !== null && capTotalCents !== null && capTotalCents < capPerRunCents)
    ) {
      return { ok: false, message: t('arInvalidCaps') }
    }
    let firstAt: number | null = null
    if (form.start !== null) {
      const time = Date.parse(form.start)
      if (!form.start.trim() || Number.isNaN(time) || time < Date.now() - 60000) {
        return { ok: false, message: t('rcStartInvalid') }
      }
      firstAt = time
    }
    return {
      ok: true,
      config: cfg.data,
      cadence: form.cadence,
      maximumRuns: runs,
      firstAt,
      capPerRunCents,
      capTotalCents,
    }
  }

  const previewCenter = useMemo(() => {
    const lat = Number(form.lat.replaceAll(',', '.'))
    const lon = Number(form.lon.replaceAll(',', '.'))
    const radiusM = Number(form.radiusM)
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !Number.isInteger(radiusM) ||
      lat < -80 ||
      lat > 80 ||
      lon < -180 ||
      lon >= 180 ||
      radiusM < 500 ||
      radiusM > 100000
    )
      return null
    return { center: { lat, lon }, radiusM }
  }, [form.lat, form.lon, form.radiusM])

  function invalidate() {
    const scope = ['feature', generation, site.workspaceId, site.accessRevision, site.revision]
    queries.invalidateQueries({ queryKey: [...scope, 'area-schedules'] }).catch(() => undefined)
  }

  function mutateForm(next: Partial<FormState>) {
    setForm((prev) => ({ ...prev, ...next }))
    setQuote(undefined)
    setConfirmed(false)
    setValidationError(undefined)
    clear()
  }

  async function requestPreview() {
    const built = buildPayload()
    if (!built.ok) {
      setValidationError(built.message)
      return
    }
    setValidationError(undefined)
    setConfirmed(false)
    setQuoting(true)
    try {
      const result = await client.previewAreaSchedule({
        config: built.config,
        cadence: built.cadence,
        maximumRuns: built.maximumRuns,
        firstAt: built.firstAt,
        capPerRunCents: built.capPerRunCents,
        capTotalCents: built.capTotalCents,
      })
      setQuote(result)
    } catch (error) {
      setValidationError(t(errorLabel(error)))
    } finally {
      setQuoting(false)
    }
  }

  function submitCommand(activate: boolean) {
    const built = buildPayload()
    if (!built.ok) {
      setValidationError(built.message)
      return
    }
    if (
      activate &&
      (!quote ||
        !quote.priced ||
        !quote.offerId ||
        !quote.validUntil ||
        quote.validUntil <= Date.now() ||
        quote.reason !== null ||
        quote.priceVersion === null ||
        quote.maximumCents === null ||
        quote.totalCents === null ||
        !confirmed)
    ) {
      setValidationError(t('arInvalidCaps'))
      return
    }
    setValidationError(undefined)
    run(async () => {
      const saveCmd: AreaScheduleCommand = {
        action: 'save',
        ...(schedule ? { id: schedule.id, version: schedule.version } : {}),
        config: built.config,
        cadence: built.cadence,
        maximumRuns: built.maximumRuns,
        firstAt: built.firstAt,
        capPerRunCents: built.capPerRunCents,
        capTotalCents: built.capTotalCents,
      }
      const res = await client.changeAreaSchedule(saveCmd)
      const current = res.item
      if (!current) throw new RequestError('conflict')
      if (
        activate &&
        quote &&
        quote.priceVersion !== null &&
        quote.maximumCents !== null &&
        quote.totalCents !== null
      ) {
        const activated = await client.changeAreaSchedule({
          action: 'activate',
          offerId: quote.offerId,
          id: current.id,
          version: current.version,
          maximumRuns: built.maximumRuns,
          firstAt: built.firstAt,
          priceVersion: quote.priceVersion,
          maximumCents: quote.maximumCents,
          totalCents: quote.totalCents,
          externalUsd: quote.externalUsd,
          totalExternalUsd: quote.totalExternalUsd,
          confirmed: true,
        })
        if (!activated.item) throw new RequestError('conflict')
      }
      invalidate()
      return current.id
    }, saved)
  }

  const busy = pending || quoting
  const devices: ('mobile' | 'desktop')[] = [
    ...(form.mobile ? (['mobile'] as const) : []),
    ...(form.desktop ? (['desktop'] as const) : []),
  ]
  const units =
    parsedKeywords.length && devices.length
      ? areaCheckUnits({ grid: form.grid, keywords: parsedKeywords, devices })
      : gridPointCount(form.grid) * Math.max(1, parsedKeywords.length) * Math.max(1, devices.length)

  return (
    <Dialog
      title={t(schedule ? 'arSetupEdit' : 'arSetupNew')}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
      dismissible={!busy}
    >
      <div className="stack compact rc-form">
        <fieldset className="stack compact" disabled={busy || retryable}>
          <legend className="sr">{t('arSetupNew')}</legend>
          <Field
            type="text"
            label={t('arSetupTitle')}
            maxLength={64}
            value={form.location}
            change={(location) => mutateForm({ location })}
          />
          <div className="rc-inputs">
            <Field
              type="text"
              label={t('arLat')}
              value={form.lat}
              change={(lat) => mutateForm({ lat })}
            />
            <Field
              type="text"
              label={t('arLon')}
              value={form.lon}
              change={(lon) => mutateForm({ lon })}
            />
          </div>
          <div className="rc-inputs">
            <Field
              type="text"
              label={t('arRadiusMeters')}
              value={form.radiusM}
              change={(radiusM) => mutateForm({ radiusM })}
            />
            <Select<AreaGridSize>
              label={t('arGridSize')}
              value={form.grid}
              options={areaGridSizes.map((value) => ({ value, label: gridLabel(value, t) }))}
              change={(grid) => mutateForm({ grid })}
            />
          </div>
          <div className="rc-inputs">
            <Select<Market['market']>
              label={t('kwMarket')}
              value={form.market}
              options={marketOptions.map((value) => ({ value, label: value }))}
              change={(market) => mutateForm({ market })}
            />
            <Select<Market['language']>
              label={t('kwLanguage')}
              value={form.language}
              options={languageOptions.map((value) => ({ value, label: value }))}
              change={(language) => mutateForm({ language })}
            />
          </div>
          <div className="feature-row split">
            <div className="feature-row">
              <Check
                label={t('kwMobile')}
                checked={form.mobile}
                change={(mobile) => mutateForm({ mobile })}
              />
              <Check
                label={t('kwDesktop')}
                checked={form.desktop}
                change={(desktop) => mutateForm({ desktop })}
              />
            </div>
            <Select<string>
              label={t('kwDepth')}
              value={String(form.depth)}
              options={[
                { value: '10', label: t('arDepthTop10') },
                { value: '20', label: 'Top 20' },
                { value: '30', label: 'Top 30' },
                ...(schedule?.config.depth === 100 ? [{ value: '100', label: t('arDepthTop100') }] : []),
              ]}
              change={(val) => mutateForm({ depth: Number(val) as FormState['depth'] })}
            />
          </div>
          <TextArea
            rows={4}
            label={`${t('arKeywords')} (${t('arKeywordsCount', { n: parsedKeywords.length })})`}
            placeholder="z. B. gärtnerei, blumenladen"
            value={form.keywords}
            change={(keywords) => mutateForm({ keywords })}
          />
          {parsedKeywords.length > areaMaxKeywords && (
            <Notice alert tone="amber" title={t('arInvalidGridInput')} />
          )}
          <div className="sub">
            {t('arUnitsCount', {
              units,
              points: gridPointCount(form.grid),
              keywords: Math.max(1, parsedKeywords.length),
              devices: Math.max(1, devices.length),
            })}
          </div>
          {previewCenter && (
            <GridPreview
              center={previewCenter.center}
              radiusM={previewCenter.radiusM}
              grid={form.grid}
            />
          )}
          <div className="rc-inputs">
            <Select<Cadence>
              label={t('rcCadence')}
              value={form.cadence}
              options={Cadence.options.map((value) => ({ value, label: t(intervals[value]) }))}
              change={(cadence) => mutateForm({ cadence })}
            />
            <Field
              type="text"
              label={t('rcRuns')}
              value={form.runs}
              change={(runs) => mutateForm({ runs })}
            />
          </div>
          <div className="rc-inputs">
            <Field
              type="text"
              label={t('arCapPerRun')}
              placeholder="z. B. 10.00"
              value={form.capPerRun}
              change={(capPerRun) => mutateForm({ capPerRun })}
            />
            <Field
              type="text"
              label={t('arCapTotal')}
              placeholder="z. B. 40.00"
              value={form.capTotal}
              change={(capTotal) => mutateForm({ capTotal })}
            />
          </div>
          <Check
            label={t('rcLater')}
            checked={form.start !== null}
            change={(later) => mutateForm({ start: later ? '' : null })}
          />
          {form.start !== null && (
            <Field
              type="datetime-local"
              label={t('rcStart')}
              value={form.start}
              change={(start) => mutateForm({ start })}
            />
          )}
        </fieldset>

        {quote && <QuoteSummary quote={quote} locale={locale} />}
        {quote?.priced && quote.reason === null && (
          <Check
            label={t('arConfirmConsent')}
            checked={confirmed}
            change={(checked) => setConfirmed(checked)}
          />
        )}
        {validationError && <Notice alert tone="amber" title={validationError} />}
        {problem}

        <div className="feature-row split">
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <div className="feature-row">
            <Button
              disabled={busy}
              onClick={() => {
                requestPreview().catch(() => undefined)
              }}
            >
              {t(quoting ? 'loading' : 'arPricePreview')}
            </Button>
            {!retryable && (
              <Button disabled={busy} onClick={() => submitCommand(false)}>
                {t('arSaveDraft')}
              </Button>
            )}
            {quote?.priced && quote.reason === null && !retryable && (
              <Button
                variant="primary"
                disabled={busy || !confirmed}
                onClick={() => submitCommand(true)}
              >
                {t(quote.simulated ? 'rcTest' : 'rcActivate')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

function ResumeAreaDialog({
  schedule,
  close,
  updated,
}: {
  schedule: AreaSchedule
  close: () => void
  updated: () => void
}) {
  const { t, locale, client, generation, site } = usePage()
  // Only reopening the dialog may request another offer. Site revision changes
  // must not replace the terms while the operator is reviewing them.
  const quoteQuery = useQuery({
    queryKey: [
      'area-resume-quote',
      generation,
      site.workspaceId,
      site.accessRevision,
      schedule.id,
      schedule.version,
    ],
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: () =>
      client.previewAreaSchedule({
        resume: { id: schedule.id, version: schedule.version },
        config: schedule.config,
        cadence: schedule.cadence,
        maximumRuns: schedule.maximumRuns,
        capPerRunCents: schedule.capPerRunCents,
        capTotalCents: schedule.capTotalCents,
      }),
  })
  const { confirmed, setConfirmed } = useAreaConsent(quoteQuery.data)
  const { pending, run, problem } = useCommand()

  function resume() {
    const q = quoteQuery.data
    if (
      !q?.priced ||
      !q.offerId ||
      !q.validUntil ||
      q.validUntil <= Date.now() ||
      q.reason !== null ||
      q.priceVersion === null ||
      q.maximumCents === null ||
      q.totalCents === null ||
      !confirmed
    )
      return
    const now = Date.now()
    const stepMs = schedule.cadence === 'daily' ? 86400000 : 7 * 86400000
    const first = schedule.firstAt ?? now
    const resumeAt =
      schedule.cadence === 'monthly'
        ? (() => {
            const base = new Date(first)
            const today = new Date(now)
            const diff =
              (today.getUTCFullYear() - base.getUTCFullYear()) * 12 +
              (today.getUTCMonth() - base.getUTCMonth())
            const cand = new Date(base)
            cand.setUTCMonth(base.getUTCMonth() + diff)
            if (cand.getTime() <= now) cand.setUTCMonth(base.getUTCMonth() + diff + 1)
            return cand.getTime()
          })()
        : first > now
          ? first
          : first + (Math.floor((now - first) / stepMs) + 1) * stepMs

    run(async () => {
      await client.changeAreaSchedule({
        action: 'resume',
        offerId: q.offerId,
        id: schedule.id,
        version: schedule.version,
        resumeAt,
        maximumRuns: schedule.maximumRuns,
        priceVersion: q.priceVersion!,
        maximumCents: q.maximumCents!,
        totalCents: q.totalCents!,
        externalUsd: q.externalUsd,
        totalExternalUsd: q.totalExternalUsd,
        confirmed: true,
      })
      return schedule.id
    }, updated)
  }

  return (
    <Dialog title={t('arResumeAction')} closeLabel={t('close')} close={close} dismissible={!pending}>
      <div className="stack compact">
        <strong>{schedule.config.location}</strong>
        <ResultPanel query={quoteQuery}>
          {(q) => (
            <>
              <QuoteSummary quote={q} locale={locale} />
              {q.priced && q.reason === null && (
                <Check label={t('arConfirmConsent')} checked={confirmed} change={setConfirmed} />
              )}
            </>
          )}
        </ResultPanel>
        {problem}
        <div className="actions end">
          <Button variant="ghost" disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={pending || !confirmed || !quoteQuery.data?.priced || !!quoteQuery.data.reason}
            onClick={resume}
          >
            {t('arResumeAction')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export function AreaSchedules({ onEdit }: { onEdit: (schedule: AreaSchedule) => void }) {
  const { t, locale, site, client, generation } = usePage()
  const options = useSiteOptions()
  const canManage =
    site.canStart &&
    options.isSuccess &&
    options.data.workspaceId === site.workspaceId &&
    options.data.canManage
  const [page, setPage] = useState(1)
  const [resuming, setResuming] = useState<AreaSchedule>()
  const queries = useQueryClient()
  const query = useSiteQuery(
    ['area-schedules', page],
    async (signal) => {
      const data = await client.areaSchedules(page, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    Boolean(canManage),
  )
  const { pending, run, problem } = useCommand()

  if (!canManage || (!query.isError && !query.data?.items.length && page === 1)) return null

  function invalidate() {
    const scope = ['feature', generation, site.workspaceId, site.accessRevision, site.revision]
    queries.invalidateQueries({ queryKey: [...scope, 'area-schedules'] }).catch(() => undefined)
  }

  function quickAction(action: 'pause' | 'end' | 'delete', row: AreaSchedule) {
    run(
      async () => {
        await client.changeAreaSchedule({ action, id: row.id, version: row.version })
        invalidate()
        return row.id
      },
      () => undefined,
    )
  }

  const formatCaps = (row: AreaSchedule) => {
    const parts: string[] = []
    if (row.capPerRunCents !== null)
      parts.push(`${t('arPerRunLabel')}: ${euro(row.capPerRunCents, locale)}`)
    if (row.capTotalCents !== null)
      parts.push(`${t('arTotalLabel')}: ${euro(row.capTotalCents, locale)}`)
    return parts.length ? parts.join(' · ') : '–'
  }

  return (
    <Panel title={t('arSchedules')} className="table-panel">
      {problem}
      {resuming && (
        <ResumeAreaDialog
          schedule={resuming}
          close={() => setResuming(undefined)}
          updated={() => {
            setResuming(undefined)
            invalidate()
          }}
        />
      )}
      <ResultPanel query={query}>
        {({ items }) => (
          <DataTable
            caption={t('arSchedules')}
            rows={items}
            identify={(row) => row.id}
            empty={null}
            columns={[
              {
                id: 'location',
                title: t('arSetupTitle'),
                mobile: true,
                display: (row) => (
                  <div>
                    <strong>
                      <bdi>{row.config.location}</bdi>
                    </strong>
                    <div className="sub">
                      {gridLabel(row.config.grid, t)} · {row.config.radiusM.toLocaleString(locale)} m ·{' '}
                      {row.config.keywords.length} Keywords
                    </div>
                  </div>
                ),
              },
              {
                id: 'cadence',
                title: t('rcCadence'),
                display: (row) => (
                  <div>
                    <span>
                      {t(intervals[row.cadence])} · {row.admitted}/{row.maximumRuns}
                    </span>
                    {row.nextAt && <div className="sub">{utc(row.nextAt, locale)}</div>}
                  </div>
                ),
              },
              {
                id: 'caps',
                title: t('arCapSummary'),
                display: (row) => formatCaps(row),
              },
              {
                id: 'state',
                title: t('status'),
                mobile: true,
                display: (row) => {
                  const [label, tone] = stateBadge[row.state]
                  return <Badge tone={tone}>{t(label)}</Badge>
                },
              },
              {
                id: 'actions',
                title: t('arActions'),
                mobile: true,
                display: (row) => (
                  <div className="feature-row">
                    {row.running && (
                      <span className="sub">
                        {row.running.until === null
                          ? t('arRunning')
                          : t('arCollecting', { time: displayDate(row.running.until, locale) })}
                      </span>
                    )}
                    {row.canEdit && (
                      <Button variant="link" disabled={pending} onClick={() => onEdit(row)}>
                        {t('arEditAction')}
                      </Button>
                    )}
                    {row.state === 'active' && (
                      <Button
                        variant="link"
                        disabled={pending}
                        onClick={() => quickAction('pause', row)}
                      >
                        {t('arPauseAction')}
                      </Button>
                    )}
                    {(row.state === 'paused' || row.state === 'blocked') && row.canResume && (
                      <Button variant="link" disabled={pending} onClick={() => setResuming(row)}>
                        {t('arResumeAction')}
                      </Button>
                    )}
                    {row.state !== 'ended' && row.state !== 'complete' && (
                      <Button variant="link" disabled={pending} onClick={() => quickAction('end', row)}>
                        {t('arEndAction')}
                      </Button>
                    )}
                    {!row.running &&
                      (row.state === 'draft' ||
                        row.state === 'ended' ||
                        (row.admitted === 0 && row.state !== 'active')) && (
                        <Button
                          variant="link"
                          disabled={pending}
                          onClick={() => quickAction('delete', row)}
                        >
                          {t('arDeleteAction')}
                        </Button>
                      )}
                  </div>
                ),
              },
            ]}
          />
        )}
      </ResultPanel>
      {query.data && (query.data.total > 30 || page > 1) && (
        <div className="actions end feature-pad">
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
            {t('kwEarlier')}
          </Button>
          <Button disabled={page * 30 >= query.data.total} onClick={() => setPage(page + 1)}>
            {t('kwMore')}
          </Button>
        </div>
      )}
    </Panel>
  )
}
