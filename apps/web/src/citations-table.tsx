import { useEffect, useState } from 'react'
import {
  BarValue,
  Button,
  Check,
  DataTable,
  Field,
  Pager,
  SelectionBar,
  TableFilters,
  type Column,
  type FilterValues,
} from '@crawlfoundry/ui'
import {
  Assistant,
  CitationSort,
  type CitationRow,
  type VisibilityCitations,
} from '@crawlfoundry/contracts/visibility-citations'
import { RequestError } from './api.ts'
import {
  addressParts,
  groupNames,
  percent,
  shownGroups,
  sourceTitle,
  type Listed,
} from './citations-data.ts'
import { CitationQuestions } from './citations-detail.tsx'
import { CitationHint } from './citations-parts.tsx'
import { usePage, type Search } from './context.ts'
import { dayIn, formatDay } from './analytics-labels.ts'
import { ExportDialog } from './export-dialog.tsx'
import { citationArea } from './export-citations.ts'
import { filterText } from './keyword-discovery-table.tsx'
import { ExportDenied, useMarketExport } from './market-export.tsx'
import { Delta } from './overview-ai-parts.tsx'
import { pagerText } from './overview-pager.ts'

// Every list leaves through the server, which checks all answers behind its rows first.
function useCitationExport() {
  const { client, site } = usePage()
  return async (query: Listed, items: string[] | undefined, signal: AbortSignal) => {
    const file = await client.exportCitations({ ...query, ...(items && { items }) }, signal)
    if (file.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
    if (!file.allowed) throw new ExportDenied()
    return file.rows
  }
}

export function CitationTable({
  data,
  query,
  change,
  exporting,
  setExporting,
}: {
  data: VisibilityCitations
  query: Listed
  change: (patch: Partial<Search>) => void
  exporting: 'head' | 'picked' | undefined
  setExporting: (from: 'head' | 'picked' | undefined) => void
}) {
  const { t, locale, search } = usePage()
  const [text, setText] = useState(search.ztText ?? '')
  const [chosen, setChosen] = useState<string[]>([])
  const [open, setOpen] = useState<CitationRow>()
  const read = useCitationExport()
  const { rows, answers, sources } = data
  const shown = rows.map((row) => row.item).join('\n')
  const copy = useMarketExport([chosen], t('ztRefused'))
  const n = (value: number) => value.toLocaleString(locale)
  useEffect(() => setText(search.ztText ?? ''), [search.ztText])
  useEffect(() => setChosen([]), [shown])
  useEffect(() => {
    if (text === (search.ztText ?? '')) return
    const timer = window.setTimeout(() => change({ ztText: text || undefined }), 300)
    return () => window.clearTimeout(timer)
  })
  const picked = rows.filter((row) => chosen.includes(row.item))
  const narrowed = !!(search.ztText || search.ztOwner || search.ztSource || search.ztKind)

  const col = (
    id: string,
    title: string,
    display: Column<CitationRow>['display'],
    more: Partial<Column<CitationRow>> = {},
  ): Column<CitationRow> => ({
    id,
    title,
    display,
    sort: () => 0,
    sortLabel: t('ztSortBy', { column: title }),
    ...more,
  })
  const columns: Column<CitationRow>[] = [
    {
      id: 'select',
      title: t('ztSelectPage'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('ztSelectPage')}
          checked={rows.length > 0 && picked.length === rows.length}
          change={(on) => setChosen(on ? rows.map((row) => row.item) : [])}
        />
      ),
      display: (row) => (
        <Check
          hiddenLabel
          label={t('ztSelectRow', { name: row.item })}
          checked={chosen.includes(row.item)}
          change={(on) =>
            setChosen(on ? [...chosen, row.item] : chosen.filter((item) => item !== row.item))
          }
        />
      ),
    },
    col(
      'item',
      t(query.view === 'pages' ? 'ztPage' : 'ztDomain'),
      (row) => {
        const { path, host } = addressParts(row)
        return (
          <Button
            variant="link"
            className={'bl2-cell-link' + (query.view === 'pages' ? ' bl2-two' : '')}
            title={row.item}
            onClick={() => setOpen(row)}
          >
            {query.view === 'pages' ? (
              <>
                <span>
                  <bdi>{path}</bdi>
                </span>
                <span className="sub">
                  <bdi>{host}</bdi>
                </span>
              </>
            ) : (
              <bdi>{row.item}</bdi>
            )}
          </Button>
        )
      },
      { mobile: true },
    ),
    col('owner', t('ztOwner'), (row) =>
      row.owner === 'own' ? (
        <span className="oa-you">{t('ztOwner_own')}</span>
      ) : (
        t(`ztOwner_${row.owner}`)
      ),
    ),
    col(
      'answers',
      t('ztAnswers'),
      (row) => <BarValue value={row.answers} max={rows[0] ? answers : 0} label={n(row.answers)} />,
      { mobile: true },
    ),
    {
      id: 'share',
      title: t('ztShare'),
      numeric: true,
      display: (row) => (
        <span className="zt-share">
          {percent(row.answers, answers, locale)}
          <Delta value={row.change} title={t('ztPoints')} flat={row.owner !== 'own'} />
        </span>
      ),
    },
    col('questions', t('ztQuestions'), (row) => n(row.questions), { numeric: true }),
    ...(sources.length > 1 && !query.source
      ? sources.slice(0, 3).map((source) =>
          col('by:' + source.id, sourceTitle(source), (row) => n(row.sources[source.id] ?? 0), {
            numeric: true,
          }),
        )
      : []),
    col('last', t('ztLast'), (row) => formatDay(dayIn(row.last, data.zone), locale, false)),
  ]

  const values: FilterValues = {
    ...(query.source && { source: { kind: 'choice', values: [query.source] } }),
    ...(query.kind === 'read' && { links: { kind: 'choice', values: ['read'] } }),
  }
  const only = (next: FilterValues, id: string) => {
    const value = next[id]
    return value?.kind === 'choice' ? value.values[0] : undefined
  }
  const pager = pagerText(t, locale)
  const { asOf } = data
  const quick = [
    { id: 'all', label: t('ztAll'), count: groupNames.reduce((sum, g) => sum + data.counts[g], 0) },
    ...shownGroups(data).map((id) => ({ id, label: t(`ztOwner_${id}`), count: data.counts[id] })),
  ]
  const { origin } = data
  return (
    <section
      className="panel bl2-table zt-table"
      aria-label={t(query.view === 'pages' ? 'ztPages' : 'ztDomains')}
    >
      <TableFilters
        compact
        inlineTags={1}
        lead={
          <Field
            type="search"
            label={t('ztFind')}
            placeholder={t('ztFind')}
            maxLength={200}
            value={text}
            change={setText}
          />
        }
        quick={quick}
        quickValue={query.owner ?? 'all'}
        quickChange={(id) => change({ ztOwner: groupNames.find((group) => group === id) })}
        fields={[
          ...(sources.length > 1 || query.source
            ? [
                {
                  id: 'source',
                  label: t('ztSource'),
                  kind: 'choice' as const,
                  options: sources.map((source) => ({ value: source.id, label: sourceTitle(source) })),
                },
              ]
            : []),
          {
            id: 'links',
            label: t('ztLinks'),
            kind: 'choice',
            options: [
              { value: 'cited', label: t('ztLinksCited') },
              { value: 'read', label: t('ztLinksRead') },
            ],
          },
        ]}
        values={values}
        change={(next) =>
          change({
            ztSource: Assistant.safeParse(only(next, 'source')).data,
            ztKind: only(next, 'links') === 'read' ? 'read' : undefined,
          })
        }
        total={data.total}
        text={filterText(t, n)}
      />
      <CitationHint data={data} />
      {copy.problem}
      <DataTable<CitationRow>
        caption={t(query.view === 'pages' ? 'ztPages' : 'ztDomains')}
        rows={rows}
        columns={columns}
        identify={(row) => row.item}
        empty={
          <p className="sub bl2-empty-list">
            {t(narrowed ? 'ztNoRows' : answers ? 'ztNoLinks' : 'ztNoAnswers')}{' '}
            {narrowed && (
              <Button
                variant="link"
                onClick={() =>
                  change({
                    ztText: undefined,
                    ztOwner: undefined,
                    ztSource: undefined,
                    ztKind: undefined,
                  })
                }
              >
                {t('ztResetFilters')}
              </Button>
            )}
          </p>
        }
        serverSort={{
          column: query.sort ?? 'answers',
          descending: query.descending !== false,
          change: (column, descending) =>
            change({
              ztSort: CitationSort.safeParse(column).data,
              direction: descending ? undefined : 'asc',
            }),
        }}
      />
      {data.total > 0 && (
        <Pager
          page={data.page}
          pageSize={data.size}
          total={data.total}
          sizes={[10, 25, 50, 100]}
          change={({ page, pageSize }) =>
            change({
              page: page > 1 ? page : undefined,
              ztSize: (['25', '50', '100'] as const).find((size) => Number(size) === pageSize),
            })
          }
          text={{
            ...pager,
            range: (from, to, total) =>
              pager.range(from, to, total) +
              (asOf === null
                ? ''
                : ' · ' + t('ztAsOf', { day: formatDay(dayIn(asOf, data.zone), locale) })),
          }}
        />
      )}
      {picked.length > 0 && (
        <SelectionBar
          label={t('ztSelection')}
          count={t('ztSelected', { count: n(picked.length) })}
          actions={[
            {
              id: 'copy',
              label: t('ztCopy'),
              short: t('ztCopy'),
              icon: 'copy',
              priority: 2,
              disabled: copy.pending,
              run: () =>
                copy.run(async (signal) => {
                  const rows = await read(query, chosen, signal)
                  return {
                    checks: [],
                    write: () => {
                      navigator.clipboard
                        .writeText(rows.map((row) => row.item).join('\n'))
                        .catch(() => undefined)
                    },
                  }
                }),
            },
            {
              id: 'export',
              label: t('klExportSelected'),
              short: t('klExport'),
              icon: 'download',
              priority: 1,
              run: () => setExporting('picked'),
            },
          ]}
          close={() => setChosen([])}
          closeLabel={t('close')}
          moreLabel={t('b2More')}
        />
      )}
      {open && (
        <CitationQuestions
          row={open}
          sources={sources}
          zone={data.zone}
          query={{
            period: query.period,
            view: query.view ?? 'pages',
            kind: query.kind,
            ...(origin && { origin }),
            ...(query.source && { source: query.source }),
          }}
          close={() => setOpen(undefined)}
        />
      )}
      {exporting && origin && (
        <ExportDialog
          area={citationArea({
            t,
            locale,
            period: data.period,
            origin,
            view: query.view ?? 'pages',
            kind: query.kind ?? 'cited',
            answers,
            sources,
          })}
          initial={exporting === 'picked' ? 'picked' : 'all'}
          filtered={narrowed}
          close={() => setExporting(undefined)}
          scopes={{
            picked: { count: picked.length, load: (signal) => read(query, chosen, signal) },
            page: {
              count: rows.length,
              load: (signal) =>
                read(
                  query,
                  rows.map((row) => row.item),
                  signal,
                ),
            },
            all: { count: data.total, load: (signal) => read(query, undefined, signal) },
          }}
        />
      )}
    </section>
  )
}
