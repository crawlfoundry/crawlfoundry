import { useState } from 'react'
import { Badge, Button, Icon, Panel } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { AuditFolder } from '@crawlfoundry/contracts/audit-insights'
import { usePage, type Search } from './context.ts'
import { useAuditSearch, useInsights, type Insight } from './audit-state.tsx'
import { PageViews } from './audit-page-explorer.tsx'

type Branch = Insight<'tree'>['rows'][number]

function Bar({ value, total, tone }: { value: number; total: number; tone: string }) {
  const share = total ? (100 * value) / total : 0
  return (
    <svg className={'ax-bar ' + tone} viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
      <rect width="100" height="6" rx="3" className="ax-share-track" />
      <rect width={Math.max(share, value ? 1.5 : 0)} height="6" rx="3" />
    </svg>
  )
}

// Explorer filters for one branch. First-level folders use the exact folder
// filter. Deeper folders use the path search, which also matches the prefix.
function branchFilter(folder: string): Search {
  if (AuditFolder.safeParse(folder).success)
    return { auditFolder: folder, term: undefined, auditLens: undefined }
  return { term: folder.slice(-64), auditFolder: undefined, auditLens: undefined }
}

function TreeLevel({
  auditId,
  folder,
  total,
  level,
}: {
  auditId: AuditId
  folder: string
  total: number
  level: number
}) {
  const query = useInsights(auditId, { part: 'tree', folder })
  if (!query.data) return <li className="ax-tree-status">{query.status}</li>
  return (
    <>
      {query.data.rows.map((row) => (
        <TreeRow
          key={row.folder ?? '.'}
          auditId={auditId}
          row={row}
          parent={folder}
          total={total}
          level={level}
        />
      ))}
      {query.data.more && <MoreBranches level={level} />}
    </>
  )
}

function MoreBranches({ level }: { level: number }) {
  const { t } = usePage()
  return (
    <li className="ax-tree-row sub" data-level={level}>
      {t('axTreeMore')}
    </li>
  )
}

function TreeRow({
  auditId,
  row,
  parent,
  total,
  level,
}: {
  auditId: AuditId
  row: Branch
  parent: string
  total: number
  level: number
}) {
  const { t, locale } = usePage()
  const update = useAuditSearch()
  const [open, setOpen] = useState(false)
  const number = (value: number) => value.toLocaleString(locale)
  const folder = row.folder
  const name = folder ? folder.slice(parent.length) : t('axTreeHere')
  const filter = folder ? branchFilter(folder) : branchFilter(parent)
  return (
    <li>
      <div className="ax-tree-row" data-level={Math.min(level, 8)}>
        <span className="ax-tree-name">
          {folder ? (
            <Button
              variant="ghost"
              className="ax-tree-toggle"
              aria-expanded={open}
              aria-label={(open ? t('axCollapse') : t('axExpand')) + ' · ' + folder}
              onClick={() => setOpen(!open)}
            >
              <Icon name={open ? 'expand' : 'next'} />
            </Button>
          ) : (
            <span className="ax-tree-leaf">
              <Icon name="document" />
            </span>
          )}
          <Button variant="link" className="audit-url" onClick={() => update(filter)}>
            <bdi>{name}</bdi>
          </Button>
        </span>
        <span className="ax-tree-bar">
          <Bar value={row.pages} total={total} tone="part1" />
        </span>
        <Button variant="link" className="number" onClick={() => update(filter)}>
          {number(row.pages)}
        </Button>
        <span className="number">
          {row.affected ? (
            <Button variant="link" onClick={() => update({ ...filter, kind: 'issues' })}>
              <Badge tone="amber">{number(row.affected)}</Badge>
            </Button>
          ) : (
            <Badge tone="teal">0</Badge>
          )}
        </span>
        <span className="number">{number(row.issues)}</span>
        {row.errors !== null && (
          <span className="number">
            {row.errors ? (
              <Button variant="link" onClick={() => update({ ...filter, kind: 'errors' })}>
                <Badge tone="red">{number(row.errors)}</Badge>
              </Button>
            ) : (
              '0'
            )}
          </span>
        )}
      </div>
      {open && folder && (
        <ul>
          <TreeLevel auditId={auditId} folder={folder} total={total} level={level + 1} />
        </ul>
      )}
    </li>
  )
}

// Directory tree of the run with pages and findings per branch. Each branch
// loads its own children from the server when opened.
export function PageTree({ auditId }: { auditId: AuditId }) {
  const { t, locale } = usePage()
  const root = useInsights(auditId, { part: 'tree' })
  const number = (value: number) => value.toLocaleString(locale)
  const data = root.data
  return (
    <Panel className="audit-table ax-tree-panel">
      <div className="toolbar ax-toolbar audit-filterbar">
        <PageViews />
      </div>
      {data ? (
        <>
          <div className="ax-figures">
            <div className="ax-figure neutral">
              <strong>{number(data.pages)}</strong>
              <span>{t('axAllUrls')}</span>
            </div>
            <div className="ax-figure neutral">
              <strong>{number(data.rows.filter((row) => row.folder).length)}</strong>
              <span>{t('axTopFolders')}</span>
            </div>
            <div className="ax-figure amber">
              <strong>{number(data.affected)}</strong>
              <span>{t('auAffectedUrls')}</span>
            </div>
            <div className="ax-figure amber">
              <strong>{number(data.issues)}</strong>
              <span>{t('findings')}</span>
            </div>
            {data.errors !== null && (
              <div className="ax-figure red">
                <strong>{number(data.errors)}</strong>
                <span>{t('auFailedRequests')}</span>
              </div>
            )}
          </div>
          <div className={'ax-tree' + (data.errors === null ? ' no-errors' : '')}>
            <div className="ax-tree-row ax-tree-head" aria-hidden="true">
              <span>{t('auDirectory')}</span>
              <span>{t('axShare')}</span>
              <span className="number">URLs</span>
              <span className="number">{t('auAffected')}</span>
              <span className="number">{t('findings')}</span>
              {data.errors !== null && <span className="number">{t('axErrorsShort')}</span>}
            </div>
            <ul aria-label={t('axTree')}>
              {data.rows.map((row) => (
                <TreeRow
                  key={row.folder ?? '.'}
                  auditId={auditId}
                  row={row}
                  parent="/"
                  total={data.pages}
                  level={0}
                />
              ))}
              {data.more && <MoreBranches level={0} />}
            </ul>
          </div>
        </>
      ) : (
        root.status
      )}
    </Panel>
  )
}
