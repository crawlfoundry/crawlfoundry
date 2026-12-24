import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Check,
  Dialog,
  Field,
  Icon,
  Loading,
  Notice,
  Segments,
  Select,
  TextArea,
} from '@crawlfoundry/ui'
import {
  importLimit,
  ImportKeywords,
  largestPage,
  normalize,
  Phrase,
  type KeywordId,
  type KeywordList,
  type Library,
} from '@crawlfoundry/contracts/keywords'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteOptions } from './site-options.ts'
import { priceText, useMeasurePrice, type Depth, type Measure } from './rankings-measure.tsx'
import type { Rankings } from './rankings-data.ts'

type Source = 'type' | 'list'
type Devices = 'desktop' | 'mobile' | 'both'
const depths: Depth[] = [10, 100]

// Typed phrases, one per line or separated by commas. Invalid ones are skipped.
function phrases(text: string) {
  const seen = new Map<string, string>()
  for (const part of text.split(/[\n,;]/)) {
    const term = Phrase.safeParse(part.trim())
    if (term.success && !seen.has(normalize(term.data))) seen.set(normalize(term.data), term.data)
  }
  return [...seen.values()]
}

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

// Adding keywords to the tracking: typed or from a saved list. Typed keywords
// get place, device and list on the right. A saved list shows its keywords,
// each one can stay out of this tracking order while the list stays as it is.
// The price of one measurement follows the choice in the purchase line.
export function AddDialog({ r, measure, close }: { r: Rankings; measure: Measure; close: () => void }) {
  const { t, locale, client, feed, site } = usePage()
  const options = useSiteOptions()
  const queries = useQueryClient()
  const [source, setSource] = useState<Source>('type')
  const [text, setText] = useState('')
  const [listId, setListId] = useState('')
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
  const [page, setPage] = useState(1)
  const [place, setPlace] = useState('')
  const [devices, setDevices] = useState<Devices>(r.device)
  const [tag, setTag] = useState('')
  const [depth, setDepth] = useState<Depth>(10)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const lists = useQuery({
    queryKey: [...r.scope, 'lists'],
    queryFn: ({ signal }) => client.keywordLists(signal),
    retry: false,
  })
  const chosen = lists.data?.lists.find((l) => l.id === listId)
  // One page of the list, most search volume first. The answer counts the
  // whole list and its tracked keywords, so the price needs no second request.
  const listScope = [...r.scope, 'list-keywords', site.revision, chosen?.id]
  const members = useQuery({
    queryKey: [...listScope, page],
    queryFn: async ({ signal }) => {
      if (!chosen) throw new RequestError('not_found')
      const data = await client.library(
        { listId: chosen.id, order: 'volume', desc: true, page, size: largestPage },
        signal,
      )
      if (data.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return data
    },
    enabled: source === 'list' && !!chosen,
    retry: false,
    placeholderData: (data, old) =>
      old && listScope.every((v, i) => old.queryKey[i] === v) ? data : undefined,
  })
  const listOptions: { value: string; label: string }[] = [
    { value: '', label: t('rkAddPickList') },
    ...(lists.data?.lists ?? []).map((l) => ({
      value: l.id,
      label: t('rkAddListItem', { name: l.name, count: l.count }),
    })),
  ]
  const typed = useMemo(() => phrases(text), [text])
  const fresh = members.data ? members.data.total - members.data.tracked : 0
  const count = source === 'type' ? typed.length : chosen ? Math.max(0, fresh - left.size) : 0
  // A saved keyword keeps its own device and place.
  const targets: ('desktop' | 'mobile')[] =
    source === 'list' ? [r.device] : devices === 'both' ? ['desktop', 'mobile'] : [devices]
  const measurements = count * targets.length
  // The server prices new keywords by count: one measurement per choice and the whole line.
  const allowed = measure.allowed
  // Each choice prices the keywords recognized now, nothing without input.
  const counted = measurements ? Math.min(measurements, 10000) : 0
  const each = {
    10: useMeasurePrice(r, counted ? { count: counted, depth: 10 } : undefined, allowed),
    100: useMeasurePrice(r, counted ? { count: counted, depth: 100 } : undefined, allowed),
  }
  const cost = each[depth]
  const deviceText = t(devices === 'both' ? 'rkBoth' : devices === 'mobile' ? 'rkMobile' : 'rkDesktop')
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
    const settings = options.data
    if (!settings || !count) return
    const preview = andMeasure ? measure.approve(cost) : undefined
    setBusy(true)
    setProblem(undefined)
    try {
      const ids: KeywordId[] = []
      if (source === 'type') {
        // Many keywords take many requests, twice as many for both devices.
        await feed.hold(async () => {
          for (const device of targets)
            for (let i = 0; i < typed.length; i += importLimit) {
              const result = await client.importKeywords(
                ImportKeywords.parse({
                  market: settings.market,
                  language: settings.language,
                  device,
                  location: place.trim() || null,
                  engine: 'google',
                  source: 'manual',
                  list: tag.trim() || null,
                  tracked: true,
                  maximumCents: 0,
                  entries: typed.slice(i, i + importLimit).map((phrase) => ({ phrase, topic: null })),
                }),
              )
              if (result.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
              ids.push(...result.ids)
            }
        })
      } else if (chosen) {
        const picked = left.size ? await listIds(chosen) : undefined
        if (picked?.length === 0) return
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
      close()
      if (andMeasure && ids.length) measure.start.ids(ids, new Map(), depth, preview)
    } catch (error) {
      setProblem(error)
    } finally {
      setBusy(false)
    }
  }
  const depthChoice = (
    <div className="stack compact">
      <span className="rk-label">{t('rkDepth')}</span>
      <div className="segment rk-depth" role="group" aria-label={t('rkDepth')}>
        {depths.map((d) => {
          const price = each[d]
          return (
            <Button
              key={d}
              variant="ghost"
              active={depth === d}
              aria-pressed={depth === d}
              onClick={() => setDepth(d)}
            >
              <span>{t('rkDepthPlain', { depth: d })}</span>
              <small className="rk-num" aria-hidden={!(price && counted)}>
                {price && counted ? priceText(price, locale, t) : '–'}
              </small>
            </Button>
          )
        })}
      </div>
    </div>
  )
  return (
    <Dialog title={t('rkAddTitle')} close={close} closeLabel={t('close')}>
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
              ]}
            />
            {source === 'type' ? (
              <>
                <TextArea
                  label={t('rkAddPhrases')}
                  value={text}
                  change={setText}
                  rows={8}
                  placeholder={t('rkAddPlaceholder')}
                />
                <span className="sub">{t('rkAddFound', { count: typed.length })}</span>
              </>
            ) : lists.data?.lists.length ? (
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
          {source === 'type' ? (
            <div className="stack compact">
              <Field
                type="text"
                label={t('rkPlace')}
                placeholder={t('rkNational')}
                value={place}
                change={setPlace}
                maxLength={64}
                optional
              />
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
            </div>
          ) : (
            <div className="rk-add-side">
              {depthChoice}
              <dl className="rk-add-facts">
                {(
                  [
                    ['rkAddInList', members.data?.total],
                    ['rkAddTracked', members.data?.tracked],
                    ['rkAddLeft', chosen && members.data ? left.size : undefined],
                    ['rkAddNew', chosen && members.data ? count : undefined],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <dt>{t(label)}</dt>
                    <dd className="rk-num">
                      {chosen && value !== undefined ? value.toLocaleString(locale) : '–'}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
        <div className="kd-order">
          <span className="tile teal">
            <Icon name="trend" />
          </span>
          <div>
            <strong>{t('rkAddLine', { count })}</strong>
            <span className="sub">
              {source === 'list' ? t('rkAddListKeeps') : deviceText + ' · ' + placeText} ·{' '}
              {t('rkDepthPlain', { depth })}
              {targets.length > 1 ? ' · ' + t('rkAddRuns', { count: measurements }) : ''}
            </span>
          </div>
          <span className="rk-k4-price">
            <b className="kd-price">{cost === undefined ? '–' : priceText(cost, locale, t)}</b>
            <small className="sub">
              {cost?.about ? t('rkOperatorPerMeasurement') : t('rkPerMeasurement')}
            </small>
          </span>
        </div>
        <SettingsProblem options={options} />
        {problem !== undefined && <Notice tone="red" alert title={t(errorLabel(problem))} />}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            disabled={!count || busy || !options.data}
            onClick={() => {
              submit(false).catch(() => undefined)
            }}
          >
            {t('rkTrackOnly', { count })}
          </Button>
          {measure.allowed && (
            <Button
              variant="primary"
              icon={busy ? 'loading' : 'refresh'}
              disabled={!count || busy || !options.data}
              onClick={() => {
                submit(true).catch(() => undefined)
              }}
            >
              {cost === undefined
                ? t('rkTrackMeasure', { count })
                : t('rkTrackMeasureFor', { count, price: priceText(cost, locale, t) })}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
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
  const pages = Math.ceil(data.total / largestPage)
  const from = (data.page - 1) * largestPage
  return (
    <div className="rk-add-list">
      <p className="rk-add-summary sub rk-num" aria-live="polite">
        {t('rkAddSummary', { total: data.total, tracked: data.tracked, fresh })}
      </p>
      <ul aria-label={t('rkAddListKeywords')}>
        {data.items.map((item) => {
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
              <span className={'rk-num' + (volume === null ? ' rk-nil' : '')} title={t('rkVolume')}>
                {volume === null ? '–' : n(volume)}
              </span>
            </li>
          )
        })}
      </ul>
      {pages > 1 && (
        <div className="rk-add-pages">
          <span className="sub rk-num">
            {t('rkRange', {
              from: n(from + 1),
              to: n(from + data.items.length),
              total: n(data.total),
            })}
          </span>
          <Button
            variant="ghost"
            className="icon-only"
            icon="left"
            aria-label={t('pagerPrevious')}
            title={t('pagerPrevious')}
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          />
          <Button
            variant="ghost"
            className="icon-only"
            icon="right"
            aria-label={t('pagerNext')}
            title={t('pagerNext')}
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          />
        </div>
      )}
    </div>
  )
}
