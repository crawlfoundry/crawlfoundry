import './keyword-add.css'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import {
  Device,
  importRows,
  type ImportKeywords,
  type ImportOrigin,
  type Market,
  type MutationResult,
} from '@crawlfoundry/contracts/keywords'
import {
  BareArea,
  BareInput,
  Button,
  Check,
  Field,
  Icon,
  Notice,
  Pager,
  Segments,
  Select,
  Switch,
  Tap,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { csvTemplate, exportRows, RowError } from './delimited.ts'
import { ProblemReference } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { readImport, tableFiles } from './import-fields.tsx'
import {
  fieldLines,
  useKeywordTable,
  useKeywordSelection,
  useSaving,
  utcDay,
  type KeywordTable,
  type Saving,
  type Target,
} from './keyword-add-model.ts'
import {
  currencies,
  importBytes,
  type Duplicate,
  type Left,
  type Refused,
  type Role,
  roles,
} from './keyword-import.ts'
import { template } from './keyword-input.ts'
import { marketChoices, marketKey, withMarket } from './market-choices.ts'
import { pagerText } from './overview-pager.ts'
import { WindowFrame } from './window-frame.tsx'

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
const leftReasons = {
  conflict: 'kwLeftConflict',
  limit_reached: 'kwLeftLimit',
  invalid_request: 'kwLeftInvalid',
} as const satisfies Record<Left['reason'], string>

const groups = {
  fresh: ['kaFresh', 'kaFreshHint'],
  known: ['kaKnown', 'kaKnownHint'],
  twice: ['kaTwice', 'kaTwiceHint'],
  unread: ['kaUnread', 'kaUnreadHint'],
} as const
type Group = keyof typeof groups
const order = ['fresh', 'known', 'twice', 'unread'] as const
type Row = { text: string; note: string; line?: number }

const longest: Partial<Record<Role, number>> = { keyword: 180, topic: 64 }
const short = (text: string) => (text.length > 60 ? text.slice(0, 60) + '…' : text)
// Rows that stay out, each with its line and the reason.
function useReasons() {
  const { t } = usePage()
  return {
    refused: ({ line, role, value }: Refused) => {
      if (role === 'row') return t('kwRefusedStructure', { line })
      if (role === 'date') return t('kwRefusedDate', { line })
      if (role === 'trend') return t('kwRefusedTrend', { line })
      if (role === 'cpc') return t('kwRefusedPrice', { line })
      if (role === 'cpc_minor') return t('kwRefusedCents', { line })
      const field = t(labels[role])
      const max = longest[role]
      if (!value) return t('kwRefusedEmpty', { line, field })
      if (max && value.length > max) return t('kwRefusedLong', { line, field, max, value: short(value) })
      if (role === 'keyword') return t('kwRefusedPhrase', { line })
      return t('kwRefusedRow', { line, field, value: short(value) })
    },
    twice: ({ line, text, first }: Duplicate) => t('kwDuplicateRow', { line, text: short(text), first }),
  }
}

type Options = {
  close: () => void
  preset?:
    (Pick<Market, 'market' | 'language'> & Partial<Pick<Market, 'device' | 'location'>>) | undefined
  tracked?: boolean
  initial?: string[]
  origin?: ImportOrigin
  // A list the keywords join, prefilled and changeable.
  list?: string | undefined
  done: (site: WorkspaceOverview, result: MutationResult, submitted: ImportKeywords) => void
}

// Where the keywords belong. The settings of the website fill in what the caller leaves open, a
// person may change it. A market that is already complete shows at once.
function useTarget({ preset, tracked = false, list = '' }: Options) {
  const { client } = usePage()
  const settings = useSiteQuery(['keyword-defaults'], (signal) => client.settings(signal))
  const [own, set] = useState<Partial<Target>>({})
  const defaults = settings.data
  const { device, location } = preset ?? {}
  const market: Market | undefined =
    preset && device && location !== undefined
      ? { market: preset.market, language: preset.language, device, location, engine: 'google' }
      : defaults && {
          market: preset?.market ?? defaults.market,
          language: preset?.language ?? defaults.language,
          device: device ?? (defaults.tracking.device === 'mobile' ? 'mobile' : 'desktop'),
          location: location === undefined ? defaults.tracking.place : location,
          engine: 'google',
        }
  const target = market && {
    market,
    both: !preset?.device && defaults?.tracking.device === 'both',
    list,
    tracked,
    ...own,
  }
  return { settings, target, change: (next: Partial<Target>) => set({ ...own, ...next }) }
}

type Tracking = {
  table: KeywordTable
  target: Target | undefined
  close: () => void
  busy: boolean
  save: () => void
  render: (editor: ReactNode, invalid: boolean) => ReactNode
}

export function AddKeywords(options: Options | Tracking) {
  return 'render' in options ? <TrackingWindow {...options} /> : <ImportWindow {...options} />
}

function TrackingWindow(options: Tracking) {
  const selection = useKeywordSelection(options.table, options.target)
  return <KeywordWindow {...options} saving={{ ...selection, started: false }} />
}

function ImportWindow(options: Options) {
  const { site } = usePage()
  const { close, initial = [], origin = 'manual', done } = options
  const table = useKeywordTable(initial)
  const { settings, target, change } = useTarget(options)
  const saving = useSaving(table, target, origin, ({ ids, changed }, input) =>
    done(site, { workspaceId: site.workspaceId, ids, changed, costCents: 0 }, input),
  )

  return (
    <KeywordWindow
      table={table}
      saving={saving}
      close={close}
      target={target}
      change={change}
      settings={settings}
      save={() => {
        if (saving.amount) saving.save()
      }}
    />
  )
}

type Selection = Pick<Saving, 'known' | 'fresh' | 'joins' | 'started'>
type WindowOptions =
  | (Tracking & { saving: Selection & { started: false } })
  | (ReturnType<typeof useTarget> & {
      table: KeywordTable
      saving: Saving
      close: () => void
      save: () => void
    })
function KeywordWindow(options: WindowOptions) {
  const { site, t, locale } = usePage()
  const { table, saving, close, target, save } = options
  const tracking = 'render' in options
  const [group, open] = useState<Group>()
  const [matching, match] = useState(false)
  const [over, setOver] = useState(false)
  // A file that could not be taken. What was there before stays.
  const [refused, refuse] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const tooMany =
    table.tooMany &&
    t('kaTooMany', {
      count: table.entries.length.toLocaleString(locale),
      max: importRows.toLocaleString(locale),
    })
  const unread =
    table.error instanceof RowError
      ? t('kwInvalidLine', { line: table.error.row })
      : !!table.error && t('kwInvalid')
  const problem = refused ?? (tooMany || unread || undefined)
  const total = table.entries.length + table.duplicates.length + table.refused.length
  async function take(files: FileList | null) {
    const file = files?.[0]
    if (!file || saving.started || (tracking && options.busy)) return
    refuse(undefined)
    try {
      const text = await readImport(file, importBytes)
      table.enter({ text, file: { name: file.name, day: utcDay(file.lastModified) } })
      open(undefined)
      match(false)
    } catch {
      refuse(t('kwFileProblem', { size: (importBytes / 1000).toLocaleString(locale) }))
    }
  }
  // Back to the empty field, whatever was open.
  const clear = () => {
    table.clear()
    open(undefined)
    match(false)
  }
  const long = table.long && !problem
  const columns = table.table && (matching || table.mapping.keyword === undefined)
  const shown = long ? (group ?? 'fresh') : group
  function stage() {
    if (!tracking && options.saving.started)
      return options.saving.complete && options.saving.left.length ? (
        <LeftOut saving={options.saving} />
      ) : (
        <Progress saving={options.saving} />
      )
    if (problem)
      return (
        <div className="win-hint">
          <Icon name="warning" />
          <strong role="alert">{t('kaNotTaken')}</strong>
          <p>{problem}</p>
          <Button
            onClick={() => {
              if (refused) refuse(undefined)
              else clear()
            }}
          >
            {t('kaUnderstood')}
          </Button>
        </div>
      )
    return (
      <>
        {table.table ? (
          <FileBar table={table} open={columns} group={shown} toggle={() => match(!columns)} />
        ) : (
          table.long && <More table={table} />
        )}
        {columns ? (
          <Columns table={table} />
        ) : shown ? (
          <Found key={shown} table={table} saving={saving} group={shown} />
        ) : (
          <Paper tracking={tracking} table={table} saving={saving} save={save} />
        )}
      </>
    )
  }

  const editor = (
    <>
      <div className="ka-tools">
        <Counts
          table={table}
          saving={saving}
          group={columns ? undefined : shown}
          open={(next) => {
            match(false)
            open(next === group && !table.long ? undefined : next)
          }}
        />
        <Files
          table={table}
          input={input}
          locked={saving.started || (tracking && options.busy)}
          take={take}
          clear={clear}
        />
      </div>
      <div
        className="ka-stage"
        data-over={over || undefined}
        onDragOver={(event) => {
          event.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault()
          setOver(false)
          take(event.dataTransfer.files).catch(() => undefined)
        }}
      >
        {stage()}
      </div>
    </>
  )
  const entered = total > 0 && table.touched && (tracking || !options.saving.complete)
  return (
    <WindowFrame
      title={t('kwAdd')}
      sub={site.domain}
      className={tracking ? 'ka-window ka-ranking' : 'ka-window'}
      close={tracking && options.busy ? () => {} : close}
      settled={!tracking && !entered}
      entered={tracking ? undefined : entered}
    >
      {() =>
        tracking ? (
          options.render(editor, !!problem)
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              save()
            }}
          >
            {editor}
            {options.settings.isError ? (
              <div className="ka-settings ka-failed" role="alert">
                <span className="sub">{t('kaNoSettings')}</span>
                <Button
                  icon={options.settings.isFetching ? 'loading' : 'refresh'}
                  onClick={() => {
                    options.settings.refetch().catch(() => undefined)
                  }}
                >
                  {t('retry')}
                </Button>
              </div>
            ) : (
              <Settings target={target} change={options.change} locked={!target || saving.started} />
            )}
            <Foot
              saving={options.saving}
              target={target}
              change={options.change}
              close={close}
              empty={!total}
              problem={!!problem}
            />
          </form>
        )
      }
    </WindowFrame>
  )
}
function Counts({
  table,
  saving,
  group,
  open,
}: {
  table: KeywordTable
  saving: Selection
  group: Group | undefined
  open: (group: Group) => void
}) {
  const { t, locale } = usePage()
  const { known, fresh, joins } = saving
  const count: Record<Group, number> = {
    fresh: fresh.length,
    known: table.entries.length - fresh.length,
    twice: table.duplicates.length,
    unread: table.refused.length,
  }
  return (
    <div className="ka-counts" role="group" aria-label={t('kaFound')}>
      {order.map((id) => {
        // Saving never doubles a keyword, so a failed check does not stop anyone.
        const failed = id === 'known' && known.failed
        const waits = id === 'known' && known.checking && !count.known
        return (
          <Tap
            key={id}
            data-is={id}
            aria-pressed={group === id}
            disabled={saving.started || (!count[id] && !failed)}
            title={t(
              failed ? 'kwCheckFailed' : id === 'known' && joins ? 'kaKnownJoins' : groups[id][1],
            )}
            onClick={() => (failed ? known.again() : open(id))}
          >
            {failed ? <Icon name="refresh" /> : <b>{waits ? '…' : count[id].toLocaleString(locale)}</b>}{' '}
            {t(groups[id][0])}
          </Tap>
        )
      })}
    </div>
  )
}

function Files({
  table,
  input,
  locked,
  take,
  clear,
}: {
  table: KeywordTable
  input: RefObject<HTMLInputElement | null>
  locked: boolean
  take: (files: FileList | null) => Promise<void>
  clear: () => void
}) {
  const { t, locale } = usePage()
  return (
    <span className="ka-files">
      <Button
        variant="ghost"
        icon="trash"
        title={t('kaClear')}
        aria-label={t('kaClear')}
        disabled={locked || !table.text}
        onClick={clear}
      />
      <Button
        variant="ghost"
        icon="document"
        title={t('kaFileHint', { max: importRows.toLocaleString(locale) })}
        aria-label={t('kaFilePick')}
        disabled={locked}
        onClick={() => input.current?.click()}
      >
        {t('kaFile')}
      </Button>
      <Button
        variant="ghost"
        icon="download"
        title={t('kaTemplateHint')}
        aria-label={t('kwCsvExample')}
        onClick={() => csvTemplate(template, 'keywords')}
      >
        {t('kaTemplate')}
      </Button>
      <BareInput
        ref={input}
        className="sr"
        type="file"
        accept={tableFiles}
        tabIndex={-1}
        aria-label={t('kaFilePick')}
        onChange={(event) => {
          const field = event.currentTarget
          take(field.files)
            .finally(() => (field.value = ''))
            .catch(() => undefined)
        }}
      />
    </span>
  )
}

// Text, tables and files go into one field. Beside each line stands what happens to it.
function Paper({
  tracking,
  table,
  saving,
  save,
}: {
  tracking: boolean
  table: KeywordTable
  saving: Selection
  save: () => void
}) {
  const { t } = usePage()
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (matchMedia('(pointer: fine)').matches) box.current?.focus({ preventScroll: true })
  }, [])
  const marks = useMemo(() => {
    const at = new Map<number, Group>()
    for (const row of table.duplicates) at.set(row.line, 'twice')
    for (const row of table.refused) at.set(row.line, 'unread')
    return at
  }, [table.duplicates, table.refused])
  // A phrase counts on its first line, the later ones repeat it.
  const mark = (text: string, line: number): Group | undefined => {
    if (!text.trim()) return
    return marks.get(line) ?? (saving.known.has(text.trim()) ? 'known' : 'fresh')
  }
  return (
    <label className="ka-paper">
      <BareArea
        ref={box}
        aria-label={t(tracking ? 'rkAddPhrases' : 'kaInput')}
        rows={fieldLines}
        wrap="off"
        spellCheck={false}
        value={table.text}
        placeholder={t(tracking ? 'rkAddPlaceholder' : 'kaInputHint')}
        onChange={(event) => table.enter({ text: event.currentTarget.value })}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
          event.preventDefault()
          save()
        }}
        // One long line would move the beginning of all others out of sight.
        onPaste={(event) => {
          const field = event.currentTarget
          requestAnimationFrame(() => (field.scrollLeft = 0))
        }}
        onBlur={(event) => (event.currentTarget.scrollLeft = 0)}
      />
      <ol aria-hidden="true">
        {table.text.split('\n').map((text, i) => {
          const is = mark(text, i + 1)
          return (
            <li key={i} data-is={is}>
              {is && t(groups[is][0])}
            </li>
          )
        })}
      </ol>
    </label>
  )
}

// A long list has no room to type in, so further keywords join it here.
function More({ table }: { table: KeywordTable }) {
  const { t } = usePage()
  const [text, set] = useState('')
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => box.current?.focus({ preventScroll: true }), [])
  const add = (value: string) => {
    if (!value.trim()) return
    table.enter({ text: table.text.replace(/\s+$/u, '') + '\n' + value.trim() })
    set('')
  }
  return (
    <div className="ka-bar">
      <Icon name="plus" />
      <BareInput
        ref={box}
        aria-label={t('kaMore')}
        placeholder={t('kaMoreHint')}
        value={text}
        maxLength={180}
        onChange={(event) => set(event.currentTarget.value)}
        onBlur={() => add(text)}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData('text')
          if (!/[\r\n]/u.test(pasted)) return
          event.preventDefault()
          add(text + pasted)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.ctrlKey || event.metaKey) return
          event.preventDefault()
          add(text)
        }}
      />
    </div>
  )
}

function FileBar({
  table,
  open,
  group,
  toggle,
}: {
  table: KeywordTable
  open: boolean
  group: Group | undefined
  toggle: () => void
}) {
  const { t } = usePage()
  const reasons = useReasons()
  const out = !open && (group === 'twice' || group === 'unread')
  const download = () =>
    exportRows('keyword-import', [
      [t('kwRowsLine'), t('kwColumnKeyword'), t('kwRowsReason')],
      ...[
        ...table.refused.map((row) => [row.line, row.text, reasons.refused(row)] as const),
        ...table.duplicates.map((row) => [row.line, row.text, reasons.twice(row)] as const),
      ]
        .toSorted((a, b) => a[0] - b[0])
        .map((row) => [...row]),
    ])
  return (
    <div className="ka-bar">
      <Icon name="document" />
      <strong className="truncate">{table.file?.name ?? t('kaClipboard')}</strong>
      <span className="sub ka-wide">{t('kaRows', { count: table.body.length })}</span>
      {out ? (
        <Tap className="win-link" onClick={download}>
          {t('kwRowsExport')}
        </Tap>
      ) : (
        <Tap className="win-link" aria-pressed={open} onClick={toggle}>
          {open ? t('kaToList') : t('kaColumns', { count: Object.keys(table.mapping).length })}
        </Tap>
      )}
    </div>
  )
}

function Rows({
  rows,
  size,
  drop,
}: {
  rows: Row[]
  size: number
  drop?: ((line: number) => void) | undefined
}) {
  const { t, locale } = usePage()
  const [wanted, turn] = useState(1)
  const page = Math.min(wanted, Math.max(1, Math.ceil(rows.length / size)))
  return (
    <div className="ka-found">
      <ul data-rows={size}>
        {rows.slice((page - 1) * size, page * size).map((row, i) => (
          <li key={(page - 1) * size + i}>
            <span className="truncate">{row.text}</span>
            <small className="sub truncate" title={row.note}>
              {row.note}
            </small>
            {drop && row.line !== undefined && (
              <Button
                variant="ghost"
                icon="close"
                aria-label={t('kaDrop', { phrase: row.text })}
                title={t('kaDrop', { phrase: row.text })}
                onClick={() => drop(row.line!)}
              />
            )}
          </li>
        ))}
        {!rows.length && <li className="sub">{t('kaNothing')}</li>}
      </ul>
      <Pager
        compact
        page={page}
        pageSize={size}
        total={rows.length}
        change={(next) => turn(next.page)}
        text={pagerText(t, locale)}
      />
    </div>
  )
}

function Found({ table, saving, group }: { table: KeywordTable; saving: Selection; group: Group }) {
  const { t, locale } = usePage()
  const reasons = useReasons()
  const { known } = saving
  const rows = useMemo((): Row[] => {
    if (group === 'unread')
      return table.refused.map((row) => ({
        text: row.text || '–',
        note: reasons.refused(row),
        line: row.line,
      }))
    if (group === 'twice')
      return table.duplicates.map(({ text, line, first }) => ({
        text,
        note: t('kaTwiceRow', { line, first }),
        line,
      }))
    const lines = new Map(
      table.table ? [] : table.body.map((row) => [row.cells[0]?.trim() ?? '', row.line] as const),
    )
    return table.entries.flatMap(({ phrase, metrics }) => {
      if (known.has(phrase) !== (group === 'known')) return []
      const volume = metrics?.value.volume
      const line = lines.get(phrase)
      return {
        text: phrase,
        note: volume == null ? '' : t('kaSearches', { count: volume.toLocaleString(locale) }),
        ...(line !== undefined && { line }),
      }
    })
  }, [table, known, group, t, locale, reasons])
  return <Rows rows={rows} size={table.long ? 7 : 8} drop={table.table ? undefined : table.dropLine} />
}

const columnRows = 4
// What each column of a table holds. A recognized one is chosen already.
function Columns({ table }: { table: KeywordTable }) {
  const { t, locale } = usePage()
  const [page, turn] = useState(1)
  const roleAt = (column: number) => roles.find((role) => table.mapping[role] === column) ?? ''
  const options = [
    { value: '' as const, label: t('kwColumnNone') },
    ...roles.map((role) => ({ value: role, label: t(labels[role]) })),
  ]
  const columns = Array.from({ length: table.width }, (_, column) => column)
  return (
    <div className="ka-columns">
      <div className="ka-given">
        <Check
          label={t('kaFirstRow')}
          checked={table.head}
          change={(head) => table.set({ head, mapping: {} })}
        />
        {table.needsDate && (
          <Field
            label={t('kwDataDay')}
            type="date"
            value={table.date}
            change={(date) => table.set({ date })}
          />
        )}
        {table.needsCurrency && (
          <Select
            label={t('kwCurrency')}
            value={table.currency}
            options={currencies.map((value) => ({ value, label: value }))}
            change={(currency) => table.set({ currency })}
          />
        )}
      </div>
      <ul>
        {columns.slice((page - 1) * columnRows, page * columnRows).map((column) => {
          const name = table.names[column] || t('kwColumn', { number: column + 1 })
          const sample = table.body.slice(0, 3).map((row) => row.cells[column])
          return (
            <li key={column}>
              <strong className="truncate">{name}</strong>
              <small className="sub truncate">{sample.filter(Boolean).join(' · ') || '–'}</small>
              <Icon name="next" />
              <Select
                label={name}
                value={roleAt(column)}
                options={options}
                change={(role) => table.assign(column, role || undefined)}
              />
            </li>
          )
        })}
      </ul>
      {table.width > columnRows && (
        <Pager
          compact
          page={page}
          pageSize={columnRows}
          total={table.width}
          change={(next) => turn(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </div>
  )
}

const deviceIcons = { desktop: 'monitor', mobile: 'phone' } as const
const newList = '\n'
function Settings({
  target,
  change,
  locked,
}: {
  target: Target | undefined
  change: (next: Partial<Target>) => void
  locked: boolean
}) {
  const { t, locale, client } = usePage()
  const saved = useSiteQuery(['keyword-lists'], (signal) => client.keywordLists(signal))
  const [naming, name] = useState(false)
  const markets = useMemo(() => marketChoices(locale), [locale])
  const market = target?.market
  const list = target?.list ?? ''
  const names = (saved.data?.lists ?? []).filter((l) => l.mode === 'manual').map((l) => l.name)
  if (list && !names.includes(list)) names.push(list)
  const pick = (device: Market['device'] | 'both') =>
    market &&
    change({ both: device === 'both', ...(device !== 'both' && { market: { ...market, device } }) })
  return (
    <fieldset className="ka-settings" disabled={locked}>
      <Select
        label={t('kwMarket')}
        value={market ? marketKey(market) : ''}
        options={market ? markets : [{ value: '', label: '…' }]}
        change={(key) => market && change({ market: withMarket(market, key) })}
      />
      <Segments
        label={t('kwDevice')}
        value={target?.both ? 'both' : (market?.device ?? 'desktop')}
        options={[
          ...Device.options.map((value) => ({
            value,
            label: t(value === 'mobile' ? 'kwMobile' : 'kwDesktop'),
            icon: deviceIcons[value],
          })),
          { value: 'both' as const, label: t('kaBoth'), icon: 'devices' as const },
        ]}
        change={pick}
      />
      <label className="ka-place" title={t('kaPlaceHint')}>
        <Icon name="place" />
        <span className="sr">{t('kaPlace')}</span>
        <BareInput
          value={market?.location ?? ''}
          maxLength={64}
          placeholder={t('kaCountry')}
          onChange={(event) =>
            market && change({ market: { ...market, location: event.currentTarget.value || null } })
          }
        />
      </label>
      {naming ? (
        <label className="ka-place">
          <Icon name="list" />
          <span className="sr">{t('kaListName')}</span>
          <BareInput
            autoFocus
            maxLength={64}
            placeholder={t('kaListName')}
            value={list}
            onChange={(event) => change({ list: event.currentTarget.value })}
            onBlur={(event) => {
              change({ list: event.currentTarget.value.trim() })
              name(false)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              event.currentTarget.blur()
            }}
          />
        </label>
      ) : (
        <Select
          label={t('kwList')}
          value={list}
          options={[
            { value: '', label: t('kaNoList') },
            ...names.map((value) => ({ value, label: value })),
            { value: newList, label: t('kaNewList') },
          ]}
          change={(value) => {
            name(value === newList)
            change({ list: value === newList ? '' : value })
          }}
        />
      )}
    </fieldset>
  )
}

function Progress({ saving }: { saving: Saving }) {
  const { t, locale } = usePage()
  const { saved, size, pending, error } = saving
  const n = (value: number) => value.toLocaleString(locale)
  return (
    <div className="ka-progress" role="status">
      <strong>
        {n(saved)} <small className="sub">{t('kaOfTotal', { total: n(size) })}</small>
      </strong>
      <progress
        aria-label={t('kwProgress', { done: n(saved), total: n(size) })}
        value={saved}
        max={size}
      />
      <div>
        {error && !pending ? (
          <Notice
            alert
            tone="red"
            title={t(errorLabel(error))}
            description={
              <>
                {t('kaRestWaits', { count: saved })} <ProblemReference error={error} />
              </>
            }
          />
        ) : (
          <p className="sub">{t(pending ? 'kaStay' : 'kaPaused')}</p>
        )}
      </div>
    </div>
  )
}

// What the server left out, for example with other values for the same day.
function LeftOut({ saving }: { saving: Saving }) {
  const { t, locale } = usePage()
  const rows = saving.left.map(({ phrase, reason }) => ({ text: phrase, note: t(leftReasons[reason]) }))
  return (
    <>
      <div className="ka-bar">
        <Icon name="warning" />
        <strong role="status">
          {t('kaLeftOut', {
            count: rows.length,
            saved: (saving.size - rows.length).toLocaleString(locale),
          })}
        </strong>
        <Tap
          className="win-link"
          onClick={() =>
            exportRows('keyword-import', [
              [t('kwColumnKeyword'), t('kwRowsReason')],
              ...rows.map((row) => [row.text, row.note]),
            ])
          }
        >
          {t('kwRowsExport')}
        </Tap>
      </div>
      <Rows rows={rows} size={7} />
    </>
  )
}

function Foot({
  saving,
  target,
  change,
  close,
  empty,
  problem,
}: {
  saving: Saving
  target: Target | undefined
  change: (next: Partial<Target>) => void
  close: () => void
  empty: boolean
  problem: boolean
}) {
  const { t } = usePage()
  const { amount, pending, complete } = saving
  if (saving.started)
    return (
      <div className="win-foot">
        <span className="win-say">{!complete && t('kaKept')}</span>
        {!complete && <Button onClick={close}>{t(pending ? 'close' : 'kaDiscardRest')}</Button>}
        {complete ? (
          <Button variant="primary" onClick={saving.finish}>
            {t('kwImportDone')}
          </Button>
        ) : pending ? (
          <Button review icon="pause" onClick={saving.pause}>
            {t('kwPauseImport')}
          </Button>
        ) : (
          <Button variant="primary" icon="refresh" onClick={saving.resume}>
            {t('kaResume')}
          </Button>
        )}
      </div>
    )
  return (
    <div className="win-foot">
      <span className="win-say">
        <label className="ka-track" title={t('kaTrackHint')}>
          <Switch
            on={!!target?.tracked}
            label={t('kaTrack')}
            disabled={!target}
            change={() => change({ tracked: !target?.tracked })}
          />
          <span aria-hidden="true">{t('kaTrack')}</span>
        </label>
      </span>
      <Button onClick={close}>{t('cancel')}</Button>
      <Button
        variant="primary"
        type="submit"
        disabled={!amount || !saving.ready || problem}
        title={t('kaSaveHint')}
      >
        {amount ? t('kaSave', { count: amount }) : t(empty ? 'save' : 'kaNothingNew')}
      </Button>
    </div>
  )
}
