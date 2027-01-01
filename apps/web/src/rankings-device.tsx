import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Check, Field, Loading, Notice, Segments, Select, StepDialog } from '@crawlfoundry/ui'
import {
  largestPage,
  Phrase,
  type BulkFilter,
  type KeywordId,
  type KeywordSelection,
  type Library,
} from '@crawlfoundry/contracts/keywords'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { DepthChoice, PurchaseStep } from './rankings-add.tsx'
import type { Rankings } from './rankings-data.ts'
import { priceText, useMeasureQuery, type Depth, type Measure } from './rankings-measure.tsx'
import { listRows, ListTurn } from './rankings-suggestions.tsx'
import { useSiteOptions } from './site-options.ts'

type Device = Rankings['device']
type Which = 'all' | 'list' | 'tag' | 'single'

const watchLabel = (device: Device) =>
  device === 'mobile' ? ('rkWatchMobile' as const) : ('rkWatchDesktop' as const)

// The one action of a device without keywords. Who may only read goes back to the other one.
export function WatchButton({
  device,
  watch,
  leave,
}: {
  device: Device
  watch: () => void
  leave: () => void
}) {
  const { t, site } = usePage()
  return site.canStart ? (
    <Button variant="primary" icon="plus" onClick={watch}>
      {t(watchLabel(device))}
    </Button>
  ) : (
    <Button onClick={leave}>{t(device === 'mobile' ? 'rkToDesktop' : 'rkToMobile')}</Button>
  )
}

// The watched keywords of one device behind a choice, a hundred rows at a time, most search
// volume first. The answer counts all of them, so the price needs no second request.
function useWatched(r: Rankings, filter: BulkFilter | undefined, page: number) {
  const { client, site } = usePage()
  const scope = [...r.scope, 'device-keywords', site.revision, filter]
  const part = Math.ceil((page * listRows) / largestPage)
  return useQuery({
    queryKey: [...scope, part],
    queryFn: async ({ signal }) => {
      if (!filter) throw new RequestError('not_found')
      const data = await client.library(
        { ...filter, order: 'volume', desc: true, page: part, size: largestPage },
        signal,
      )
      if (data.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return data
    },
    enabled: !!filter,
    retry: false,
    placeholderData: (data, old) =>
      old && JSON.stringify(old.queryKey.slice(0, -1)) === JSON.stringify(scope) ? data : undefined,
  })
}

// A device without keywords takes over those of the other one: all of them, a list, a tag or
// single ones. Place, topic, tags and lists come along, the other device keeps its keywords.
// The second step names the price of the first measurement, saving alone costs nothing.
export function WatchOnDevice({
  r,
  measure,
  close,
}: {
  r: Rankings
  measure: Measure
  close: () => void
}) {
  const { t, locale, client, site } = usePage()
  const queries = useQueryClient()
  const from: Device = r.device === 'mobile' ? 'desktop' : 'mobile'
  const [which, setWhich] = useState<Which>('all')
  const [listId, setListId] = useState('')
  const [tag, setTag] = useState('')
  const [text, setText] = useState('')
  const [page, setPage] = useState(1)
  // Everything is taken over except what a person unticks. Single ones are ticked instead.
  const [left, setLeft] = useState<ReadonlySet<KeywordId>>(new Set())
  const [picked, setPicked] = useState<ReadonlySet<KeywordId>>(new Set())
  const [chosenDepth, setDepth] = useState<Depth>()
  const [saving, setSaving] = useState<'only' | 'measure'>()
  const [problem, setProblem] = useState<unknown>()
  const options = useSiteOptions()
  const depth = chosenDepth ?? options.data?.tracking.depth ?? 10
  const lists = useQuery({
    queryKey: [...r.scope, 'lists'],
    queryFn: ({ signal }) => client.keywordLists(signal),
    retry: false,
  })
  const watched: BulkFilter = { device: from, tracked: true }
  function watchFilter(): BulkFilter | undefined {
    const list = lists.data?.lists.find(({ id }) => id === listId)
    const phrase = Phrase.safeParse(text)
    if (which === 'list') return list && { ...watched, listId: list.id }
    if (which === 'tag') return tag ? { ...watched, tag } : undefined
    if (which === 'single' && phrase.success) return { ...watched, text: phrase.data }
    return watched
  }
  const filter = watchFilter()
  const every = useWatched(r, watched, 1)
  const found = useWatched(r, filter, page)
  const { data } = found
  const single = which === 'single'
  const count = single ? picked.size : Math.max(0, (data?.total ?? 0) - left.size)
  const counted = Math.min(count, 10000)
  const candidates: KeywordSelection | undefined = single
    ? { kind: 'ids', ids: [...picked] }
    : filter && { kind: 'filter', filter, expectedCount: count, except: [...left] }
  const priced = useMeasureQuery(
    r,
    counted && candidates ? { count: counted, depth, candidates } : undefined,
    measure.allowed,
  )
  const cost = priced.price
  const blocked = !!cost?.data.offer?.blocked || cost?.data.keywords === 0
  const reset = () => {
    setPage(1)
    setLeft(new Set())
  }
  function toggle(id: KeywordId, on: boolean) {
    const [set, change] = single ? [picked, setPicked] : [left, setLeft]
    const next = new Set(set)
    if (on === single) next.add(id)
    else next.delete(id)
    change(next)
  }
  async function submit(andMeasure: boolean) {
    if (saving || !count || !candidates || (andMeasure && (!cost || blocked || measure.busy))) return
    const preview = andMeasure && cost ? measure.agree(cost) : undefined
    setSaving(andMeasure ? 'measure' : 'only')
    setProblem(undefined)
    try {
      const result = await client.bulkKeywords({
        selection: candidates,
        change: { type: 'watchOn', device: r.device },
      })
      if (result.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      await queries.invalidateQueries({ queryKey: r.scope })
      close()
      if (andMeasure) measure.start.ids(result.ids, new Map(), depth, preview)
    } catch (error) {
      setProblem(error)
    } finally {
      setSaving(undefined)
    }
  }
  const failed = problem !== undefined && <Notice tone="red" alert title={t(errorLabel(problem))} />
  const tags = every.data?.tags ?? []
  const only = {
    label: t('rkTrackOnly'),
    ready: count > 0,
    busy: saving === 'only',
    run: () => {
      submit(false).catch(() => undefined)
    },
  }
  const choice = (
    <div className="stack rk-add rk-device-add">
      <div className="rk-add-columns">
        <div className="stack compact">
          <Segments
            label={t('rkAddSource')}
            value={which}
            change={(next) => {
              setWhich(next)
              reset()
            }}
            options={[
              { value: 'all', label: t('rkWatchAll') },
              { value: 'list', label: t('rkWatchList') },
              { value: 'tag', label: t('rkWatchTag') },
              { value: 'single', label: t('rkWatchSingle') },
            ]}
          />
          <div className="rk-device-by">
            {which === 'list' ? (
              <Select
                label={t('rkWatchList')}
                value={listId}
                change={(id) => {
                  setListId(id)
                  reset()
                }}
                options={[
                  { value: '', label: t('rkAddPickList') },
                  ...(lists.data?.lists ?? []).map(({ id, name }) => ({ value: id, label: name })),
                ]}
              />
            ) : which === 'tag' ? (
              <Select
                label={t('rkWatchTag')}
                value={tag}
                change={(name) => {
                  setTag(name)
                  reset()
                }}
                options={[
                  { value: '', label: t('rkWatchPickTag') },
                  ...tags.map((name) => ({ value: name, label: name })),
                ]}
              />
            ) : which === 'single' ? (
              <Field
                label={t('rkWatchSearch')}
                placeholder={t('rkWatchSearch')}
                value={text}
                change={(next) => {
                  setText(next)
                  setPage(1)
                }}
                maxLength={180}
              />
            ) : (
              <span className="sub">
                {t(from === 'desktop' ? 'rkWatchedDesktop' : 'rkWatchedMobile')}
              </span>
            )}
          </div>
          <Watched
            chosen={!!filter}
            hint={t(which === 'tag' ? 'rkWatchTagHint' : 'rkAddListHint')}
            data={data}
            error={found.error}
            page={page}
            setPage={setPage}
            ticked={(id) => (single ? picked.has(id) : !left.has(id))}
            toggle={toggle}
          />
        </div>
        <div className="rk-add-side">
          <DepthChoice depth={depth} choose={setDepth} price={cost} />
          <dl className="rk-add-facts">
            <div>
              <dt>{t(from === 'desktop' ? 'rkWatchedDesktopCount' : 'rkWatchedMobileCount')}</dt>
              <dd className="rk-num">{every.data ? every.data.total.toLocaleString(locale) : '–'}</dd>
            </div>
            <div>
              <dt>{t('rkWatchChosen')}</dt>
              <dd className="rk-num">{count.toLocaleString(locale)}</dd>
            </div>
          </dl>
        </div>
      </div>
      {failed}
    </div>
  )
  return (
    <StepDialog
      title={t(watchLabel(r.device))}
      close={close}
      closeLabel={t('close')}
      busy={!!saving}
      firm
      wide
      steps={[
        { id: 'keywords', label: t('rkKeywords'), ready: count > 0, content: choice },
        ...(measure.allowed
          ? [
              {
                id: 'measure',
                label: t('rkMeasure'),
                content: (
                  <>
                    <PurchaseStep
                      priced={priced}
                      title={t('rkAddLine', { count: cost?.data.keywords ?? count })}
                      about={[t(r.device === 'mobile' ? 'rkMobile' : 'rkDesktop')]}
                      depth={depth}
                      runs={undefined}
                      list={undefined}
                      waiting={measure.busy}
                    />
                    {failed}
                  </>
                ),
              },
            ]
          : []),
      ]}
      // Only a price on the button can be agreed to.
      finish={
        measure.allowed
          ? {
              label: cost
                ? t('rkTrackMeasureFor', { price: priceText(cost, locale, t) })
                : t('rkMeasure'),
              icon: 'refresh',
              ready: count > 0 && !!cost && !blocked && !measure.busy,
              first: !!blocked,
              run: () => {
                submit(true).catch(() => undefined)
              },
            }
          : only
      }
      other={measure.allowed ? only : undefined}
    />
  )
}

// The keywords behind the choice in a box of fixed height, each with its place and a check.
function Watched({
  chosen,
  hint,
  data,
  error,
  page,
  setPage,
  ticked,
  toggle,
}: {
  chosen: boolean
  // What to choose first.
  hint: string
  data: Library | undefined
  error: unknown
  page: number
  setPage: (page: number) => void
  ticked: (id: KeywordId) => boolean
  toggle: (id: KeywordId, on: boolean) => void
}) {
  const { t, locale } = usePage()
  if (!chosen || error || !data?.items.length)
    return (
      <div className="rk-add-list empty">
        {!chosen ? (
          <span className="sub">{hint}</span>
        ) : error ? (
          <Notice tone="red" alert title={t(errorLabel(error))} />
        ) : data ? (
          <span className="sub">{t('rkWatchNone')}</span>
        ) : (
          <Loading label={t('loading')} />
        )}
      </div>
    )
  // Until the next hundred arrives, the last rows of the one before stay.
  const at = (page - 1) * listRows - (data.page - 1) * largestPage
  const first = data.items[at] ? at : Math.max(0, data.items.length - listRows)
  return (
    <div className="rk-add-list">
      <ul aria-label={t('rkKeywords')}>
        <li className="rk-add-head" aria-hidden="true">
          <span>{t('rkKeyword')}</span>
          <span className="rk-num">{t('kwVolume')}</span>
        </li>
        {data.items.slice(first, first + listRows).map(({ id, phrase, location, metrics }) => {
          const volume = metrics?.value.volume ?? null
          return (
            <li key={id}>
              <Check label={phrase} checked={ticked(id)} change={(on) => toggle(id, on)} />
              {location && <span className="sub rk-add-mark">{location}</span>}
              <span className={'rk-num' + (volume === null ? ' rk-nil' : '')} title={t('kwVolume')}>
                {volume === null ? '–' : volume.toLocaleString(locale)}
              </span>
            </li>
          )
        })}
      </ul>
      <ListTurn page={page} total={data.total} go={setPage} />
    </div>
  )
}
