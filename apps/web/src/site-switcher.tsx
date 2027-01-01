import { useEffect, useRef, useState } from 'react'
import { Button, Field, Icon, SiteMark } from '@crawlfoundry/ui'
import { groups, usePage } from './context.ts'
import { administered } from './new-site.tsx'
import { useOrganizationViews } from './organization-views.ts'
import { overflows, Paged, useFit } from './paged.tsx'

// Dialogs that bring their own frame (new-site.tsx, new-organization.tsx).
export type Creation = 'site' | 'organization'
type Group = ReturnType<typeof groups>[number]
type Row = { of: Group; site?: Group['sites'][number] }

const rowsOf = (organizations: Group[], open: string[]) =>
  organizations.flatMap((of): Row[] => [
    { of },
    ...(open.includes(of.org) ? of.sites.map((site) => ({ of, site })) : []),
  ])

export function Switcher({ close, create }: { close: () => void; create: (kind: Creation) => void }) {
  const { t, data, site, openSite, go, href } = usePage()
  const [q, setQ] = useState('')
  const search = q.trim().toLocaleLowerCase()
  const { clientOf } = useOrganizationViews()
  const managed = administered({ data })
  const hits = data.sites.filter((s) =>
    [s.domain, s.displayName, s.organization, clientOf.get(s.workspaceId)?.name].some((v) =>
      v?.toLocaleLowerCase().includes(search),
    ),
  )
  // The website on screen has its place in the list below.
  const recent = (sessionStorage.getItem('cf.site.' + data.identity.subject + '.recent') ?? '')
    .split(',')
    .filter((id) => id !== site.workspaceId)
    .flatMap((id) => data.sites.filter((s) => s.workspaceId === id))
  const organizations = data.directory
    ? data.directory.organizations
        .filter((o) => o.scope !== 'none' || o.billing)
        .map((o) => ({
          name: o.name,
          org: o.organizationId,
          sites: data.sites.filter((s) => s.organizationId === o.organizationId),
        }))
    : groups(data.sites)
  const [expanded, expand] = useState<string[]>([site.organizationId])
  const rows = rowsOf(organizations, expanded)
  const here = (of: Row[]) =>
    Math.max(
      0,
      of.findIndex((row) => row.site?.workspaceId === site.workspaceId),
    )
  const box = useRef<HTMLDivElement>(null)
  // The line to turn to: the website on screen while the window opens, or the name of an
  // organization that was folded on one of its later pages.
  const [look, seek] = useState<number>()
  useEffect(() => {
    if (look !== undefined)
      box.current?.querySelector<HTMLElement>('[data-sought] [aria-expanded]')?.focus()
  }, [look])
  // The window keeps the height it opens with. As long as there is room and nobody folded
  // anything, further organizations open, the smallest first, so no room stays empty.
  const kept = useRef(false)
  const touched = useRef(false)
  useFit(
    box,
    () => {
      const dialog = box.current?.closest('dialog')
      if (!dialog?.open || kept.current || overflows(dialog)) return
      const [next] = organizations
        .filter((o) => o.sites.length > 0 && !expanded.includes(o.org))
        .sort((a, b) => a.sites.length - b.sites.length)
      if (next && !search && !touched.current && !box.current?.querySelector('.pager')) {
        const more = [...expanded, next.org]
        expand(more)
        return seek(here(rowsOf(organizations, more)))
      }
      kept.current = true
      // Exactly as it stands: a rounded height would resize the window once more.
      dialog.style.height = getComputedStyle(dialog).height
    },
    () => {
      kept.current = false
      box.current?.closest('dialog')?.style.removeProperty('height')
    },
  )
  function toggle(org: string) {
    touched.current = true
    expand(expanded.includes(org) ? expanded.filter((id) => id !== org) : [...expanded, org])
  }
  function siteRow(s: typeof site, details: boolean) {
    const sub = [clientOf.get(s.workspaceId)?.name, details ? s.organization : undefined]
      .filter(Boolean)
      .join(' · ')
    return (
      <Button
        key={s.workspaceId}
        variant="row"
        className="site-option"
        active={s.workspaceId === site.workspaceId}
        href={href('/uebersicht', { site: s.workspaceId })}
        onClick={() => {
          close()
          openSite(s)
        }}
      >
        <SiteMark domain={s.domain} />
        <span className="truncate">
          {s.domain} {sub && <small className="sub">{sub}</small>}
        </span>
        {s.workspaceId === site.workspaceId && <Icon name="check" />}
      </Button>
    )
  }
  function fold(o: Group, act = () => toggle(o.org)) {
    const open = expanded.includes(o.org)
    return (
      <Button
        variant="ghost"
        aria-expanded={open}
        aria-label={t('orgSwitchButton', { name: o.name })}
        icon={open ? 'expand' : 'next'}
        onClick={act}
      />
    )
  }
  function organizationRow(o: Group, sought: boolean) {
    const target = data.directory ? '/dashboard' : '/organisation'
    return (
      <div key={o.org} className="group-switch" data-sought={sought ? '' : undefined}>
        <Button
          variant="row"
          icon="org"
          href={href(target, { org: o.org })}
          onClick={() => {
            close()
            go(target, { org: o.org })
          }}
        >
          <span className="truncate">{o.name}</span>
          <small className="sub">{o.sites.length}</small>
        </Button>
        {o.sites.length > 0 && fold(o)}
      </div>
    )
  }
  // What stands above a page: the title, or the organization that goes on from the page before.
  function lead(row: Row | undefined) {
    if (!row?.site) return <div className="site-lead nav-label">{t('orgSelect')}</div>
    return (
      <div className="site-lead group-switch">
        <Icon name="org" />
        <strong className="truncate">{row.of.name}</strong>
        <small className="sub">{row.of.sites.length}</small>
        {fold(row.of, () => {
          toggle(row.of.org)
          seek(rows.findIndex((other) => other.of === row.of))
        })}
      </div>
    )
  }
  return (
    <div className="site-picker" ref={box}>
      <Field label={t('searchSites')} value={q} change={setQ} />
      {search ? (
        <div className="site-options">
          {hits.length ? (
            <Paged key="hits" items={hits} most={12} of={search}>
              {(shown) => shown.map((s) => siteRow(s, true))}
            </Paged>
          ) : (
            <p>{t('noHits')}</p>
          )}
        </div>
      ) : (
        <div className="site-options">
          {recent.length > 0 && (
            <div>
              <div className="site-lead nav-label">{t('orgRecentlyUsed')}</div>
              {recent.map((s) => siteRow(s, true))}
            </div>
          )}
          <Paged
            key="all"
            items={rows}
            most={12}
            start={here(rows)}
            at={look}
            turned={() => seek(undefined)}
          >
            {(shown, first) => (
              <>
                {lead(shown[0])}
                {shown.map((row, i) =>
                  row.site ? siteRow(row.site, false) : organizationRow(row.of, first + i === look),
                )}
              </>
            )}
          </Paged>
        </div>
      )}
      {(managed.length > 0 || data.directory?.canCreate) && (
        <div className="site-picker-add">
          {managed.length > 0 && (
            <Button variant="row" icon="plus" onClick={() => create('site')}>
              <span className="truncate">
                {t('addSite')}
                <small className="sub">{t('orgAddSiteWhen')}</small>
              </span>
            </Button>
          )}
          {data.directory?.canCreate && (
            <Button variant="row" icon="org" onClick={() => create('organization')}>
              <span className="truncate">
                {t(managed.length ? 'orgNewFurther' : 'orgNewOwn')}
                <small className="sub">{t(managed.length ? 'orgNewWhen' : 'orgNewOwnWhen')}</small>
              </span>
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
