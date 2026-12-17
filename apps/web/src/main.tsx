import { invitationLink } from './invitation-link.ts'
import { oauthConsentLink, OAuthConsentPage } from './oauth-consent.tsx'
import './validation.ts'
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
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  createHashHistory,
  defaultStringifySearch,
  useLocation,
  useNavigate,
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
  routes,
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

function MissingModule({ t }: Pick<Shell, 't'>) {
  return (
    <Notice title={t('moduleMissing')} action={<Button onClick={reloadPage}>{t('reload')}</Button>} />
  )
}
// All deferred screens share the same recovery path after an update.
function screenModule<P extends object = object>(
  load: () => Promise<React.ComponentType<P & Pick<Shell, 't'>>>,
) {
  return lazy<React.ComponentType<P & Pick<Shell, 't'>>>(() =>
    load()
      .then((screen) => ({ default: screen }))
      .catch(() => ({ default: MissingModule })),
  )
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
  const navigate = useNavigate()
  const candidate = routes.find((item) => item === location.pathname)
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
  const search = searchSchema.parse(location.search)
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  const go: Go = (target, options = {}, replace = false) => {
    const next = Object.fromEntries(
      Object.entries(searchSchema.parse({ zeit: search.zeit, ...options })).filter(
        ([, v]) => v !== undefined,
      ),
    )
    navigate({ to: target, search: next, replace }).catch(feed.fail)
  }
  const key = 'cf.site.' + data.identity.subject
  const isOrg = path === '/org' || path.startsWith('/org/')
  const direct = path !== '/dashboard' && path !== '/organisation' && path !== '/tools'
  const requested = direct ? search.site : undefined
  const recent = (field: string) => sessionStorage.getItem(field) ?? localStorage.getItem(field)
  const target = isOrg || path === '/organisation' ? search.org : undefined
  const available =
    target === undefined ? data.sites : data.sites.filter((s) => s.organizationId === target)
  const last = target ? (recent(key + '.' + target) ?? recent(key)) : recent(key)
  const [filter, setFilter] = useState({ scope: '', value: '' })
  const active = available.find((s) => s.workspaceId === (requested ?? last))
  const chosen = active ?? available[0]
  const org = isOrg ? (target ?? chosen?.organizationId ?? first?.organizationId) : target
  const organization = isOrg ? organizations.find((o) => o.organizationId === org) : undefined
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
  const feature = optionalPages[path]
  const forbidden =
    !candidate ||
    Boolean(direct && requested !== undefined && !active) ||
    (!chosen && !standalone) ||
    Boolean(isOrg && data.directory && !organization) ||
    (path === '/betreiber' && !data.directory?.operator) ||
    (creating && !data.directory?.canCreate) ||
    Boolean(feature && !chosen?.modules?.includes(feature))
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
    sample: capabilities.data?.sample ?? false,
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
  if (!chosen && standalone && !forbidden)
    return (
      <SessionContext.Provider value={common}>
        <AccountLayout>{screen}</AccountLayout>
      </SessionContext.Provider>
    )
  if (!chosen || forbidden) {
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
          {empty && data.directory?.operator && capabilities.data && !capabilities.data.sample && (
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
  const version = useSyncExternalStore(invitationLink.subscribe, invitationLink.getVersion)
  const oauthVersion = useSyncExternalStore(oauthConsentLink.subscribe, oauthConsentLink.getVersion)
  useLayoutEffect(() => {
    if (path !== '/einladung') invitationLink.clear()
    if (path !== '/oauth/authorize') oauthConsentLink.clear()
    if (path === '/einladung') document.title = t('orgInvitation') + ' · Crawl Foundry'
    else if (path === '/oauth/authorize') document.title = t('oauthTitle') + ' · Crawl Foundry'
  }, [path, t])
  if (path === '/oauth/authorize' && state.phase === 'ready')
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
  if (path === '/einladung' && (state.phase === 'login' || state.phase === 'ready'))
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

const rootRoute = createRootRoute({
  component: App,
  notFoundComponent: App,
  validateSearch: searchSchema,
})
const routeTree = rootRoute.addChildren(
  routes.map((path) => createRoute({ getParentRoute: () => rootRoute, path })),
)
// The hash history appends a page query to the last hash parameter, so
// "/?x=1#/audit?site=id" read the site as "id?x=1" and every view of that
// document, also after going back to it, reported an unavailable target.
// All app state lives in the hash, so the page query is dropped once on boot.
if (window.location.search)
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash)
const router = createRouter({
  routeTree,
  history: createHashHistory(),
  defaultPreload: false,
  stringifySearch: (query) =>
    defaultStringifySearch(
      typeof query.zeit === 'string' && /^\d+$/.test(query.zeit)
        ? { ...query, zeit: Number(query.zeit) }
        : query,
    ),
})
const root = document.getElementById('root')
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
