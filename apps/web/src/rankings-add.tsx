import { useEffect, type ReactNode, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Check,
  Field,
  Icon,
  Loading,
  Notice,
  Segments,
  Select,
  StepForm,
} from '@crawlfoundry/ui'
import {
  eligibleKeywords,
  importLimit,
  ImportKeywords,
  largestPage,
  type KeywordId,
  type KeywordList,
  type Library,
} from '@crawlfoundry/contracts/keywords'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { locationName, trackingDevices } from '@crawlfoundry/contracts/settings'
import { AddKeywords } from './keyword-add.tsx'
import { useKeywordTable, type Target } from './keyword-add-model.ts'
import { useSiteOptions } from './site-options.ts'
import { PriceItems, priceText, useMeasureQuery, type Depth, type Measure } from './rankings-measure.tsx'
import { KeywordSkips } from './keyword-orders-review.tsx'
import { depths } from './rankings-price.ts'
import { listRows, ListTurn, SuggestionList, useSuggestions } from './rankings-suggestions.tsx'
import type { Rankings } from './rankings-data.ts'

type Source = 'type' | 'list' | 'suggest'
type Devices = 'desktop' | 'mobile' | 'both'

// Market and language come from the website's settings. Without them nothing can be added.
function SettingsProblem({ options }: { options: ReturnType<typeof useSiteOptions> }) {
  const { t } = usePage()
  if (!options.isError || options.data) return null
  return (
    <Notice
      tone="red"
      alert
      title={t(errorLabel(options.error))}
      action={
        <Button
          icon="refresh"
          disabled={options.isFetching}
          onClick={() => {
            options.refetch().catch(() => undefined)
          }}
        >
          {t('retry')}
        </Button>
      }
    />
  )
}

// The saved lists and the chosen one, a hundred rows at a time, most search volume first. The answer counts
// the whole list and its tracked keywords, so the price needs no second request.
function useSavedList(r: Rankings, listId: string, page: number, shown: boolean) {
  const { t, client, site } = usePage()
  const { data } = useQuery({
    queryKey: [...r.scope, 'lists'],
    queryFn: ({ signal }) => client.keywordLists(signal),
    retry: false,
  })
  const lists = data?.lists ?? []
  const chosen = lists.find((l) => l.id === listId)
  const listScope = [...r.scope, 'list-keywords', site.revision, chosen?.id]
  const part = Math.ceil((page * listRows) / largestPage)
  const members = useQuery({
    queryKey: [...listScope, part],
    queryFn: async ({ signal }) => {
      if (!chosen) throw new RequestError('not_found')
      const data = await client.library(
        { listId: chosen.id, order: 'volume', desc: true, page: part, size: largestPage },
        signal,
      )
      if (data.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return data
    },
    enabled: shown && !!chosen,
    retry: false,
    placeholderData: (data, old) =>
      old && listScope.every((v, i) => old.queryKey[i] === v) ? data : undefined,
  })
  const listOptions: { value: string; label: string }[] = [
    { value: '', label: t('rkAddPickList') },
    ...lists.map((l) => ({
      value: l.id,
      label: t('rkAddListItem', { name: l.name, count: l.count }),
    })),
  ]
  return { listOptions, chosen, members }
}

function useTargets(r: Rankings, source: Source, picked: ReadonlySet<string> | undefined) {
  const options = useSiteOptions()
  const [town, setPlace] = useState<string>()
  const [device, setDevices] = useState<Devices>()
  const [chosenDepth, setDepth] = useState<Depth>()
  const defaults = options.data?.tracking
  const place = town ?? defaults?.place ?? ''
  const devices = device ?? (defaults?.revision ? defaults.device : r.device)
  const depth = chosenDepth ?? defaults?.depth ?? 10
  // A saved keyword keeps its own device and place.
  const targets: ('desktop' | 'mobile')[] = source === 'list' ? [r.device] : trackingDevices(devices)
  // Suggestions follow the place and the devices, both decide what is new.
  const [spot, setSpot] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSpot(place.trim()), 400)
    return () => clearTimeout(timer)
  }, [place])
  const settled = options.data
  const suggestions = useSuggestions(
    r,
    source === 'suggest' && settled && spot === place.trim()
      ? targets.map((device) => ({
          market: settled.market,
          language: settled.language,
          device,
          location: spot || null,
          engine: 'google',
        }))
      : undefined,
  )
  const picks = picked ?? suggestions.defaults
  const suggested = (suggestions.items ?? []).filter((s) => !s.tracked && picks.has(s.key))
  const invalidPlace =
    source !== 'list' && !!place.trim() && !locationName.safeParse(place.trim()).success
  const pendingPlace = source === 'suggest' && spot !== place.trim()
  return {
    options,
    place,
    setPlace,
    devices,
    setDevices,
    depth,
    setDepth,
    targets,
    suggestions,
    suggested,
    picks,
    pendingPlace,
    invalidPlace,
  }
}

// Adding keywords to the tracking: typed, from a saved list or suggested. Typed keywords
// get place, device and list on the right. A saved list shows its keywords,
// each one can stay out of this tracking order while the list stays as it is.
// The second step shows what one measurement costs. Its button saves the keywords and buys the
// measurement at once. Saving alone needs no price.
export function TrackKeywords({
  r,
  measure,
  close,
}: {
  r: Rankings
  measure: Measure
  close: () => void
}) {
  const { t, locale, client, feed, site, openSite } = usePage()
  const queries = useQueryClient()
  const [source, setSource] = useState<Source>('type')
  const table = useKeywordTable([], true)
  const [listId, setListId] = useState('')
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
  const [page, setPage] = useState(1)
  const [picked, setPicked] = useState<ReadonlySet<string>>()
  const [tag, setTag] = useState('')
  const {
    options,
    place,
    setPlace,
    devices,
    setDevices,
    depth,
    setDepth,
    targets,
    suggestions,
    suggested,
    picks,
    pendingPlace,
    invalidPlace,
  } = useTargets(r, source, picked)
  const [saving, setSaving] = useState<'only' | 'measure'>()
  const busy = !!saving
  const [problem, setProblem] = useState<unknown>()
  const { listOptions, chosen, members } = useSavedList(r, listId, page, source === 'list')

  const target: Target | undefined = options.data && {
    market: {
      market: options.data.market,
      language: options.data.language,
      device: targets[0] ?? r.device,
      location: place.trim() || null,
      engine: 'google',
    },
    both: devices === 'both',
    tracked: true,
    list: tag.trim(),
  }
  const fresh = members.data ? members.data.total - members.data.tracked : 0
  const { eligible: entries, skipped } = eligibleKeywords(
    source === 'suggest' ? suggested.map(({ phrase }) => ({ phrase, topic: null })) : table.entries,
    'tracking',
  )
  const count = source !== 'list' ? entries.length : chosen ? Math.max(0, fresh - left.size) : 0
  const addDisabled =
    !count ||
    busy ||
    !options.data ||
    pendingPlace ||
    invalidPlace ||
    (source === 'type' && (table.tooMany || !!table.error))
  const measurements = count * targets.length
  // The server prices new keywords by count: one measurement per choice and the whole line.
  const allowed = measure.allowed && !invalidPlace
  // Prices the keywords recognized now at every depth, nothing without input.
  const counted = options.data && measurements ? Math.min(measurements, 10000) : 0
  const candidates =
    source === 'list' && chosen
      ? {
          kind: 'filter' as const,
          filter: { listId: chosen.id, tracked: false },
          except: [...left] as KeywordId[],
        }
      : undefined
  const priced = useMeasureQuery(r, counted ? { count: counted, depth, candidates } : undefined, allowed)
  const cost = priced.price
  const blocked = !!cost?.data.offer?.blocked || cost?.data.keywords === 0
  const deviceText = targets.map((d) => t(d === 'mobile' ? 'rkMobile' : 'rkDesktop')).join(' + ')
  const placeText = place.trim() || t('rkNational')
  // Every untracked keyword of the list except the ones left out here.
  async function listIds(list: KeywordList) {
    const ids: KeywordId[] = []
    for (let at = 1; ; at += 1) {
      const data = await client.library(
        { listId: list.id, tracked: false, order: 'phrase', desc: false, page: at, size: largestPage },
        new AbortController().signal,
      )
      if (data.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      ids.push(...data.items.map((item) => item.id))
      if (!data.items.length || at * largestPage >= data.total) break
    }
    return ids.filter((id) => !left.has(id))
  }
  async function submit(andMeasure: boolean) {
    if (!target || addDisabled || (andMeasure && (!cost || blocked || !allowed || measure.busy))) return
    const preview = andMeasure && cost ? measure.agree(cost) : undefined
    setSaving(andMeasure ? 'measure' : 'only')
    setProblem(undefined)
    try {
      const ids: KeywordId[] = []
      if (source !== 'list') {
        // Many keywords take many requests, twice as many for both devices.
        await feed.hold(async () => {
          for (const device of targets)
            for (let i = 0; i < entries.length; i += importLimit) {
              const result = await client.importKeywords(
                ImportKeywords.parse({
                  ...target.market,
                  device,
                  source: source === 'type' && table.file ? 'csv' : 'manual',
                  list: target.list || null,
                  tracked: target.tracked,
                  maximumCents: 0,
                  entries: entries.slice(i, i + importLimit),
                }),
              )
              if (result.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
              ids.push(...result.ids)
            }
        })
      } else if (chosen) {
        const picked = left.size ? await listIds(chosen) : undefined
        if (picked?.length === 0) {
          if (andMeasure) throw new RequestError('conflict')
          return
        }
        const result = await client.bulkKeywords({
          selection: picked
            ? { kind: 'ids', ids: picked }
            : { kind: 'filter', filter: { listId: chosen.id, tracked: false } },
          change: { type: 'track', enabled: true },
        })
        if (result.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
        ids.push(...result.ids)
      }
      await queries.invalidateQueries({ queryKey: r.scope })
      if (andMeasure && !ids.length) throw new RequestError('conflict')
      close()
      if (andMeasure) measure.start.ids(ids, new Map(), depth, preview)
    } catch (error) {
      setProblem(error)
    } finally {
      setSaving(undefined)
    }
  }
  const depthChoice = <DepthChoice depth={depth} choose={setDepth} price={cost} />
  const failed = problem !== undefined && <Notice tone="red" alert title={t(errorLabel(problem))} />
  const choice = (editor: ReactNode) => (
    <div className="stack rk-add">
      <div className="rk-add-columns">
        <div className="stack compact">
          <Segments
            label={t('rkAddSource')}
            value={source}
            change={setSource}
            options={[
              { value: 'type', label: t('rkAddType') },
              { value: 'list', label: t('rkAddList') },
              { value: 'suggest', label: t('rkAddSuggestions') },
            ]}
          />
          {source === 'type' ? (
            <div className="ka-entry">{editor}</div>
          ) : source === 'suggest' ? (
            options.isError && !options.data ? null : (
              <SuggestionList
                value={suggestions}
                chosen={new Set(suggested.map((s) => s.key))}
                toggle={(key, on) => {
                  const next = new Set(picks)
                  if (on) next.add(key)
                  else next.delete(key)
                  setPicked(next)
                }}
                openDomain={() => openSite(site, '/domains')}
              />
            )
          ) : listOptions.length > 1 ? (
            <>
              <Select
                label={t('rkAddList')}
                value={listId}
                change={(id) => {
                  setListId(id)
                  setLeft(new Set())
                  setPage(1)
                }}
                options={listOptions}
              />
              <ListKeywords
                chosen={!!chosen}
                fresh={count}
                data={members.data}
                error={members.error}
                page={page}
                setPage={setPage}
                left={left}
                toggle={(id, on) => {
                  const next = new Set(left)
                  if (on) next.delete(id)
                  else next.add(id)
                  setLeft(next)
                }}
              />
            </>
          ) : (
            <p className="sub">{t('rkAddNoLists')}</p>
          )}
        </div>
        {source !== 'list' ? (
          <div className="stack compact rk-add-settings">
            <Field
              type="text"
              label={t('rkPlace')}
              placeholder={t('rkNational')}
              value={place}
              change={setPlace}
              maxLength={64}
              optional
            />
            {invalidPlace && (
              <p className="sub" role="status">
                {t('ssPlaceFormat')}
              </p>
            )}
            <div className="stack compact rk-even">
              <span className="rk-label">{t('rkDevice')}</span>
              <Segments
                label={t('rkDevice')}
                value={devices}
                change={setDevices}
                options={[
                  { value: 'desktop', label: t('rkDesktop') },
                  { value: 'mobile', label: t('rkMobile') },
                  { value: 'both', label: t('rkBoth') },
                ]}
              />
            </div>
            {depthChoice}
            <Field
              type="text"
              label={t('rkAddToList')}
              placeholder={t('rkTagHint')}
              value={tag}
              change={setTag}
              maxLength={80}
              optional
            />

            {source === 'type' && <span className="sub ka-total">{t('rkAddFound', { count })}</span>}
          </div>
        ) : (
          <div className="rk-add-side">
            {depthChoice}
            <ListFacts data={chosen && members.data} left={left.size} fresh={count} />
          </div>
        )}
      </div>
      {source !== 'list' && <KeywordSkips skipped={skipped} />}
      <SettingsProblem options={options} />
      {failed}
    </div>
  )
  const purchase = (
    <>
      {source !== 'list' && <KeywordSkips skipped={skipped} />}
      <PurchaseStep
        priced={priced}
        title={t('rkAddLine', { count: count - (cost?.data.unsuited ?? 0) })}
        about={source === 'list' ? [t('rkAddListKeeps')] : [deviceText, placeText]}
        depth={depth}
        runs={targets.length > 1 ? measurements : undefined}
        list={source === 'list' ? members.data : undefined}
        waiting={measure.busy}
      />
      {failed}
    </>
  )
  const save = {
    label: t('rkTrackOnly'),
    run: () => {
      submit(false).catch(() => undefined)
    },
  }

  return (
    <AddKeywords
      table={table}
      target={target}
      close={close}
      busy={busy}
      save={save.run}
      render={(editor, invalid) => {
        const canSave = !addDisabled && (source !== 'type' || !invalid)
        const only = { ...save, ready: canSave, busy: saving === 'only' }
        return (
          <StepForm
            close={close}
            busy={busy}
            wide
            steps={[
              { id: 'keywords', label: t('rkKeywords'), ready: canSave, content: choice(editor) },
              ...(allowed ? [{ id: 'measure', label: t('rkMeasure'), content: purchase }] : []),
            ]}
            // Only a price on the button can be agreed to.
            finish={
              allowed
                ? {
                    label: cost
                      ? t('rkTrackMeasureFor', { price: priceText(cost, locale, t) })
                      : t('rkMeasure'),
                    icon: 'refresh',
                    ready: canSave && !!cost && !blocked && !measure.busy,
                    first: !!blocked,
                    run: () => {
                      submit(true).catch(() => undefined)
                    },
                  }
                : only
            }
            other={allowed ? only : undefined}
          />
        )
      }}
    />
  )
}

// How deep to measure, each depth with its price once that is known.
export function DepthChoice({
  depth,
  choose,
  price,
}: {
  depth: Depth
  choose: (depth: Depth) => void
  price: ReturnType<typeof useMeasureQuery>['price']
}) {
  const { t, locale } = usePage()
  return (
    <div className="stack compact">
      <span className="rk-label">{t('rkDepth')}</span>
      <Select
        label={t('rkDepth')}
        value={String(depth)}
        change={(value) => choose(depths.find((d) => String(d) === value) ?? 10)}
        options={depths.map((d) => {
          const step = price?.data.steps?.find((s) => s.depth === d)
          const name = t('rkDepthPlain', { depth: d })
          return {
            value: String(d),
            label: step
              ? name +
                ' · ' +
                priceText(
                  { cents: step.operatorCents ?? step.maximumCents, about: step.operatorCents !== null },
                  locale,
                  t,
                )
              : name,
          }
        })}
      />
    </div>
  )
}

// What the button of the second step buys, or why there is no price.
export function PurchaseStep({
  priced: { price, error, renew },
  title,
  about,
  depth,
  runs,
  list,
  waiting,
}: {
  priced: ReturnType<typeof useMeasureQuery>
  title: string
  about: string[]
  depth: Depth
  // Measurements, where a keyword takes more than one.
  runs: number | undefined
  // The saved list the keywords come from. Its tracked keywords cost nothing.
  list: Library | undefined
  // Another measurement is being started.
  waiting: boolean
}) {
  const { t } = usePage()
  const detail = [...about, t('rkDepthPlain', { depth })]
  if (runs) detail.push(t('rkAddRuns', { count: runs }))
  const reused = t('rkAddReusedCount', { count: list?.tracked ?? 0 })
  if (price)
    return (
      <>
        {!!price.data.unsuited && (
          <p role="status">{t('koSkipOperator', { count: price.data.unsuited })}</p>
        )}
        <PriceItems
          price={price}
          renew={renew}
          title={title}
          detail={detail.join(' · ')}
          reused={{ label: t('rkAddReused'), amount: reused }}
        />
        {waiting && <p role="status">{t('rkMeasureWait')}</p>}
      </>
    )
  if (!error) return <Loading label={t('loading')} />
  return (
    <Notice
      tone="red"
      alert
      title={t(errorLabel(error))}
      action={
        <Button icon="refresh" onClick={renew}>
          {t('retry')}
        </Button>
      }
    />
  )
}

function ListFacts({ data, left, fresh }: { data: Library | undefined; left: number; fresh: number }) {
  const { t, locale } = usePage()
  const facts = [
    ['rkAddInList', data?.total],
    ['rkAddTracked', data?.tracked],
    ['rkAddLeft', data && left],
    ['rkAddNew', data && fresh],
  ] as const
  return (
    <dl className="rk-add-facts">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd className="rk-num">{value === undefined ? '–' : value.toLocaleString(locale)}</dd>
        </div>
      ))}
    </dl>
  )
}

// The keywords of the chosen list in a box of fixed height: search volume,
// the mark of keywords that are tracked already and a check per new keyword.
function ListKeywords({
  chosen,
  fresh,
  data,
  error,
  page,
  setPage,
  left,
  toggle,
}: {
  chosen: boolean
  fresh: number
  data: Library | undefined
  error: unknown
  page: number
  setPage: (page: number) => void
  left: ReadonlySet<string>
  toggle: (id: string, on: boolean) => void
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  if (!chosen)
    return (
      <div className="rk-add-list empty">
        <span className="sub">{t('rkAddListHint')}</span>
      </div>
    )
  if (error)
    return (
      <div className="rk-add-list empty">
        <Notice tone="red" alert title={t(errorLabel(error))} />
      </div>
    )
  if (!data)
    return (
      <div className="rk-add-list empty">
        <Loading label={t('loading')} />
      </div>
    )
  if (!data.items.length)
    return (
      <div className="rk-add-list empty">
        <span className="sub">{t('rkAddListEmpty')}</span>
      </div>
    )
  // Until the next hundred arrives, the last rows of the one before stay.
  const at = (page - 1) * listRows - (data.page - 1) * largestPage
  const from = data.items[at] ? at : Math.max(0, data.items.length - listRows)
  return (
    <div className="rk-add-list">
      <p className="rk-add-summary sub rk-num" aria-live="polite">
        {t('rkAddSummary', { total: data.total, tracked: data.tracked, fresh })}
      </p>
      <ul aria-label={t('rkAddListKeywords')}>
        {data.items.slice(from, from + listRows).map((item) => {
          const volume = item.metrics?.value.volume ?? null
          return (
            <li key={item.id} className={item.tracked ? 'tracked' : undefined}>
              {item.tracked ? (
                <span className="rk-add-done">
                  <Icon name="check" />
                  <span>{item.phrase}</span>
                </span>
              ) : (
                <Check
                  label={item.phrase}
                  checked={!left.has(item.id)}
                  change={(on) => toggle(item.id, on)}
                />
              )}
              {item.tracked && <span className="sub rk-add-mark">{t('rkAddAlready')}</span>}
              <span className={'rk-num' + (volume === null ? ' rk-nil' : '')} title={t('kwVolume')}>
                {volume === null ? '–' : n(volume)}
              </span>
            </li>
          )
        })}
      </ul>
      <ListTurn page={page} total={data.total} go={setPage} />
    </div>
  )
}
