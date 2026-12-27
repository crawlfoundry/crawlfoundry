import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Badge,
  Brand,
  Button,
  Dialog,
  Field,
  Icon,
  PagePeriod,
  SiteMark,
  Select,
} from '@crawlfoundry/ui'
import type { SymbolName } from '@crawlfoundry/ui'
import {
  groups,
  usePage,
  useSessionPage,
  jobCount,
  isBlocked,
  optionalPages,
  pageTitles,
  jobsArea,
  type Route,
} from './context.ts'
import { Appearance } from './appearance.tsx'
import { api } from './api.ts'
import { useSitePeriod } from './period-header.tsx'
import { HeaderBalance } from './header-balance.tsx'
import { NotificationBell } from './notifications.tsx'
import { Guide } from './help.tsx'
import { Report, ReportButton } from './support.tsx'
import { NewOrganizationDialog } from './new-organization.tsx'
import { administered, SiteDialog } from './new-site.tsx'
import { operatorEntry } from './operator-places.ts'
import { organizationLabel, organizationPlace } from './organization-places.ts'
import { useOrganizationViews } from './organization-views.ts'

type Overlay = 'report' | 'guide' | 'switcher' | 'account' | 'menu'
// Dialogs that bring their own frame (new-site.tsx, new-organization.tsx).
type Creation = 'site' | 'organization'
function Switcher({ close, create }: { close: () => void; create: (kind: Creation) => void }) {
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
  const recent = (sessionStorage.getItem('cf.site.' + data.identity.subject + '.recent') ?? '')
    .split(',')
    .flatMap((id) => hits.filter((s) => s.workspaceId === id))
  const organizations = data.directory
    ? data.directory.organizations
        .filter((o) => o.scope !== 'none' || o.billing)
        .map((o) => ({
          name: o.name,
          org: o.organizationId,
          sites: data.sites.filter((s) => s.organizationId === o.organizationId),
        }))
    : groups(data.sites)
  const [expanded, toggle] = useState<string[]>([site.organizationId])
  function row(s: typeof site, details: boolean) {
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
  return (
    <div className="site-picker stack compact">
      <Field label={t('searchSites')} value={q} change={setQ} />
      <div className="site-options">
        {search ? (
          hits.length ? (
            hits.map((s) => row(s, true))
          ) : (
            <p>{t('noHits')}</p>
          )
        ) : (
          <>
            {recent.length > 0 && (
              <>
                <div className="nav-label">{t('orgRecentlyUsed')}</div>
                {recent.map((s) => row(s, true))}
              </>
            )}
            <div className="nav-label">{t('orgSelect')}</div>
            {organizations.map((o) => {
              const open = expanded.includes(o.org)
              return (
                <div key={o.org}>
                  <div className="group-switch">
                    <Button
                      variant="row"
                      icon="org"
                      href={href(data.directory ? '/dashboard' : '/organisation', { org: o.org })}
                      onClick={() => {
                        close()
                        go(data.directory ? '/dashboard' : '/organisation', { org: o.org })
                      }}
                    >
                      <span className="truncate">{o.name}</span>
                      <small className="sub">{o.sites.length}</small>
                    </Button>
                    {o.sites.length > 0 && (
                      <Button
                        variant="ghost"
                        aria-expanded={open}
                        aria-label={t('orgSwitchButton', { name: o.name })}
                        icon={open ? 'expand' : 'next'}
                        onClick={() =>
                          toggle(open ? expanded.filter((id) => id !== o.org) : [...expanded, o.org])
                        }
                      />
                    )}
                  </div>
                  {open && <div className="group-sites">{o.sites.map((s) => row(s, false))}</div>}
                </div>
              )
            })}
          </>
        )}
      </div>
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
function onOrganization(path: Route) {
  return (
    path === '/organisation' || path === '/org' || (path.startsWith('/org/') && path !== '/org/kunden')
  )
}
// Clients open from the dashboard, a new organization opens over it.
function onDashboard(path: Route) {
  return path === '/dashboard' || path === '/org/kunden' || path === '/organisation/neu'
}
// Settings of operator, organization, website and account open in one place.
function onSettings(path: Route) {
  return ['/betreiber', '/einstellungen', '/org/einstellungen', '/konto'].includes(path)
}
// The operator's pages belong to no website: Dashboard, Operator, the page, and one below it.
function OperatorTrail() {
  const { t, go, href, search } = useSessionPage()
  const { section, label } = operatorEntry(search.s)
  const deeper = search.s === 'connect' || (section === 'users' && !!search.entry)
  return (
    <>
      <Button variant="link" href={href('/dashboard')} onClick={() => go('/dashboard')}>
        {t('dashboard')}
      </Button>
      <Icon name="next" />
      <Button variant="link" href={href('/betreiber')} onClick={() => go('/betreiber')}>
        {t('adArea')}
      </Button>
      <Icon name="next" />
      {deeper ? (
        <Button
          variant="link"
          href={href('/betreiber', { s: section })}
          onClick={() => go('/betreiber', { s: section })}
        >
          {t(label)}
        </Button>
      ) : (
        <strong>{t(label)}</strong>
      )}
      {search.s === 'connect' && (
        <>
          <Icon name="next" />
          <strong>{t('cnTitle')}</strong>
        </>
      )}
    </>
  )
}
function Navigation({ show, close }: { show: (name: Overlay) => void; close: () => void }) {
  const { t, site, go, path, search, openSite, data, href } = usePage()
  const features = useRef<HTMLDivElement>(null)
  useEffect(() => {
    features.current?.querySelector('.btn.active')?.scrollIntoView({ block: 'nearest' })
  }, [path, site.workspaceId])
  const pending = jobCount(site, isBlocked)
  const organization = data.directory?.organizations.find(
    (o) => o.organizationId === site.organizationId,
  )
  const organizationRoute = data.directory ? organizationPlace(organization) : '/organisation'
  const keywords = site.modules?.includes('keywords')
  const toolSearch = () =>
    ['/keywords', '/ergebnisse', '/keyword', '/rankings', '/datenbank'].includes(path)
      ? { tool: 'keywords' as const }
      : {}
  function visit(target: Route) {
    close()
    if (target === '/tools') go(target, toolSearch())
    else openSite(site, target)
  }
  function item(target: Route, icon: SymbolName) {
    const feature = optionalPages[target]
    if (feature && !site.modules?.includes(feature)) return null
    return (
      <Button
        key={target}
        variant="row"
        icon={icon}
        title={t(pageTitles[target])}
        href={
          target === '/tools' ? href(target, toolSearch()) : href(target, { site: site.workspaceId })
        }
        active={
          path === target ||
          (target === '/ki/tracking' && (path === '/ki/prompts' || path === '/ki/zitate')) ||
          (target === '/datenbank' && path === '/keyword') ||
          (target === '/keywords' && path === '/ergebnisse') ||
          (target === '/audit' && path === '/lauf')
        }
        onClick={() => visit(target)}
      >
        {t(pageTitles[target])}
      </Button>
    )
  }
  type Target = 'dashboard' | 'jobs' | 'organization' | 'overview' | 'audit' | 'action' | 'settings'
  const address = (target: Target) => {
    switch (target) {
      case 'dashboard':
        return href('/dashboard')
      case 'jobs':
        return href('/dashboard', { ansicht: 'jobs' })
      case 'organization':
        return href(organizationRoute, { org: site.organizationId })
      case 'overview':
        return href('/uebersicht', { site: site.workspaceId })
      case 'action':
        return href('/action', { site: site.workspaceId })
      case 'audit':
        return href('/audit', { site: site.workspaceId })
      case 'settings':
        return href('/einstellungen', { site: site.workspaceId })
    }
  }
  const link = (target: Target) => {
    close()
    switch (target) {
      case 'dashboard':
        go('/dashboard')
        break
      case 'jobs':
        go('/dashboard', { ansicht: 'jobs' })
        break
      case 'organization':
        go(organizationRoute, { org: site.organizationId })
        break
      case 'overview':
        openSite(site)
        break
      case 'action':
        openSite(site, '/action')
        break
      case 'audit':
        openSite(site, '/audit')
        break
      case 'settings':
        openSite(site, '/einstellungen')
        break
    }
  }
  return (
    <nav className="navigation" aria-label={t('menu')}>
      <div className="nav-section">
        <Button
          variant="row"
          icon="dashboard"
          title={t('dashboard')}
          active={onDashboard(path) && !jobsArea(search.ansicht)}
          href={address('dashboard')}
          onClick={() => link('dashboard')}
        >
          {t('dashboard')}
        </Button>
        <Button
          variant="row"
          icon="jobs"
          title={t('allJobs')}
          active={path === '/dashboard' && jobsArea(search.ansicht)}
          href={address('jobs')}
          onClick={() => link('jobs')}
        >
          {t('allJobs')}
        </Button>
        {(keywords ||
          site.modules?.includes('visibility') ||
          site.modules?.includes('backlinks') ||
          !!data.directory?.tools?.length) &&
          item('/tools', 'tools')}
      </div>
      <div className="nav-section nav-context">
        <Button
          variant="row"
          title={
            data.directory
              ? organizationLabel(organization, t) + ' · ' + t('orgAreaOf', { name: site.organization })
              : site.organization
          }
          icon="org"
          active={onOrganization(path) && !onSettings(path)}
          href={address('organization')}
          onClick={() => link('organization')}
        >
          {data.directory ? (
            <span className="truncate">
              {organizationLabel(organization, t)}
              <small className="sub">{t('orgAreaOf', { name: site.organization })}</small>
            </span>
          ) : (
            <span className="truncate">{site.organization}</span>
          )}
        </Button>
        <div className="active-site">
          <Button
            variant="row"
            title={site.domain}
            href={address('overview')}
            onClick={() => link('overview')}
          >
            <SiteMark domain={site.domain} />
            <strong className="truncate">{site.domain}</strong>
          </Button>
          <Button
            variant="ghost"
            icon="switch"
            aria-label={t('switcher')}
            title={t('switcher')}
            onClick={() => show('switcher')}
          />
        </div>
      </div>
      <div className="nav-section nav-features" ref={features}>
        <Button
          variant="row"
          title={t('overview')}
          icon="home"
          active={path === '/uebersicht'}
          href={address('overview')}
          onClick={() => link('overview')}
        >
          {t('overview')}
        </Button>
        <Button
          variant="row"
          icon="jobs"
          title={t('acTitle')}
          active={path === '/action'}
          href={address('action')}
          onClick={() => link('action')}
        >
          {t('acTitle')}
          {pending > 0 && <small className="nav-count">{pending}</small>}
        </Button>
        {(keywords || site.modules?.includes('backlinks') || site.modules?.includes('competition')) && (
          <div className="nav-label">{t('researchGroup')}</div>
        )}
        {item('/domain', 'dashboard')}
        {item('/keywords', 'search')}
        {item('/datenbank', 'bookmark')}
        {item('/domains', 'globe')}
        {item('/backlinks', 'link')}
        {(keywords || site.modules?.includes('visibility')) && (
          <div className="nav-label">{t('monitoringGroup')}</div>
        )}
        {item('/rankings', 'trend')}
        {item('/gebiet', 'target')}
        {item('/ki/tracking', 'target')}
        <div className="nav-label">{t('siteGroup')}</div>
        {item('/audit', 'audit')}
        {item('/content', 'pages')}
        {item('/berichte', 'chart')}
        {item('/wissen', 'book')}
      </div>
      <div className="nav-section nav-bottom">
        <Button
          variant="row"
          icon="settings"
          title={t('settings')}
          active={onSettings(path)}
          href={address('settings')}
          onClick={() => link('settings')}
        >
          {t('settings')}
        </Button>
      </div>
    </nav>
  )
}
function OverlayContent({
  name,
  show,
  close,
  create,
  sent,
}: {
  name: Overlay
  show: (name: Overlay) => void
  close: () => void
  create: (kind: Creation) => void
  sent: () => void
}) {
  const page = usePage()
  const { t, data, feed } = page
  const organization = data.directory?.organizations.find(
    (o) => o.organizationId === page.site.organizationId,
  )
  const place = data.directory ? organizationPlace(organization) : '/organisation'
  switch (name) {
    case 'menu':
      return <Navigation show={show} close={close} />
    case 'switcher':
      return <Switcher close={close} create={create} />
    case 'guide':
      return <Guide close={close} />
    case 'report':
      return <Report close={close} sent={sent} />
    case 'account':
      return (
        <div className="stack">
          <strong>{data.identity.name}</strong>
          <div className="stack compact">
            <Button
              icon="user"
              variant="row"
              href={page.href('/konto')}
              onClick={() => {
                close()
                page.go('/konto')
              }}
            >
              {t('account')}
            </Button>
            <Button
              icon="org"
              variant="row"
              href={page.href(place, { org: page.site.organizationId })}
              onClick={() => {
                close()
                page.go(place, { org: page.site.organizationId })
              }}
            >
              {data.directory ? organizationLabel(organization, t) : t('organization')}
            </Button>
            {data.directory?.operator && (
              <Button
                icon="monitor"
                variant="row"
                className="admin-entry"
                aria-label={t('adArea')}
                href={page.href('/betreiber')}
                onClick={() => {
                  close()
                  page.go('/betreiber')
                }}
              >
                <span>
                  {t('adArea')}
                  <small className="sub">{t('adAreaWhat')}</small>
                </span>
              </Button>
            )}
          </div>
          <div className="actions">
            <Appearance {...page} />
          </div>
          <Button
            icon="logout"
            onClick={() => {
              api.logout(data.identity.session).then(feed.restart).catch(feed.fail)
            }}
          >
            {t('signOut')}
          </Button>
        </div>
      )
  }
}

export function AccountLayout({ children }: { children: ReactNode }) {
  const page = useSessionPage()
  const { t, go, data, feed, href } = page
  const groups = data.directory?.organizations.filter((o) => o.scope !== 'none' || o.billing) ?? []
  const current = page.search.org
    ? groups.find((o) => o.organizationId === page.search.org)
    : groups.length === 1
      ? groups[0]
      : undefined
  return (
    <div className={'shell session-shell' + (page.path === '/tools' ? ' tools-shell' : '')}>
      <div className="body">
        <header className="top">
          <Brand home={() => go('/dashboard')} href={href('/dashboard')} />
          <div className="utilities">
            {groups.length > 1 ? (
              <Select
                label={t('orgSelect')}
                value={
                  page.path.startsWith('/org')
                    ? (page.search.org ?? groups[0]?.organizationId ?? '')
                    : ''
                }
                options={[
                  { value: '', label: t('orgSelect') },
                  ...groups.map((o) => ({ value: o.organizationId, label: o.name })),
                ]}
                change={(org) => {
                  const chosen = groups.find((o) => o.organizationId === org)
                  if (chosen) go(organizationPlace(chosen), { org })
                }}
              />
            ) : (
              groups.map((o) => (
                <Button
                  key={o.organizationId}
                  variant="link"
                  href={href(organizationPlace(o), { org: o.organizationId })}
                  onClick={() => go(organizationPlace(o), { org: o.organizationId })}
                >
                  <span className="truncate">{o.name}</span>
                </Button>
              ))
            )}
            {current?.billing && current.level !== 'customer' && <HeaderBalance org={current} />}
            {data.directory?.tools?.length ? (
              <Button
                variant="ghost"
                icon="tools"
                aria-label={t('tools')}
                title={t('tools')}
                href={href('/tools')}
                onClick={() => go('/tools')}
              >
                <span className="top-label">{t('tools')}</span>
              </Button>
            ) : null}
            {(data.sites.length > 0 || page.path !== '/dashboard') && (
              <Button
                variant="ghost"
                icon="dashboard"
                aria-label={t('dashboard')}
                title={t('dashboard')}
                href={href('/dashboard')}
                onClick={() => go('/dashboard')}
              >
                <span className="top-label">{t('dashboard')}</span>
              </Button>
            )}
            {data.directory?.operator && (
              <Button
                variant="ghost"
                icon="monitor"
                aria-label={t('adArea')}
                title={t('adArea')}
                href={href('/betreiber')}
                onClick={() => go('/betreiber')}
              >
                <span className="top-label">{t('adArea')}</span>
              </Button>
            )}
            <NotificationBell />
            <Button
              variant="ghost"
              icon="user"
              aria-label={t('account')}
              href={href('/konto')}
              onClick={() => go('/konto')}
            />
            {/* The account page has these three as well, a phone leaves them there. */}
            <span className="top-session">
              <Appearance {...page} />
              <Button
                icon="logout"
                variant="ghost"
                aria-label={t('signOut')}
                onClick={() => {
                  api.logout(data.identity.session).then(feed.restart).catch(feed.fail)
                }}
              />
            </span>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
      {page.path === '/organisation/neu' && (
        <NewOrganizationDialog close={() => go('/dashboard', {}, true)} />
      )}
    </div>
  )
}

export function Layout({ children }: { children: ReactNode }) {
  const page = usePage()
  const { t, go, site, openSite, path, search, connected, demo, data, href } = page
  const siteHref = (target: Route = '/uebersicht') => href(target, { site: site.workspaceId })
  const [overlay, setOverlay] = useState<Overlay>()
  const [collapsed, setCollapsed] = useState(false)
  const period = useSitePeriod()
  const [creation, setCreation] = useState<Creation>()
  const close = () => setOverlay(undefined)
  // The former page for a new organization opens the dialog over the dashboard.
  const creating = creation ?? (path === '/organisation/neu' ? 'organization' : undefined)
  function created() {
    setCreation(undefined)
    if (path === '/organisation/neu') go('/dashboard', {}, true)
  }
  const { clientOf, views } = useOrganizationViews(site.organizationId)
  // The way back: dashboard, client, website.
  const client =
    path === '/org/kunden'
      ? views.flatMap((view) => view.customers).find((c) => c.id === search.kunde)
      : onDashboard(path) || onOrganization(path)
        ? undefined
        : clientOf.get(site.workspaceId)
  const clientAddress = { org: site.organizationId, kunde: client?.id }
  // A short confirmation after a problem report left the closed dialog.
  const [reported, setReported] = useState(false)
  useEffect(() => {
    if (!reported) return
    const timer = setTimeout(() => setReported(false), 5000)
    return () => clearTimeout(timer)
  }, [reported])
  const dash = path === '/dashboard' || path === '/organisation/neu'
  const current = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const showNav = () => {
    if (window.matchMedia('(max-width: 1023px)').matches) setOverlay('menu')
    else setCollapsed(!collapsed)
  }
  const initial = data.identity.name
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
  return (
    <div className={'shell ' + (collapsed ? 'collapsed' : '')}>
      <Button className="skip" onClick={() => document.getElementById('main')?.focus()}>
        {t('skipToContent')}
      </Button>
      <aside>
        <Brand home={() => go('/dashboard')} href={href('/dashboard')} />
        <Navigation show={setOverlay} close={close} />
      </aside>
      <div className="body">
        <header className="top">
          <Button
            variant="ghost"
            icon="panel"
            aria-label={t(collapsed ? 'showNavigation' : 'hideNavigation')}
            className="desktop"
            onClick={showNav}
          />
          <Button
            variant="ghost"
            icon="menu"
            aria-label={t('menu')}
            className="mobile"
            onClick={showNav}
          />
          <div className="breadcrumb desktop">
            {path === '/konto' ? (
              t(pageTitles[path])
            ) : path === '/betreiber' ? (
              <OperatorTrail />
            ) : path === '/tools' ? (
              t('tools')
            ) : dash ? (
              t(jobsArea(search.ansicht) ? 'allJobs' : 'dashboard')
            ) : (
              <>
                <Button variant="link" href={href('/dashboard')} onClick={() => go('/dashboard')}>
                  {t('dashboard')}
                </Button>
                {client && (
                  <>
                    <Icon name="next" />
                    {path === '/org/kunden' ? (
                      <strong className="truncate">{client.name}</strong>
                    ) : (
                      <Button
                        variant="link"
                        href={href('/org/kunden', clientAddress)}
                        onClick={() => go('/org/kunden', clientAddress)}
                      >
                        <span className="truncate">{client.name}</span>
                      </Button>
                    )}
                  </>
                )}
                {onOrganization(path) && (
                  <>
                    <Icon name="next" />
                    <strong className="truncate">{site.organization}</strong>
                  </>
                )}
                {!onOrganization(path) && path !== '/org/kunden' && (
                  <>
                    <Icon name="next" />
                    <Button variant="link" href={siteHref()} onClick={() => openSite(site)}>
                      <strong className="truncate">{site.domain}</strong>
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
          <Button
            variant="ghost"
            className="mobile site-title"
            title={site.domain}
            href={siteHref()}
            onClick={() => openSite(site)}
          >
            <strong className="truncate">{site.domain}</strong>
            {demo && <small className="mobile-demo">{t('demo')}</small>}
          </Button>
          <Button
            className="mobile"
            variant="ghost"
            aria-label={t('switcher')}
            title={t('switcher')}
            icon="switch"
            onClick={() => setOverlay('switcher')}
          />
          <div className="utilities">
            <div className="desktop">
              {demo && (
                <Badge tone="blue" icon="monitor">
                  {t('demo')}
                </Badge>
              )}
            </div>
            {current?.billing && current.level !== 'customer' && (
              <HeaderBalance org={current} showName={dash || path === '/tools'} />
            )}
            <NotificationBell />
            <Button
              variant="ghost"
              icon="help"
              data-help="guide"
              aria-label={t('help')}
              onClick={() => setOverlay('guide')}
            >
              <span className="large">{t('help')}</span>
            </Button>
            <ReportButton open={() => setOverlay('report')} />
            <Appearance {...page} />
            <Button
              className="avatar"
              variant="ghost"
              aria-label={t('account') + ' · ' + initial}
              onClick={() => setOverlay('account')}
            >
              {initial}
            </Button>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {!connected && (
            <div className="connection" role="status">
              <Badge tone="amber" icon="offline">
                {t('offline')}
              </Badge>
            </div>
          )}
          <PagePeriod period={period}>{children}</PagePeriod>
        </main>
      </div>
      <nav className="mobile bottom" aria-label={t('menu')}>
        <Button
          variant="ghost"
          icon="dashboard"
          active={onDashboard(path) && !jobsArea(search.ansicht)}
          href={href('/dashboard')}
          onClick={() => go('/dashboard')}
        >
          {t('dashboard')}
        </Button>
        <Button
          variant="ghost"
          icon="jobs"
          active={dash && jobsArea(search.ansicht)}
          href={href('/dashboard', { ansicht: 'jobs' })}
          onClick={() => go('/dashboard', { ansicht: 'jobs' })}
        >
          {t('jobs')}
        </Button>
        <Button
          variant="ghost"
          icon="home"
          active={path === '/uebersicht'}
          href={siteHref()}
          onClick={() => openSite(site)}
        >
          {t('site')}
        </Button>
        <Button
          variant="ghost"
          icon="layers"
          active={path === '/action'}
          href={siteHref('/action')}
          onClick={() => openSite(site, '/action')}
        >
          {t('orgPlan')}
        </Button>
        <Button
          variant="ghost"
          icon="menu"
          active={!onDashboard(path) && path !== '/action' && path !== '/uebersicht'}
          onClick={() => setOverlay('menu')}
        >
          {t('more')}
        </Button>
      </nav>
      {overlay && (
        <Dialog key={overlay} title={t(overlay)} close={close} closeLabel={t('close')} dismissible>
          <OverlayContent
            name={overlay}
            close={close}
            show={setOverlay}
            create={(kind) => {
              close()
              setCreation(kind)
            }}
            sent={() => setReported(true)}
          />
        </Dialog>
      )}
      {creating === 'site' && (
        <SiteDialog page={page} organizationId={site.organizationId} close={created} />
      )}
      {creating === 'organization' && <NewOrganizationDialog close={created} />}
      <div className={reported ? 'sp-toast' : 'sr'} role="status">
        {reported ? t('spSent') : ''}
      </div>
    </div>
  )
}
