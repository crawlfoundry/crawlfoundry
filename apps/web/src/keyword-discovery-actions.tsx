import { useEffect, useRef, useState } from 'react'
import { Button, SelectionBar, type SelectionAction } from '@crawlfoundry/ui'
import {
  runLimits,
  type CandidateQuery,
  type QuoteDiscovery,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { localVolumeLimit } from '@crawlfoundry/contracts/local-volume'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useMarketExport } from './market-export.tsx'
import { useModels, usePrice, withoutModels, type Discovery } from './keyword-discovery-data.ts'
import type { ResearchTown } from './keyword-discovery-local.tsx'
import type { Purchases } from './keyword-discovery-buy.tsx'
import type { Selection } from './keyword-discovery-table.tsx'
import type { Row } from './keyword-discovery-view.ts'
import { euro } from './order-money.tsx'

// Floating actions for the selected rows. The tool row above the table stays.
// Purchases appear only where they apply: metrics for selected rows without
// them, related keywords for the selected phrases.
export function ActionBar({
  discovery,
  run,
  known,
  total,
  query,
  selection,
  select,
  purchases,
  town,
  notify,
  save,
}: {
  discovery: Discovery
  run: RunSummary
  known: Map<string, Row>
  total: number
  query: CandidateQuery
  selection: Selection
  select: (next: Selection) => void
  purchases: Purchases
  town: ResearchTown
  notify: (text: string) => void
  save: (tracked: boolean) => void
}) {
  const { t, locale, site } = usePage()
  const count = selection.all ? total : selection.keys.length
  const chosen = selection.keys.map((key) => known.get(key)).filter((row) => row !== undefined)
  const open = selection.all ? [] : chosen.filter((row) => !row.metrics).map((row) => row.key)
  const picked = selection.keys
  // Prices follow the selection after a short pause, not on every click.
  const [settled, setSettled] = useState({ open, picked })
  const joined = JSON.stringify([open, picked])
  const ready = selection.all || joined === JSON.stringify([settled.open, settled.picked])
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const timer = setTimeout(() => setSettled({ open, picked }), 400)
    return () => clearTimeout(timer)
  }, [joined])
  const write = site.canStart
  const metrics: QuoteDiscovery | undefined = !write
    ? undefined
    : selection.all
      ? run.measured < run.candidates
        ? { kind: 'metrics', filter: { ...query, page: 1 } }
        : undefined
      : settled.open.length
        ? { kind: 'metrics', keys: settled.open.slice(0, runLimits.metricsPerOrder) }
        : undefined
  // Related keywords of every selected row. The server names the ones a purchase
  // leaves out, and the rows beyond one request count as left out as well.
  const modes: Extract<QuoteDiscovery, { kind: 'related' }>['modes'] = [
    'related',
    'suggestions',
    'ideas',
  ]
  const related: QuoteDiscovery | undefined = !write
    ? undefined
    : selection.all
      ? { kind: 'related', modes, filter: { ...query, page: 1 } }
      : settled.picked.length
        ? { kind: 'related', modes, keys: settled.picked.slice(0, runLimits.selection) }
        : undefined
  const unsent = selection.all ? 0 : Math.max(0, settled.picked.length - runLimits.selection)
  const metricsPrice = usePrice(discovery, run, metrics)
  const relatedPrice = usePrice(discovery, run, related)
  const models = useModels(discovery, write)
  const [busy, setBusy] = useState<'copy' | 'export'>()
  const output = useMarketExport([run.id, selection])
  function authorize(action: () => Promise<void>) {
    if (!selection.all && !chosen.length) return
    output.run({
      checks: selection.all ? [] : [{ kind: 'discovery', run: run.id, keys: chosen.map((r) => r.key) }],
      write: () => {
        action().catch(() => undefined)
      },
    })
  }
  // Picked rows were all seen on some page. "All" comes from the filtered export.
  async function selected(): Promise<Row[] | string> {
    if (!selection.all) return chosen
    return discovery.api.exportCsv(run.number, { ...query, page: 1 })
  }
  async function copy() {
    setBusy('copy')
    try {
      const rows = await selected()
      const text =
        typeof rows === 'string'
          ? csvRows(rows)
              .map((cells) => cells[0])
              .join('\n')
          : rows.map((row) => row.phrase).join('\n')
      await navigator.clipboard.writeText(text)
      notify(t('kdCopied', { count: count.toLocaleString(locale) }))
    } catch (error) {
      notify(t(errorLabel(error)))
    } finally {
      setBusy(undefined)
    }
  }
  async function download() {
    setBusy('export')
    try {
      const rows = await selected()
      const text = typeof rows === 'string' ? rows : toCsv(rows, town.place?.town)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
      link.download = 'keywords-' + run.number + '-auswahl.csv'
      link.click()
      URL.revokeObjectURL(link.href)
    } catch (error) {
      notify(t(errorLabel(error)))
    } finally {
      setBusy(undefined)
    }
  }
  const actions: SelectionAction[] = []
  if (metrics)
    actions.push({
      id: 'metrics',
      label: t('kdLoadSelected', {
        count:
          metricsPrice.data?.purchased ??
          (selection.all ? Math.min(total, runLimits.metricsPerOrder) : settled.open.length),
      }),
      short: t('kdBarMetrics'),
      icon: 'chart',
      price: metricsPrice.data && euro(metricsPrice.data.maximumCents, locale),
      priority: 1,
      busy: purchases.busy,
      disabled: !ready,
      run: () => {
        if (ready) purchases.start(metrics, metricsPrice.data)
      },
    })
  if (related)
    actions.push({
      id: 'related',
      label: t('kdRelatedSelected'),
      short: t('kdBarRelated'),
      icon: 'link',
      price: relatedPrice.data && euro(relatedPrice.data.maximumCents, locale),
      priority: 2,
      busy: purchases.busy,
      disabled: !ready,
      run: () => {
        if (ready) purchases.start(related, relatedPrice.data, unsent)
      },
    })
  const buyLocal = town.buy
  if (buyLocal && (selection.all || chosen.length > 0))
    actions.push({
      id: 'local',
      label: t('lvAction'),
      short: t('lvActionShort'),
      icon: 'place',
      priority: 2,
      run: () =>
        buyLocal(
          selection.all
            ? { kind: 'run', run: run.number, filter: { ...query, page: 1 } }
            : { kind: 'phrases', phrases: chosen.slice(0, localVolumeLimit).map((row) => row.phrase) },
        ),
    })
  if (write && !selection.all && settled.picked.length > 0 && !withoutModels(models.data))
    actions.push({
      id: 'fanout',
      label: t('kdAiSelected'),
      short: t('kdBarAi'),
      icon: 'bot',
      priority: 5,
      disabled: purchases.busy || !ready,
      run: () =>
        purchases.start(
          { kind: 'fanout', keys: settled.picked.slice(0, runLimits.selection) },
          undefined,
          unsent,
        ),
    })
  if (write) {
    actions.push({
      id: 'track',
      label: t('kdTrack'),
      short: t('kdBarTrack'),
      icon: 'trend',
      priority: 3,
      run: () => save(true),
    })
    actions.push({
      id: 'save',
      label: t('kdSaveToList'),
      short: t('kdBarList'),
      icon: 'bookmark',
      priority: 4,
      run: () => save(false),
    })
  }
  actions.push(
    {
      id: 'copy',
      label: t('kdCopy'),
      short: t('kdCopy'),
      icon: 'copy',
      iconOnly: true,
      priority: 6,
      busy: busy === 'copy',
      disabled: busy !== undefined || output.pending,
      run: () => authorize(copy),
    },
    {
      id: 'export',
      label: t('kdExport'),
      short: t('kdExport'),
      icon: 'download',
      iconOnly: true,
      priority: 7,
      busy: busy === 'export',
      disabled: busy !== undefined || output.pending,
      run: () => authorize(download),
    },
  )
  return (
    <>
      {output.problem}
      <SelectionBar
        label={t('kdSelection')}
        count={t('kdSelectedShort', { count: count.toLocaleString(locale) })}
        extra={
          !selection.all &&
          total > selection.keys.length && (
            <Button
              variant="link"
              title={t('kdSelectAll', { count: total.toLocaleString(locale) })}
              onClick={() => select({ all: true, keys: [] })}
            >
              {t('kdSelectAllShort', { count: total.toLocaleString(locale) })}
            </Button>
          )
        }
        actions={actions}
        close={() => select({ all: false, keys: [] })}
        closeLabel={t('kdUnselect')}
        moreLabel={t('kdMoreActions')}
      />
    </>
  )
}

// The same columns as the server export, for a selection of known rows.
function cell(value: string | number | null | undefined) {
  if (value === null || value === undefined) return ''
  const text = String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text
  return /[",\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
}
function toCsv(rows: Row[], town?: string) {
  const head =
    'keyword,volume,difficulty,cpc_minor,cpc_currency,intent,position,opportunity,sources' +
    (town ? ',local_place,local_volume,local_state,local_cpc_usd,local_at' : '')
  return [
    head,
    ...rows.map((r) =>
      [
        r.phrase,
        r.metrics?.volume,
        r.metrics?.difficulty,
        r.metrics?.cpc?.minor,
        r.metrics?.cpc?.currency,
        r.metrics?.intent,
        r.position?.position,
        r.opportunity,
        r.sources.join(' '),
        ...(town
          ? [
              town,
              r.local?.volume,
              r.local?.state,
              r.local?.cpc && r.local.cpc.minor / 100,
              r.local?.observedAt && new Date(r.local.observedAt).toISOString(),
            ]
          : []),
      ]
        .map(cell)
        .join(','),
    ),
  ].join('\n')
}
// Rows of a CSV text without its head, quoted cells kept together.
function csvRows(text: string) {
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        value += '"'
        i++
      } else if (c === '"') quoted = false
      else value += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(value)
      value = ''
    } else if (c === '\n') {
      row.push(value)
      rows.push(row)
      row = []
      value = ''
    } else value += c
  }
  if (value || row.length) rows.push([...row, value])
  return rows.slice(1).map((cells) => cells.map((v) => v.replace(/^'(?=[=+\-@\t\r])/, '')))
}
