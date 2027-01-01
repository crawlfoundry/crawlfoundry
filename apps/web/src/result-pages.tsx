import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  EmptyState,
  Field,
  GhostTable,
  Icon,
  Loading,
  PageHeader,
  Pager,
  SelectionBar,
} from '@crawlfoundry/ui'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { resultPageRows, type ResultRow, type ResultWish } from '@crawlfoundry/contracts/result-pages'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { downloadBlob } from './delimited.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { pagerText } from './overview-pager.ts'
import { KeywordDatabaseLink } from './keyword-database-link.tsx'
import { useResearchTabs } from './research-tabs.ts'
import {
  namedSubject,
  placeText,
  sameSubject,
  stored,
  subjectKey,
  subjectSearch,
  useCourses,
  useResultPages,
  useStoredChanged,
  type Subject,
} from './result-pages-data.ts'
import { ResultComparePage } from './result-pages-compare.tsx'
import { ResultCoursePage } from './result-pages-course.tsx'
import { LookUpDialog, ResultOrderDialog, useOrders } from './result-pages-order.tsx'
import { MarketLink } from './provider-link.tsx'
import { OwnPosition, Refused } from './result-pages-parts.tsx'
import { ResultReading } from './result-pages-reading.tsx'
import { useSiteOptions } from './site-options.ts'

type Buying =
  | { kind: 'new'; text?: string | undefined }
  | { kind: 'wish'; title: string; wish: ResultWish; town: string | null; group: boolean }
type Told = { text: ReactNode; undo?: (() => void) | undefined }

// Result pages of any phrase: the phrases on the left, the page of one on the right. Both keep
// their size whatever is chosen, long lists scroll inside.
export function ResultPages() {
  const { t, site, search, go, href, data, locale } = usePage()
  const api = useResultPages()
  const tabs = useResearchTabs('results')
  const options = useSiteOptions()
  const changed = useStoredChanged()
  const command = useCommand('result-pages-list')
  const [text, setText] = useState(search.kwText ?? '')
  const [picked, setPicked] = useState<ReadonlyMap<string, Subject>>(new Map())
  const [buying, setBuying] = useState<Buying>()
  const [told, setTold] = useState<Told>()
  const orders = useOrders((text, order) =>
    setTold({
      text: (
        <>
          {text} <MarketLink issue={order} />
        </>
      ),
    }),
  )
  const courses = useCourses()
  const page = search.page ?? 1
  const filter = search.kwText ?? ''
  // One view of a phrase needs the list only to complete an address without a place.
  const view = search.term ? search.rsView : undefined
  const placed = !!(search.kwMarket && search.kwLanguage && search.kwDevice)
  const list = useSiteQuery(
    [stored, { part: 'list', filter, page }],
    (signal) => api.list({ search: filter, page }, signal),
    !view || !placed,
    (value) => value.running.length > 0 && !orders.waiting,
  )
  useEffect(() => {
    if (view || text.trim() === filter) return
    const timer = setTimeout(
      () => go('/ergebnisse', { ...search, kwText: text.trim() || undefined, page: undefined }, true),
      300,
    )
    return () => clearTimeout(timer)
  }, [text])
  const rows = list.data?.rows ?? []
  const named = useMemo(
    () => namedSubject(search, [...rows, ...(list.data?.running ?? [])], options.data),
    [search, list.data, options.data],
  )
  const shown = named ?? (search.term ? undefined : rows[0])
  // A page that was opened from elsewhere and is not in the list stands first in it.
  const guest = named && list.data && !filter && page === 1 && !known(named) ? named : undefined
  function known(subject: Subject) {
    return [...rows, ...(list.data?.running ?? [])].some((row) => sameSubject(row, subject))
  }
  const here = { site: site.workspaceId }
  const own = { ...here, kwText: search.kwText, page: search.page }
  const manages = managesSite(data, site)
  const chosen = [...picked.values()]
  const first = chosen[0]
  const together = (key: (subject: Subject) => unknown) =>
    chosen.every((subject) => key(subject) === (first && key(first)))
  const onePlace = together((subject) => subjectKey({ ...subject, phrase: '' }))
  const course = (subjects: Subject[]): Buying | undefined => {
    const [one] = subjects
    return (
      one && {
        ...{ kind: 'wish', title: t('srpCourse'), town: null, group: subjects.length > 1 },
        wish: {
          kind: 'serp_history',
          fresh: false,
          phrases: [...new Map(subjects.map(({ phrase }) => [normalize(phrase), phrase])).values()],
          ...{ market: one.market, language: one.language },
        },
      }
    )
  }
  const again = (subjects: Subject[]): Buying | undefined => {
    const [one] = subjects
    if (!one) return
    const { market, language, device, location } = one
    return {
      ...{ kind: 'wish', title: t('srpAgain'), town: one.town ?? null, group: false },
      wish: {
        ...{ kind: 'serps', fresh: true, phrases: subjects.map(({ phrase }) => phrase) },
        ...{ market, language, device, location, depth: 10 },
      },
    }
  }
  function toggle(subject: Subject, on: boolean) {
    const next = new Map(picked)
    if (on) next.set(subjectKey(subject), subject)
    else next.delete(subjectKey(subject))
    setPicked(next)
  }
  function remove(subjects: Subject[]) {
    command.run(
      () => api.remove(subjects),
      ({ entries }) => {
        setPicked(new Map())
        if (shown && subjects.some((subject) => sameSubject(subject, shown)))
          go('/ergebnisse', own, true)
        setTold({
          text: t('srpRemoved', { count: subjects.length }),
          undo: () =>
            command.run(
              () => api.restore(entries),
              () => {
                setTold({ text: t('srpRestored') })
                changed().catch(() => undefined)
              },
            ),
        })
        changed().catch(() => undefined)
      },
    )
  }
  const save = (subjects: Subject[]) =>
    command.run(
      () => api.file(subjects),
      (file) => downloadBlob(site.domain + '-result-pages.csv', file),
    )
  const row = (
    subject: Subject,
    state: Pick<ResultRow, 'position' | 'depth' | 'unknown' | 'expired'> | 'running' | 'new',
  ) => (
    <PhraseRow
      key={subjectKey(subject)}
      {...{ subject, state }}
      active={!!shown && sameSubject(shown, subject)}
      search={own}
      pick={
        typeof state === 'object'
          ? { on: picked.has(subjectKey(subject)), change: (on) => toggle(subject, on) }
          : undefined
      }
    />
  )
  const empty = list.data && !filter && page === 1 && !rows.length && !list.data.running.length
  const lookUp = (
    <Button
      variant="primary"
      icon="plus"
      disabled={!site.canStart}
      onClick={() => setBuying({ kind: 'new' })}
    >
      {t('srpLookUp')}
    </Button>
  )
  function content() {
    if (list.isError) return <Refused query={list} />
    if (!list.data) return <Loading label={t('loading')} />
    if (empty && !guest)
      return (
        <EmptyState
          state="start"
          backdrop={
            <GhostTable
              label={t('srpTitle')}
              columns={[t('srpPhrases'), t('srpOwn'), t('srpHitsNone'), t('srpCourse')]}
            />
          }
          title={t('srpEmpty')}
          action={lookUp}
        />
      )
    const { total, running } = list.data
    return (
      <div className="srp-room">
        <div className={'srp-read' + (search.term ? ' open' : '')}>
          <section className="panel srp-list" aria-label={t('srpPhrases')}>
            <header className="panel-title">
              <h2>{t('srpPhrases')}</h2>
              <span className="sub srp-num">{total.toLocaleString(locale)}</span>
              {lookUp}
            </header>
            <div className="srp-find">
              <Field type="search" label={t('srpFind')} value={text} change={setText} maxLength={200} />
            </div>
            <ul className="srp-rows">
              {guest && row(guest, 'new')}
              {running.map((subject) => row(subject, 'running'))}
              {rows.map((entry) => row(entry, entry))}
              {!rows.length && !running.length && !guest && (
                <li className="srp-none">{t('srpNoneFound')}</li>
              )}
            </ul>
            {total > resultPageRows && (
              <Pager
                {...{ page, total, pageSize: resultPageRows }}
                change={(next) => go('/ergebnisse', { ...search, page: next.page })}
                text={pagerText(t, locale)}
              />
            )}
          </section>
          {shown ? (
            <ResultReading
              subject={shown}
              back={{ href: href('/ergebnisse', own), run: () => go('/ergebnisse', own) }}
              lookUp={(phrase) => setBuying({ kind: 'new', text: phrase })}
              again={() => setBuying(again([shown]))}
              polling={!orders.waiting}
            />
          ) : (
            <section className="panel srp-page">
              <p className="srp-none">{t('srpNoneFound')}</p>
            </section>
          )}
        </div>
      </div>
    )
  }
  function phrases() {
    if (!view)
      return (
        <>
          <PageHeader title={t('keywordResearch')} tabs={tabs} actions={<KeywordDatabaseLink />} />
          {command.problem}
          {content()}
        </>
      )
    if (!named) return list.isError ? <Refused query={list} /> : <Loading label={t('loading')} />
    if (view === 'compare')
      return (
        <ResultComparePage
          key={subjectKey(named)}
          subject={named}
          lookUp={() => setBuying({ kind: 'new', text: named.phrase })}
          tell={(text) => setTold({ text })}
        />
      )
    return (
      <ResultCoursePage
        subject={named}
        polling={!orders.waiting}
        buy={(subjects) => setBuying(course(subjects))}
      />
    )
  }
  return (
    <div className="stack">
      {phrases()}
      {!view && chosen.length > 0 && (
        <SelectionBar
          label={t('srpSelection')}
          count={t('srpSelected', { count: chosen.length })}
          closeLabel={t('srpClear')}
          moreLabel={t('srpMore')}
          close={() => setPicked(new Map())}
          actions={[
            {
              ...{ id: 'course', icon: 'trend', short: t('srpCourse'), priority: 1 },
              label: t('srpCourse'),
              run: () => {
                setPicked(new Map())
                courses.open(chosen)
              },
            },
            {
              ...{ id: 'file', icon: 'download', short: t('srpFile'), priority: 2 },
              label: t('srpFileLong'),
              disabled: command.pending,
              run: () => save(chosen),
            },
            {
              ...{ id: 'again', icon: 'refresh', short: t('srpAgain'), priority: 3 },
              label: onePlace ? t('srpAgain') : t('srpOnePlace'),
              disabled: !onePlace || !site.canStart,
              run: () => setBuying(again(chosen)),
            },
            ...(manages
              ? [
                  {
                    ...{ id: 'remove', icon: 'trash' as const, short: '', priority: 4 },
                    ...{ label: t('srpRemove'), iconOnly: true, disabled: command.pending },
                    run: () => remove(chosen),
                  },
                ]
              : []),
          ]}
        />
      )}
      {buying?.kind === 'new' && (
        <LookUpDialog
          {...(buying.text && { start: buying.text })}
          close={() => setBuying(undefined)}
          bought={(order, subject) => {
            setBuying(undefined)
            orders.add(order)
            go('/ergebnisse', { ...here, ...subjectSearch(subject) })
          }}
        />
      )}
      {buying?.kind === 'wish' && (
        <ResultOrderDialog
          {...{ title: buying.title, wish: buying.wish, town: buying.town, group: buying.group }}
          close={() => setBuying(undefined)}
          bought={(order) => {
            setBuying(undefined)
            setPicked(new Map())
            orders.add(order)
          }}
        />
      )}
      {told && <Toast {...told} close={() => setTold(undefined)} />}
    </div>
  )
}

function PhraseRow({
  subject,
  state,
  active,
  search,
  pick,
}: {
  subject: Subject
  state: Pick<ResultRow, 'position' | 'depth' | 'unknown' | 'expired'> | 'running' | 'new'
  active: boolean
  search: { site: string; kwText?: string | undefined; page?: number | undefined }
  pick: { on: boolean; change: (on: boolean) => void } | undefined
}) {
  const { t, go, href, locale } = usePage()
  const { phrase } = subject
  const target = { ...search, ...subjectSearch(subject) }
  const course = { site: search.site, ...subjectSearch(subject, 'history') }
  return (
    <li className={'srp-row' + (active ? ' on' : '')}>
      {pick ? (
        <Check label={t('srpPick', { phrase })} hiddenLabel checked={pick.on} change={pick.change} />
      ) : (
        <span />
      )}
      <a
        className="srp-open"
        href={href('/ergebnisse', target)}
        aria-current={active ? 'true' : undefined}
        title={phrase}
        onClick={(event) => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          go('/ergebnisse', target)
        }}
      >
        {phrase}
      </a>
      <span className="srp-place">
        {state === 'running' ? t('srpOnWay') : placeText(subject, locale, t)}
      </span>
      <span className="srp-rank">
        {typeof state === 'object' ? (
          <OwnPosition {...state} />
        ) : (
          state === 'running' && <Icon name="loading" />
        )}
      </span>
      <Button
        variant="link"
        icon="trend"
        className="srp-course"
        aria-label={t('srpCourseOf', { phrase })}
        href={href('/ergebnisse', course)}
        onClick={() => go('/ergebnisse', course)}
      >
        {t('srpCourse')}
      </Button>
    </li>
  )
}

// What just happened, with the way back while it is on the screen.
export function Toast({ text, undo, close }: Told & { close: () => void }) {
  const { t } = usePage()
  useEffect(() => {
    const timer = setTimeout(close, 12000)
    return () => clearTimeout(timer)
  }, [text])
  return (
    <div className="kd-toasts" role="status">
      <div className="kd-toast">
        <Icon name="done" />
        <span>{text}</span>
        {undo && (
          <Button variant="link" onClick={undo}>
            {t('kwUndo')}
          </Button>
        )}
        <Button variant="ghost" icon="close" aria-label={t('close')} onClick={close} />
      </div>
    </div>
  )
}
