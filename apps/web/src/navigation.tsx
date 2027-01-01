import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Badge,
  Brand,
  Button,
  Dialog,
  PagePeriod,
  PageTrail,
  SiteMark,
  Select,
  Titled,
} from '@crawlfoundry/ui'
import type { SymbolName } from '@crawlfoundry/ui'
import {
  usePage,
  useSessionPage,
  jobCount,
  isBlocked,
  pageTitles,
  jobsArea,
  type Route,
} from './context.ts'
import { AccountMenu } from './account-menu.tsx'
import { useSitePeriod } from './period-header.tsx'
import { HeaderBalance } from './header-balance.tsx'
import { NotificationBell } from './notifications.tsx'
import { Guide } from './help.tsx'
import { Report, ReportButton } from './support.tsx'
import { NewOrganizationDialog } from './new-organization.tsx'
import { SiteDialog } from './new-site.tsx'
import { organizationLabel, organizationPlace } from './organization-places.ts'
import { onOrganization, usePagePath } from './page-path.ts'
import { useAi } from './ai-display.ts'
import { useReturnWithout } from './ai-return.ts'
import { SearchField } from './search-field.tsx'
import { refused } from './api-response.ts'
import { chatTierQuery } from './chat-state.ts'
import { DockHits } from './dock-hits.tsx'
import { DockContext, SideDock, useDock } from './side-dock.tsx'
import { areaOpen, siteAreas, toolsOpen } from './site-areas.ts'
import { Switcher, type Creation } from './site-switcher.tsx'

type Overlay = 'report' | 'guide' | 'switcher' | 'menu'
// Clients open from the dashboard, a new organization opens over it.
function onDashboard(path: Route) {
  return path === '/dashboard' || path === '/org/kunden' || path === '/organisation/neu'
}
// Settings of operator, organization, website and account open in one place.
function onSettings(path: Route) {
  return ['/betreiber', '/einstellungen', '/org/einstellungen', '/konto'].includes(path)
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
    if (!areaOpen(site, target)) return null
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
          (target === '/ki/tracking' && ['/ki/prompts', '/ki/zitate'].includes(path)) ||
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
        {toolsOpen({ site, data }) && item('/tools', 'tools')}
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
        {siteAreas.researchGroup.map(([target, icon]) => item(target, icon))}
        {(keywords || site.modules?.includes('visibility')) && (
          <div className="nav-label">{t('monitoringGroup')}</div>
        )}
        {siteAreas.monitoringGroup.map(([target, icon]) => item(target, icon))}
        <div className="nav-label">{t('siteGroup')}</div>
        {siteAreas.siteGroup.map(([target, icon]) => item(target, icon))}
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
        {/* The top bar of a small screen has no room for these two. */}
        <Button
          variant="row"
          className="mobile"
          icon="help"
          data-help="guide"
          onClick={() => show('guide')}
        >
          {t('help')}
        </Button>
        <Button variant="row" className="mobile" icon="bug" onClick={() => show('report')}>
          {t('report')}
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
  switch (name) {
    case 'menu':
      return <Navigation show={show} close={close} />
    case 'switcher':
      return <Switcher close={close} create={create} />
    case 'guide':
      return <Guide close={close} />
    case 'report':
      return <Report close={close} sent={sent} />
  }
}

export function AccountLayout({ children }: { children: ReactNode }) {
  const page = useSessionPage()
  const { t, go, data, href } = page
  const groups = data.directory?.organizations.filter((o) => o.scope !== 'none' || o.billing) ?? []
  const current = page.search.org
    ? groups.find((o) => o.organizationId === page.search.org)
    : groups.length === 1
      ? groups[0]
      : undefined
  return (
    <div className={'shell session-shell' + (page.path === '/tools' ? ' tools-shell' : '')}>
      <Titled>
        <div className="body">
          <header className="top">
            <Brand home={() => go('/dashboard')} href={href('/dashboard')} />
            <PageTrail {...usePagePath()} />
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
                    variant="ghost"
                    icon="org"
                    title={o.name}
                    href={href(organizationPlace(o), { org: o.organizationId })}
                    onClick={() => go(organizationPlace(o), { org: o.organizationId })}
                  >
                    <span className="top-label truncate">{o.name}</span>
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
              <AccountMenu />
            </div>
          </header>
          <main id="main" tabIndex={-1}>
            {children}
          </main>
        </div>
      </Titled>
      {page.path === '/organisation/neu' && (
        <NewOrganizationDialog close={() => go('/dashboard', {}, true)} />
      )}
    </div>
  )
}

const ChatDock = lazy(() => import('./chat-dock.tsx').then((m) => ({ default: m.ChatDock })))
const ChatOffDock = lazy(() => import('./chat-off.tsx').then((m) => ({ default: m.ChatOffDock })))

export function Layout({ children }: { children: ReactNode }) {
  const page = usePage()
  const { t, go, site, openSite, path, search, connected, demo, data, href } = page
  const place = usePagePath()
  const siteHref = (target: Route = '/uebersicht') => href(target, { site: site.workspaceId })
  const [overlay, setOverlay] = useState<Overlay>()
  // The title of the page took the room of the search beside an open bar.
  const [short, shorten] = useState(false)
  const { session, subject } = data.identity
  const ai = useAi()
  useReturnWithout(ai)
  const chat = useQuery({ ...chatTierQuery(session, site), enabled: ai })
  const asks = ai && !refused(chat.error) && !!chat.data?.length
  const known = !ai || !chat.isPending
  const off = ai && !asks && known
  const dock = useDock(subject, path === '/chat' ? false : known ? asks : undefined, off)
  const { view } = dock
  const chatFrame = <SideDock dock={dock} title={t('chatTitle')} note={site.domain} />
  const ask = (question: string) => {
    // The page of the conversations has a field of its own for a new one.
    if (asks && !question && path === '/chat') go('/chat', { site: site.workspaceId })
    else
      dock.open({
        kind: 'chat',
        ...(question ? { question } : { write: true }),
        ...(!asks && { offered: true }),
      })
  }
  const period = useSitePeriod()
  const [creation, setCreation] = useState<Creation>()
  const close = () => setOverlay(undefined)
  // The former page for a new organization opens the dialog over the dashboard.
  const creating = creation ?? (path === '/organisation/neu' ? 'organization' : undefined)
  function created() {
    setCreation(undefined)
    if (path === '/organisation/neu') go('/dashboard', {}, true)
  }
  // A short confirmation after a problem report left the closed dialog.
  const [reported, setReported] = useState(false)
  useEffect(() => {
    if (!reported) return
    const timer = setTimeout(() => setReported(false), 5000)
    return () => clearTimeout(timer)
  }, [reported])
  const dash = path === '/dashboard' || path === '/organisation/neu'
  const selected = path === '/dashboard' || path === '/tools' ? search.org : undefined
  const current = data.directory?.organizations.find(
    (o) => o.organizationId === (selected ?? site.organizationId),
  )
  return (
    <div className={'shell ' + dock.fold}>
      <Button className="skip" onClick={() => document.getElementById('main')?.focus()}>
        {t('skipToContent')}
      </Button>
      <aside>
        <Brand home={() => go('/dashboard')} href={href('/dashboard')} />
        <Navigation show={setOverlay} close={close} />
      </aside>
      <Titled>
        <div className="frame" inert={dock.place === 'full'}>
          <div className="body">
            <header className="top">
              <Button
                variant="ghost"
                icon="panel"
                aria-label={t(dock.folded ? 'showNavigation' : 'hideNavigation')}
                className="desktop"
                onClick={dock.toggleNavigation}
              />
              <PageTrail {...place} given={shorten} />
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
                {/* Another page starts with an empty field. */}
                <SearchField
                  key={site.workspaceId + path}
                  short={short}
                  all={(text) => dock.open({ kind: 'hits', text })}
                  asks={known ? asks : undefined}
                  ask={ask}
                />
                <NotificationBell />
                <Button
                  className="desktop"
                  variant="ghost"
                  icon="help"
                  data-help="guide"
                  aria-label={t('help')}
                  title={t('help')}
                  onClick={() => setOverlay('guide')}
                />
                <ReportButton open={() => setOverlay('report')} />
                <AccountMenu />
              </div>
            </header>
            <div className="page-scroll">
              <main id="main" tabIndex={-1}>
                {!connected && (
                  <div className="connection" role="status">
                    <Badge tone="amber" icon="offline">
                      {t('offline')}
                    </Badge>
                  </div>
                )}
                <DockContext value={dock}>
                  <PagePeriod period={period}>{children}</PagePeriod>
                </DockContext>
              </main>
            </div>
          </div>
        </div>
      </Titled>
      {view?.kind === 'hits' && <DockHits key={site.workspaceId} dock={dock} text={view.text} />}
      {view?.kind === 'chat' &&
        (off ? (
          <Suspense fallback={chatFrame}>
            <ChatOffDock key={site.workspaceId} dock={dock} question={dock.question} chat={chat} />
          </Suspense>
        ) : chat.data ? (
          <Suspense fallback={chatFrame}>
            <ChatDock
              key={site.workspaceId + site.accessRevision}
              dock={dock}
              question={dock.question}
              tiers={chat.data}
            />
          </Suspense>
        ) : (
          chatFrame
        ))}
      <nav className="mobile bottom" aria-label={t('menu')} inert={dock.place === 'full'}>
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
