import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { orgApi } from './organization-api.ts'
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
import { Appearance } from './login.tsx'
import { api } from './api.ts'
import { useSitePeriod } from './period-header.tsx'
import { NotificationBell } from './notifications.tsx'
import { Guide } from './help.tsx'
import { Report, ReportButton } from './support.tsx'

type Overlay = 'report' | 'guide' | 'switcher' | 'account' | 'menu'
function Switcher({ close }: { close: () => void }) {
  const { t, data, site, openSite, go, href } = usePage()
  const [q, setQ] = useState('')
  const search = q.trim().toLocaleLowerCase()
  const hits = data.sites.filter((s) =>
    [s.domain, s.displayName, s.organization].some((v) => v?.toLocaleLowerCase().includes(search)),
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
    return (
      <Button
        key={s.workspaceId}
        variant="row"
        className="site-option"
        active={s.workspaceId === site.workspaceId}
        aria-label={s.domain}
        href={href('/uebersicht', { site: s.workspaceId })}
        onClick={() => {
          close()
          openSite(s)
        }}
      >
        <SiteMark domain={s.domain} />
        <span className="truncate">
          {s.domain}
          {details && <small className="sub">{s.organization}</small>}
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
                      href={href(data.directory ? '/org' : '/organisation', { org: o.org })}
                      onClick={() => {
                        close()
                        go(data.directory ? '/org' : '/organisation', { org: o.org })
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
      {data.directory?.canCreate && (
        <Button
          variant="row"
          icon="plus"
          href={href('/organisation/neu')}
          onClick={() => {
            close()
            go('/organisation/neu')
          }}
        >
          {t('orgNew')}
        </Button>
      )}
    </div>
  )
}
function onOrganization(path: Route) {
  return path === '/organisation' || path === '/org' || path.startsWith('/org/')
}
function Navigation({ show, close }: { show: (name: Overlay) => void; close: () => void }) {
  const { t, site, go, path, search, openSite, data, href } = usePage()
  const features = useRef<HTMLDivElement>(null)
  useEffect(() => {
    features.current?.querySelector('.btn.active')?.scrollIntoView({ block: 'nearest' })
  }, [path, site.workspaceId])
  const pending = jobCount(site, isBlocked)
  const keywords = site.modules?.includes('keywords')
  const toolSearch = () =>
    ['/keywords', '/keyword', '/rankings', '/datenbank'].includes(path)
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
          (target === '/ki/tracking' && path === '/ki/prompts') ||
          (target === '/datenbank' && path === '/keyword') ||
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
        return href(data.directory ? '/org' : '/organisation', { org: site.organizationId })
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
        go(data.directory ? '/org' : '/organisation', { org: site.organizationId })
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
          active={path === '/dashboard' && !jobsArea(search.ansicht)}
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
        {(keywords || site.modules?.includes('visibility') || site.modules?.includes('backlinks')) &&
          item('/tools', 'tools')}
      </div>
      <div className="nav-section nav-context">
        <Button
          variant="row"
          title={site.organization}
          icon="org"
          active={onOrganization(path)}
          href={address('organization')}
          onClick={() => link('organization')}
        >
          <span className="truncate">{site.organization}</span>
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
        {site.modules?.includes('visibility') && <div className="nav-label">{t('tools')}</div>}
        {item('/ki/explorer', 'tools')}
        {item('/ki/checker', 'bot')}
      </div>
      <div className="nav-section nav-bottom">
        <Button
          variant="row"
          icon="settings"
          title={t('settings')}
          active={path === '/einstellungen'}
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
  sent,
}: {
  name: Overlay
  show: (name: Overlay) => void
  close: () => void
  sent: () => void
}) {
  const page = usePage()
  const { t, data, feed } = page
  switch (name) {
    case 'menu':
      return <Navigation show={show} close={close} />
    case 'switcher':
      return <Switcher close={close} />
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
              href={page.href(data.directory ? '/org' : '/organisation', {
                org: page.site.organizationId,
              })}
              onClick={() => {
                close()
                page.go(data.directory ? '/org' : '/organisation', { org: page.site.organizationId })
              }}
            >
              {t('organization')}
            </Button>
            {data.directory?.operator && (
              <Button
                icon="monitor"
                variant="row"
                href={page.href('/betreiber')}
                onClick={() => {
                  close()
                  page.go('/betreiber')
                }}
              >
                {t('operator')}
              </Button>
            )}
            {data.directory?.canCreate && (
              <Button
                icon="plus"
                variant="row"
                href={page.href('/organisation/neu')}
                onClick={() => {
                  close()
                  page.go('/organisation/neu')
                }}
              >
                {t('orgNew')}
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

function HeaderBalance({ org, showName = false }: { org: Organization; showName?: boolean }) {
  const { data, generation, locale, t, go, href } = useSessionPage()
  const query = useQuery({
    queryKey: [
      'available',
      generation,
      org.organizationId,
      org.accessRevision,
      org.revision,
      data.sites
        .filter((site) => site.organizationId === org.organizationId)
        .map((site) => [site.workspaceId, site.revision]),
    ],
    queryFn: ({ signal }) => orgApi(data.identity.session, org).balance(signal),
    gcTime: 0,
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  })
  const cents =
    query.isSuccess && query.data.organizationId === org.organizationId
      ? query.data.availableCents
      : null
  const amount =
    cents === null
      ? null
      : new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)
  const remaining = amount ? t('fundsAvailable') + ' ' + amount : t('orgFunds')
  const label = org.name + ' · ' + remaining
  return (
    <Button
      className="header-funds"
      variant="ghost"
      title={label}
      href={href('/org/guthaben', { org: org.organizationId })}
      onClick={() => go('/org/guthaben', { org: org.organizationId })}
    >
      <span className="mobile sr">{label}</span>
      {showName && <span className="truncate large">{org.name} </span>}
      <Icon name="wallet" />
      <strong className="desktop">
        {!showName && <span className="sr">{org.name} · </span>}
        {amount && <span className="sr">{t('fundsAvailable')} </span>}
        {amount ?? t('orgFunds')}
      </strong>
    </Button>
  )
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
                  if (org) go('/org', { org })
                }}
              />
            ) : (
              groups.map((o) => (
                <Button
                  key={o.organizationId}
                  variant="link"
                  href={href('/org', { org: o.organizationId })}
                  onClick={() => go('/org', { org: o.organizationId })}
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
                href={href('/tools')}
                onClick={() => go('/tools')}
              />
            ) : null}
            {data.sites.length > 0 && (
              <Button
                variant="ghost"
                icon="dashboard"
                href={href('/dashboard')}
                onClick={() => go('/dashboard')}
              >
                {t('dashboard')}
              </Button>
            )}
            {data.directory?.operator && (
              <Button
                variant="ghost"
                icon="monitor"
                href={href('/betreiber')}
                onClick={() => go('/betreiber')}
              >
                {t('operator')}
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
            <Appearance {...page} />
            <Button
              icon="logout"
              variant="ghost"
              aria-label={t('signOut')}
              onClick={() => {
                api.logout(data.identity.session).then(feed.restart).catch(feed.fail)
              }}
            />
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  )
}

export function Layout({ children }: { children: ReactNode }) {
  const page = usePage()
  const { t, go, site, openSite, path, search, connected, demo, data, href } = page
  const siteHref = (target: Route = '/uebersicht') => href(target, { site: site.workspaceId })
  const orgHref = href(data.directory ? '/org' : '/organisation', { org: site.organizationId })
  const [overlay, setOverlay] = useState<Overlay>()
  const [collapsed, setCollapsed] = useState(false)
  const period = useSitePeriod()
  const close = () => setOverlay(undefined)
  // A short confirmation after a problem report left the closed dialog.
  const [reported, setReported] = useState(false)
  useEffect(() => {
    if (!reported) return
    const timer = setTimeout(() => setReported(false), 5000)
    return () => clearTimeout(timer)
  }, [reported])
  const dash = path === '/dashboard'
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
        {t('content')}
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
            {path === '/konto' || path === '/betreiber' || path === '/organisation/neu' ? (
              t(pageTitles[path])
            ) : path === '/tools' ? (
              t('tools')
            ) : dash ? (
              t(jobsArea(search.ansicht) ? 'allJobs' : 'dashboard')
            ) : (
              <>
                <Button
                  variant="link"
                  href={orgHref}
                  onClick={() =>
                    go(data.directory ? '/org' : '/organisation', { org: site.organizationId })
                  }
                >
                  <span className="truncate">{site.organization}</span>
                </Button>
                {!onOrganization(path) && (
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
          active={dash && !jobsArea(search.ansicht)}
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
          active={!dash && path !== '/action' && path !== '/uebersicht'}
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
            sent={() => setReported(true)}
          />
        </Dialog>
      )}
      <div className={reported ? 'sp-toast' : 'sr'} role="status">
        {reported ? t('spSent') : ''}
      </div>
    </div>
  )
}
