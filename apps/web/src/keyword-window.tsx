import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Button, DataTable, Dialog, Field, Icon, type Column } from '@crawlfoundry/ui'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { adopt, canRevert, lookup, revert, type Adoption, type Target } from './keyword-window-adopt.ts'
import { KeywordBar } from './keyword-window-bar.tsx'
import './keyword-window.css'

// One window behind every number that stands for a list of keywords: search,
// sort, choose, add to a list. A second level replaces the content of the same
// window, the way back stands left of its title.

type Note = { text: string; change?: Adoption; restore?: () => void }

// Adopts chosen keywords of one market, with the result and its undo.
export function useAdoption(market: Market) {
  const { t, client, site } = usePage()
  const canDelete = !!useSiteOptions().data?.canManage
  const { run, pending, problem, clear } = useCommand('keyword-window')
  const [note, setNote] = useState<Note>()
  const [saved, setSaved] = useState<ReadonlyMap<string, boolean>>(new Map())
  const asked = useRef(new Set<string>())
  const allowed = !!site.modules?.includes('keywords') && site.canStart
  const { market: country, language, device, engine, location } = market
  const place = useMemo(
    () => ({ market: country, language, device, engine, location }),
    [country, language, device, engine, location],
  )
  // Marks the shown keywords that are in the database already. A failed check
  // shows no mark, the adoption checks again by itself.
  const check = useCallback(
    (phrases: string[]) => {
      const open = phrases.filter((phrase) => !asked.current.has(phrase))
      if (!open.length) return
      for (const phrase of open) asked.current.add(phrase)
      lookup(client, place, open, new AbortController().signal)
        .then((found) =>
          setSaved((old) => new Map([...old, ...[...found].map(([p, id]) => [p, !!id] as const)])),
        )
        .catch(() => {
          for (const phrase of open) asked.current.delete(phrase)
        })
    },
    [client, place],
  )
  function describe(change: Adoption) {
    const count = change.added.length + change.joined.length
    const { known, missed, target } = change
    const list = target.type === 'list' ? target.list : ''
    const done = {
      list: 'kwAddedToList',
      track: 'kwAddedToRankings',
      save: 'kwAddedToDatabase',
    } as const
    const old = { list: 'kwKnownInList', track: 'kwKnownInRankings', save: 'kwKnownInDatabase' } as const
    return [
      count > 0 || !known ? t(done[target.type], { count, list }) : t('kwNothingAdded'),
      known > 0 && t(old[target.type], { count: known, list }),
      missed > 0 && t('kwMissed', { count: missed }),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return {
    allowed,
    pending,
    problem,
    note,
    saved,
    check,
    dismiss: () => {
      setNote(undefined)
      clear()
    },
    add: (phrases: string[], target: Target, chosen: { clear: () => void; restore: () => void }) => {
      setNote(undefined)
      run(
        () => adopt(client, place, phrases, target),
        (change) => {
          setNote({ text: describe(change), change, restore: chosen.restore })
          if (change.missed) return
          chosen.clear()
          for (const phrase of phrases) asked.current.add(phrase)
          setSaved((old) => new Map([...old, ...phrases.map((p) => [p, true] as const)]))
        },
      )
    },
    undo:
      note?.change && canRevert(note.change, canDelete)
        ? () => {
            const { change, restore } = note
            if (!change) return
            run(
              () => revert(client, change, canDelete),
              (kept) => {
                const shown = [...asked.current]
                asked.current.clear()
                check(shown)
                restore?.()
                setNote({
                  text: [t('kwUndone'), kept > 0 && t('kwKept', { count: kept })]
                    .filter(Boolean)
                    .join(' · '),
                })
              },
            )
          }
        : undefined,
  }
}
export type AdoptionState = ReturnType<typeof useAdoption>

// The result of the last change: at the foot of the window, on the page as a
// note at the lower edge.
export function AdoptionNote({ state, floating = false }: { state: AdoptionState; floating?: boolean }) {
  const { t } = usePage()
  const { note, problem, pending, undo, dismiss } = state
  if (!note && !problem) return null
  return (
    <div className={floating ? 'kd-toast kw-toast' : 'kw-note'} role="status">
      {problem ?? (
        <>
          <Icon name="done" />
          <span>{note?.text}</span>
          {undo && (
            <Button variant="link" disabled={pending} onClick={undo}>
              {t('kwUndo')}
            </Button>
          )}
          <Button
            variant="ghost"
            icon="close"
            className="icon-only"
            aria-label={t('kwDismiss')}
            onClick={dismiss}
          />
        </>
      )}
    </div>
  )
}

// What stays while a person goes one level deeper and back: search, sort,
// selection and the place in the list.
const Memory = createContext<Map<string, unknown>>(new Map())
export const MemoryProvider = Memory.Provider
export function useKept<T>(key: string, start: T) {
  const memory = useContext(Memory)
  const [value, setValue] = useState<T>(() => (memory.has(key) ? (memory.get(key) as T) : start))
  const set = (next: T) => {
    memory.set(key, next)
    setValue(next)
  }
  return [value, set] as const
}
export function useKeptChoice(id: string) {
  const [chosen, set] = useKept<string[]>('chosen:' + id, [])
  return {
    chosen,
    has: (key: string) => chosen.includes(key),
    toggle: (key: string, on: boolean) =>
      set(on ? [...new Set([...chosen, key])] : chosen.filter((k) => k !== key)),
    all: (keys: string[], on: boolean) =>
      set(on ? [...new Set([...chosen, ...keys])] : chosen.filter((k) => !keys.includes(k))),
    replace: set,
    clear: () => set([]),
  }
}
export type KeptChoice = ReturnType<typeof useKeptChoice>

export function KeywordWindow({
  title,
  view,
  back,
  close,
  state,
  children,
}: {
  title: string
  // Names the content, so a new level starts at its top.
  view: string
  back?: { title: string; go: () => void } | undefined
  close: () => void
  state: AdoptionState
  children: ReactNode
}) {
  const { t } = usePage()
  const ref = useRef<HTMLDivElement>(null)
  // The search field would open the keyboard of a phone over the list.
  useEffect(() => ref.current?.focus({ preventScroll: true }), [view])
  return (
    <Dialog
      title={title}
      closeLabel={t('close')}
      close={close}
      dismissible
      settled
      actions={
        back && (
          <Button className="kw-back" icon="left" title={back.title} onClick={back.go}>
            {t('kwBack')}
          </Button>
        )
      }
    >
      <div className="kw-window" ref={ref} tabIndex={-1}>
        {children}
        <AdoptionNote state={state} />
      </div>
    </Dialog>
  )
}

// Rows drawn at first and with each step while scrolling.
const step = 100

export function WindowList<T>({
  id,
  caption,
  rows,
  columns,
  identify,
  text,
  fallback,
  chosen,
  chooseAll,
  lead,
  side,
  empty,
  shownRows,
  bar,
}: {
  // Key of what stays, see Memory.
  id: string
  caption: string
  rows: readonly T[]
  // With the keys of every row that matches the search.
  columns: (keys: string[]) => Column<T>[]
  identify: (row: T) => string
  text: (row: T) => string
  // Sort column, minus for descending.
  fallback: string
  chosen?: KeptChoice | undefined
  // Link for every match, honest about lists that are only partly loaded.
  chooseAll?: ((count: string) => string) | undefined
  lead?: ReactNode
  side?: ReactNode
  empty: string
  shownRows?: (rows: T[]) => void
  bar?: ((all: ReactNode) => ReactNode) | undefined
}) {
  const { t, locale } = usePage()
  const box = useRef<HTMLDivElement>(null)
  const [term, setTerm] = useKept('search:' + id, '')
  const [sort, setSort] = useKept('sort:' + id, fallback)
  const [count, setCount] = useKept('rows:' + id, step)
  const memory = useContext(Memory)
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = Number(memory.get('place:' + id) ?? 0)
  }, [id, memory])
  const needle = term.trim().toLowerCase()
  const hits = needle ? rows.filter((row) => text(row).toLowerCase().includes(needle)) : [...rows]
  const keys = hits.map(identify)
  const all = columns(keys)
  const column = sort.replace(/^-/, '')
  const pick = all.find((c) => c.id === column)?.sort
  if (pick)
    hits.sort((a, b) => {
      const x = pick(a)
      const y = pick(b)
      const order =
        typeof x === 'number' && typeof y === 'number'
          ? x - y
          : String(x).localeCompare(String(y), locale)
      return sort.startsWith('-') ? -order : order
    })
  const shown = hits.slice(0, count)
  const signature = shown.map(identify).join('\n')
  const report = useRef(shownRows)
  useEffect(() => {
    report.current = shownRows
  })
  useEffect(() => report.current?.(shown), [signature])
  const rest = chosen?.chosen.length ? keys.some((key) => !chosen.has(key)) : false
  const toTop = () => {
    if (box.current) box.current.scrollTop = 0
    memory.set('place:' + id, 0)
    setCount(step)
  }
  return (
    <div className={'kw-body' + (chosen?.chosen.length ? ' kw-chosen' : '')}>
      <div className="kw-tools">
        {lead}
        <Field
          label={t('dvFilterText')}
          value={term}
          maxLength={64}
          change={(value) => {
            setTerm(value)
            toTop()
          }}
        />
        {side && <div className="kw-side">{side}</div>}
      </div>
      <div
        className="dv-table kw-rows"
        ref={box}
        onScroll={(event) => {
          const { scrollTop, clientHeight, scrollHeight } = event.currentTarget
          memory.set('place:' + id, scrollTop)
          if (shown.length < hits.length && scrollTop + 2 * clientHeight > scrollHeight)
            setCount(count + step)
        }}
      >
        <DataTable
          caption={caption}
          rows={shown}
          columns={all}
          identify={identify}
          serverSort={{
            column,
            descending: sort.startsWith('-'),
            change: (next, descending) => {
              setSort((descending ? '-' : '') + next)
              toTop()
            },
          }}
          empty={<p className="sub dv-quiet">{needle ? t('kwNoMatch') : empty}</p>}
        />
      </div>
      {bar?.(
        rest && chosen && chooseAll && (
          <Button variant="link" onClick={() => chosen.all(keys, true)}>
            {chooseAll(keys.length.toLocaleString(locale))}
          </Button>
        ),
      )}
    </div>
  )
}

// The bar for keywords that need not be saved yet, in the window and on a page.
export function AdoptionBar({
  state,
  phrases,
  count,
  chosen,
  extra,
  compare,
  share,
}: {
  state: AdoptionState
  phrases: string[]
  // Text of the selection when it is not a plain number of rows.
  count?: string | undefined
  chosen: { chosen: string[]; clear: () => void; replace: (keys: string[]) => void }
  extra?: ReactNode
  // Opens the comparison of one keyword.
  compare?: ((phrase: string) => void) | undefined
  // Opens the export with the ticked rows.
  share?: (() => void) | undefined
}) {
  const { t, locale } = usePage()
  if (!state.allowed || !chosen.chosen.length) return null
  const before = [...chosen.chosen]
  const add = (target: Target) =>
    state.add(phrases, target, { clear: chosen.clear, restore: () => chosen.replace(before) })
  const blocked = state.pending || !phrases.length
  const [only] = phrases
  return (
    <KeywordBar
      count={count ?? t('dvChosen', { count: chosen.chosen.length.toLocaleString(locale) })}
      heading={t('kwAddHeading', { count: phrases.length })}
      extra={extra}
      withoutList
      disabled={blocked}
      addTo={(list) => add(list === null ? { type: 'save' } : { type: 'list', list })}
      close={chosen.clear}
      actions={[
        {
          id: 'track',
          label: t('dvToRankings'),
          short: t('dvToRankingsShort'),
          icon: 'target',
          priority: 1,
          disabled: blocked,
          run: () => add({ type: 'track' }),
        },
        ...(compare && phrases.length === 1 && only !== undefined
          ? [
              {
                id: 'compare',
                label: t('dvCompareKeywords'),
                short: t('dvCompare'),
                icon: 'compare' as const,
                priority: 2,
                run: () => compare(only),
              },
            ]
          : []),
        ...(share
          ? [
              {
                id: 'export',
                label: t('klExport'),
                short: t('klExport'),
                icon: 'download' as const,
                priority: 3,
                run: share,
              },
            ]
          : []),
      ]}
    />
  )
}

// Opens a list: green with an arrow, everywhere the same.
export function OpenList({
  children,
  open,
  title,
  cover = false,
}: {
  children: ReactNode
  open: () => void
  title?: string | undefined
  // The whole row around it opens the list.
  cover?: boolean
}) {
  return (
    <Button
      variant="link"
      className={'kw-open' + (cover ? ' kw-cover' : '')}
      title={title}
      onClick={open}
    >
      <span>{children}</span>
      <Icon name="next" />
    </Button>
  )
}

// The page itself in a new tab, beside the link to its keywords.
export function Outside({ url }: { url: string }) {
  const { t } = usePage()
  return (
    <a
      className="kw-outside"
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      title={url}
      aria-label={t('kwOpenPage')}
    >
      <Icon name="external" />
    </a>
  )
}
