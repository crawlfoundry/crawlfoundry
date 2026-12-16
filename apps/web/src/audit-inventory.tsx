import type { ReactNode } from 'react'
import { Button, DataTable, Notice, Panel, Select } from '@crawlfoundry/ui'
import { AuditCriterion, type InventoryStats } from '@crawlfoundry/contracts/audit-insights'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { usePage, type Search } from './context.ts'
import { AuditPages, useAuditSearch, useInsights } from './audit-state.tsx'

export function AuditCriterionSelect() {
  const { t, search } = usePage()
  const update = useAuditSearch()
  return (
    <Select
      label={t('auMoreCriteria')}
      value={search.auditCriterion ?? ''}
      options={[
        { value: '', label: t('auCriterionAll') },
        ...AuditCriterion.options.map((value) => ({ value, label: t(`auCriterion_${value}`) })),
      ]}
      change={(value) => update({ auditCriterion: AuditCriterion.safeParse(value).data })}
    />
  )
}

export function InventoryStatsRow({
  stats,
  lens,
}: {
  stats: InventoryStats | null
  lens: Search['auditLens']
}) {
  const { t, locale, search } = usePage()
  const update = useAuditSearch()
  if (!stats?.checked || lens === 'links' || lens === 'structure') return null
  const metrics: [string, number | null, Pick<Search, 'kind' | 'auditCriterion'>?][] = []
  switch (lens) {
    case 'content':
      if (stats.content)
        metrics.push(
          [t('auWords'), stats.words],
          [t('auPerPage'), Math.round(stats.words / stats.content)],
        )
      metrics.push(
        [t('auCriterion_no_title'), stats.noTitle, { auditCriterion: 'no_title' }],
        [t('auCriterion_no_description'), stats.noDescription, { auditCriterion: 'no_description' }],
        [t('auCriterion_no_h1'), stats.noHeading, { auditCriterion: 'no_h1' }],
      )
      break
    case 'technical':
      if (!stats.technical) return <p className="audit-foot sub">{t('auNotCaptured')}</p>
      metrics.push(
        [t('auImages'), stats.images],
        [t('auAltMissing'), stats.missingAlt, { auditCriterion: 'missing_alt' }],
        [t('auUnsized'), stats.unsizedImages],
        [t('auCriterion_no_viewport'), stats.noViewport, { auditCriterion: 'no_viewport' }],
      )
      break
    case 'index':
      metrics.push(
        [t('auMeasuredPages'), stats.analyzed],
        ['noindex', stats.noindex, { auditCriterion: 'noindex' }],
        [t('auCriterion_no_canonical'), stats.noCanonical, { auditCriterion: 'no_canonical' }],
      )
      if (stats.technical)
        metrics.push([
          t('auOtherCanonical'),
          stats.differentCanonical,
          { auditCriterion: 'different_canonical' },
        ])
      break
    case 'directory':
      metrics.push(
        ['URLs', stats.checked],
        [t('auAffectedUrls'), stats.affected, { kind: 'issues' }],
        [t('auMeasuredPages'), stats.analyzed],
        ['noindex', stats.noindex, { auditCriterion: 'noindex' }],
      )
      break
    case 'issues':
      metrics.push(
        ['URLs', stats.checked],
        [t('auAffectedUrls'), stats.affected, { kind: 'issues' }],
        [t('auNoFinding'), stats.checked - stats.affected, { kind: 'clean' }],
      )
      if (stats.httpErrors !== null)
        metrics.push([t('auFailedRequests'), stats.httpErrors, { kind: 'errors' }])
      break
    case undefined:
      return null
  }
  return (
    <dl className="audit-inventory-stats">
      {metrics.map(([label, value, filter]) => {
        // A metric describes the current selection. Never replace one of
        // its active conditions with another and silently widen that set.
        const enabled = filter?.kind ? !search.kind || search.kind === 'all' : !search.auditCriterion
        const text = value?.toLocaleString(locale) ?? '–'
        return (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {filter && enabled && value !== null && value > 0 ? (
                <Button
                  variant="link"
                  aria-label={t('auFilterMetric', { label, value })}
                  onClick={() => update(filter)}
                >
                  {text}
                </Button>
              ) : (
                text
              )}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

export function NoRows() {
  const { t } = usePage()
  const update = useAuditSearch()
  return (
    <Notice
      title={t('noHits')}
      action={
        <Button
          onClick={() =>
            update({
              filter: undefined,
              term: undefined,
              kind: undefined,
              auditCriterion: undefined,
              auditFolder: undefined,
            })
          }
        >
          {t('auClearFilter')}
        </Button>
      }
    />
  )
}

export function FolderFilter() {
  const { search, t } = usePage()
  const update = useAuditSearch()
  if (!search.auditFolder) return null
  return (
    <div className="toolbar audit-folder">
      <Button
        icon="left"
        variant="link"
        onClick={() =>
          update({
            auditLens: 'directory',
            auditFolder: undefined,
            order: undefined,
            direction: undefined,
            filter: undefined,
          })
        }
      >
        {t('auChangeFolder')}
      </Button>
      <Button
        variant="ghost"
        icon="close"
        active
        aria-label={t('auRemoveFolder') + ' · ' + search.auditFolder}
        onClick={() => update({ auditFolder: undefined })}
      >
        <bdi>{search.auditFolder}</bdi>
      </Button>
    </div>
  )
}

export function Directories({ auditId, children }: { auditId: AuditId; children: ReactNode }) {
  const { t, search, locale } = usePage()
  const update = useAuditSearch()
  const { kind = 'all', page = 1, term, auditCriterion } = search
  const query = useInsights(auditId, {
    part: 'directories',
    kind,
    page: String(page),
    term,
    criterion: auditCriterion,
  })
  const number = (n: number | null) => n?.toLocaleString(locale) ?? '–'
  return (
    <Panel className="audit-table audit-inventory lens-directory">
      {children}
      {query.data ? (
        <>
          <InventoryStatsRow stats={query.data.stats} lens="directory" />
          <DataTable
            caption={t('auDirectories')}
            identify={(row) => row.folder}
            rows={query.data.rows}
            empty={<NoRows />}
            columns={[
              {
                id: 'folder',
                title: t('auDirectory'),
                mobile: true,
                display: (row) => (
                  <Button
                    variant="link"
                    className="audit-url"
                    onClick={() =>
                      update({
                        auditLens: 'index',
                        auditFolder: row.folder,
                        filter: undefined,
                        order: undefined,
                        direction: undefined,
                      })
                    }
                  >
                    <bdi>{row.folder === '/' ? t('auDirectoryRoot') + ' (/)' : row.folder}</bdi>
                  </Button>
                ),
              },
              {
                id: 'urls',
                title: 'URLs',
                numeric: true,
                mobile: true,
                display: (row) => number(row.stats.checked),
              },
              {
                id: 'issues',
                title: t('auAffected'),
                numeric: true,
                mobile: true,
                display: (row) => number(row.stats.affected),
              },
              {
                id: 'errors',
                title: 'HTTP 4xx/5xx',
                numeric: true,
                display: (row) => number(row.stats.httpErrors),
              },
              {
                id: 'noindex',
                title: 'noindex',
                numeric: true,
                display: (row) => (row.stats.analyzed ? number(row.stats.noindex) : '–'),
              },
              {
                id: 'words',
                title: t('auWords'),
                numeric: true,
                display: (row) => (row.stats.content ? number(row.stats.words) : '–'),
              },
              {
                id: 'markup',
                title: 'JSON-LD',
                numeric: true,
                display: (row) => (row.stats.markup ? number(row.stats.withMarkup) : '–'),
              },
            ]}
          />
          <AuditPages total={query.data.total} directories />
          <p className="audit-foot sub">{t('auDirectoryInfo')}</p>
        </>
      ) : (
        <>
          {query.status}
          {page > 1 && <Button onClick={() => update({ page: 1 })}>{t('firstPage')}</Button>}
        </>
      )}
    </Panel>
  )
}
