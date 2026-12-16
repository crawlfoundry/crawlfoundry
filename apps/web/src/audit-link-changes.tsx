import type { AuditId } from '@crawlfoundry/contracts/access'
import { LinkChangeState } from '@crawlfoundry/contracts/audit-insights'
import { AuditSelection } from './audit-selection.tsx'
import { Badge, Button, DataTable, Notice, Panel, Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { auditTime } from './audit-runs.tsx'
import { AuditPages, AuditSearch, useAuditSearch, useInsights, type Insight } from './audit-state.tsx'

type Change = Insight<'linkChanges'>['rows'][number]
const states = {
  added: 'auLinkAdded',
  removed: 'auLinkRemoved',
  changed: 'auLinkChanged',
  uncertain: 'auLinkUncertain',
} as const
const tones = { added: 'teal', removed: 'amber', changed: 'blue', uncertain: 'neutral' } as const

export function ComparisonMode() {
  const { t, search } = usePage()
  const update = useAuditSearch()
  return (
    <div className="audit-compare-mode">
      <Segments
        label={t('auChangeView')}
        value={search.auditLens === 'links' ? 'links' : 'findings'}
        options={[
          { value: 'findings', label: t('auFindingChanges') },
          { value: 'links', label: t('auLinkChanges') },
        ]}
        change={(mode) =>
          update({
            auditLens: mode === 'links' ? 'links' : undefined,
            term: undefined,
            filter: undefined,
          })
        }
      />
    </div>
  )
}

function LinkVersion({
  row,
  version,
  auditId,
}: {
  row: Change
  version: 'before' | 'after'
  auditId: AuditId
}) {
  const { t, site, openSite } = usePage()
  const value = row[version]
  if (!value) return <span className="sub">{t('auLinkMissing')}</span>
  const label =
    t('auLinkCount', { count: value.count }) + (value.status !== null ? ' · HTTP ' + value.status : '')
  const attributes = ['nofollow', 'sponsored', 'ugc'].filter((_, index) => value.flags & (1 << index))
  return (
    <div className="audit-link-snapshot">
      <Button
        variant="link"
        aria-label={
          label +
          ' · ' +
          t(version === 'before' ? 'auLinkEarlierOpen' : 'auLinkLaterOpen') +
          ' · ' +
          row.source.path +
          ' → ' +
          row.target.path
        }
        onClick={() =>
          openSite(site, '/audit', {
            ansicht: 'links',
            report: auditId,
            url: row.source.urlId,
            auditSide: 'out',
            auditArea: row.placement,
          })
        }
      >
        {label}
      </Button>
      {value.emptyAnchor ? (
        <span className="sub">{t('auEmptyAnchor')}</span>
      ) : (
        value.anchor && <bdi>{value.anchor}</bdi>
      )}
      {attributes.length > 0 && <span className="sub">{attributes.join(' · ')}</span>}
      {value.requested && (
        <span className="sub">
          {t('auOriginal')} <bdi>{value.requested}</bdi>
        </span>
      )}
    </div>
  )
}

export function LinkChanges({ before, after }: { before: AuditId; after: AuditId }) {
  const { t, locale, site, search, openSite } = usePage()
  const update = useAuditSearch()
  const state = LinkChangeState.safeParse(search.filter).data
  const { page = 1, term } = search
  const query = useInsights(after, { part: 'linkChanges', before, state, page: String(page), term })
  const data = query.data
  return (
    <Panel
      className="audit-table audit-link-changes"
      title={t('auLinkChanges')}
      tools={
        <Button
          variant="link"
          icon="left"
          onClick={() => openSite(site, '/audit', { ansicht: 'history', position: search.position })}
        >
          {t('auComparisonSwap')}
        </Button>
      }
    >
      <div className="toolbar audit-controls">
        {data && (
          <span className="sub">
            {auditTime(data.before.checkedAt, locale)} → {auditTime(data.after.checkedAt, locale)} ·{' '}
            {t('auLinkChangeCount', { count: data.total })}
          </span>
        )}
        <AuditSearch key={term ?? ''} label={t('auLinkPathSearch')} />
      </div>
      {data ? (
        <>
          <AuditSelection before={data.before} after={data.after} />
          <div className="audit-stat-row" role="group" aria-label={t('auLinkChangeFilter')}>
            {LinkChangeState.options.map((key) => (
              <Button
                variant="ghost"
                key={key}
                active={state === key}
                aria-pressed={state === key}
                onClick={() => update({ filter: state === key ? undefined : key })}
              >
                <span>{t(states[key])}</span>
                <strong>{data.counts[key].toLocaleString(locale)}</strong>
              </Button>
            ))}
          </div>
          <DataTable
            caption={t('auLinkChanges')}
            rows={data.rows}
            identify={(row) => [row.source.urlId, row.target.urlId, row.placement].join('/')}
            empty={
              <Notice
                title={t('auNoLinkChanges')}
                action={
                  state || term ? (
                    <Button onClick={() => update({ filter: undefined, term: undefined })}>
                      {t('auClearFilter')}
                    </Button>
                  ) : null
                }
              />
            }
            columns={[
              {
                id: 'path',
                title: t('auSourcePage') + ' → ' + t('auTargetPage'),
                mobile: true,
                display: (row) => (
                  <div className="audit-link-snapshot">
                    <bdi>
                      {row.source.path} → {row.target.path}
                    </bdi>
                    <span className="sub">{t(`place_${row.placement}`)}</span>
                    <div className="audit-narrow">
                      <strong>{t('auBefore')}</strong>
                      <LinkVersion row={row} version="before" auditId={before} />
                      <strong>{t('auAfter')}</strong>
                      <LinkVersion row={row} version="after" auditId={after} />
                    </div>
                  </div>
                ),
              },
              {
                id: 'before',
                title: t('auBefore'),
                display: (row) => <LinkVersion row={row} version="before" auditId={before} />,
              },
              {
                id: 'after',
                title: t('auAfter'),
                display: (row) => <LinkVersion row={row} version="after" auditId={after} />,
              },
              {
                id: 'state',
                title: t('status'),
                mobile: true,
                display: (row) => <Badge tone={tones[row.state]}>{t(states[row.state])}</Badge>,
              },
            ]}
          />
          <AuditPages total={data.total} changes />
          <p className="audit-foot sub">{t('auLinkCompareScope')}</p>
          {data.counts.uncertain > 0 && <p className="audit-foot sub">{t('auLinkMissingProof')}</p>}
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
