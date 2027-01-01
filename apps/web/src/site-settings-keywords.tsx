import { useEffect, useState, type ReactNode } from 'react'
import {
  Exclusion,
  locationName,
  type Settings,
  type TrackingDefaults,
} from '@crawlfoundry/contracts/settings'
import { ChipInput, Field, Notice, Segments } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useRankings } from './rankings-data.ts'
import { useMeasureQuery } from './rankings-measure.tsx'
import { priceText, trackingExtras, type Depth } from './rankings-price.ts'
import { useKeepOptions } from './site-options.ts'
import { useDetail } from './site-settings-details.tsx'
import { SettingsSection } from './site-settings-form.tsx'
import { DetailRow, OpenRow, Pencil } from './site-settings-rows.tsx'

type Draft = Omit<TrackingDefaults, 'revision'>
type Key = keyof Draft
// Empty where nothing is added, undefined where the price is not known.
type Price = (draft: Draft, at: Key) => string | undefined
type Shared = { current: Settings; editable: boolean; extra: Price }

const names = {
  device: 'stDevice',
  place: 'stPlace',
  depth: 'rkDepth',
  excludeTerms: 'stWords',
} as const
const tips = {
  device: 'stDeviceTip',
  place: 'stPlaceTip',
  depth: 'stDepthTip',
  excludeTerms: 'stWordsTip',
} as const
const devices = { desktop: 'rkDesktop', mobile: 'rkMobile', both: 'rkBoth' } as const
const steps: Depth[] = [10, 20, 50, 100]
const termLimit = 100
// Prices are compared for this many keywords, one alone would round to nothing.
const sample = 100

// Every saved line asks for the price again. The last one stays meanwhile, so nothing flickers.
function useSteadyPrice(count: number, allowed: boolean) {
  const { site } = usePage()
  const { price, error } = useMeasureQuery(useRankings(), { count, depth: 10 }, allowed)
  const [last, keep] = useState(price)
  if (price && price.data !== last?.data) keep(price)
  if (!allowed || error) return
  return price ?? (last?.data.workspaceId === site.workspaceId ? last : undefined)
}

// What the chosen device and depth cost beyond one device and the first ten results.
function useExtra(allowed: boolean): Price {
  const { t, locale } = usePage()
  const one = useSteadyPrice(sample, allowed)
  const two = useSteadyPrice(2 * sample, allowed)
  return ({ device, depth }, at) => {
    const both = device === 'both'
    const found = one && two && trackingExtras(one.data, two.data, depth, both)
    const cents =
      at === 'depth' ? found?.depthCents : at === 'device' && both ? found?.secondDeviceCents : 0
    if (!cents) return cents === 0 ? '' : undefined
    const price = priceText({ cents, about: !!(both ? two : one)?.about }, locale, t)
    return t(at === 'depth' ? 'stDepthMore' : 'stDeviceMore', { price, count: sample })
  }
}

// What stands in the place of an extra price.
const baseText = ({ depth }: Draft, at: Key, extra: string | undefined) =>
  at === 'device' ? 'stDeviceBase' : depth > 10 && extra === '' ? 'stDepthSame' : 'stDepthBase'

// Spaces around the commas of a pasted place mean nothing.
const town = (text: string | null) =>
  text
    ?.split(',')
    .map((part) => part.trim())
    .join(',') || null
// A stored place names its region and country without spaces, a person reads them with some.
const spaced = (place: string | null) => place?.split(',').join(', ') ?? null
// The typed words together with the one still being typed.
function withTyped(terms: string[], typed: string) {
  const seen = new Set(terms.map((term) => term.toLowerCase()))
  const next = [...terms]
  for (const part of typed.split(/[,;]/)) {
    const term = part.trim()
    if (!term || seen.has(term.toLowerCase())) continue
    seen.add(term.toLowerCase())
    next.push(term)
  }
  return next
}

function Shown({ draft, at }: { draft: Draft; at: Key }) {
  const { t } = usePage()
  if (at === 'device') return t(devices[draft.device])
  if (at === 'place') return spaced(draft.place) ?? t('rkNational')
  if (at === 'depth') return t('rkDepthPlain', { depth: draft.depth })
  const { excludeTerms: words } = draft
  if (!words.length) return t('stWordsNone')
  const first = words.slice(0, 5).join(', ')
  return words.length > 5 ? t('stWordsMore', { words: first, count: words.length - 5 }) : first
}

function TrackingRow({ at, current, editable, extra }: Shared & { at: Key }) {
  const { t, client, site } = usePage()
  const keep = useKeepOptions()
  const detail = useDetail(() => undefined)
  const { tracking } = current
  const [draft, write] = useState<Draft>(tracking)
  const [typed, type] = useState('')
  // The settings a refused change was based on.
  const [sent, base] = useState<Settings>()
  const label = t(names[at])
  const tip = t(tips[at])
  const conflict = detail.error instanceof RequestError && detail.error.code === 'conflict'
  const renewed =
    !!sent && (sent.revision !== current.revision || sent.tracking.revision !== tracking.revision)
  // Somebody else was faster: the newest state loads, the input stays.
  const load = () => {
    client
      .settings(new AbortController().signal)
      .then((next) => {
        if (next.workspaceId === site.workspaceId) keep(next)
      })
      .catch(() => undefined)
  }
  useEffect(() => {
    if (conflict) load()
  }, [conflict])
  if (!detail.open || !editable)
    return (
      <DetailRow
        back={detail.back}
        label={label}
        tip={tip}
        value={
          <>
            <Shown draft={tracking} at={at} />
            <Extra>{extra(tracking, at)}</Extra>
          </>
        }
        action={
          editable && (
            <Pencil
              label={label}
              begin={() => {
                write({ ...tracking, place: spaced(tracking.place) })
                type('')
                detail.dismiss()
                detail.begin()
              }}
            />
          )
        }
      />
    )
  const words = withTyped(draft.excludeTerms, typed)
  const next: Draft = { ...draft, place: town(draft.place), excludeTerms: words }
  const wrong = words.find((word) => !Exclusion.safeParse(word).success)
  const valid =
    at === 'place'
      ? next.place === null || (next.place.length <= 64 && locationName.safeParse(next.place).success)
      : at !== 'excludeTerms' || (wrong === undefined && words.length <= termLimit)
  const same = JSON.stringify(next[at]) === JSON.stringify(tracking[at])
  const change = (patch: Partial<Draft>) => {
    write({ ...draft, ...patch })
    // A conflict stays named until the input is saved.
    if (!conflict) detail.dismiss()
  }
  return (
    <OpenRow
      label={label}
      tip={tip}
      busy={detail.busy}
      blocked={!valid || same || (conflict && !renewed)}
      error={conflict ? undefined : detail.error}
      save={() => {
        base(current)
        detail.send({ revision: current.revision, tracking: { ...tracking, [at]: next[at] } })
      }}
      close={detail.close}
      reload={load}
    >
      <Input {...{ at, draft, change, typed, type, label }} />
      <p className={valid || (at === 'place' && !next.place) ? 'sub' : 'detail-problem'} role="status">
        {at === 'place'
          ? t('stPlaceFormat')
          : at !== 'excludeTerms'
            ? extra(draft, at) || t(baseText(draft, at, extra(draft, at)))
            : wrong !== undefined
              ? t('stWordWrong', { word: wrong })
              : t('stWordsCount', { count: words.length, limit: termLimit })}
      </p>
      {conflict && (
        <Notice
          tone="amber"
          title={t(renewed ? 'stChanged' : 'stChanging')}
          description={
            renewed && (
              <>
                {t('stChangedNow')} <Shown draft={tracking} at={at} />
              </>
            )
          }
        />
      )}
    </OpenRow>
  )
}
const Extra = ({ children }: { children: string | undefined }) =>
  children && <span className="detail-extra sub">{children}</span>

function Input({
  at,
  draft,
  change,
  typed,
  type,
  label,
}: {
  at: Key
  draft: Draft
  change: (patch: Partial<Draft>) => void
  typed: string
  type: (text: string) => void
  label: string
}): ReactNode {
  const { t } = usePage()
  if (at === 'device')
    return (
      <Segments
        label={label}
        value={draft.device}
        options={(['desktop', 'mobile', 'both'] as const).map((value) => ({
          value,
          label: t(devices[value]),
        }))}
        change={(device) => change({ device })}
      />
    )
  if (at === 'depth')
    return (
      <Segments
        label={label}
        value={String(draft.depth)}
        // An agent may have chosen a depth between the usual ones.
        options={[...new Set([...steps, draft.depth])]
          .sort((a, b) => a - b)
          .map((depth) => ({ value: String(depth), label: t('rkDepthPlain', { depth }) }))}
        change={(value) => change({ depth: Number(value) as Depth })}
      />
    )
  if (at === 'place')
    return (
      <Field
        type="text"
        label={label}
        value={draft.place ?? ''}
        placeholder={t('rkNational')}
        maxLength={80}
        autoComplete="off"
        change={(place) => change({ place })}
      />
    )
  return (
    <ChipInput
      type="text"
      label={t('stWordsAdd')}
      items={draft.excludeTerms}
      removeLabel={(word) => t('stWordDrop', { word })}
      remove={(word) => change({ excludeTerms: draft.excludeTerms.filter((other) => other !== word) })}
      value={typed}
      change={(text) => {
        type(text)
        change({})
      }}
      commit={() => {
        const next = withTyped(draft.excludeTerms, typed)
        // What can never match stays in the field with its reason.
        if (next.length > termLimit || next.some((word) => !Exclusion.safeParse(word).success)) return
        type('')
        change({ excludeTerms: next })
      }}
      open
    />
  )
}

// The defaults for new keywords, edited in the line like every other detail of a website.
export function KeywordDefaults({ current }: { current: Settings }) {
  const { t, site } = usePage()
  const editable = current.canManage && site.canStart
  const extra = useExtra(current.canBuy && site.canStart)
  return (
    <SettingsSection
      title={t('stTitle')}
      subtitle={t('stHint') + (editable || site.archived ? '' : ' ' + t('preferencesDenied'))}
    >
      {(Object.keys(names) as Key[]).map((at) => (
        <TrackingRow key={at} {...{ at, current, editable, extra }} />
      ))}
    </SettingsSection>
  )
}
