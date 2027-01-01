import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Dialog, Notice, Radio, Segments, ToolButton } from '@crawlfoundry/ui'
import { downloadText } from './delimited.ts'
import { pageAddress, Rule } from '@crawlfoundry/contracts/evidence'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { UrlId } from '@crawlfoundry/contracts/access'
import { AuditFolder, type PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage, type Search } from './context.ts'
import { inventoryFilters, linkFilters, useInsights } from './audit-state.tsx'
import { auditCsv, exportAuditCsv } from './audit-issues.tsx'
import { RequestError } from './api.ts'
import { LoadProblem } from './evidence.tsx'
import { auditSourceLabel } from './audit-source.ts'

type Cell = string | number | null
type Choice = 'inventory' | 'links' | 'overview' | 'affected'
type CopyText = ((text: string) => Promise<void>) | undefined
type Format = 'csv' | 'markdown' | 'json'
function selectedRows(search: Search) {
  if (search.ansicht === 'links') {
    const focus = UrlId.optional().safeParse(search.url)
    if (!focus.success || (!focus.data && search.auditSide)) return
    const filters = linkFilters(search, focus.data)
    if (filters.focus || filters.area || filters.term || filters.rel !== 'all')
      return { part: 'links' as const, ...filters }
  }
  if (search.ansicht !== 'daten' && search.ansicht !== 'urls') return
  if (search.url || search.rule || search.auditLens === 'directory') return
  const filters = inventoryFilters(
    search,
    search.ansicht === 'daten' || search.auditLens === 'structure',
  )
  if (filters.folder && !AuditFolder.safeParse(filters.folder).success) return
  if (
    filters.term ||
    filters.folder ||
    filters.criterion ||
    filters.kind !== 'all' ||
    (filters.structure && filters.structure !== 'all')
  )
    return { part: 'inventory' as const, ...filters }
  return undefined
}

function FieldExport({ result, children }: { result: AuditSummary; children: ReactNode }) {
  const overview = useInsights(result.auditId, { part: 'overview' })
  return overview.data?.totals.fieldCoverage !== undefined ? children : null
}

export function AuditExport({
  result,
  affected,
  picked,
}: {
  result: AuditSummary | null
  affected?: Rule
  picked?: UrlId[]
}) {
  const { t, site, client, feed, generation, search, locale } = usePage()
  const scope = affected ?? Rule.safeParse(search.rule).data
  const selection = selectedRows(search)
  const [open, setOpen] = useState(false)
  const [what, setWhat] = useState<string>(affected ? 'affected' : '')
  const [format, setFormat] = useState<Format>('csv')
  const [copied, setCopied] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number }>()
  const [failure, setFailure] = useState<unknown>()
  const [empty, setEmpty] = useState(false)
  const request = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => request.current?.abort(), [])
  function reset() {
    request.current?.abort()
    request.current = null
    setCopied(false)
    setFailure(undefined)
    setProgress(undefined)
    setEmpty(false)
  }
  function close() {
    reset()
    setOpen(false)
  }
  async function collectAffected(run: AuditSummary, signal: AbortSignal) {
    if (!scope) throw new RequestError('invalid_request')
    const file: Cell[][] = [
      [
        t('source'),
        t('resultId'),
        t('checkedAt'),
        t('auIssue'),
        'URL',
        t('httpShort'),
        t('auFindingValue'),
        t('requestedPath'),
        t('linkedFrom'),
        t('auPlacement'),
      ],
    ]
    const selected = picked?.length ? new Set(picked) : null
    let cursor: string | undefined = selected ? search.cursor : undefined
    let total: number | undefined
    do {
      const value = await client.findings(run.auditId, { rule: scope, limit: '20', cursor }, signal)
      signal.throwIfAborted()
      if (
        feed.getSnapshot().generation !== generation ||
        value.run.summary.auditId !== run.auditId ||
        value.run.summary.workspaceId !== site.workspaceId
      )
        throw new RequestError('forbidden')
      if (!value.run.expiresAt || Date.now() >= value.run.expiresAt)
        throw new RequestError('detail_expired')
      if (total !== undefined && total !== value.total) throw new RequestError('conflict')
      total = value.total
      for (const { observation: item } of value.findings) {
        if (item.rule !== scope || item.domain !== site.domain) throw new RequestError('conflict')
        if (selected && !selected.delete(item.urlId)) continue
        file.push([
          t(auditSourceLabel(run.source, site.origin, run.publicHttps, run.renderFallback)),
          run.auditId,
          new Date(run.checkedAt).toISOString(),
          t(scope),
          pageAddress(item),
          item.status,
          item.count,
          item.requested,
          item.from,
          item.placement ? t(`place_${item.placement}`) : null,
        ])
      }
      if (selected) {
        if (selected.size) throw new RequestError('conflict')
        total = file.length - 1
        break
      }
      if (value.nextCursor && (!value.findings.length || file.length - 1 >= total))
        throw new RequestError('conflict')
      setProgress({ done: file.length - 1, total })
      cursor = value.nextCursor ?? undefined
    } while (cursor)
    if (total !== file.length - 1) throw new RequestError('conflict')
    return file
  }
  const yesNo = (value: boolean | undefined | null) => (value == null ? null : t(value ? 'yes' : 'no'))
  function inventoryCells(row: PageInsight): Cell[] {
    const f = row.facts
    return [
      pageAddress(row),
      row.status,
      f?.title ?? null,
      f?.description ?? null,
      f?.headings ?? null,
      f ? t(f.noindex ? 'yes' : 'no') : null,
      f?.canonicals ?? null,
      f?.missingAlt ?? null,
      row.incoming,
      row.outgoing,
      row.issues.map((r) => t(r)).join(' · '),
      ...structuredCells(f?.structured),
      ...technicalCells(f?.technical),
      ...contentCells(f?.content),
      ...resourceCells(f?.technical),
    ]
  }
  function structuredCells(
    structured: NonNullable<PageInsight['facts']>['structured'] | undefined,
  ): Cell[] {
    return [
      structured?.types.join(' · ') ?? null,
      structured?.blocks ?? null,
      structured?.skipped ?? null,
      structured && structured.blocks > structured.skipped ? structured.malformed : null,
      structured?.profiles?.checked ?? null,
      structured?.profiles?.affected || (structured?.profiles?.checked ? 0 : null),
      structured?.profiles?.limited ?? null,
      structured?.profiles
        ? Object.entries(structured.profiles.hints)
            .map(([field, count]) => field + ' × ' + String(count))
            .join(' · ')
        : null,
    ]
  }
  function technicalCells(tech: NonNullable<PageInsight['facts']>['technical'] | undefined): Cell[] {
    return [
      tech ? t(`auCanonical_${tech.canonical}`) : null,
      tech?.canonicalPath ?? null,
      tech?.lang ?? null,
      tech?.alternates ?? null,
      yesNo(tech?.defaultAlternate),
      yesNo(tech?.nofollow),
      yesNo(tech?.viewport),
      tech?.titleChars ?? null,
      tech?.descriptionChars ?? null,
    ]
  }
  function contentCells(content: NonNullable<PageInsight['facts']>['content'] | undefined): Cell[] {
    return [
      content?.words ?? null,
      content?.sentences ?? null,
      content?.paragraphs ?? null,
      content?.paragraphWords ?? null,
      content?.longestParagraph ?? null,
      content?.subheadings ?? null,
      content?.lists ?? null,
    ]
  }
  function resourceCells(tech: NonNullable<PageInsight['facts']>['technical'] | undefined): Cell[] {
    return [
      tech?.images ?? null,
      tech?.emptyAlt ?? null,
      tech?.unsizedImages ?? null,
      tech?.lazyImages ?? null,
      tech?.scripts ?? null,
      tech?.stylesheets ?? null,
    ]
  }
  async function collect(
    kind: Choice,
    run: AuditSummary,
    signal: AbortSignal,
    filtered: boolean,
  ): Promise<Cell[][]> {
    if (kind === 'affected') return collectAffected(run, signal)
    const file: Cell[][] = []
    const header =
      kind === 'inventory'
        ? [
            'URL',
            t('httpShort'),
            t('auTitle'),
            t('auMeta'),
            'H1',
            'noindex',
            t('auCanonical'),
            t('auAltMissing'),
            t('incoming'),
            t('outgoing'),
            t('findings'),
            t('auTypes'),
            'JSON-LD · ' + t('auBlocks'),
            'JSON-LD · ' + t('auSkippedBlocks'),
            t('auFaulty'),
            t('auFieldChecked'),
            t('auFieldAffected'),
            t('auFieldLimited'),
            t('auFieldCodes'),
            t('auCanonicalStatus'),
            t('auCanonicalTarget'),
            t('auLanguage'),
            'hreflang',
            'x-default',
            'nofollow',
            t('auViewport'),
            t('auTitleChars'),
            t('auMetaChars'),
            t('auWords'),
            t('auSentences'),
            t('auParagraphs'),
            t('auParagraphWords'),
            t('auLongest'),
            t('auSubheadings'),
            t('auLists'),
            t('auImages'),
            t('auEmptyAlt'),
            t('auUnsized'),
            t('auLazy'),
            t('auScripts'),
            t('auStylesheets'),
          ]
        : kind === 'links'
          ? [
              t('auSourcePage'),
              t('auTargetPage'),
              t('auOriginal'),
              t('httpShort'),
              t('auPlacement'),
              t('auAnchor'),
              'nofollow',
              'sponsored',
              'ugc',
              t('auEmptyAnchor'),
              t('auTargetNoindex'),
              t('auCanonical'),
              t('auCanonicalTarget'),
              t('auOtherSources'),
              t('auTargetWeak'),
              t('auOccurrences'),
            ]
          : [t('auIssue'), 'URLs']
    file.push([t('source'), t('resultId'), t('checkedAt'), ...header])
    const append = (cells: Cell[]) =>
      file.push([
        t(auditSourceLabel(run.source, site.origin, run.publicHttps, run.renderFallback)),
        run.auditId,
        new Date(run.checkedAt).toISOString(),
        ...cells,
      ])
    let total = 0
    for (let page = 1; page <= 10000; page++) {
      const params =
        kind === 'overview'
          ? ({ part: kind } as const)
          : filtered && selection
            ? { ...selection, page: String(page) }
            : ({ part: kind, page: String(page) } as const)
      const value = await client.insights(run.auditId, params, signal)
      signal.throwIfAborted()
      if (
        feed.getSnapshot().generation !== generation ||
        value.workspaceId !== site.workspaceId ||
        value.auditId !== run.auditId ||
        value.part !== kind
      )
        throw new RequestError('forbidden')
      if (Date.now() >= value.expiresAt) throw new RequestError('detail_expired')
      if (value.part === 'overview') {
        for (const rule of Rule.options)
          if (value.totals.rules[rule]) append([t(rule), value.totals.rules[rule] ?? null])
        total = file.length - 1
        break
      }
      if (page > 1 && total !== value.total) throw new RequestError('conflict')
      total = value.total
      if (value.part === 'inventory') {
        for (const row of value.rows) append(inventoryCells(row))
      } else {
        for (const row of value.rows)
          append([
            pageAddress(row.source),
            pageAddress(row.target),
            row.requested,
            row.status,
            t(`place_${row.placement}`),
            row.anchor,
            row.flags & 1,
            (row.flags >> 1) & 1,
            (row.flags >> 2) & 1,
            yesNo(row.emptyAnchor),
            yesNo(row.targetNoindex),
            row.canonical ? t(`auCanonical_${row.canonical}`) : null,
            row.canonicalPath ?? null,
            row.sourcePages ?? null,
            yesNo(row.weak),
            row.count,
          ])
      }
      if (file.length - 1 >= total || !value.rows.length) break
      setProgress({ done: file.length - 1, total })
    }
    if (file.length - 1 !== total) throw new RequestError('conflict')
    return file
  }
  // One file per choice: CSV, or Markdown and JSON for agents to copy or download.
  function deliver(rows: Cell[][], kind: Choice, filtered: boolean, format: Format, copy: CopyText) {
    if (!result) return
    if (rows.length < 2) return setEmpty(true)
    const name =
      'audit-' +
      result.auditId +
      '-' +
      (kind === 'affected' && scope ? scope : kind) +
      (filtered ? '-filtered' : '')
    if (format === 'csv') {
      if (copy) return copy(auditCsv(rows))
      exportAuditCsv(name, rows)
      return close()
    }
    const [head = [], ...body] = rows
    const text =
      format === 'json'
        ? JSON.stringify(
            {
              domain: site.domain,
              auditId: result.auditId,
              checkedAt: new Date(result.checkedAt).toISOString(),
              rows: body.map((row) =>
                Object.fromEntries(head.map((key, i) => [String(key), row[i] ?? null])),
              ),
            },
            null,
            2,
          )
        : [
            '# ' +
              t('auExportTitle') +
              ' · ' +
              site.domain +
              ' · ' +
              new Date(result.checkedAt).toISOString(),
            '',
            '| ' + head.join(' | ') + ' |',
            '| ' + head.map(() => '---').join(' | ') + ' |',
            ...body.map(
              (row) =>
                '| ' + row.map((cell) => String(cell ?? '').replace(/[|\n]/g, ' ')).join(' | ') + ' |',
            ),
          ].join('\n')
    if (copy) return copy(text)
    downloadText(
      name + (format === 'json' ? '.json' : '.md'),
      text,
      format === 'json' ? 'application/json' : 'text/markdown;charset=utf-8',
    )
    close()
  }
  function deliverText(text: string, kind: Choice, format: Format, copy: CopyText) {
    if (!result) return
    if (!text.trim()) return setEmpty(true)
    if (copy) return copy(text)
    const name = 'audit-' + result.auditId + '-' + (kind === 'affected' && scope ? scope : 'all')
    const type = {
      csv: 'text/csv;charset=utf-8',
      json: 'application/json',
      markdown: 'text/markdown;charset=utf-8',
    }
    downloadText(name + (format === 'markdown' ? '.md' : '.' + format), text, type[format])
    close()
  }
  function start(kind: Choice, filtered = false, format: Format = 'csv', copy = false) {
    if (!result) return
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setEmpty(false)
    setFailure(undefined)
    setProgress({ done: 0, total: !filtered && kind === 'inventory' ? result.pagesChecked : 0 })
    setCopied(false)
    // The whole audit and one finding come from the server export; the page,
    // link and selection lists are read page by page. An older server without
    // the export route falls back to the page by page reading.
    const routed =
      !filtered && (kind === 'overview' || (kind === 'affected' && scope && !picked?.length))
    const write = async (text: string) => {
      await navigator.clipboard.writeText(text)
      if (!controller.signal.aborted) setCopied(true)
    }
    const fallback = async () => {
      if (feed.getSnapshot().generation !== generation) throw new RequestError('forbidden')
      const rows = await collect(kind, result, controller.signal, filtered)
      controller.signal.throwIfAborted()
      return deliver(rows, kind, filtered, format, copy ? write : undefined)
    }
    ;(routed
      ? client
          .exportAudit(
            result.auditId,
            { format, locale, ...(kind === 'affected' && scope ? { rule: scope } : {}) },
            controller.signal,
          )
          .then(
            (text) => {
              controller.signal.throwIfAborted()
              if (feed.getSnapshot().generation !== generation) throw new RequestError('forbidden')
              return deliverText(text, kind, format, copy ? write : undefined)
            },
            (error: unknown) => {
              controller.signal.throwIfAborted()
              if (
                error instanceof RequestError &&
                (error.code === 'not_found' || error.code === 'invalid_request')
              )
                return fallback()
              throw error
            },
          )
      : fallback()
    )
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure(error)
      })
      .finally(() => {
        if (request.current !== controller) return
        request.current = null
        setProgress(undefined)
      })
  }
  if (!result) return null
  const fields = selection?.part === 'inventory' && selection.structure === 'fields'
  const choices: { value: string; label: string }[] = [
    ...(selection
      ? [
          {
            value: 'selection',
            label: t(selection.part === 'inventory' ? 'auExportFilteredPages' : 'auExportFilteredLinks'),
          },
        ]
      : []),
    ...(scope
      ? [
          {
            value: 'affected',
            label: picked?.length ? t('auExportSelection') : t('auExportRule', { rule: t(scope) }),
          },
        ]
      : []),
    { value: 'overview', label: t('auExportAudit') },
    { value: 'inventory', label: t('auExportPages') },
    { value: 'links', label: t('auExportLinks') },
  ]
  const chosen = choices.some((choice) => choice.value === what)
    ? what
    : (choices[0]?.value ?? 'overview')
  const routedChoice = chosen === 'overview' || (chosen === 'affected' && !picked?.length)
  const run = (copy: boolean) =>
    chosen === 'selection' && selection
      ? start(selection.part, true, format, copy)
      : start(chosen as Choice, false, format, copy)
  const options = (
    <fieldset className="stack compact export-choice">
      <legend>{t('auExportWhat')}</legend>
      {choices.map((choice) => (
        <Radio
          key={choice.value}
          name="export-what"
          label={choice.label.replace(/ (als|as) CSV$| exportieren$/, '').replace(/^Export /, '')}
          checked={chosen === choice.value}
          change={() => {
            reset()
            setWhat(choice.value)
          }}
        />
      ))}
    </fieldset>
  )
  return (
    <>
      <ToolButton icon="download" label={t('auExport')} onClick={() => setOpen(true)} />
      {open && (
        <Dialog title={t('auExportTitle')} close={close} closeLabel={t('close')}>
          <div className="stack">
            {fields && chosen === 'selection' ? (
              <FieldExport result={result}>{options}</FieldExport>
            ) : (
              options
            )}
            <Segments<Format>
              label={t('auExportFormat')}
              value={format}
              options={[
                { value: 'csv', label: 'CSV' },
                { value: 'markdown', label: t('auExportMarkdown') },
                { value: 'json', label: t('auExportJson') },
              ]}
              change={(value) => {
                reset()
                setFormat(value)
              }}
            />
            <p className="sub">{t(format === 'csv' ? 'auExportOnly' : 'auExportAgent')}</p>
            <div className="actions end">
              {(format !== 'csv' || routedChoice) && (
                <Button icon="copy" disabled={!!progress} onClick={() => run(true)}>
                  {t(copied ? 'auAgentCopied' : 'auCopy')}
                </Button>
              )}
              <Button variant="primary" icon="download" disabled={!!progress} onClick={() => run(false)}>
                {t('auExportDownload')}
              </Button>
            </div>
            {progress && (
              <div role="status">{progress.total ? t('auExportProgress', progress) : t('loading')}</div>
            )}
            {failure !== undefined && <LoadProblem error={failure} />}
            {empty && <Notice title={t('noHits')} />}
          </div>
        </Dialog>
      )}
    </>
  )
}
