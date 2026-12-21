// First of all: no module may build a schema before dynamic code is ruled out.
import './validation.ts'
import { invitationLink } from './invitation-link.ts'
import { oauthConsentLink, OAuthConsentPage } from './oauth-consent.tsx'
import { createRoot } from 'react-dom/client'
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useLocation,
} from '@tanstack/react-router'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import { Brand, Button, Loading, Notice, Panel } from '@crawlfoundry/ui'
import '@crawlfoundry/ui/theme.css'
import { api, errorLabel, RequestError, workspaceApi } from './api.ts'
import {
  PageContext,
  SessionContext,
  type SessionPage,
  pageTitles,
  optionalPages,
  searchSchema,
  type Go,
  type Page,
  type Route,
  type Search,
  type Shell,
} from './context.ts'
import { liveDashboard } from './live.ts'
import { reloadPage } from './draft.ts'
import type { InvitationPage } from './invitation.tsx'
import { Login } from './login.tsx'
import { Layout, AccountLayout } from './navigation.tsx'
import { translator, type Locale } from './messages.ts'
import { currentAddress, fromPath, pendingView, readLegacyHash, toPath } from './paths.ts'
import { pageSearch } from './period.ts'
import { addressBook, addressStore, load } from './address-book.ts'

function MissingModule({ t }: Pick<Shell, 't'>) {
  return (
    <Notice title={t('moduleMissing')} action={<Button onClick={reloadPage}>{t('reload')}</Button>} />
  )
}
// All deferred screens share the same recovery path after an update. A screen whose
// code has not arrived suspends, and the fallback then replaces the whole page, head
// included, for at least React's 300 ms reveal throttle. So every screen is fetched in
// the background once a session runs (usePreloadScreens), and a screen whose code is
// already here renders at once.
const screenLoads: (() => Promise<unknown>)[] = []
function screenModule<P extends object = object>(
  load: () => Promise<React.ComponentType<P & Pick<Shell, 't'>>>,
) {
  type Screen = React.ComponentType<P & Pick<Shell, 't'>>
  let ready: Screen | undefined
  let loading: Promise<Screen> | undefined
  const start = () =>
    (loading ??= load()
      .catch((): Screen => MissingModule)
      .then((screen) => (ready = screen)))
  screenLoads.push(start)
  const Deferred = lazy(() => start().then((screen) => ({ default: screen })))
  return function ScreenModule(props: P & Pick<Shell, 't'>) {
    // Chosen once per mount: code arriving later never remounts a shown screen.
    const [Ready] = useState(() => ready)
    return Ready ? <Ready {...props} /> : <Deferred {...props} />
  }
}
// On the first hover or focus of a navigation link, else once the first screen has
// fetched what it needs and the browser is idle: its own requests never queue
// behind this code.
function usePreloadScreens() {
  useEffect(() => {
    const done = new AbortController()
    let timer = 0
    const start = () => {
      if (done.signal.aborted) return
      done.abort()
      window.clearTimeout(timer)
      for (const load of screenLoads) load().catch(() => undefined)
    }
    const intent = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('aside a[href], .bottom a[href]'))
        start()
    }
    document.addEventListener('pointerover', intent, { signal: done.signal, passive: true })
    document.addEventListener('focusin', intent, { signal: done.signal })
    const busy = () => queries.isFetching() > 0 || !!document.querySelector('main .loading')
    const later = () => {
      timer = window.setTimeout(() => {
        if (busy()) later()
        // Safari has no idle callback.
        else if ('requestIdleCallback' in window) window.requestIdleCallback(start)
        else setTimeout(start)
      }, 250)
    }
    later()
    return () => {
      done.abort()
      window.clearTimeout(timer)
    }
  }, [])
}
const DashboardPage = screenModule<{ organization?: boolean }>(() =>
  import('./dashboard.tsx').then((m) => m.DashboardPage),
)
const AuditPage = screenModule(() => import('./audit.tsx').then((m) => m.AuditPage))
const AuditAutomationScreen = screenModule(() =>
  import('./automation-tool.tsx').then((m) => m.AuditAutomationScreen),
)
const RunPage = screenModule(() => import('./audit.tsx').then((m) => m.RunPage))
const Overview = screenModule(() => import('./overview.tsx').then((m) => m.Overview))
const ActionCenter = screenModule(() => import('./action.tsx').then((m) => m.ActionCenter))
const Visibility = screenModule(() => import('./visibility.tsx').then((m) => m.Visibility))
const VisibilityChecker = screenModule(() =>
  import('./visibility-checker.tsx').then((m) => m.VisibilityChecker),
)
const Backlinks = screenModule(() => import('./backlinks.tsx').then((m) => m.Backlinks))
const Knowledge = screenModule(() => import('./knowledge.tsx').then((m) => m.Knowledge))
const Content = screenModule(() => import('./content.tsx').then((m) => m.Content))
const Reports = screenModule(() => import('./reports.tsx').then((m) => m.Reports))
const DomainOverview = screenModule(() => import('./domain-overview.tsx').then((m) => m.DomainOverview))
const Domains = screenModule(() => import('./domains.tsx').then((m) => m.Domains))
const Research = screenModule(() => import('./research.tsx').then((m) => m.Research))
const AreaTracking = screenModule(() => import('./area-tracking.tsx').then((m) => m.AreaTracking))
const Account = screenModule(() => import('./account.tsx').then((m) => m.Account))
const Settings = screenModule(() => import('./settings.tsx').then((m) => m.Settings))
const Instance = screenModule(() => import('./instance.tsx').then((m) => m.Instance))
const OrganizationHub = screenModule<{ organization: Organization }>(() =>
  import('./organization.tsx').then((m) => m.OrganizationHub),
)
const Operator = screenModule(() => import('./organization-settings.tsx').then((m) => m.Operator))
const CreateGroup = screenModule(() => import('./organization-settings.tsx').then((m) => m.CreateGroup))
const Invitation = screenModule<React.ComponentProps<typeof InvitationPage>>(() =>
  import('./invitation.tsx').then((m) => m.InvitationPage),
)

const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
})
const feed = liveDashboard(queries)
function useShell(data?: Dashboard): Shell {
  const appearance = data?.appearance?.choice
  const suffix = data ? '.' + data.identity.subject : ''
  const scope = (data?.identity.session ?? 'login') + ':' + (data?.appearance?.version ?? 'local')
  const [preview, setPreview] = useState<{ scope: string; locale: Locale; dark: boolean }>()
  const defaults = useMemo(() => {
    const read = (name: string) => localStorage.getItem(name + suffix) ?? localStorage.getItem(name)
    return {
      locale: appearance?.locale ?? (read('cf.lang') === 'en' ? 'en' : 'de'),
      dark: (appearance?.theme ?? read('cf.theme')) === 'dark',
    } as const
  }, [appearance, suffix])
  const { locale, dark } = preview?.scope === scope ? preview : defaults
  const t = useMemo(() => translator(locale), [locale])
  useLayoutEffect(() => {
    document.documentElement.lang = locale
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    if (!appearance && preview?.scope === scope) {
      localStorage.setItem('cf.theme' + suffix, dark ? 'dark' : 'light')
      localStorage.setItem('cf.lang' + suffix, locale)
    }
  }, [locale, dark, appearance, preview, scope, suffix])
  return {
    t,
    locale,
    dark,
    toggleLocale: () => setPreview({ scope, locale: locale === 'de' ? 'en' : 'de', dark }),
    toggleTheme: () => setPreview({ scope, locale, dark: !dark }),
  }
}

function Screen({ path, t, automation }: { path: Route; t: Shell['t']; automation?: boolean }) {
  switch (path) {
    case '/':
    case '/dashboard':
      return <DashboardPage t={t} />
    case '/organisation':
      return <DashboardPage t={t} organization />
    case '/uebersicht':
      return <Overview t={t} />
    case '/audit':
      return automation ? <AuditAutomationScreen t={t} /> : <AuditPage t={t} />
    case '/action':
      return <ActionCenter t={t} />
    case '/lauf':
      return <RunPage t={t} />
    case '/backlinks':
      return <Backlinks t={t} />
    case '/wissen':
      return <Knowledge t={t} />
    case '/content':
      return <Content t={t} />
    case '/berichte':
      return <Reports t={t} />
    case '/domain':
      return <DomainOverview t={t} />
    case '/domains':
      return <Domains t={t} />
    case '/gebiet':
      return <AreaTracking t={t} />
    case '/ki/prompts':
    case '/ki/explorer':
    case '/ki/tracking':
      return <Visibility t={t} />
    case '/ki/checker':
      return <VisibilityChecker t={t} />
    case '/keywords':
    case '/datenbank':
    case '/keyword':
    case '/rankings':
    case '/tools':
      return <Research t={t} />
    case '/konto':
      return <Account t={t} />
    case '/einstellungen':
      return <Settings t={t} />
    // Handled by the session, invitation or organization view before Screen.
    case '/betreiber':
    case '/einladung':
    case '/oauth/authorize':
    case '/organisation/neu':
    case '/org':
    case '/org/kunden':
    case '/org/aktivitaet':
    case '/org/berichte':
    case '/org/einstellungen':
    case '/org/guthaben':
    case '/org/team':
      return <Notice title={t('notAvailable')} />
  }
}

function personalDestination(data: Dashboard, candidate: Route | undefined) {
  const initial = !candidate || candidate === '/' ? '/dashboard' : candidate
  const organizations =
    data.directory?.organizations.filter((o) => o.scope !== 'none' || o.billing) ?? []
  const first = organizations[0]
  const landing = !data.sites.length && initial === '/dashboard' && first
  const path: Route = landing
    ? first.level === 'customer'
      ? '/org/berichte'
      : first.scope === 'none' && first.billing
        ? '/org/guthaben'
        : '/org'
    : initial
  return { path, organizations, first }
}

function workspaceSelection(
  data: Dashboard,
  search: Search,
  destination: ReturnType<typeof personalDestination>,
) {
  const { path, organizations, first } = destination
  const key = 'cf.site.' + data.identity.subject
  const isOrg = path === '/org' || path.startsWith('/org/')
  const direct = path !== '/dashboard' && path !== '/organisation' && path !== '/tools'
  const requested = direct ? search.site : undefined
  const recent = (field: string) => sessionStorage.getItem(field) ?? localStorage.getItem(field)
  const target = isOrg || path === '/organisation' ? search.org : undefined
  const available =
    target === undefined ? data.sites : data.sites.filter((s) => s.organizationId === target)
  const last = target ? (recent(key + '.' + target) ?? recent(key)) : recent(key)
  const active = available.find((s) => s.workspaceId === (requested ?? last))
  const chosen = active ?? available[0]
  const org = isOrg ? (target ?? chosen?.organizationId ?? first?.organizationId) : target
  const organization = isOrg ? organizations.find((o) => o.organizationId === org) : undefined
  return { key, isOrg, direct, requested, active, chosen, org, organization }
}

function Personal({
  shell,
  data,
  generation,
  connected,
}: {
  shell: Shell
  data: Dashboard
  generation: number
  connected: boolean
}) {
  const { t } = shell
  const location = useLocation()
  usePreloadScreens()
  // The version changes whenever a number table or a slug lookup arrives.
  const addresses = useSyncExternalStore(
    (listener) => addressStore.subscribe(listener),
    () => addressStore.version(),
  )
  const pending = useSyncExternalStore(
    (listener) => pendingView.subscribe(listener),
    () => pendingView.read(),
  )
  const book = useMemo(() => addressBook(data, addresses), [data, addresses])
  const reading = useMemo(
    () => fromPath(location.pathname, new URLSearchParams(location.searchStr), book),
    [location.pathname, location.searchStr, book],
  )
  const candidate = reading.state?.route
  const destination = personalDestination(data, candidate)
  const { path } = destination
  const address = reading.state?.search
  // An address of an older version reads as the nearest of the six steps.
  const search = useMemo(() => pageSearch(address ?? {}), [address])
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  const go: Go = (target, options = {}, replace = false) => {
    // One month is what every page shows without a choice: it stays out of the address.
    const implied = !address?.zeit && options.zeit === '30'
    const zeit = 'zeit' in options && !implied ? options.zeit : search.zeit
    const next = Object.fromEntries(
      Object.entries(searchSchema.parse({ ...options, zeit })).filter(([, v]) => v !== undefined),
    )
    visit(target, next, replace)
  }
  // Every address comes from the address table. A missing number loads once, then
  // the navigation completes. Nothing else costs a request.
  function visit(target: Route, next: Search, replace: boolean) {
    const fallback = { site: chosen?.workspaceId, org: chosen?.organizationId }
    const attempt = () => toPath(target, next, book, fallback)
    const commit = (href: string) => (replace ? router.history.replace(href) : router.history.push(href))
    const first = attempt()
    if (!first.missing.length) return commit(first.href)
    load(data, first.missing)
      .then(() => commit(attempt().href))
      .catch(feed.fail)
  }
  // A link shows its final address once the numbers of its workspace are loaded.
  const href = (target: Route, options: Search = {}) => {
    const address = toPath(target, searchSchema.parse(options), book, {
      site: chosen?.workspaceId,
      org: chosen?.organizationId,
    })
    if (address.missing.length)
      queueMicrotask(() => {
        load(data, address.missing).catch(feed.fail)
      })
    return address.href
  }
  const { key, isOrg, direct, requested, active, chosen, org, organization } = workspaceSelection(
    data,
    search,
    destination,
  )
  const [filter, setFilter] = useState({ scope: '', value: '' })
  const creating = path === '/organisation/neu'
  const standalone =
    (path === '/tools' && !!data.directory?.tools?.length) ||
    (creating && data.directory?.canCreate) ||
    path === '/konto' ||
    (path === '/betreiber' && data.directory?.operator) ||
    Boolean(organization)
  const filterScope = (target?: '/datenbank' | '/keywords', website = chosen) =>
    [
      target ?? path,
      target ? undefined : org,
      target ? 'websites' : (search.ansicht ?? 'websites'),
      target || direct ? website?.workspaceId : '',
      target || direct ? website?.accessRevision : '',
    ].join('/')
  const loading = !reading.state && (reading.missing.length > 0 || !!reading.moved)
  function forbiddenRoute() {
    const feature = optionalPages[path]
    return (
      !candidate ||
      Boolean(direct && requested !== undefined && !active) ||
      (!chosen && !standalone) ||
      Boolean(isOrg && data.directory && !organization) ||
      (path === '/betreiber' && !data.directory?.operator) ||
      (creating && !data.directory?.canCreate) ||
      Boolean(feature && !chosen?.modules?.includes(feature))
    )
  }
  const forbidden = forbiddenRoute()
  useEffect(() => {
    if (reading.missing.length) load(data, reading.missing).catch(feed.fail)
  }, [reading.missing, data])
  // An old slug of a target the caller may open, a translated hash address and a
  // non-canonical form all replace the address without a new history entry.
  useEffect(() => {
    if (pending) {
      const next = toPath(pending.route, pending.search, book, {
        site: chosen?.workspaceId,
        org: chosen?.organizationId,
      })
      if (next.missing.length) {
        load(data, next.missing)
          .then(() => {
            pendingView.clear()
            router.history.replace(toPath(pending.route, pending.search, book).href)
          })
          .catch(feed.fail)
        return undefined
      }
      // A target of a session that is still loading (an accepted invitation, a new
      // organization) gets a short grace period before the view falls back to /.
      const waiting = pendingView.age()
      if (
        next.href === '/' &&
        pending.route !== '/dashboard' &&
        pending.route !== '/' &&
        waiting < 4000
      ) {
        const timer = setTimeout(() => pendingView.retry(), 4000 - waiting)
        return () => clearTimeout(timer)
      }
      pendingView.clear()
      router.history.replace(next.href)
      return undefined
    }
    if (reading.moved) {
      const parts = location.pathname.split('/')
      parts[2] = reading.moved.org
      if (reading.moved.ws && parts[3] === 'w') parts[4] = reading.moved.ws
      router.history.replace(parts.join('/') + location.searchStr)
      return undefined
    }
    if (!reading.state || reading.missing.length) return undefined
    const canonical = toPath(reading.state.route, reading.state.search, book)
    if (!canonical.missing.length && canonical.href !== currentAddress())
      router.history.replace(canonical.href)
    return undefined
  }, [pending, reading, book, data, chosen, location.pathname, location.searchStr])
  useLayoutEffect(() => {
    if (!chosen || forbidden) return
    const previous = (sessionStorage.getItem(key + '.recent') ?? '')
      .split(',')
      .filter((id) => id !== chosen.workspaceId && data.sites.some((s) => s.workspaceId === id))
    sessionStorage.setItem(key + '.recent', [chosen.workspaceId, ...previous].slice(0, 3).join(','))
    sessionStorage.setItem(key, chosen.workspaceId)
    sessionStorage.setItem(key + '.' + chosen.organizationId, chosen.workspaceId)
    localStorage.setItem(key, chosen.workspaceId)
    localStorage.setItem(key + '.' + chosen.organizationId, chosen.workspaceId)
  }, [chosen, forbidden, key, data.sites])
  useEffect(() => {
    document.title = t(forbidden ? 'notAvailable' : pageTitles[path]) + ' · Crawl Foundry'
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  }, [path, forbidden, t, requested, search.task])
  function openSite(selected: Page['site'], target: Route = '/uebersicht', options: Search = {}) {
    go(target, { ...options, site: selected.workspaceId })
  }
  const common: SessionPage = {
    ...shell,
    data,
    path,
    search,
    go,
    feed,
    generation,
    connected,
    openSite,
    demo: capabilities.data?.demo ?? false,
    href,
  }
  const screen = (
    <Suspense fallback={<Loading label={t('loading')} />}>
      {organization ? (
        <OrganizationHub key={organization.organizationId} organization={organization} t={t} />
      ) : creating ? (
        <div className="org-new">
          <CreateGroup t={t} />
        </div>
      ) : path === '/betreiber' ? (
        <Operator t={t} />
      ) : (
        <Screen
          key={[chosen?.workspaceId, path, search.task, search.tab, search.entry].join('-')}
          path={path}
          t={t}
          automation={search.ansicht === 'automation'}
        />
      )}
    </Suspense>
  )
  if (loading || pending)
    return (
      <div className="entry">
        <Loading label={t('loading')} />
      </div>
    )
  if (!chosen && standalone && !forbidden)
    return (
      <SessionContext.Provider value={common}>
        <AccountLayout>{screen}</AccountLayout>
      </SessionContext.Provider>
    )
  if (!chosen || forbidden) return unavailable()
  function unavailable() {
    const empty = !data.sites.length
    return (
      <main className="entry" id="main" tabIndex={-1}>
        <div className="entry-wrap">
          <Brand home={() => go('/dashboard')} />
          <Panel>
            <Notice
              title={t(empty ? 'noSites' : 'notAvailable')}
              description={t(empty ? 'noAccess' : 'wrongTarget')}
            />
            <div className="toolbar">
              {!empty && (
                <Button variant="primary" icon="dashboard" onClick={() => go('/dashboard')}>
                  {t('dashboard')}
                </Button>
              )}
              {empty && data.directory?.tools?.length ? (
                <Button icon="tools" onClick={() => go('/tools')}>
                  {t('tools')}
                </Button>
              ) : null}
              <Button
                onClick={() => {
                  api.logout(data.identity.session).then(feed.restart).catch(feed.fail)
                }}
              >
                {t('signOut')}
              </Button>
            </div>
          </Panel>
          {empty && data.directory?.canCreate && !data.directory.organizations.length && (
            <SessionContext.Provider value={common}>
              <Suspense fallback={<Loading label={t('loading')} />}>
                <CreateGroup t={t} />
              </Suspense>
            </SessionContext.Provider>
          )}
          {empty && data.directory?.operator && capabilities.data && !capabilities.data.demo && (
            <SessionContext.Provider value={common}>
              <Suspense fallback={<Loading label={t('loading')} />}>
                <Instance t={t} />
              </Suspense>
            </SessionContext.Provider>
          )}
        </div>
      </main>
    )
  }
  const value: Page = {
    ...common,
    client: workspaceApi(data.identity.session, chosen),
    filterText: filter.scope === filterScope() ? filter.value : '',
    setFilterText: (text, target, website) =>
      setFilter({ scope: filterScope(target, website), value: text.slice(0, 254) }),
    site: chosen,
  }
  return (
    <PageContext.Provider value={value}>
      <Layout>{screen}</Layout>
    </PageContext.Provider>
  )
}
function App() {
  const state = useSyncExternalStore(feed.subscribe, feed.getSnapshot)
  const shell = useShell(state.phase === 'ready' ? state.data : undefined)
  const { t } = shell
  const path = useLocation({ select: (location) => location.pathname })
  useEffect(() => {
    if (state.phase !== 'ready') addressStore.clear()
  }, [state.phase])
  const version = useSyncExternalStore(invitationLink.subscribe, invitationLink.getVersion)
  const oauthVersion = useSyncExternalStore(oauthConsentLink.subscribe, oauthConsentLink.getVersion)
  useLayoutEffect(() => {
    if (path !== '/invite') invitationLink.clear()
    if (path !== '/oauth/consent') oauthConsentLink.clear()
    if (path === '/invite') document.title = t('orgInvitation') + ' · Crawl Foundry'
    else if (path === '/oauth/consent') document.title = t('oauthTitle') + ' · Crawl Foundry'
  }, [path, t])
  if (path === '/oauth/consent' && state.phase === 'ready')
    return (
      <OAuthConsentPage
        key={oauthVersion}
        version={oauthVersion}
        shell={shell}
        token={oauthConsentLink.read()}
        feed={feed}
        session={state.data.identity.session}
        generation={state.generation}
      />
    )
  if (path === '/invite' && (state.phase === 'login' || state.phase === 'ready'))
    return (
      <Suspense fallback={<Loading label={t('loading')} />}>
        <Invitation
          key={version}
          version={version}
          shell={shell}
          token={invitationLink.read()}
          t={t}
          feed={feed}
          session={state.phase === 'ready' ? state.data.identity.session : undefined}
          generation={state.generation}
        />
      </Suspense>
    )
  switch (state.phase) {
    case 'loading':
      return (
        <div className="entry">
          <Loading label={t('loading')} />
        </div>
      )
    case 'login':
      return <Login shell={shell} success={feed.restart} />
    case 'error': {
      const update = state.error instanceof RequestError && state.error.code === 'update'
      return (
        <div className="entry">
          <Panel>
            <Notice
              alert
              title={t(errorLabel(state.error))}
              action={
                <Button onClick={() => (update ? reloadPage() : feed.restart())}>
                  {t(update ? 'reload' : 'retry')}
                </Button>
              }
            />
          </Panel>
        </div>
      )
    }
    case 'ready':
      return (
        <Personal
          key={state.generation}
          shell={shell}
          data={state.data}
          generation={state.generation}
          connected={state.connected}
        />
      )
  }
}

// Real paths with browser history (ADR 0010). paths.ts owns every address, so the
// router only reports the location and keeps the history.
const rootRoute = createRootRoute({ component: App, notFoundComponent: App })
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '$', component: () => null }),
])
// Old hash addresses from bookmarks, e-mails and MCP answers. Invitation and OAuth
// tokens were consumed by their modules before this point.
// A same-document jump to an old address (a pasted link, an old bookmark on an open
// tab) arrives as a hash change and is translated the same way. The old hash stays in
// the address until the translated one replaces it, so a reload before the session
// data arrives still opens the requested view.
function translateLegacyHash() {
  const legacy = readLegacyHash(window.location.hash)
  if (legacy?.kind !== 'view') return
  window.history.replaceState(null, '', '/' + window.location.hash)
  pendingView.set(legacy.route, legacy.search)
}
translateLegacyHash()
window.addEventListener('hashchange', translateLegacyHash)
const router = createRouter({ routeTree, history: createBrowserHistory(), defaultPreload: false })
const root = document.getElementById('root')
// A public report link renders on its own: no session, no router, no live data.
const PublicReport = lazy(() => import('./public-report.tsx').then((m) => ({ default: m.PublicReport })))
if (root && /^\/r\/[A-Za-z0-9_-]{12}$/.test(window.location.pathname))
  createRoot(root).render(
    <Suspense fallback={null}>
      <PublicReport />
    </Suspense>,
  )
else if (root)
  createRoot(root).render(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
