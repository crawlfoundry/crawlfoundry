import { setTimeout as delay } from 'node:timers/promises'
import type { z } from 'zod'
import type { MissingReason } from '@crawlfoundry/contracts/agent/common'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ExportCreate,
  type ExportFile,
  type ExportFormat,
  type ExportLocale,
} from '@crawlfoundry/contracts/exports'
import {
  csvRow,
  xlsxFile,
  xlsxType,
  type Cell,
  type ColumnKind,
  type Pages,
} from '@crawlfoundry/contracts/spreadsheet'
import { exportFiles, type Database, type Owner, type Principal, type Tx } from '@crawlfoundry/database'
import { printBytes, type PrintResult } from '@crawlfoundry/contracts/render'
import { Fault, resolveScope } from './access.ts'
import { logEvent } from './log.ts'

export type ExportColumn<R> = {
  // Stable name in CSV and JSON. Other programs rely on it.
  key: string
  // Header of the Excel file.
  label: Record<ExportLocale, string>
  kind: ColumnKind
  width?: number
  // Codes and ISO dates. `shown` is what a person reads in Excel instead.
  value: (row: R) => Cell
  shown?: (row: R, locale: ExportLocale) => Cell
}
export type ExportTable<R> = Pick<ExportFile, 'missingLists'> & {
  // Start of the file name, the kind without it. Letters, digits, dashes.
  file?: string
  supplierList?: string
  columns: ExportColumn<R>[]
  // Read page by page and only when the page before is stored. Every page checks access itself,
  // as each workspaceQuery and moduleQuery does.
  pages: Pages<R>
  // The row for programs when flat columns do not say enough.
  json?: (row: R) => unknown
}
type Request<F> = {
  missing?: ((reason: MissingReason) => void) | undefined
  actor: Principal
  // The website or the organization the source belongs to.
  owner: Owner
  filter: F
  locale: ExportLocale
}
type Written = Pick<ExportFile, 'missingLists'> & {
  supplierList?: string | undefined
  file: string
  body: AsyncIterable<Uint8Array>
  rows: () => number
  // The body is a page and the file its PDF.
  print?: boolean
}
export type ExportSource = {
  kind: string
  level: 'site' | 'organization'
  // What narrows its rows. Programs read its JSON Schema.
  filter: z.ZodType
  open: (request: Request<unknown>, format: ExportFormat) => Promise<Written>
  markdown?: (request: Request<unknown>) => Promise<Written>
}
export const siteOf = (owner: Owner) => {
  if (!('site' in owner)) throw new Error('A website is required')
  return owner.site as WorkspaceId
}
export const organizationOf = (owner: Owner) => {
  if (!('org' in owner)) throw new Error('An organization is required')
  return owner.org as OrganizationId
}

const types: Record<ExportFile['format'], string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: xlsxType,
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  pdf: 'application/pdf',
  markdown: 'text/markdown; charset=utf-8',
}
const encoder = new TextEncoder()
async function* csv<R>({ columns }: ExportTable<R>, pages: AsyncIterable<R[]>) {
  yield encoder.encode('\uFEFF' + csvRow(columns.map(({ key }) => key)))
  for await (const rows of pages)
    yield encoder.encode(rows.map((row) => csvRow(columns.map((column) => column.value(row)))).join(''))
}
async function* json<R>({ columns, json }: ExportTable<R>, pages: AsyncIterable<R[]>) {
  const flat = (row: R) => Object.fromEntries(columns.map(({ key, value }) => [key, value(row)]))
  let next = '[\n'
  for await (const rows of pages)
    if (rows.length) {
      yield encoder.encode(next + rows.map((row) => JSON.stringify((json ?? flat)(row))).join(',\n'))
      next = ',\n'
    }
  yield encoder.encode(next === '[\n' ? '[]\n' : '\n]\n')
}
function xlsx<R>(
  { columns }: ExportTable<R>,
  pages: AsyncIterable<R[]>,
  name: string,
  locale: ExportLocale,
) {
  async function* cells() {
    for await (const rows of pages)
      yield rows.map((row) =>
        columns.map(({ value, shown }) => (shown ? shown(row, locale) : value(row))),
      )
  }
  const head = columns.map(({ label, kind, width = 18 }) => ({ label: label[locale], kind, width }))
  return xlsxFile([{ name, columns: head, pages: cells() }])
}

// What an area writes for one of its lists.
export function exportSource<R, F extends z.ZodType>(source: {
  kind: string
  level?: 'site' | 'organization'
  filter: F
  markdown?: ExportSource['markdown']
  open: (request: Request<z.output<F>>) => ExportTable<R> | Promise<ExportTable<R>>
}): ExportSource {
  return {
    kind: source.kind,
    level: source.level ?? 'site',
    filter: source.filter,
    ...(source.markdown && { markdown: source.markdown }),
    async open(request, format) {
      const filter = source.filter.safeParse(request.filter)
      if (!filter.success)
        throw new Fault('invalid_request', {
          fields: filter.error.issues.map(({ path, code }) => ({
            path: ['filter', ...path].join('.').slice(0, 200),
            issue: code,
          })),
        })
      if (format === 'html' || format === 'pdf')
        throw new Fault('invalid_request', { fields: [{ path: 'format', issue: 'invalid_value' }] })
      const table = await source.open({ ...request, filter: filter.data })
      const file = table.file ?? source.kind.replace(/[._]/g, '-')
      let count = 0
      async function* pages() {
        for await (const rows of table.pages) {
          count += rows.length
          yield rows
        }
      }
      const body =
        format === 'csv'
          ? csv(table, pages())
          : format === 'json'
            ? json(table, pages())
            : xlsx(table, pages(), file, request.locale)
      return {
        file,
        body,
        rows: () => count,
        missingLists: table.missingLists,
        supplierList: table.supplierList,
      }
    },
  }
}
// Every page of a list that answers with a cursor.
export async function* cursorPages<R>(
  read: (cursor: string | undefined) => Promise<{ items: R[]; nextCursor: string | null }>,
) {
  let cursor: string | undefined
  do {
    const page = await read(cursor)
    yield page.items
    cursor = page.nextCursor ?? undefined
  } while (cursor)
}

const printWait = 40_000
// One stored part. With at most 100 of them a file takes 100 MB of the database for a day.
const partSize = 1_048_576
const maximumParts = 100
async function* parts(body: AsyncIterable<Uint8Array>) {
  let waiting = Buffer.alloc(0)
  for await (const chunk of body) {
    waiting = Buffer.concat([waiting, chunk])
    let at = 0
    for (; waiting.length - at >= partSize; at += partSize) yield waiting.subarray(at, at + partSize)
    waiting = waiting.subarray(at)
  }
  if (waiting.length) yield waiting
}

export function exportService(
  db: Database,
  sources: readonly ExportSource[],
  missing?: Request<unknown>['missing'],
) {
  const byKind = new Map(sources.map((source) => [source.kind, source]))
  // Writing a file changes nothing in the website, so the right to read is enough.
  const write = <T>(
    actor: Principal,
    owner: Owner,
    run: (tx: Tx, queue: Database['queue']) => Promise<T>,
  ) =>
    db.write(actor, async (tx, queue) => {
      if ('site' in owner) await resolveScope(tx, siteOf(owner), 'read')
      return run(tx, queue)
    })
  const read = <T>(actor: Principal, owner: Owner, run: (tx: Tx) => Promise<T>) =>
    db.read(actor, async (tx) => {
      if ('site' in owner) await resolveScope(tx, siteOf(owner), 'read')
      return run(tx)
    })
  async function create(actor: Principal, owner: Owner, input: ExportCreate): Promise<ExportFile> {
    if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
    const { kind, format, locale, filter } = ExportCreate.parse(input)
    const source = byKind.get(kind)
    if (!source || (source.level === 'site') !== 'site' in owner) throw new Fault('not_found')
    const request = { actor, owner, filter, locale, missing }
    const written =
      format === 'markdown' ? await source.markdown?.(request) : await source.open(request, format)
    if (!written)
      throw new Fault('invalid_request', { fields: [{ path: 'format', issue: 'invalid_value' }] })
    const { file, body, rows, print, missingLists, supplierList } = written
    const extension = format === 'markdown' ? 'md' : format
    const name = `${file}-${new Date().toISOString().slice(0, 10)}.${extension}`
    const id = await write(actor, owner, (tx) =>
      exportFiles.open(tx, owner, { kind, format, name, supplierList }),
    )
    if (print) {
      const chunks: Uint8Array[] = []
      for await (const chunk of body) chunks.push(chunk)
      const page = Buffer.concat(chunks)
      if (page.length > printBytes) throw new Fault('too_large')
      await write(actor, owner, (tx, queue) => exportFiles.print(tx, queue, id, page))
      return printed(actor, owner, id)
    }
    let part = 0
    for await (const content of parts(body)) {
      if (++part > maximumParts) throw new Fault('too_large')
      await write(actor, owner, (tx) => exportFiles.add(tx, id, part, content))
    }
    const saved = await write(actor, owner, (tx) => exportFiles.close(tx, id, rows()))
    return missingLists?.length ? { ...saved, missingLists } : saved
  }
  // Printing takes a second or two. Whoever asked waits for the finished file.
  async function printed(actor: Principal, owner: Owner, id: string): Promise<ExportFile> {
    for (const until = Date.now() + printWait; Date.now() < until; await delay(250)) {
      const state = await read(actor, owner, async (tx) => ({
        waits: await exportFiles.waits(tx, id),
        file: await exportFiles.find(tx, owner, id),
      }))
      if (state.file) return state.file
      if (!state.waits) break
    }
    throw new Fault('unavailable')
  }
  async function open(actor: Principal, owner: Owner, id: string) {
    if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
    const file = await read(actor, owner, (tx) => exportFiles.find(tx, owner, id))
    if (!file) throw new Fault('not_found')
    const { bytes } = file
    async function* body() {
      let left = bytes
      for (let part = 1; left > 0; part++) {
        const content = await read(actor, owner, (tx) => exportFiles.content(tx, owner, id, part))
        if (!content || content.length > left) throw new Fault('not_found')
        left -= content.length
        yield content
      }
    }
    return { file, type: types[file.format], body: body() }
  }
  return {
    kinds: (level: 'site' | 'organization') =>
      sources.filter((source) => source.level === level).map(({ kind }) => kind),
    create: (actor: Principal, site: WorkspaceId, input: ExportCreate) => create(actor, { site }, input),
    open: (actor: Principal, site: WorkspaceId, id: string) => open(actor, { site }, id),
    organization: {
      create: (actor: Principal, org: OrganizationId, input: ExportCreate) =>
        create(actor, { org }, input),
      open: (actor: Principal, org: OrganizationId, id: string) => open(actor, { org }, id),
    },
  }
}
// The worker prints a waiting page. Without a renderer the file is refused, never half made.
export async function printExport(
  db: Database,
  id: string,
  print: (page: Uint8Array) => Promise<PrintResult>,
) {
  const page = await exportFiles.claimPrint(db, id)
  if (!page) return
  const result = await print(page).catch((): PrintResult => ({ ok: false, reason: 'unavailable' }))
  if (!result.ok) logEvent('warn', 'export_print_failed', { code: result.reason })
  await exportFiles.finishPrint(db, id, result.ok ? result.pdf : null)
}
// The worker deletes the contents after a day and the records after a year.
export async function expireExports(db: Database) {
  await exportFiles.expire(db)
}
