import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Field, Notice, Select, TextArea } from '@crawlfoundry/ui'
import {
  AreaGridConfig,
  areaGridSizes,
  areaMaxKeywords,
  areaMaxRuns,
  buildAreaPoints,
  gridPointCount,
  hasOperator,
  mapsDepth,
  projectPoint,
  type AreaGridSize,
  type AreaMeasurement,
  type AreaQuote,
  type AreaSchedule,
  type AreaScheduleCommand,
  type LocalBusiness,
  type MapsBusiness,
  type MapsMeasurement,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import { Market, normalize } from '@crawlfoundry/contracts/keywords'
import { Cadence } from '@crawlfoundry/contracts/rank-campaigns'
import { parseAreaKeywords } from './area-data.ts'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { localTime } from './delimited.ts'
import { useCommand } from './feature-state.tsx'
import { areaAmounts } from './area-quote-data.ts'
import { AreaQuoteView, useAreaConsent } from './area-quote.tsx'
import { BusinessDialog, useBusinesses } from './maps-business.tsx'
import { parseEurCents } from './order-money.tsx'
import { intervals } from './series-cadence.tsx'
import { useSiteOptions } from './site-options.ts'
import type { Cents } from '@crawlfoundry/contracts/access'
import type { Translate } from './messages.ts'

const marketOptions = Market.shape.market.options
const languageOptions = Market.shape.language.options

// Area schedules accept up to seven digits before the decimal separator.
const areaCapCents = 999_999_999

function formatCentsInput(cents: number | null) {
  if (cents === null) return ''
  return (cents / 100).toFixed(2)
}

export function gridLabel(grid: AreaGridSize, t: Translate) {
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
  business: MapsBusiness | null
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
  body?: AreaMeasurement | MapsMeasurement,
  maps = false,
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
      business: schedule.config.business ?? null,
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
      body.kind === 'mapsMeasurement'
        ? body.grid
        : (areaGridSizes.find((preset) => gridPointCount(preset) === count && preset !== '3x3') ??
          'ring9')
    return {
      location: body.market.location,
      market: body.market.market,
      language: body.market.language,
      lat: String(body.center.lat),
      lon: String(body.center.lon),
      radiusM: String(Math.max(500, body.radiusM)),
      grid,
      business: body.kind === 'mapsMeasurement' ? body.business : null,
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
    // A Maps grid is placed around the chosen business.
    lat: maps ? '' : '52.51',
    lon: maps ? '' : '13.4',
    radiusM: '2000',
    grid: maps ? '5x5' : 'ring9',
    business: null,
    keywords: '',
    mobile: true,
    desktop: false,
    depth: maps ? mapsDepth : 10,
    cadence: 'weekly',
    runs: '4',
    start: null,
    capPerRun: '',
    capTotal: '',
  }
}

// An empty field is no coordinate. Number('') would read it as zero.
const coordinate = (text: string) => (text.trim() ? Number(text.replaceAll(',', '.')) : NaN)

// The town at the end of an address names the area. It stays editable.
function placeOf({ name, address }: Pick<LocalBusiness, 'name' | 'address'>) {
  const parts = address?.split(',') ?? []
  const numbered = parts.findLast((part) => /\d{4,5}\s+\p{L}/u.test(part))
  const town = numbered?.replace(/^.*?\d{4,5}\s+/u, '').trim()
  return (town && town.length > 1 ? town : name).slice(0, 64)
}

// Opens by itself when the chosen business has no usable position. It never closes by
// itself, otherwise the field would vanish while its value is being typed.
function Advanced({ open, children }: { open: boolean; children: ReactNode }) {
  const { t } = usePage()
  const box = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (open && box.current) box.current.open = true
  }, [open])
  return (
    <details className="am-more" ref={box}>
      <summary>{t('amMoreSettings')}</summary>
      <div className="stack compact">{children}</div>
    </details>
  )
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

// An empty field counts as one, so the form shows the size of a grid from the start.
function lookups(form: FormState, phrases: readonly string[]) {
  const points = gridPointCount(form.grid)
  const keywords = Math.max(1, phrases.length)
  const devices = Math.max(1, Number(form.mobile) + Number(form.desktop))
  return { units: points * keywords * devices, points, keywords, devices }
}

function BusinessRow({ business, choose }: { business: FormState['business']; choose: () => void }) {
  const { t } = usePage()
  return (
    <div className="feature-row split am-business">
      <div>
        <span className="sub">{t('amBusiness')}</span>
        <strong>
          <bdi>{business?.name ?? t('amNoBusiness')}</bdi>
        </strong>
      </div>
      <Button variant={business ? 'plain' : 'primary'} icon="search" onClick={choose}>
        {t(business ? 'amChange' : 'amChoose')}
      </Button>
    </div>
  )
}

// A plan or measurement can name a business that was removed since. One chosen in this
// dialog is always saved.
function useSavedBusiness(business: FormState['business']) {
  const { t } = usePage()
  const [opened] = useState(business)
  const { data } = useBusinesses(opened !== null)
  if (!opened || business !== opened || !data || data.items.some(({ id }) => id === opened.id))
    return { business, gone: null }
  return {
    business: null,
    gone: <Notice tone="amber" title={t('amBusinessGone', { name: opened.name })} />,
  }
}

export function AreaSetupDialog({
  surface,
  listings = [],
  schedule,
  fromBody,
  close,
  saved,
}: {
  surface?: 'maps'
  // Listings of the open measurement, offered as businesses without a purchase.
  listings?: readonly MapsPlace[]
  schedule?: AreaSchedule | undefined
  fromBody?: AreaMeasurement | MapsMeasurement | undefined
  close: () => void
  saved: () => void
}) {
  const { t, locale, client, site, generation, linked } = usePage()
  // An existing schedule keeps what it measures, whichever tab it is opened from.
  const maps = schedule ? schedule.config.surface === 'maps' : surface === 'maps'
  const queries = useQueryClient()
  const options = useSiteOptions()
  const defaults = options.data
  const [form, setForm] = useState<FormState>(() =>
    initialForm(defaults?.market ?? 'DE', defaults?.language ?? 'de', schedule, fromBody, maps),
  )
  const [choosing, setChoosing] = useState(false)
  // The name of the area follows the chosen business until someone types another one.
  const [named, setNamed] = useState(false)
  const { business, gone } = useSavedBusiness(form.business)
  // A repeated attempt changes the draft it already saved and never adds another one.
  const stored = useRef(schedule && { id: schedule.id, version: schedule.version })
  const [quote, setQuote] = useState<AreaQuote>()
  const { confirmed, setConfirmed, expired } = useAreaConsent(quote)
  const [validationError, setValidationError] = useState<string>()
  const [quoting, setQuoting] = useState(false)
  const { pending, run, problem, clear, retryable } = useCommand()

  // New input is stored in one form of its umlauts. A phrase already measured stays
  // as it is, otherwise its series would end.
  const parsedKeywords = useMemo(() => {
    const kept = new Set(schedule?.config.keywords ?? (fromBody ? [fromBody.phrase] : []))
    return parseAreaKeywords(form.keywords).map((phrase) =>
      kept.has(phrase) ? phrase : phrase.normalize('NFC'),
    )
  }, [form.keywords, schedule, fromBody])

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
    const lat = coordinate(form.lat)
    const lon = coordinate(form.lon)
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
      ...(maps && { surface: 'maps', business: business ?? undefined }),
    })
    if (maps && !business) return { ok: false, message: t('amNeedsBusiness') }
    const phrase = parsedKeywords.find((value) => hasOperator(normalize(value)))
    if (phrase) return { ok: false, message: t('arOperator', { phrase }) }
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
    const lat = coordinate(form.lat)
    const lon = coordinate(form.lon)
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
        ...stored.current,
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
      stored.current = { id: current.id, version: current.version }
      invalidate()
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

  function pickBusiness({ id, cid, placeId, name, address, position }: LocalBusiness) {
    setChoosing(false)
    const other = form.business?.id !== id
    const follows = !form.location.trim() || (other && !named)
    mutateForm({
      business: { id, cid, placeId, name },
      ...(follows && { location: placeOf({ name, address }) }),
      // The position of another business would be measured and paid at the wrong place.
      ...((other || !form.lat.trim() || !form.lon.trim()) && {
        lat: position ? String(position.lat) : other ? '' : form.lat,
        lon: position ? String(position.lon) : other ? '' : form.lon,
      }),
    })
  }

  const busy = pending || quoting
  const buyable = quote?.priced && quote.reason === null && !expired
  const { run: price, total } = quote ? areaAmounts(quote, linked, locale) : {}
  const count = lookups(form, parsedKeywords)

  const coordinates = (
    <div className="rc-inputs">
      <Field type="text" label={t('arLat')} value={form.lat} change={(lat) => mutateForm({ lat })} />
      <Field type="text" label={t('arLon')} value={form.lon} change={(lon) => mutateForm({ lon })} />
    </div>
  )
  const technical = (
    <>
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
        {!maps && (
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
        )}
      </div>
    </>
  )
  const caps = (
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
  )

  // One window at a time: the choice of a business replaces the form, which keeps its input.
  if (choosing)
    return (
      <BusinessDialog
        market={form.market}
        language={form.language}
        listings={listings}
        close={() => setChoosing(false)}
        pick={pickBusiness}
        removed={(id) => {
          if (form.business?.id === id) mutateForm({ business: null, lat: '', lon: '' })
        }}
      />
    )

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
          {maps && <BusinessRow business={business} choose={() => setChoosing(true)} />}
          {gone}
          <Field
            type="text"
            label={t('arSetupTitle')}
            maxLength={64}
            value={form.location}
            change={(location) => {
              setNamed(true)
              mutateForm({ location })
            }}
          />
          {!maps && coordinates}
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
          {!maps && technical}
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
          <div className="sub">{t('arUnitsCount', count)}</div>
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
          {maps ? (
            <Advanced open={Boolean(form.business && !previewCenter)}>
              {coordinates}
              {technical}
              {caps}
            </Advanced>
          ) : (
            caps
          )}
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

        {quote && (
          <AreaQuoteView
            quote={quote}
            icon="place"
            title={(form.business && maps ? form.business.name + ' · ' : '') + form.location}
            detail={t('arUnitsCount', count)}
          />
        )}
        {buyable && price && (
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
              {t(quoting ? 'loading' : expired ? 'ppRenew' : 'arPricePreview')}
            </Button>
            {!retryable && (
              <Button disabled={busy} onClick={() => submitCommand(false)}>
                {t('arSaveDraft')}
              </Button>
            )}
            {buyable && price && total && !retryable && (
              <Button
                variant="primary"
                disabled={busy || !confirmed}
                onClick={() => submitCommand(true)}
              >
                {t('arAtMost', {
                  action: t(quote.simulated ? 'rcTest' : 'rcActivate'),
                  price: total,
                })}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  )
}
