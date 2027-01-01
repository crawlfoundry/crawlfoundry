import './trash.css'
import { useContext, useState, type ReactNode } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { canInvite, type Organization } from '@crawlfoundry/contracts/organization'
import {
  trashArea,
  trashDays,
  type TrashCounts,
  type TrashEntry,
  type TrashRow,
  type TrashStep,
  type TrashSteps,
} from '@crawlfoundry/contracts/trash'
import {
  Button,
  Check,
  Dialog,
  EmptyState,
  GhostTable,
  Icon,
  Notice,
  PageHeader,
  Select,
  SelectionBar,
  Share,
  State,
} from '@crawlfoundry/ui'
import { announce } from './closure-api.ts'
import { PageContext, usePage, useSessionPage } from './context.ts'
import { ResultPanel, useCommand } from './feature-state.tsx'
import type { Label, Locale, Translate } from './messages.ts'
import { Paged } from './paged.tsx'
import { trashApi, type BinHome, type Returned } from './trash-api.ts'
import { binAreas, binKind, binLabel, binPlace, isBinArea, type BinArea } from './trash-kinds.ts'
import { backText, binPage, whyLabel } from './trash-undo.tsx'

const oneDay = 86_400_000
const isTeamBin = (org: Organization | undefined) => org !== undefined && canInvite(org) && !org.archived

// What was deleted on this website, by whom and what comes back.
export function TrashPage({ t }: { t: Translate }) {
  const { site, data } = usePage()
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  if (!site.canStart) return <Closed t={t} />
  const home = { kind: 'site', id: site.workspaceId, access: site.accessRevision } as const
  return <Bin key={site.workspaceId} home={home} org={isTeamBin(org) ? org : undefined} />
}
// The same for what belongs to the organization itself.
export function OrganizationTrash({ organization: o }: { organization: Organization }) {
  const { t } = useSessionPage()
  if (!isTeamBin(o)) return <Closed t={t} />
  const home = { kind: 'team', id: o.organizationId, access: o.accessRevision } as const
  return <Bin key={o.organizationId} home={home} org={o} />
}
const Closed = ({ t }: { t: Translate }) => (
  <>
    <PageHeader title={t('tbTitle')} />
    <Notice icon="shield" title={t('notAvailable')} />
  </>
)

type Named = Pick<TrashEntry, 'id' | 'kind' | 'label'>
// A step is chosen as a whole except some entries, or by single entries.
type Chosen = { all: boolean; rows: Map<string, TrashRow> }
type Picks = ReadonlyMap<string, Chosen>
const none: Picks = new Map()
const free = ({ state }: TrashRow) => state === 'ready'
const freeIn = (step: TrashStep) => step.count - step.items.filter((row) => !free(row)).length
const sizeOf = (step: TrashStep, pick: Chosen | undefined) =>
  !pick ? 0 : pick.all ? Math.max(0, freeIn(step) - pick.rows.size) : pick.rows.size
const holds = (pick: Chosen | undefined, row: TrashRow) =>
  free(row) && !!pick && pick.all !== pick.rows.has(row.id)

function Bin({ home, org }: { home: BinHome; org: Organization | undefined }) {
  const page = useSessionPage()
  const { t, data, generation, feed, go, href, search } = page
  const queries = useQueryClient()
  const website = useContext(PageContext)?.site
  const site = website?.organizationId === org?.organizationId ? website : undefined
  const area = isBinArea(search.filter) ? search.filter : undefined
  const who = search.binWho
  const narrow = { area, who }
  const api = trashApi(data.identity.session, home)
  const access = ['trash', generation, home.kind, home.id, home.access]
  const query = useInfiniteQuery({
    queryKey: [...access, narrow],
    queryFn: ({ pageParam, signal }) => api.steps({ ...narrow, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }: TrashSteps) => nextCursor ?? undefined,
    // Another filter keeps the previous rows until its own arrive.
    placeholderData: (previous, before) =>
      JSON.stringify(before?.queryKey.slice(0, -1)) === JSON.stringify(access) ? previous : undefined,
    gcTime: 0,
    retry: false,
  })
  const scope = JSON.stringify(narrow)
  const [chosen, choose] = useState({ scope, picks: none })
  const picks = chosen.scope === scope ? chosen.picks : none
  const setPicks = (next: Picks) => choose({ scope, picks: next })
  const [result, setResult] = useState<{ rows: Named[]; items: Returned[] }>()
  const command = useCommand(scope)

  const steps = query.data?.pages.flatMap(({ items }) => items) ?? []
  const counts = query.data?.pages[0]?.counts
  const change = (next: { filter?: BinArea | undefined; binWho?: string | undefined }) => {
    const [route, place] = binPage(home)
    go(route, { ...place, filter: area, binWho: who, ...next }, true)
  }
  const again = () => {
    queries.invalidateQueries({ queryKey: access }).catch(feed.fail)
    feed.refresh()
  }
  // One entry answers in a short message, everything else with a line for each.
  const bring = (rows: Named[], known: Named[] = []) =>
    api.bring({ ids: rows.map(({ id }) => id) }).then(({ items }) => {
      const [only] = rows
      if (only && rows.length === 1 && !known.length && !items[0]?.error)
        return announce({ text: backText(t, { kind: only.kind, name: binLabel(t, only), count: 1 }) })
      const seen = new Map([...known, ...rows].map((row) => [row.id, row]))
      const answers = new Map(
        [...(result && known.length ? result.items : []), ...items].map((i) => [i.id, i]),
      )
      for (const { id, needs } of items) {
        if (!needs || seen.has(needs.id)) continue
        const row = seen.get(id)
        seen.delete(id)
        seen.set(needs.id, needs)
        if (row) seen.set(id, row)
      }
      setResult({ rows: [...seen.values()], items: [...answers.values()] })
    })
  const back = (rows: Named[], known?: Named[]) => command.run(() => bring(rows, known), again)
  // A long step was never loaded completely, so its entries are read first.
  async function gather() {
    const rows: TrashRow[] = []
    for (const step of steps) {
      const pick = picks.get(step.id)
      if (!pick) continue
      if (!pick.all) rows.push(...pick.rows.values())
      else rows.push(...(await wholeOf(step)).filter((row) => !pick.rows.has(row.id)))
    }
    return rows
  }
  const wholeOf = async (step: TrashStep) =>
    (step.items.length < step.count ? await api.whole(step.id, narrow) : step.items).filter(free)

  const shown = steps.filter((step) => freeIn(step))
  const full = (step: TrashStep) => sizeOf(step, picks.get(step.id)) === freeIn(step)
  const count = steps.reduce((sum, step) => sum + sizeOf(step, picks.get(step.id)), 0)
  const pickStep = (list: TrashStep[], on: boolean) => {
    const next = new Map(picks)
    for (const { id } of list) {
      if (on) next.set(id, { all: true, rows: new Map() })
      else next.delete(id)
    }
    setPicks(next)
  }
  const pickRow = (step: TrashStep, row: TrashRow) => {
    const pick = picks.get(step.id) ?? { all: false, rows: new Map<string, TrashRow>() }
    const rows = new Map(pick.rows)
    if (!rows.delete(row.id)) rows.set(row.id, row)
    const next = new Map(picks).set(step.id, { ...pick, rows })
    if (!sizeOf(step, next.get(step.id))) next.delete(step.id)
    setPicks(next)
  }

  const places =
    org &&
    site &&
    isTeamBin(org) &&
    ([
      ['site', site.workspaceId, site.domain],
      ['team', org.organizationId, org.name],
    ] as const)
  const address = (kind: BinHome['kind']) =>
    binPage({ kind, id: (kind === 'site' ? site?.workspaceId : org?.organizationId) ?? '' })
  const head = (
    <PageHeader
      title={t('tbTitle')}
      tabs={
        places
          ? {
              label: t('tbPlaces'),
              items: places.map(([id, , label]) => ({ id, label })),
              selected: home.kind,
              change: (kind) => go(...address(kind)),
              href: (kind) => href(...address(kind)),
            }
          : undefined
      }
    />
  )
  return (
    <div className="stack">
      {head}
      {command.problem}
      <ResultPanel query={query}>
        {() =>
          counts?.total ? (
            <section className="panel bin" aria-busy={query.isPlaceholderData || command.pending}>
              <Narrowing counts={counts} area={area} who={who} change={change} />
              {steps.length ? (
                <>
                  <div className="bin-row bin-head">
                    <Check
                      hiddenLabel
                      label={t('tbSelectAll')}
                      checked={shown.length > 0 && shown.every(full)}
                      mixed={count > 0}
                      disabled={!shown.length}
                      change={(on) => pickStep(shown, on)}
                    />
                    <span className="bin-what">{t('tbWhat')}</span>
                    <span className="bin-then">{t('tbThen')}</span>
                    <span>{t('tbLeft')}</span>
                  </div>
                  {byDay(steps).map(([day, list]) => (
                    <section key={day}>
                      <h2 className="bin-day">{t(day)}</h2>
                      <ul className="bin-steps">
                        {list.map((step) => (
                          <Step
                            key={step.id}
                            step={step}
                            pick={picks.get(step.id)}
                            access={access}
                            narrow={narrow}
                            api={api}
                            busy={command.pending}
                            pickStep={(on) => pickStep([step], on)}
                            pickRow={(row) => pickRow(step, row)}
                            back={(rows) => back(rows)}
                            backAll={() => command.run(async () => bring(await wholeOf(step)), again)}
                          />
                        ))}
                      </ul>
                    </section>
                  ))}
                </>
              ) : (
                <State
                  icon="trash"
                  title={t('tbNoHits')}
                  action={
                    <Button onClick={() => change({ filter: undefined, binWho: undefined })}>
                      {t('tbShowAll')}
                    </Button>
                  }
                />
              )}
              <div className="pager bin-foot">
                <span className="pager-range">{t('tbFoot')}</span>
                {query.hasNextPage && (
                  <Button
                    disabled={query.isFetchingNextPage}
                    onClick={() => {
                      query.fetchNextPage().catch(feed.fail)
                    }}
                  >
                    {t('tbMore')}
                  </Button>
                )}
              </div>
            </section>
          ) : (
            <EmptyState
              state="empty"
              backdrop={
                <GhostTable
                  label={t('tbTitle')}
                  columns={[t('tbWhat'), t('tbThen'), t('tbLeft')]}
                  rows={6}
                />
              }
              title={t('tbEmpty')}
              note={t('tbEmptyNote')}
            />
          )
        }
      </ResultPanel>
      {count > 0 && (
        <SelectionBar
          label={t('tbSelect')}
          count={t('tbSelected', { count })}
          actions={[
            {
              id: 'back',
              label: t('tbBack'),
              short: t('tbBack'),
              icon: 'refresh',
              priority: 1,
              busy: command.pending,
              disabled: command.pending,
              run: () =>
                command.run(async () => {
                  await bring(await gather())
                  setPicks(none)
                }, again),
            },
          ]}
          close={() => setPicks(none)}
          closeLabel={t('tbSelectionOff')}
          moreLabel={t('tbMoreActions')}
        />
      )}
      {result && (
        <Result
          {...result}
          busy={command.pending}
          problem={command.problem}
          close={() => {
            command.clear()
            setResult(undefined)
          }}
          back={(rows) => back(rows, result.rows)}
        />
      )}
    </div>
  )
}

// Areas with what lies there, then who deleted it. The numbers never follow the choice, so
// nothing moves.
function Narrowing({
  counts,
  area,
  who,
  change,
}: {
  counts: TrashCounts
  area: BinArea | undefined
  who: string | undefined
  change: (next: { filter?: BinArea | undefined; binWho?: string | undefined }) => void
}) {
  const { t, locale } = useSessionPage()
  const held = new Map(counts.areas.map((entry) => [entry.area, entry.count]))
  const areas = (Object.keys(binAreas) as BinArea[]).filter((id) => held.has(id) || id === area)
  const chip = (id: BinArea | undefined, label: Label, count: number) => (
    <Button
      key={label}
      variant="ghost"
      className="table-chip"
      aria-pressed={id === area}
      onClick={() => change({ filter: id })}
    >
      {t(label)}
      <b>{count.toLocaleString(locale)}</b>
    </Button>
  )
  const people = counts.who.some(({ connection }) => !connection)
  const programs = counts.who.some(({ connection }) => connection)
  const known =
    !who || who === 'people' || who === 'programs' || counts.who.some(({ key }) => key === who)
  return (
    <div className="bin-tools">
      <span className="table-quick" role="group" aria-label={t('tbAreas')}>
        {chip(undefined, 'tbAll', counts.total)}
        {areas.map((id) => chip(id, binAreas[id].label, held.get(id) ?? 0))}
      </span>
      <Select
        label={t('tbBy')}
        value={(known && who) || ''}
        options={[
          { value: '', label: t('tbAnyone') },
          ...(people && programs
            ? [
                { value: 'people', label: t('tbPeople') },
                { value: 'programs', label: t('tbPrograms') },
              ]
            : []),
          ...counts.who.map((author) => ({ value: author.key, label: authorName(t, author) })),
        ]}
        change={(value) => change({ binWho: value || undefined })}
      />
    </div>
  )
}

type Author = Pick<TrashStep, 'by' | 'connection'>
const authorName = (t: Translate, { by, connection }: Author) =>
  connection
    ? t('tbFor', { program: connection, name: by ?? t('tbSomebodyFor') })
    : (by ?? t('tbSomebody'))
function Face({ by, connection }: Author) {
  const letters = by
    ?.split(/\s+/)
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
  return (
    <span className={'bin-face' + (connection ? ' bot' : '')} aria-hidden="true">
      {connection ? <Icon name="bot" /> : (letters ?? <Icon name="user" />)}
    </span>
  )
}

const days = (from: number, to: number) => {
  const start = (time: number) => new Date(time).setHours(0, 0, 0, 0)
  return Math.round((start(to) - start(from)) / oneDay)
}
function when(time: number, locale: Locale) {
  const ago = days(time, Date.now())
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(time)
  return ago < 2
    ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-ago, 'day') + ', ' + clock
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(time)
}
function byDay(steps: TrashStep[]) {
  const groups = new Map<Label, TrashStep[]>()
  for (const step of steps) {
    const ago = days(step.at, Date.now())
    const day = ago < 1 ? 'tbToday' : ago < 2 ? 'tbYesterday' : ago < 7 ? 'tbWeek' : 'tbOlder'
    groups.set(day, [...(groups.get(day) ?? []), step])
  }
  return [...groups]
}
function Left({ until }: { until: number }) {
  const { t } = useSessionPage()
  const count = Math.min(trashDays, Math.max(1, Math.ceil((until - Date.now()) / oneDay)))
  const tone = count <= 3 ? ' bad' : count <= 7 ? ' warn' : ''
  return (
    <span className={'bin-left' + tone} title={t('tbDaysLeft', { count })}>
      <span>{t('tbDays', { count })}</span>
      <Share className="bin-bar" value={(count / trashDays) * 100} />
    </span>
  )
}
// The area and the kind, the kind alone when both are the same word.
function placeText(t: Translate, kinds: string[]) {
  const [first, ...more] = kinds
  const area = (kind: string) => {
    const place = trashArea(kind)
    return isBinArea(place) ? t(binAreas[place].label) : ''
  }
  if (!first || more.length) return [...new Set(kinds.map(area))].filter(Boolean).join(', ')
  return [...new Set([area(first), t(binKind(first).name)])].filter(Boolean).join(', ')
}
const thenLabel = ({ state, kind }: TrashRow): Label =>
  state === 'role' ? 'tbRole' : state === 'gone' ? 'tbGone' : binKind(kind).back

function Step({
  step,
  pick,
  access,
  narrow,
  api,
  busy,
  pickStep,
  pickRow,
  back,
  backAll,
}: {
  step: TrashStep
  pick: Chosen | undefined
  access: readonly unknown[]
  narrow: { area: string | undefined; who: string | undefined }
  api: ReturnType<typeof trashApi>
  busy: boolean
  pickStep: (on: boolean) => void
  pickRow: (row: TrashRow) => void
  back: (rows: Named[]) => void
  backAll: () => void
}) {
  const { t, locale } = useSessionPage()
  const [only] = step.items
  const single = step.count === 1 ? only : undefined
  const held = step.count > step.items.length
  // A long step opens on demand, everything else shows what it holds.
  const [open, setOpen] = useState(!held)
  const able = freeIn(step)
  const size = sizeOf(step, pick)
  const whole = able > 0 && size === able
  const what = (single && binLabel(t, single)) ?? t('tbEntries', { count: step.count })
  const [before, after] = t('tbDeleted', { who: authorName(t, step), what: '\n' }).split('\n')
  const label = single ? what : t('tbDeleted', { who: authorName(t, step), what })
  return (
    <li className={whole ? 'chosen' : undefined}>
      <div className="bin-row">
        <Check
          hiddenLabel
          label={t('tbSelectOne', { name: label })}
          checked={whole}
          mixed={size > 0}
          disabled={!able}
          change={pickStep}
        />
        <Face {...step} />
        <span className="bin-what">
          <span>
            {before}
            <b>{what}</b>
            {after}
          </span>
          <small>
            {placeText(
              t,
              step.kinds.map(({ kind }) => kind),
            )}
            , {when(step.at, locale)}
          </small>
        </span>
        <span className="bin-then">
          {single ? (
            <small>{t(thenLabel(single))}</small>
          ) : (
            <Button variant="link" aria-expanded={open} onClick={() => setOpen(!open)}>
              {t(open ? 'tbHide' : 'tbShow')}
            </Button>
          )}
        </span>
        <Left until={step.expiresAt} />
        <span className="bin-act">
          {single ? (
            free(single) && (
              <Button
                disabled={busy}
                aria-label={t('tbBackOne', { name: what })}
                onClick={() => back([single])}
              >
                {t('tbBack')}
              </Button>
            )
          ) : (
            <Button disabled={busy || !able} onClick={backAll}>
              {t('tbBackAll', { count: able })}
            </Button>
          )}
        </span>
      </div>
      {!single && open && (
        <Entries
          step={step}
          more={held}
          access={access}
          narrow={narrow}
          api={api}
          row={(row) => (
            <li key={row.id} className={'bin-item' + (!whole && holds(pick, row) ? ' chosen' : '')}>
              <Check
                hiddenLabel
                label={t('tbSelectOne', { name: binLabel(t, row) })}
                checked={holds(pick, row)}
                disabled={!free(row)}
                change={() => pickRow(row)}
              />
              <Icon name={binKind(row.kind).icon} />
              <span className="bin-what">
                <b title={binLabel(t, row)}>{binLabel(t, row)}</b>
                <small>{placeText(t, [row.kind])}</small>
                <small>{t(thenLabel(row))}</small>
              </span>
              {free(row) && (
                <Button
                  variant="link"
                  disabled={busy}
                  aria-label={t('tbBackOne', { name: binLabel(t, row) })}
                  onClick={() => back([row])}
                >
                  {t('tbBack')}
                </Button>
              )}
            </li>
          )}
        />
      )}
    </li>
  )
}
function Entries({
  step,
  more,
  access,
  narrow,
  api,
  row,
}: {
  step: TrashStep
  more: boolean
  access: readonly unknown[]
  narrow: { area: string | undefined; who: string | undefined }
  api: ReturnType<typeof trashApi>
  row: (row: TrashRow) => ReactNode
}) {
  const { t, feed } = useSessionPage()
  const query = useInfiniteQuery({
    queryKey: [...access, 'step', step.id, narrow],
    queryFn: ({ pageParam, signal }) => api.entries(step.id, { ...narrow, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    enabled: more,
    gcTime: 0,
    retry: false,
  })
  const rows = query.data?.pages.flatMap(({ items }) => items) ?? step.items
  return (
    <>
      <ul className="bin-items" aria-busy={query.isFetching}>
        {rows.map(row)}
      </ul>
      {(query.isError || query.hasNextPage) && (
        <div className="bin-more">
          <Button
            variant="link"
            disabled={query.isFetching}
            onClick={() => {
              ;(query.isError ? query.refetch() : query.fetchNextPage()).catch(feed.fail)
            }}
          >
            {t(query.isError ? 'retry' : 'tbShowMore')}
          </Button>
        </div>
      )}
    </>
  )
}

// What came back and what did not, with the reason and the next step.
export function Result({
  rows,
  items,
  busy,
  problem,
  close,
  back,
}: {
  rows: Named[]
  items: Returned[]
  busy: boolean
  problem: ReactNode
  close: () => void
  back: (rows: Named[]) => void
}) {
  const { t, go, href, data } = useSessionPage()
  const website = useContext(PageContext)?.site
  const answers = new Map(items.map((item) => [item.id, item]))
  const done = rows.filter(({ id }) => answers.get(id)?.error === null).length
  const waiting = items.find(({ needs }) => needs)
  const title =
    done === rows.length
      ? t('tbResult')
      : done
        ? t('tbResultSome', { done, count: rows.length })
        : t(waiting?.needs?.kind === 'ai_visibility.question' ? 'tbAnswerFirst' : 'tbResultNone')
  const order = [...rows].sort(
    (a, b) => Number(!answers.get(a.id)?.error) - Number(!answers.get(b.id)?.error),
  )
  const org = website?.organizationId ?? data.directory?.organizations[0]?.organizationId
  return (
    <Dialog title={title} close={close} closeLabel={t('close')}>
      <div className="stack bin-result">
        {problem}
        {/* The window keeps its size when the second try changes the lines. */}
        <Paged items={waiting ? rows : order} most={7} of={waiting?.id ?? ''}>
          {(shown) => (
            <ul>
              {shown.map((row) => {
                const answer = answers.get(row.id)
                const error = answer?.error
                const needs = answer?.needs
                const place = binPlace(row)
                const there = place && {
                  ...place.search,
                  ...(place.route === '/tools' ? { org } : { site: website?.workspaceId }),
                }
                const makesRoom =
                  error === 'duplicate' ||
                  error === 'limit_reached' ||
                  (error === 'conflict' && row.kind === 'automation.schedule')
                return (
                  <li key={row.id} className={answer && (error ? 'stays' : 'back')}>
                    <Icon
                      name={answer && !error ? 'done' : answer ? 'warning' : binKind(row.kind).icon}
                    />
                    <span className="bin-what">
                      <b title={binLabel(t, row)}>{binLabel(t, row)}</b>
                      <small>
                        {answer && !error
                          ? t('tbHere') + '. ' + t(binKind(row.kind).back) + '.'
                          : needs
                            ? t('tbNeeds', { name: binLabel(t, needs) })
                            : error
                              ? t(whyLabel(error, row.kind))
                              : t('tbWaits')}
                      </small>
                    </span>
                    {makesRoom && there && (
                      <Button
                        variant="link"
                        href={href(place.route, there)}
                        onClick={() => go(place.route, there)}
                      >
                        {t('tbGoArea', { area: t(place.label) })}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </Paged>
        <div className="actions end">
          <Button onClick={close}>{t('close')}</Button>
          {waiting?.needs && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                const both = new Set([waiting.id, waiting.needs?.id])
                back(rows.filter(({ id }) => both.has(id)))
              }}
            >
              {t('tbBoth')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
