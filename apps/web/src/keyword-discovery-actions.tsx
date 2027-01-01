import { useEffect, useRef, useState } from 'react'
import { Button, SelectionBar, type SelectionAction } from '@crawlfoundry/ui'
import {
  metricAge,
  runLimits,
  type CandidateQuery,
  type QuoteDiscovery,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { localVolumeLimit } from '@crawlfoundry/contracts/local-volume'
import { researchCsv } from '@crawlfoundry/contracts/research'
import { LoadProblem } from './evidence.tsx'
import { errorLabel, missingSource } from './api.ts'
import { usePage } from './context.ts'
import { useMarketExport } from './market-export.tsx'
import { useModels, usePrice, withoutModels, type Discovery } from './keyword-discovery-data.ts'
import type { ResearchTown } from './keyword-discovery-local.tsx'
import type { Purchases } from './keyword-discovery-buy.tsx'
import { chosenCount, noSelection, type Selection } from './keyword-discovery-table.tsx'
import { filterOf, type Row } from './keyword-discovery-view.ts'
import { euro } from './order-money.tsx'

// Floating actions for the selected rows. The tool row above the table stays.
// Purchases appear only where they apply: missing or old metrics, related keywords for the selected phrases.
export function ActionBar({
  discovery,
  run,
  known,
  total,
  query: filters,
  selection,
  select,
  purchases,
  town,
  chosen: named,
  topic,
  notify,
  changed,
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
  // Names a choice that is not made of single keywords.
  chosen?: string
  // Puts the chosen keywords into a topic of their own.
  topic: () => void
  notify: (text: string) => void
  // After rows were hidden or shown again.
  changed: () => void
  save: (tracked: boolean) => void
}) {
  const { t, locale, site } = usePage()
  const count = chosenCount(selection, total)
  const query = withExceptions(filters, selection)
  const chosen = selection.keys.map((key) => known.get(key)).filter((row) => row !== undefined)
  const before = Date.now() - metricAge
  const open = chosen
    .filter((row) => !row.metrics || (row.metrics.fetchedAt ?? row.metrics.measuredAt) < before)
    .map((row) => row.key)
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
      ? { kind: 'metrics', filter: { ...query, page: 1 } }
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
  const failed = [metricsPrice, relatedPrice].find((q) => q.isError && !missingSource(q.error))
  const models = useModels(discovery, write)
  const [busy, setBusy] = useState<'copy' | 'export' | 'hide'>()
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
  async function selected() {
    if (!selection.all) return { rows: chosen, omitted: 0 }
    return discovery.api.exportCsv(run.number, { ...query, page: 1 })
  }
  async function copy() {
    setBusy('copy')
    try {
      const found = await selected()
      const phrases =
        'rows' in found
          ? found.rows.map((row) => row.phrase)
          : csvRows(found.text).map((cells) => cells[0])
      await navigator.clipboard.writeText(phrases.join('\n'))
      notify(
        found.omitted
          ? t('kdExportOmitted', { count: found.omitted })
          : t('kdCopied', { count: count.toLocaleString(locale) }),
      )
    } catch (error) {
      notify(t(errorLabel(error)))
    } finally {
      setBusy(undefined)
    }
  }
  async function download() {
    setBusy('export')
    try {
      const found = await selected()
      const text = 'rows' in found ? researchCsv(found.rows, town.place?.town) : found.text
      if (found.omitted) notify(t('kdExportOmitted', { count: found.omitted }))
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
  const shown = query.hidden === true
  async function hide() {
    setBusy('hide')
    try {
      const { changed: rows } = await discovery.api.edit(run.number, {
        ...(selection.all ? { filter: filterOf(query) } : { keys: selection.keys }),
        hidden: !shown,
      })
      notify(t(shown ? 'kdShownAgain' : 'kdHidden', { count: rows }))
      changed()
    } catch (error) {
      notify(t(errorLabel(error)))
    } finally {
      setBusy(undefined)
    }
  }
  const actions: SelectionAction[] = []
  function addMetrics(request: QuoteDiscovery) {
    const price = ready ? metricsPrice.data : undefined
    const pending = price?.blocked === 'pending'
    if (price?.purchased === 0 && !pending) return
    const renew = !!price?.metrics?.outdated
    actions.push({
      id: 'metrics',
      label: pending
        ? t('kdMetricsPending')
        : renew
          ? t('kdRenewMetrics')
          : price
            ? t('kdLoadSelected', { count: price.purchased })
            : t('kdLoadMetrics'),
      short: t(pending ? 'kdMetricsPending' : renew ? 'kdRenewMetrics' : 'kdBarMetrics'),
      icon: 'chart',
      price: price && !pending ? euro(price.maximumCents, locale) : undefined,
      priority: 1,
      busy: purchases.busy,
      disabled:
        !ready ||
        pending ||
        purchases.failedPrice(price) ||
        (metricsPrice.isError && !missingSource(metricsPrice.error)),
      run: () => {
        if (ready)
          purchases.start(
            request,
            price,
            selection.all ? 0 : Math.max(0, settled.open.length - runLimits.metricsPerOrder),
          )
      },
    })
  }
  if (metrics) addMetrics(metrics)
  if (related)
    actions.push({
      id: 'related',
      label: t('kdRelatedSelected'),
      short: t('kdBarRelated'),
      icon: 'link',
      price: relatedPrice.data && euro(relatedPrice.data.maximumCents, locale),
      priority: 2,
      busy: purchases.busy,
      disabled:
        !ready ||
        purchases.failedPrice(relatedPrice.data) ||
        (relatedPrice.isError && !missingSource(relatedPrice.error)),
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
    if (selection.all || settled.picked.length <= runLimits.saved)
      actions.push({
        id: 'topic',
        label: t('kwtOwn'),
        short: t('kdTopic'),
        icon: 'plus',
        priority: 5,
        run: topic,
      })
    if (selection.all || settled.picked.length <= runLimits.saved)
      actions.push({
        id: 'hide',
        label: t(shown ? 'kdShowAgain' : 'kdHide'),
        short: t(shown ? 'kdShowAgain' : 'kdHide'),
        icon: shown ? 'eye' : 'unwatch',
        priority: 6,
        busy: busy === 'hide',
        disabled: busy !== undefined,
        run: () => {
          hide().catch(() => undefined)
        },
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
      {failed && <LoadProblem priceCheck query={failed} />}
      <SelectionBar
        label={t('kdSelection')}
        count={named ?? t('kdSelectedShort', { count: count.toLocaleString(locale) })}
        extra={
          !selection.all &&
          total > selection.keys.length && (
            <Button variant="link" onClick={() => select({ ...noSelection, all: true })}>
              {t('kdSelectAll', { count: total.toLocaleString(locale) })}
            </Button>
          )
        }
        actions={actions}
        close={() => select(noSelection)}
        closeLabel={t('kdUnselect')}
        moreLabel={t('kdMoreActions')}
      />
    </>
  )
}

// The filters of a whole result without the rows that were unticked.
export const withExceptions = (query: CandidateQuery, { all, except }: Selection): CandidateQuery =>
  all && except.length ? { ...query, except } : query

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
