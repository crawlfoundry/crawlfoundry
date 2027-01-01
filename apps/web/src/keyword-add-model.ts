import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ImportKeywords,
  importLimit,
  type ImportOrigin,
  type Market,
} from '@crawlfoundry/contracts/keywords'
import type { workspaceApi } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import {
  type Currency,
  firstCurrency,
  hasHead,
  headCurrency,
  importRows,
  isTable,
  type Mapping,
  needsDate,
  nothingSent,
  readKeywords,
  readLines,
  readRows,
  type Role,
  roles,
  sendKeywords,
  type Sent,
  suggestMapping,
} from './keyword-import.ts'
import { lookup } from './keyword-window-adopt.ts'

// More lines than the field shows become a list with pages.
export const fieldLines = 9

type Source = { text: string; file?: { name: string; day: string } }
type Choice = {
  head?: boolean
  mapping: Partial<Record<Role, number | null>>
  currency?: Currency
  date?: string
}
export const utcDay = (at: number) => new Date(Math.min(at, Date.now())).toISOString().slice(0, 10)

// Text or file, what each column holds and what the rows yield.
export function useKeywordTable(initial: string[], splitPhrases = false) {
  const [{ text, file }, setSource] = useState<Source>({ text: initial.join('\n') })
  const [choice, choose] = useState<Choice>({ mapping: {} })
  const [touched, touch] = useState(false)
  const table = !!file || isTable(text)
  const { rows, error } = useMemo(() => {
    try {
      return { rows: table ? readRows(text, choice.head) : readLines(text), error: undefined }
    } catch (error) {
      return { rows: [], error }
    }
  }, [text, table, choice.head])
  const head = table && (choice.head ?? hasHead(rows))
  const mapping = useMemo(() => {
    const suggested = suggestMapping(rows, head)
    const result: Mapping = {}
    for (const role of roles) {
      const column = choice.mapping[role] === undefined ? suggested[role] : choice.mapping[role]
      if (column != null) result[role] = column
    }
    return result
  }, [rows, head, choice.mapping])
  const body = useMemo(() => (head ? rows.slice(1) : rows), [rows, head])
  const names = head ? (rows[0]?.cells ?? []) : []
  const price = mapping.cpc ?? mapping.cpc_minor
  const currency =
    choice.currency ?? headCurrency(names[price ?? -1]) ?? firstCurrency(body, price) ?? 'EUR'
  // Fallback for rows without a measurement date.
  const date = choice.date ?? file?.day ?? utcDay(Date.now())
  const read = useMemo(
    () =>
      mapping.keyword === undefined
        ? { entries: [], refused: [], duplicates: [] }
        : readKeywords(body, mapping, { date, currency }),
    [body, mapping, date, currency],
  )
  const enter = (next: Source) => {
    touch(true)
    // Rankings also accept comma-separated phrases, never split a spreadsheet.
    setSource(
      splitPhrases && !next.file && !isTable(next.text)
        ? { text: next.text.replace(/[,;]/gu, '\n') }
        : next,
    )
    choose({ mapping: {} })
  }
  return {
    ...read,
    text,
    file,
    table,
    // Rows of a table or more lines than the field shows.
    long: table || text.split('\n').length > fieldLines,
    error,
    body,
    width: head ? names.length : table ? rows.reduce((n, row) => Math.max(n, row.cells.length), 0) : 0,
    names,
    head,
    mapping,
    currency,
    date,
    touched,
    needsDate: needsDate(mapping, body),
    needsCurrency: price !== undefined && mapping.currency === undefined,
    tooMany: read.entries.length > importRows,
    enter,
    clear: () => enter({ text: '' }),
    dropLine: (line: number) =>
      enter({
        text: text
          .split('\n')
          .filter((_, i) => i !== line - 1)
          .join('\n'),
      }),
    set: (next: Partial<Choice>) => {
      touch(true)
      choose({ ...choice, ...next })
    },
    // One column holds one role and a role stands in one column.
    assign: (column: number, role: Role | undefined) => {
      const next: Choice['mapping'] = {}
      for (const other of roles)
        next[other] = mapping[other] === column ? null : (mapping[other] ?? null)
      if (role) next[role] = column
      choose({ ...choice, mapping: next })
    },
  }
}
export type KeywordTable = ReturnType<typeof useKeywordTable>

const devicesOf = (market: Market, both: boolean) =>
  both ? (['desktop', 'mobile'] as const) : ([market.device] as const)

// Which phrases the database already holds, on every chosen device. It only asks for the ones
// that nobody asked for yet, so typing stays fast.
function useKnown(
  api: ReturnType<typeof workspaceApi>,
  market: Market | undefined,
  both: boolean,
  phrases: string[],
) {
  const scope = JSON.stringify([market, both])
  const [state, set] = useState<{ scope: string; found: ReadonlyMap<string, boolean>; failed: boolean }>(
    {
      scope,
      found: new Map(),
      failed: false,
    },
  )
  const found = state.scope === scope ? state.found : undefined
  const failed = state.scope === scope && state.failed
  const open = useMemo(() => phrases.filter((phrase) => !found?.has(phrase)), [phrases, found])
  useEffect(() => {
    if (!open.length || failed) return
    const [target, two] = JSON.parse(scope) as [Market | null, boolean]
    if (!target) return
    const stop = new AbortController()
    const ask = async () => {
      const answers = await Promise.all(
        devicesOf(target, two).map((device) => lookup(api, { ...target, device }, open, stop.signal)),
      )
      const next = new Map(found)
      for (const phrase of open)
        next.set(
          phrase,
          answers.every((ids) => ids.get(phrase) != null),
        )
      set({ scope, found: next, failed: false })
    }
    const timer = setTimeout(() => {
      ask().catch(() => {
        if (!stop.signal.aborted) set({ scope, found: found ?? new Map(), failed: true })
      })
    }, 250)
    return () => {
      clearTimeout(timer)
      stop.abort()
    }
  }, [api, open, found, failed, scope])
  return {
    has: (phrase: string) => found?.get(phrase) === true,
    checking: open.length > 0 && !failed,
    failed,
    again: () => set({ scope, found: found ?? new Map(), failed: false }),
  }
}

export type Target = {
  market: Market
  both: boolean
  list: string
  tracked: boolean
}
export function useKeywordSelection(table: KeywordTable, target: Target | undefined) {
  const { client } = usePage()
  const phrases = useMemo(() => table.entries.map((entry) => entry.phrase), [table.entries])
  const known = useKnown(client, target?.market, !!target?.both, phrases)
  const joins =
    !!target &&
    (!!target.list || target.tracked || table.entries.some((entry) => entry.metrics || entry.topic))
  const fresh = table.entries.filter((entry) => !known.has(entry.phrase))
  return { known, fresh, joins }
}
// Saves what is new. With a list, the rankings or values of an own table the saved ones join in.
export function useSaving(
  table: KeywordTable,
  target: Target | undefined,
  origin: ImportOrigin,
  done: (sent: Sent, input: ImportKeywords) => void,
) {
  const { client, feed } = usePage()
  const { run, pending, error, clear } = useCommand()
  const { known, fresh, joins } = useKeywordSelection(table, target)
  const chosen = joins ? table.entries : fresh
  const first = ImportKeywords.safeParse({
    ...target?.market,
    location: target?.market.location?.trim() || null,
    entries: chosen.slice(0, importLimit),
    list: target?.list || null,
    tracked: !!target?.tracked,
    source: table.file ? 'csv' : origin,
    maximumCents: 0,
  })
  const [sent, setSent] = useState(nothingSent)
  // What a running save sends, whatever the check of the database finds meanwhile.
  const [input, setInput] = useState<ImportKeywords>()
  // The latest progress, also for a repeated request after an error.
  const progress = useRef(nothingSent)
  const stop = useRef(false)
  useEffect(() => {
    stop.current = false
    return () => {
      stop.current = true
    }
  }, [])
  const both = !!target?.both
  const size = input?.entries.length ?? 0
  const complete = !!input && sent.count === size * (both ? 2 : 1)
  function send(job: ImportKeywords) {
    stop.current = false
    setInput(job)
    const track = (next: Sent) => {
      progress.current = next
      setSent(next)
    }
    run(
      () =>
        feed.hold(() =>
          sendKeywords(client.importKeywords, job, progress.current, track, () => stop.current, both),
        ),
      (result) => {
        const all = result.count === job.entries.length * (both ? 2 : 1)
        if (all && !result.refused.length) done(result, job)
      },
    )
  }
  return {
    known,
    fresh,
    joins,
    amount: chosen.length,
    ready: first.success && !table.tooMany && !input,
    save: () => {
      if (first.success && !table.tooMany && !input) send({ ...first.data, entries: chosen })
    },
    started: !!input,
    complete,
    pending,
    error,
    // Both devices of a keyword count as one.
    saved: both ? Math.floor(sent.count / 2) : sent.count,
    size,
    left: sent.refused,
    pause: () => {
      stop.current = true
    },
    resume: () => {
      clear()
      if (input) send(input)
    },
    finish: () => {
      if (input) done(sent, input)
    },
  }
}
export type Saving = ReturnType<typeof useSaving>
