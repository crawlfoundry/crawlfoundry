import './search-field.css'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  SearchQuery,
  type RecentSearches,
  type SearchHit,
  type SearchTarget,
} from '@crawlfoundry/contracts/search'
import { BareInput, Button, Icon, Loading } from '@crawlfoundry/ui'
import { useAi } from './ai-display.ts'
import { solvable, useChatOff, type ChatOff } from './chat-options.ts'
import { usePage, type Page } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { Label } from './messages.ts'
import { crowded, searchApi } from './search-api.ts'
import { areaPlaces, checkPlaces, settingPlaces, starts } from './search-places.ts'
import { RowText } from './search-row.tsx'
import {
  arrange,
  kindNames,
  local,
  looksAsked,
  onwards,
  recentRows,
  remote,
  wordsOf,
  type SearchGroup,
  type SearchRow,
} from './search-rows.ts'
import { useSiteOptions } from './site-options.ts'

const apple = /Mac|iPhone|iPad/.test(navigator.platform)
const askKey = 'ask'
const allKey = 'all'
// The focus stays in the field while a pointer uses the list.
const keepFocus = (event: PointerEvent) => event.preventDefault()

// The answers of the server for the open field: the matches of a text and what was opened last.
function useAnswers({ data, site }: Page, open: boolean, text: string) {
  const queries = useQueryClient()
  const api = searchApi(data.identity.session, site)
  const scope = [data.identity.session, site.workspaceId, site.accessRevision]
  const wanted = SearchQuery.safeParse({ text }).data?.text
  const [asked, ask] = useState<string>()
  useEffect(() => {
    const timer = setTimeout(() => ask(wanted), 120)
    return () => clearTimeout(timer)
  }, [wanted])
  const found = useQuery({
    queryKey: ['search', ...scope, asked],
    enabled: open && !!asked,
    queryFn: ({ signal }) => api.search(asked ?? '', signal),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    ...crowded,
  })
  const recentKey = ['recent-searches', ...scope]
  const recent = useQuery({
    queryKey: recentKey,
    enabled: open,
    queryFn: ({ signal }) => api.recent(signal),
  })
  const others = (target: SearchTarget, items: RecentSearches['items']) =>
    items.filter(({ hit }) => hit.id !== target.id || hit.kind !== target.kind)
  // A list still under way knows nothing of the change and would undo it.
  const keep = () => queries.cancelQueries({ queryKey: recentKey })
  const update = (change: (items: RecentSearches['items']) => RecentSearches['items']) =>
    queries.setQueryData<RecentSearches>(recentKey, (old) => old && { ...old, items: change(old.items) })
  const forget = useMutation({
    mutationFn: (target: SearchTarget | 'all') =>
      api.forget(target === 'all' ? { all: true } : target, new AbortController().signal),
    onMutate: keep,
    onSuccess: (_, target) => update((items) => (target === 'all' ? [] : others(target, items))),
  })
  const settled = wanted === asked && !found.isPlaceholderData
  const searching = !!wanted && (!settled || found.isFetching)
  return {
    found,
    recent,
    forget,
    short: !wanted,
    failed: !!wanted && !searching && found.isError,
    searching,
    settled,
    remember(hit: SearchHit) {
      // At once, so the next list does not change below the eyes.
      keep().catch(() => undefined)
      update((items) => [{ hit, openedAt: Date.now() }, ...others(hit, items)])
      api
        .remember(hit, new AbortController().signal)
        // The object is open either way. The next list says what the server kept.
        .catch(() => undefined)
    },
  }
}

// The places of the app that fit the text, by what this person may open.
function useOwn(page: Page, open: boolean, text: string) {
  const { data: options } = useSiteOptions(open)
  const { site, data, locale } = page
  const places = useMemo(
    () => ({
      seekAreas: areaPlaces(page),
      seekSettings: settingPlaces(page, options),
      seekChecks: checkPlaces(page),
    }),
    [site, data, locale, options],
  )
  return useMemo(() => (text ? local(page, places, text) : []), [places, text])
}

function Row({
  row,
  id,
  chosen,
  words,
  href,
  choose,
  open,
  children,
}: {
  row: Pick<SearchRow, 'icon' | 'name' | 'detail'> & { verb?: string }
  id: string
  chosen: boolean
  words: string[]
  href?: string
  choose: () => void
  open: () => void
  children?: ReactNode
}) {
  return (
    <div className="search-row" role="none">
      <a
        id={id}
        role="option"
        aria-selected={chosen}
        tabIndex={-1}
        href={href}
        draggable={false}
        onPointerDown={keepFocus}
        // The list may appear below a pointer that rests. Only a moved one chooses.
        onPointerMove={(event) => {
          if (!chosen && (event.movementX || event.movementY)) choose()
        }}
        onClick={(event: MouseEvent) => {
          if (href && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return
          event.preventDefault()
          open()
        }}
      >
        <RowText row={row} words={words} />
      </a>
      {children}
    </div>
  )
}

type Answers = ReturnType<typeof useAnswers>
// What the list offers for a text, and which entry Enter takes.
function offered(
  page: Page,
  typed: string,
  // helps: the question leads on for this person. ready: it is answered without another step.
  // first: the entry for a question, left out by who wants no AI.
  { first, helps, ready }: { first: string[]; helps: boolean; ready: boolean },
  answers: Answers,
  own: SearchGroup[],
) {
  const { found, recent, searching, failed, short, settled } = answers
  const words = wordsOf(typed)
  if (!typed) {
    const latest: SearchRow[] = recentRows(page, recent.data?.items ?? [])
    const groups: SearchGroup[] = [
      { name: 'seekRecent', rows: latest },
      { name: 'seekJump', rows: recent.isPending ? [] : starts(page) },
    ]
    const rows = groups.flatMap((group) => group.rows)
    return {
      ...{ words, latest, rows, keys: [...first, ...rows.map(({ key }) => key)], usual: undefined },
      groups: groups.filter((group) => group.rows.length),
      ...{ waiting: recent.isPending, late: [], none: false, more: false },
    }
  }
  const hits = failed || short ? undefined : found.data
  const matches = remote(page, hits, settled ? undefined : words)
  const arranged = arrange(own, matches, typed)
  const late = hits?.incomplete ?? []
  const empty = !arranged.length && !searching
  const none = empty && !failed && !late.length
  const further = none && !short ? onwards(page, typed) : []
  const groups = further.length ? [{ name: 'seekNone' as const, rows: further }] : arranged
  const rows = groups.flatMap((group) => group.rows)
  const more = matches.some((group) => group.rows.length)
  return {
    ...{ words, latest: [] as SearchRow[], groups, rows, more },
    keys: [...first, ...rows.map(({ key }) => key), ...(more ? [allKey] : [])],
    // The first match is chosen. The question is, when it reads like one or nothing else is left.
    usual:
      (helps && looksAsked(typed)) || (ready && empty && rows[0]?.key !== 'goDomain')
        ? askKey
        : rows[0]?.key,
    waiting: searching && (late.length > 0 || !matches.some((group) => group.rows.length)),
    late: searching ? [] : late,
    none,
  }
}
type Offered = ReturnType<typeof offered>

// What the list says below its entries: that it still searches, found nothing or failed.
function Notes({
  typed,
  answers,
  shown,
  nothing,
  repeat,
}: {
  typed: string
  answers: Answers
  shown: Offered
  nothing: string
  repeat: (request: () => void) => () => void
}) {
  const { t, locale } = usePage()
  const { found, recent, forget, failed } = answers
  const again = (query: typeof found | typeof recent) =>
    repeat(() => {
      query.refetch().catch(() => undefined)
    })
  if (!typed)
    return (
      <>
        {shown.waiting && <Loading label={t('loading')} />}
        {recent.isError && <LoadProblem error={recent.error} retry={again(recent)} />}
        {forget.isError && (
          <LoadProblem error={forget.error} retry={repeat(() => forget.mutate(forget.variables))} />
        )}
      </>
    )
  return (
    <>
      {shown.waiting && <Loading label={t('seekRunning')} />}
      {shown.none && !shown.rows.length && <p>{nothing}</p>}
      {shown.late.length > 0 && (
        <p>
          {t('seekPartial', {
            kinds: new Intl.ListFormat(locale).format(shown.late.map((kind) => t(kindNames[kind]))),
          })}{' '}
          <Button variant="link" onClick={again(found)}>
            {t('retry')}
          </Button>
        </p>
      )}
      {failed && <LoadProblem error={found.error} retry={again(found)} />}
    </>
  )
}

// What the first entry says beside its name while the person cannot ask yet.
const offWords: Partial<Record<ChatOff, Label>> = {
  switch: 'seekAskSwitch',
  model: 'seekAskSwitch',
  setup: 'seekAskSetUp',
  operator: 'seekAskOff',
  admins: 'seekAskOff',
  right: 'seekAskRight',
  closed: 'seekAskClosed',
}

// The field of the top bar. Its first entry always takes the text to the chat, or to the place
// that allows it. The others lead to the areas, settings and checks of the open website, to its
// objects, the other websites and what was opened last. all opens every match beside the page.
export function SearchField({
  asks,
  ask,
  all,
  short,
}: {
  // Whether this person can ask here. Undefined until the page knows.
  asks: boolean | undefined
  // An empty question only opens the chat.
  ask: (question: string) => void
  // Only its symbol is in the bar, so its name and its keys are in the hint.
  short: boolean
  all: (text: string) => void
}) {
  const page = usePage()
  const { t, site, go, href, setFilterText } = page
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // Where the keyboard was before the shortcut or the button of a phone.
  const from = useRef<Element>(null)
  const [open, setOpen] = useState(false)
  const [text, type] = useState('')
  const [picked, pick] = useState<string>()
  const typed = text.trim()
  const ai = useAi()
  const off = useChatOff(open && ai && asks === false).reason
  const blocked = asks === false && off !== 'pending' && off !== 'failed' ? off : undefined
  const answers = useAnswers(page, open, typed)
  const { forget } = answers
  const removing = forget.isPending && forget.variables !== 'all' ? forget.variables.id : undefined
  const own = useOwn(page, open, typed)
  const lead = {
    first: ai ? [askKey] : [],
    helps: ai && (!blocked || solvable(blocked)),
    ready: !!asks,
  }
  const shown = offered(page, typed, lead, answers, own)
  const { groups, rows, keys, latest } = shown
  const chosen = picked && keys.includes(picked) ? picked : shown.usual

  const shut = () => {
    setOpen(false)
    type('')
    pick(undefined)
  }
  // The field of a phone appears with this step and can only take the focus afterwards.
  const reveal = () => {
    from.current = document.activeElement
    flushSync(() => setOpen(true))
    input.current?.focus()
  }
  const leave = () => {
    flushSync(shut)
    const back = from.current
    from.current = null
    if (back instanceof HTMLElement && back.isConnected) back.focus()
  }
  const visit = (row: SearchRow) => {
    shut()
    input.current?.blur()
    if (row.hit) answers.remember(row.hit)
    if (row.seed) setFilterText(row.seed, '/keywords')
    go(row.route, row.search)
  }
  const question = () => {
    shut()
    ask(typed)
  }
  const matches = () => {
    shut()
    all(typed)
  }
  const remove = ({ key, hit }: SearchRow) => {
    if (!hit || forget.isPending) return
    const at = rows.findIndex((row) => row.key === key)
    forget.mutate(hit, { onSuccess: () => pick((rows[at + 1] ?? rows[at - 1])?.key) })
  }
  const repeat = (request: () => void) => () => {
    input.current?.focus()
    request()
  }
  const change = (next: string) => {
    type(next)
    pick(undefined)
  }

  useEffect(() => {
    if (!open) return
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) shut()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey)) return
      if (event.altKey || event.shiftKey || event.defaultPrevented) return
      // A window over the page comes first.
      if (document.querySelector('dialog[open], [role=menu]:popover-open')) return
      event.preventDefault()
      if (open) leave()
      else reveal()
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  })

  function press(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    const row = rows.find(({ key }) => key === chosen)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      const at = chosen ? keys.indexOf(chosen) : -1
      const next = event.key === 'ArrowDown' ? at + 1 : at < 0 ? keys.length - 1 : at - 1
      pick(keys[(next + keys.length) % keys.length])
    } else if (event.key === 'Enter' && open) {
      event.preventDefault()
      if (chosen === askKey) question()
      else if (chosen === allKey) matches()
      else if (row) visit(row)
    } else if (event.key === 'Delete' && !text && row?.hit) {
      event.preventDefault()
      remove(row)
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      leave()
    }
  }

  const name = t(asks ? 'seekOrAsk' : 'seekField')
  const keyNames = apple ? '⌘ K' : t('seekKeys')
  const nothing = t(answers.short ? 'seekMore' : 'seekNone', { site: site.domain })
  const optionId = (key: string) => id + key
  const option = (row: SearchRow) => (
    <Row
      key={row.key}
      row={row}
      id={optionId(row.key)}
      chosen={row.key === chosen}
      words={shown.words}
      href={href(row.route, row.search)}
      choose={() => pick(row.key)}
      open={() => visit(row)}
    >
      {latest.includes(row) && (
        // Delete does the same from the field. A list of choices holds no other buttons.
        <Button
          variant="ghost"
          className="icon-only"
          icon={removing && removing === row.hit?.id ? 'loading' : 'close'}
          title={t('seekForget')}
          tabIndex={-1}
          aria-hidden="true"
          onPointerDown={keepFocus}
          onClick={() => remove(row)}
        />
      )}
    </Row>
  )
  const said = () => {
    if (!open || answers.failed) return ''
    if (answers.searching) return t('seekRunning')
    return shown.none ? nothing : t('seekCount', { n: keys.length - Number(shown.more) })
  }
  return (
    <div
      className={'top-search' + (open ? ' open' : '')}
      data-ask={asks ? '' : undefined}
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) shut()
      }}
    >
      <Button
        variant="ghost"
        className="mobile"
        icon="search"
        aria-label={t('seekOpen')}
        tabIndex={open ? -1 : undefined}
        onClick={reveal}
      />
      <div className="search-bar" role="search">
        <Button
          variant="ghost"
          className="mobile"
          icon="left"
          aria-label={t('seekClose')}
          onClick={leave}
        />
        <div
          className="search-box"
          title={short && !open ? `${name} (${keyNames})` : undefined}
          onClick={() => input.current?.focus()}
        >
          <Icon name="search" />
          <BareInput
            ref={input}
            type="text"
            role="combobox"
            aria-label={name}
            aria-expanded={open && keys.length > 0}
            aria-controls={open && keys.length ? id : undefined}
            aria-autocomplete="list"
            aria-activedescendant={open && chosen ? optionId(chosen) : undefined}
            aria-describedby={id + 'help'}
            aria-keyshortcuts={apple ? 'Meta+K' : 'Control+K'}
            placeholder={name}
            maxLength={100}
            spellCheck={false}
            enterKeyHint="go"
            value={text}
            onFocus={(event) => {
              // The bar gives the focus back without the list (side-dock.tsx).
              if (event.currentTarget.dataset.still === undefined) setOpen(true)
            }}
            onClick={() => setOpen(true)}
            onChange={(event) => {
              setOpen(true)
              change(event.currentTarget.value)
            }}
            onKeyDown={press}
          />
          {text ? (
            <Button
              variant="ghost"
              className="icon-only"
              icon="close"
              aria-label={t('seekEmpty')}
              title={t('seekEmpty')}
              onClick={repeat(() => change(''))}
            />
          ) : (
            <kbd aria-hidden="true">{keyNames}</kbd>
          )}
        </div>
        {open && (
          <div className="search-list">
            {keys.length > 0 && (
              <div id={id} role="listbox" aria-label={t('seekHits')}>
                {ai && (
                  <div className="search-ask" role="group" aria-label={t('seekAsk')}>
                    <Row
                      row={{
                        icon: 'report',
                        name: typed ? t('seekQuestion', { text: typed }) : t('seekAsk'),
                        ...(typed && { verb: t('seekAskVerb') }),
                        detail: blocked && offWords[blocked] && t(offWords[blocked]),
                      }}
                      id={optionId(askKey)}
                      chosen={chosen === askKey}
                      words={[]}
                      choose={() => pick(askKey)}
                      open={question}
                    />
                  </div>
                )}
                {groups.map((group) => (
                  <div key={group.name} role="group" aria-labelledby={optionId(group.name)}>
                    <div className="nav-label" id={optionId(group.name)}>
                      {t(group.name, { site: site.domain })}
                    </div>
                    {group.rows.map(option)}
                  </div>
                ))}
                {shown.more && (
                  <div className="search-all" role="group" aria-label={t('seekHits')}>
                    <Row
                      row={{ icon: 'rows', name: t('seekAll') }}
                      id={optionId(allKey)}
                      chosen={chosen === allKey}
                      words={[]}
                      choose={() => pick(allKey)}
                      open={matches}
                    />
                  </div>
                )}
              </div>
            )}
            {latest.length > 0 && (
              <Button
                variant="link"
                className="search-clear"
                disabled={forget.isPending}
                onClick={repeat(() => forget.mutate('all'))}
              >
                {t('seekForgetAll')}
              </Button>
            )}
            <Notes {...{ typed, answers, shown, nothing, repeat }} />
          </div>
        )}
      </div>
      <span className="sr" id={id + 'help'}>
        {t('seekHelp')}
      </span>
      <span className="sr" role="status">
        {said()}
      </span>
    </div>
  )
}
