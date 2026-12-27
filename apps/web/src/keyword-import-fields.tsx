import { useMemo, useState } from 'react'
import { Button, Check, Field, Notice, Select } from '@crawlfoundry/ui'
import './keyword-import.css'
import { usePage } from './context.ts'
import { exportRows } from './delimited.ts'
import {
  type Currency,
  currencies,
  type Duplicate,
  hasHead,
  hasMeasures,
  firstCurrency,
  headCurrency,
  importRows,
  isTable,
  type Left,
  type Mapping,
  readKeywords,
  readLines,
  readRows,
  type Refused,
  type Role,
  roles,
  suggestMapping,
} from './keyword-import.ts'

const labels = {
  keyword: 'kwColumnKeyword',
  topic: 'kwTopic',
  volume: 'kwVolume',
  difficulty: 'kwDifficulty',
  competition: 'kwCompetition',
  cpc: 'kwCpc',
  cpc_minor: 'kwCsvPrice',
  currency: 'kwCurrency',
  intent: 'kwIntent',
  date: 'kwColumnDate',
  trend: 'kwTrend',
} as const satisfies Record<Role, string>
// Rows shown on screen. The download holds all of them.
const shown = 50

type Choice = { head?: boolean; mapping: Partial<Record<Role, number | null>>; currency?: Currency }

// Text or file, the chosen columns and what they yield.
export function useKeywordTable(initial: string[], topic?: string) {
  const [{ text, file }, input] = useState({ text: initial.join('\n'), file: false })
  const [choice, choose] = useState<Choice>({ mapping: {} })
  const [date, setDate] = useState('')
  const table = file || isTable(text)
  const { rows, error } = useMemo(() => {
    try {
      return { rows: table ? readRows(text) : readLines(text), error: null }
    } catch (error) {
      return { rows: [], error }
    }
  }, [text, table])
  const head = table && (choice.head ?? hasHead(rows))
  const suggested = useMemo(() => suggestMapping(rows, head), [rows, head])
  const mapping = useMemo(() => {
    const result: Mapping = {}
    for (const role of roles) {
      const column = choice.mapping[role] === undefined ? suggested[role] : choice.mapping[role]
      if (column != null) result[role] = column
    }
    return result
  }, [suggested, choice.mapping])
  const names = head ? (rows[0]?.cells ?? []) : []
  const price = mapping.cpc ?? mapping.cpc_minor
  const currency =
    choice.currency ??
    headCurrency(names[price ?? -1]) ??
    firstCurrency(head ? rows.slice(1) : rows, price) ??
    'EUR'
  const needsDate = hasMeasures(mapping) && mapping.date === undefined
  const ready = mapping.keyword !== undefined && (!needsDate || !!date)
  const read = useMemo(() => {
    const none = { entries: [], refused: [], duplicates: [] }
    if (!ready) return none
    const found = readKeywords(head ? rows.slice(1) : rows, mapping, { date, currency })
    return topic && !table
      ? { ...found, entries: found.entries.map((entry) => ({ ...entry, topic })) }
      : found
  }, [rows, head, mapping, date, currency, ready, topic, table])
  return {
    ...read,
    text,
    file,
    table,
    error,
    rows,
    head,
    names,
    mapping,
    suggested,
    needsDate,
    date,
    setDate,
    currency,
    needsCurrency: price !== undefined && mapping.currency === undefined,
    tooMany: read.entries.length > importRows,
    input: (text: string, file: boolean) => {
      input({ text, file })
      choose({ mapping: {} })
    },
    choose: (next: Partial<Choice>) => choose({ ...choice, ...next }),
    assign: (role: Role, column: number | null) =>
      choose({ ...choice, mapping: { ...choice.mapping, [role]: column } }),
    setHead: (head: boolean) => choose({ head, mapping: {} }),
  }
}
export type KeywordTable = ReturnType<typeof useKeywordTable>

export function ImportColumns({ table }: { table: KeywordTable }) {
  const { t } = usePage()
  const width = table.rows.reduce((n, row) => Math.max(n, row.cells.length), 0)
  if (!width) return null
  const columns = Array.from({ length: width }, (_, i) => ({
    value: String(i),
    label: table.names[i] || t('kwColumn', { number: i + 1 }),
  }))
  const select = (role: Role) => (
    <div key={role} className="stack compact">
      <span className="sub">{t(labels[role])}</span>
      <Select
        label={t(labels[role])}
        value={String(table.mapping[role] ?? '')}
        options={[
          { value: '', label: t(role === 'keyword' ? 'kwColumnPick' : 'kwColumnNone') },
          ...columns,
        ]}
        change={(value) => table.assign(role, value === '' ? null : Number(value))}
      />
    </div>
  )
  // Recognized columns first. The rest stays folded away until it is needed.
  const found = (role: Role) => role === 'keyword' || table.suggested[role] !== undefined
  return (
    <div className="feature-inset stack">
      <strong>{t('kwColumns')}</strong>
      <Check label={t('kwFirstRow')} checked={table.head} change={table.setHead} />
      <div className="feature-form">
        {roles.filter(found).map(select)}
        {table.needsDate && (
          <Field
            label={t('kwDataDay')}
            type="date"
            value={table.date}
            change={(value) => table.setDate(value)}
          />
        )}
        {table.needsCurrency && (
          <div className="stack compact">
            <span className="sub">{t('kwCurrency')}</span>
            <Select
              label={t('kwCurrency')}
              value={table.currency}
              options={currencies.map((value) => ({ value, label: value }))}
              change={(currency) => table.choose({ currency })}
            />
          </div>
        )}
      </div>
      {table.needsDate && !table.date && <div className="sub">{t('kwDataDayMissing')}</div>}
      {width > 1 && !roles.every(found) && (
        <details>
          <summary>{t('kwColumnsMore')}</summary>
          <div className="stack">
            <div className="feature-form">{roles.filter((role) => !found(role)).map(select)}</div>
            <div className="sub">{t('kwColumnsHint')}</div>
          </div>
        </details>
      )}
    </div>
  )
}

const longest: Partial<Record<Role, number>> = { keyword: 180, topic: 64 }
const short = (text: string) => (text.length > 60 ? text.slice(0, 60) + '…' : text)

// Rows that stay out, each with its line and the reason.
export function ImportRefused({ table }: { table: KeywordTable }) {
  const { t, locale } = usePage()
  const reason = ({ line, role, value }: Refused) => {
    const field = t(labels[role])
    const max = longest[role]
    if (!value) return t('kwRefusedEmpty', { line, field })
    return max && value.length > max
      ? t('kwRefusedLong', { line, field, max, value: short(value) })
      : t('kwRefusedRow', { line, field, value: short(value) })
  }
  const repeated = ({ line, text, first }: Duplicate) =>
    t('kwDuplicateRow', { line, text: short(text), first })
  const download = () =>
    exportRows('keyword-import', [
      [t('kwRowsLine'), t('kwColumnKeyword'), t('kwRowsReason')],
      ...[
        ...table.refused.map((row) => [row.line, row.text, reason(row)] as const),
        ...table.duplicates.map((row) => [row.line, row.text, repeated(row)] as const),
      ]
        .toSorted((a, b) => a[0] - b[0])
        .map((row) => [...row]),
    ])
  const list = (rows: { line: number; reason: string }[]) => (
    <ul className="keyword-import-rows" tabIndex={0}>
      {rows.slice(0, shown).map((row) => (
        <li key={row.line}>{row.reason}</li>
      ))}
      {rows.length > shown && (
        <li>{t('kwMoreRows', { count: (rows.length - shown).toLocaleString(locale) })}</li>
      )}
    </ul>
  )
  if (!table.refused.length && !table.duplicates.length) return null
  return (
    <>
      {!!table.refused.length && (
        <Notice
          tone="amber"
          icon="warning"
          title={t('kwRefused', { count: table.refused.length })}
          description={list(table.refused.map((row) => ({ line: row.line, reason: reason(row) })))}
        />
      )}
      {!!table.duplicates.length && (
        <details>
          <summary>{t('kwDuplicates', { count: table.duplicates.length })}</summary>
          {list(table.duplicates.map((row) => ({ line: row.line, reason: repeated(row) })))}
        </details>
      )}
      <div>
        <Button variant="link" icon="download" onClick={download}>
          {t('kwRowsExport')}
        </Button>
      </div>
    </>
  )
}

const leftReasons = {
  conflict: 'kwLeftConflict',
  limit_reached: 'kwLeftLimit',
  invalid_request: 'kwLeftInvalid',
} as const satisfies Record<Left['reason'], string>
// Keywords the server left out, shown before the dialog closes.
export function ImportLeft({ rows }: { rows: Left[] }) {
  const { t, locale } = usePage()
  if (!rows.length) return null
  const download = () =>
    exportRows('keyword-import', [
      [t('kwColumnKeyword'), t('kwRowsReason')],
      ...rows.map((row) => [row.phrase, t(leftReasons[row.reason])]),
    ])
  return (
    <>
      <Notice
        tone="amber"
        icon="warning"
        title={t('kwRefused', { count: rows.length })}
        description={
          <ul className="keyword-import-rows" tabIndex={0}>
            {rows.slice(0, shown).map((row) => (
              <li key={row.phrase}>
                {row.phrase} · {t(leftReasons[row.reason])}
              </li>
            ))}
            {rows.length > shown && (
              <li>{t('kwMoreRows', { count: (rows.length - shown).toLocaleString(locale) })}</li>
            )}
          </ul>
        }
      />
      <div>
        <Button variant="link" icon="download" onClick={download}>
          {t('kwRowsExport')}
        </Button>
      </div>
    </>
  )
}

export function ImportProgress({
  done,
  total,
  stopped,
}: {
  done: number
  total: number
  stopped: boolean
}) {
  const { t, locale } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const label = t('kwProgress', { done: n(done), total: n(total) })
  return (
    <div className="feature-inset stack compact" role="status">
      <strong>{label}</strong>
      <progress className="keyword-import-progress" aria-label={label} value={done} max={total} />
      {stopped && <span className="sub">{t('kwImportRest')}</span>}
    </div>
  )
}
