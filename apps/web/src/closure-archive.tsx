import './closure.css'
import { useState } from 'react'
import type { Closure } from '@crawlfoundry/contracts/closure'
import { canAdminister, canWork } from '@crawlfoundry/contracts/organization'
import {
  ActionMenu,
  Button,
  DataTable,
  EmptyState,
  GhostTable,
  Notice,
  Segments,
  SiteMark,
  type Column,
  type MenuAction,
} from '@crawlfoundry/ui'
import { day, placeSearch, useAway, useClosures, type Away } from './closure-api.ts'
import { ClosureMark } from './closure-card.tsx'
import { ClosureDialog, PurgeDialog, RestoreDialog, type Back } from './closure-dialogs.tsx'
import { archiveRows, daysLeft, findAway, type ArchiveRow } from './closure-rows.ts'
import { useSessionPage } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import type { OrganizationPage } from './organization-context.ts'
import { SettingsSection } from './site-settings-form.tsx'

type Open = { step: 'restore' | 'purge' | 'delete'; closure: Closure }
export const backOf = ({ kind, id, name, state, dueAt, sites }: Closure): Back => ({
  kind,
  id,
  name,
  state,
  dueAt,
  sites,
})

function Things({
  rows,
  trash,
  open,
}: {
  rows: ArchiveRow[]
  trash: boolean
  open: (next: Open) => void
}) {
  const { t, locale, openSite } = useSessionPage()
  const [now] = useState(Date.now)
  const due = ({ closure }: ArchiveRow) => closure?.dueAt ?? undefined
  function menu(closure: Closure): MenuAction[] {
    if (closure.erasing || !(trash ? closure.canPurge : closure.canErase)) return []
    return [
      trash
        ? {
            id: 'purge',
            label: t('arcErase'),
            icon: 'trash',
            danger: true,
            act: () => open({ step: 'purge', closure }),
          }
        : {
            id: 'delete',
            label: t('arcDelete'),
            icon: 'trash',
            danger: true,
            act: () => open({ step: 'delete', closure }),
          },
    ]
  }
  const columns: Column<ArchiveRow>[] = [
    {
      id: 'name',
      title: t('arcName'),
      mobile: true,
      sort: (row) => row.name,
      display: ({ kind, name, site, together, closure, ...row }) => (
        <span className="closure-name">
          {kind === 'site' ? <SiteMark domain={name} /> : <ClosureMark kind={kind} />}
          <span className="cell-label">
            {site ? (
              <Button variant="link" onClick={() => openSite(site)}>
                {name}
              </Button>
            ) : (
              <span>{name}</span>
            )}
            {together && <span className="sub">{t('arcTogether', { name: together })}</span>}
            {trash && !!closure?.sites && (
              <span className="sub">{t('arcSitesWith', { count: closure.sites })}</span>
            )}
            {closure?.dueAt && (
              <span className="sub closure-due">
                {closure.erasing
                  ? t('arcErasing')
                  : t('arcDueShort', { date: day(closure.dueAt, locale) })}
              </span>
            )}
            {!closure?.dueAt && <span className="sub closure-due">{day(row.at, locale)}</span>}
          </span>
        </span>
      ),
    },
    {
      id: 'kind',
      title: t('arcKind'),
      sort: (row) => row.kind,
      display: ({ kind }) => t('arcKindName', { kind }),
    },
    {
      id: 'at',
      title: t(trash ? 'arcDeletedAt' : 'arcArchivedAt'),
      sort: (row) => row.at,
      display: (row) => day(row.at, locale),
    },
    // Without the final deletion there is no day to name.
    ...(rows.some(({ closure }) => closure?.dueAt)
      ? [
          {
            id: 'due',
            title: t('arcDueAt'),
            sort: (row: ArchiveRow) => due(row) ?? 0,
            display: ({ closure }: ArchiveRow) =>
              closure?.dueAt ? (
                <span className="cell-label">
                  <strong>{day(closure.dueAt, locale)}</strong>
                  <span className="sub">
                    {closure.erasing
                      ? t('arcErasing')
                      : closure.blocked && closure.dueAt <= now
                        ? t('arcWaits', { reason: closure.blocked })
                        : t('arcDaysLeft', { count: daysLeft(closure.dueAt, now) })}
                  </span>
                </span>
              ) : null,
          },
        ]
      : []),
    ...(rows.some(({ closure }) => closure?.canRestore)
      ? [
          {
            id: 'act',
            title: t('arcActions'),
            header: <span className="sr">{t('arcActions')}</span>,
            mobile: true,
            display: ({ closure, name }: ArchiveRow) =>
              closure && (
                <span className="closure-actions">
                  {closure.canRestore && !closure.erasing && (
                    <Button onClick={() => open({ step: 'restore', closure })}>{t('arcRestore')}</Button>
                  )}
                  {menu(closure).length > 0 && (
                    <ActionMenu label={t('arcActionsFor', { name })} items={menu(closure)} />
                  )}
                </span>
              ),
          },
        ]
      : []),
  ]
  return (
    <div className="closure-table">
      <SettingsSection
        title={t(trash ? 'arcTrash' : 'arcArchive')}
        subtitle={t(trash ? 'arcTrashInfo' : 'arcArchiveInfo')}
      >
        <DataTable
          caption={t(trash ? 'arcTrash' : 'arcArchive')}
          rows={rows}
          columns={columns}
          identify={(row) => row.key}
          empty={null}
        />
      </SettingsSection>
    </div>
  )
}

// The one place for what left the lists: Settings, Organization, Archive and trash.
export function ArchivePage({ page }: { page: OrganizationPage }) {
  const { t, search, go, path, archived } = useSessionPage()
  const { organization: o } = page.view
  const query = useClosures(o)
  const [open, setOpen] = useState<Open>()
  // Only who may delete learns about the trash.
  const removes = canAdminister(o)
  const trash = removes && search.ansicht === 'papierkorb'
  if (!canWork(o)) return <Notice icon="shield" title={t('notAvailable')} />
  return (
    <ResultPanel query={query}>
      {({ items }) => {
        const kept = archiveRows(items, 'archived', page.view, archived)
        const gone = archiveRows(items, 'scheduled', page.view, archived)
        const rows = trash ? gone : kept
        const close = () => setOpen(undefined)
        return (
          <>
            {removes && (
              <div className="closure-tools">
                <Segments
                  label={t('arcView')}
                  value={trash ? 'trash' : 'archive'}
                  options={[
                    { value: 'archive', label: t('arcArchive') + ' ' + String(kept.length) },
                    { value: 'trash', label: t('arcTrash') + ' ' + String(gone.length) },
                  ]}
                  change={(place) => go(path, placeSearch(o.organizationId, place), true)}
                />
              </div>
            )}
            {rows.length ? (
              <Things key={String(trash)} rows={rows} trash={trash} open={setOpen} />
            ) : (
              <EmptyState
                state="empty"
                backdrop={
                  <GhostTable
                    label={t(trash ? 'arcTrash' : 'arcArchive')}
                    columns={[t('arcName'), t('arcKind'), t(trash ? 'arcDeletedAt' : 'arcArchivedAt')]}
                    rows={5}
                  />
                }
                title={t(trash ? 'arcTrashEmpty' : 'arcArchiveEmpty')}
                note={t(trash ? 'arcTrashEmptyText' : 'arcArchiveEmptyText')}
              />
            )}
            {open?.step === 'restore' && (
              <RestoreDialog org={o} target={backOf(open.closure)} close={close} />
            )}
            {open?.step === 'purge' && (
              <PurgeDialog org={o} target={backOf(open.closure)} close={close} />
            )}
            {open?.step === 'delete' && (
              <ClosureDialog
                step="delete"
                org={o}
                target={open.closure}
                reachable={false}
                close={close}
              />
            )}
          </>
        )
      }}
    </ResultPanel>
  )
}

// Under an empty list, only if something lies there.
export function ArchiveLink({ items }: { items: Away[] }) {
  const { t, go, href } = useSessionPage()
  const first = items[0]
  if (!first) return null
  const place = placeSearch(
    first.org.organizationId,
    items.some((item) => item.state === 'archived') ? 'archive' : 'trash',
  )
  return (
    <Button
      variant="link"
      href={href('/org/einstellungen', place)}
      onClick={() => go('/org/einstellungen', place)}
    >
      {t(canAdminister(first.org) ? 'arcSeePlaces' : 'arcSeeArchive')}
    </Button>
  )
}

// A search or filter of websites without a result. What was meant may lie in the
// archive or the trash, then this says so and leads there.
export function NoWebsite({
  only,
  term,
  clear,
}: {
  only?: string | undefined
  term: string
  clear: () => void
}) {
  const { t, locale, go, href } = useSessionPage()
  const items = useAway(only)
  const hit = findAway(items, term)
  const trash = hit?.state === 'scheduled'
  const place = hit && placeSearch(hit.org.organizationId, trash ? 'trash' : 'archive')
  return (
    <EmptyState
      state="filtered"
      backdrop={
        <GhostTable
          label={t('sites')}
          columns={[t('site'), t('msVisitors'), t('msClicks'), t('status')]}
          rows={5}
        />
      }
      title={hit ? t(trash ? 'arcInTrash' : 'arcInArchive', { name: hit.name }) : t('noHits')}
      note={
        hit?.dueAt
          ? t('arcHitTrash', { date: day(hit.dueAt, locale) })
          : t(!hit ? 'dbNoResults' : trash ? 'arcHitKept' : 'arcHitArchive')
      }
      action={
        place ? (
          <Button
            variant="primary"
            href={href('/org/einstellungen', place)}
            onClick={() => go('/org/einstellungen', place)}
          >
            {t(trash ? 'arcOpenTrash' : 'arcOpenArchive')}
          </Button>
        ) : (
          <Button onClick={clear}>{t('clearFilters')}</Button>
        )
      }
      fine={!hit && items.length > 0 ? <ArchiveLink items={items} /> : undefined}
    />
  )
}
