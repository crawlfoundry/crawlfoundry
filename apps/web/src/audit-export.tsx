import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { Rule } from '@crawlfoundry/contracts/evidence'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { UrlId } from '@crawlfoundry/contracts/access'
import { AuditFolder } from '@crawlfoundry/contracts/audit-insights'
import { usePage, type Search } from './context.ts'
import { inventoryFilters, linkFilters, useInsights } from './audit-state.tsx'
import { sampleIssues, sampleRows } from './audit-sample.ts'
import { exportAuditCsv } from './audit-issues.tsx'
import { RequestError } from './api.ts'
import { LoadProblem } from './evidence.tsx'
import { auditSourceLabel } from './audit-source.ts'

type Cell = string | number | null
type Choice = 'inventory' | 'links' | 'overview' | 'affected'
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
  const { t, site, client, feed, generation, search } = usePage()
  const scope = affected ?? Rule.safeParse(search.rule).data
  const selection = selectedRows(search)
  const [open, setOpen] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number }>()
  const [failure, setFailure] = useState<unknown>()
  const [empty, setEmpty] = useState(false)
  const request = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => request.current?.abort(), [])
  function close() {
    request.current?.abort()
    request.current = null
    setOpen(false)
    setFailure(undefined)
    setProgress(undefined)
    setEmpty(false)
  }
  function example(kind: Choice) {
    if (kind === 'inventory')
      exportAuditCsv('alpenrad-example-pages', [
        [
          t('source'),
          'URL',
          t('status'),
          t('auTitle'),
          t('auMetaShort'),
          'H1',
          t('auDepth'),
          t('incoming'),
          t('outgoing'),
          'LCP (s)',
          'INP (ms)',
          'CLS',
        ],
        ...sampleRows.map((r) => [
          t('auSample'),
          r.path,
          r.status,
          r.title,
          r.meta,
          r.h1,
          r.depth,
          r.incoming,
          r.outgoing,
          r.lcp || null,
          r.inp || null,
          r.lcp ? r.cls : null,
        ]),
      ])
    else
      exportAuditCsv('alpenrad-example-findings', [
        [t('source'), t('auIssue'), t('auSeverity'), t('auKind'), 'URLs', t('auChange')],
        ...sampleIssues.map((r) => [
          t('auSample'),
          t(r.title),
          t(
            r.severity === 'error' ? 'issueError' : r.severity === 'warning' ? 'issueWarning' : 'auHint',
          ),
          t(r.kind),
          r.count,
          r.delta,
        ]),
      ])
    close()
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
          item.path,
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
    if (!total) return setEmpty(true)
    exportAuditCsv('audit-' + run.auditId + '-' + scope, file)
    close()
  }
  async function collect(kind: Choice, run: AuditSummary, signal: AbortSignal, filtered: boolean) {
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
    const yesNo = (value: boolean | undefined | null) => (value == null ? null : t(value ? 'yes' : 'no'))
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
        for (const row of value.rows) {
          const f = row.facts
          const tech = f?.technical,
            content = f?.content
          append([
            row.path,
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
            f?.structured?.types.join(' · ') ?? null,
            f?.structured?.blocks ?? null,
            f?.structured?.skipped ?? null,
            f?.structured && f.structured.blocks > f.structured.skipped ? f.structured.malformed : null,
            f?.structured?.profiles?.checked ?? null,
            f?.structured?.profiles?.affected || (f?.structured?.profiles?.checked ? 0 : null),
            f?.structured?.profiles?.limited ?? null,
            f?.structured?.profiles
              ? Object.entries(f.structured.profiles.hints)
                  .map(([field, count]) => field + ' × ' + String(count))
                  .join(' · ')
              : null,
            tech ? t(`auCanonical_${tech.canonical}`) : null,
            tech?.canonicalPath ?? null,
            tech?.lang ?? null,
            tech?.alternates ?? null,
            yesNo(tech?.defaultAlternate),
            yesNo(tech?.nofollow),
            yesNo(tech?.viewport),
            tech?.titleChars ?? null,
            tech?.descriptionChars ?? null,
            content?.words ?? null,
            content?.sentences ?? null,
            content?.paragraphs ?? null,
            content?.paragraphWords ?? null,
            content?.longestParagraph ?? null,
            content?.subheadings ?? null,
            content?.lists ?? null,
            tech?.images ?? null,
            tech?.emptyAlt ?? null,
            tech?.unsizedImages ?? null,
            tech?.lazyImages ?? null,
            tech?.scripts ?? null,
            tech?.stylesheets ?? null,
          ])
        }
      } else {
        for (const row of value.rows)
          append([
            row.source.path,
            row.target.path,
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
    if (!total) {
      setEmpty(true)
      return
    }
    exportAuditCsv('audit-' + run.auditId + '-' + kind + (filtered ? '-filtered' : ''), file)
    close()
  }
  function start(kind: Choice, filtered = false) {
    if (!result) return example(kind)
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setEmpty(false)
    setFailure(undefined)
    setProgress({ done: 0, total: !filtered && kind === 'inventory' ? result.pagesChecked : 0 })
    collect(kind, result, controller.signal, filtered)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure(error)
      })
      .finally(() => {
        if (request.current !== controller) return
        request.current = null
        setProgress(undefined)
      })
  }
  const filtered = result && selection && (
    <Button icon="download" disabled={!!progress} onClick={() => start(selection.part, true)}>
      {t(selection.part === 'inventory' ? 'auExportFilteredPages' : 'auExportFilteredLinks')}
    </Button>
  )
  if (affected && result)
    return (
      <>
        <Button icon="download" disabled={!!progress} onClick={() => start('affected')}>
          {t(picked?.length ? 'auExportSelection' : 'auAffectedExport')}
        </Button>
        {progress && (
          <>
            <span role="status">{progress.total ? t('auExportProgress', progress) : t('loading')}</span>
            <Button onClick={close}>{t('cancel')}</Button>
          </>
        )}
        {failure !== undefined && <LoadProblem error={failure} />}
        {empty && <Notice title={t('noHits')} />}
      </>
    )
  return (
    <>
      <Button icon="download" onClick={() => setOpen(true)}>
        {t('auExport')}
      </Button>
      {open && (
        <Dialog title={t('auExportTitle')} close={close} closeLabel={t('close')}>
          <div className="stack">
            <p>{t(result ? 'auExportOnly' : 'auExportSample')}</p>
            {result && <p>{t('auExportIntro')}</p>}
            <div className="actions">
              {result && selection?.part === 'inventory' && selection.structure === 'fields' ? (
                <FieldExport result={result}>{filtered}</FieldExport>
              ) : (
                filtered
              )}
              <Button icon="download" disabled={!!progress} onClick={() => start('inventory')}>
                {t('auExportPages')}
              </Button>
              <Button icon="download" disabled={!!progress} onClick={() => start('overview')}>
                {t('auExportRules')}
              </Button>
              {result && scope && (
                <Button icon="download" disabled={!!progress} onClick={() => start('affected')}>
                  {t('auAffectedExport')}
                </Button>
              )}
              {result && (
                <Button icon="download" disabled={!!progress} onClick={() => start('links')}>
                  {t('auExportLinks')}
                </Button>
              )}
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
