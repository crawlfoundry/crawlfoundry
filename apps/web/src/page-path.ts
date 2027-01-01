import { useContext } from 'react'
import type { Crumb } from '@crawlfoundry/ui'
import { jobsArea, PageContext, pageTitles, useSessionPage, type Route, type Search } from './context.ts'
import { operatorEntry } from './operator-places.ts'
import { organizationLabel, organizationPlace } from './organization-places.ts'
import { useOrganizationViews } from './organization-views.ts'

export function onOrganization(path: Route) {
  return (
    path === '/organisation' || path === '/org' || (path.startsWith('/org/') && path !== '/org/kunden')
  )
}

// A member of the path with its address.
export function useCrumb() {
  const { go, href } = useSessionPage()
  return (label: string, route: Route, search: Search = {}): Crumb => ({
    label,
    href: href(route, search),
    open: () => go(route, search),
  })
}

// Moves the focus to the title in the top bar once another page is open. It stays the same
// element, so leaving it first lets a screen reader say the new one.
export function focusTitle() {
  const title = document.querySelector<HTMLElement>('.trail h1, main h1')
  if (document.activeElement === title) title?.blur()
  title?.focus({ preventScroll: true })
}

// What the top bar knows of the open page before the page itself has loaded: the places above
// it, its title and what it belongs to. Objects inside an area add their own places (PageHeader).
export function usePagePath(): { above: Crumb[]; title: string; note?: string; kind?: string } {
  const { t, path, search, data, demo } = useSessionPage()
  const site = useContext(PageContext)?.site
  const { clientOf } = useOrganizationViews(site?.organizationId ?? 'none')
  const crumb = useCrumb()
  const title = t(pageTitles[path])
  if (path === '/dashboard' || path === '/organisation/neu')
    return { above: [], title: t(jobsArea(search.ansicht) ? 'allJobs' : 'dashboard') }
  const above = [crumb(t('dashboard'), '/dashboard')]
  if (path === '/betreiber') {
    const { label } = operatorEntry(search.s)
    return { above: [...above, crumb(t('adArea'), '/betreiber')], title: t(label) }
  }
  if (path === '/konto' || path === '/tools' || path === '/org/kunden') return { above, title }
  if (onOrganization(path)) {
    const org = search.org ?? site?.organizationId
    const own = data.directory?.organizations.find((o) => o.organizationId === org)
    const name = own?.name ?? site?.organization
    if (!name) return { above, title }
    return {
      above: [...above, crumb(name, own ? organizationPlace(own) : '/organisation', { org })],
      title:
        path === '/org/einstellungen' || path === '/org/papierkorb' ? title : organizationLabel(own, t),
      note: name,
      kind: t('organization'),
    }
  }
  if (!site) return { above, title }
  const client = clientOf.get(site.workspaceId)
  return {
    above: [
      ...above,
      ...(client
        ? [crumb(client.name, '/org/kunden', { org: site.organizationId, kunde: client.id })]
        : []),
      crumb(site.domain, '/uebersicht', { site: site.workspaceId }),
    ],
    title,
    note: demo ? site.domain + ' · ' + t('demo') : site.domain,
    kind: t('site'),
  }
}
