// First of all: no module may build a schema before dynamic code is ruled out.
import './validation.ts'
import { invitationLink } from './invitation-link.ts'
// Takes the answer of ChatGPT out of the address before the router reads it.
import './ai-return.ts'
import { emailLink, resetLink } from './link-token.ts'
import { oauthConsentLink } from './oauth-consent.tsx'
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
import { Brand, Button, HintLayer, Loading, Notice, Panel, SharedWordsProvider } from '@crawlfoundry/ui'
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
import { focusTitle } from './page-path.ts'
import { sharedWords } from './shared-words.ts'
import { liveDashboard } from './live.ts'
import { reloadPage } from './draft.ts'
import { ContentBoundary, PageError } from './page-error.tsx'
import type { EmailConfirmationPage } from './email-confirmation.tsx'
import type { ConnectRequestPage } from './connect-request.tsx'
import type { InvitationPage } from './invitation.tsx'
import type { PasswordResetPage } from './password-reset.tsx'
import { SpareCodes } from './spare-codes.tsx'
import { administered } from './new-site.tsx'
import { SignIn } from './account-closure.tsx'
import { entryPlaces, type EntryPlace } from './signup.tsx'
import { ArchivedSite, ClosureToast } from './closure-card.tsx'
import { ConnectHost } from './connect-host.tsx'
import { HandoverWindow } from './site-handover-window.tsx'
import { Layout, AccountLayout } from './navigation.tsx'
import { chosenLocale, language, loadAnyLanguage, loadLanguage, useAppearance } from './language.ts'
import { LanguageMissing } from './language-missing.tsx'
import { currentPlace } from './organization-places.ts'
import {
  connectFunds,
  connectRequest,
  currentAddress,
  fromPath,
  pendingView,
  readLegacyHash,
  routeAt,
  toPath,
} from './paths.ts'
import { pageSearch } from './period.ts'
import type { ConsentPage as Consent } from './program-consent.tsx'
import { screenModule } from './screen-module.tsx'
import { BinHead } from './trash-link.tsx'
import { addressBook, addressStore, load } from './address-book.ts'
import { keepPlaces } from './page-place.ts'
import { noteVisit } from './return-page.ts'

const DashboardPage = screenModule<{ organization?: boolean }>(() =>
  import('./dashboard.tsx').then((m) => m.DashboardPage),
)
const Approvals = screenModule(() => import('./program-approval.tsx').then((m) => m.ApprovalPage))
const ConsentPage = screenModule<React.ComponentProps<typeof Consent>>(() =>
  import('./program-consent.tsx').then((m) => m.ConsentPage),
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
const KeywordDiscovery = screenModule(() =>
  import('./keyword-discovery.tsx').then((m) => m.KeywordDiscovery),
)
const KeywordLibrary = screenModule(() => import('./keyword-library.tsx').then((m) => m.KeywordLibrary))
const KeywordDetail = screenModule(() => import('./keyword-detail.tsx').then((m) => m.KeywordDetail))
const ResultPages = screenModule(() => import('./result-pages.tsx').then((m) => m.ResultPages))
const Rankings = screenModule(() => import('./rankings.tsx').then((m) => m.Rankings))
const Tools = screenModule(() => import('./tools.tsx').then((m) => m.Tools))
const AreaTracking = screenModule(() => import('./area-tracking.tsx').then((m) => m.AreaTracking))
const Account = screenModule(() => import('./account.tsx').then((m) => m.Account))
const ChatPage = screenModule(() => import('./chat-page.tsx').then((m) => m.ChatPage))
const TrashPage = screenModule(() => import('./trash.tsx').then((m) => m.TrashPage))
const Settings = screenModule(() => import('./settings.tsx').then((m) => m.Settings))
const OrganizationHub = screenModule<{ organization: Organization }>(() =>
  import('./organization.tsx').then((m) => m.OrganizationHub),
)
const AdminArea = screenModule(() => import('./admin.tsx').then((m) => m.AdminArea))
const DashboardStart = screenModule(() => import('./dashboard-start.tsx').then((m) => m.DashboardStart))
const FirstSetup = screenModule(() => import('./first-setup.tsx').then((m) => m.FirstSetup))
const FirstSite = screenModule(() => import('./onboarding.tsx').then((m) => m.FirstSitePage))
const Invitation = screenModule<React.ComponentProps<typeof InvitationPage>>(() =>
  import('./invitation.tsx').then((m) => m.InvitationPage),
)
const PasswordReset = screenModule<React.ComponentProps<typeof PasswordResetPage>>(() =>
  import('./password-reset.tsx').then((m) => m.PasswordResetPage),
)
const EmailConfirmation = screenModule<React.ComponentProps<typeof EmailConfirmationPage>>(() =>
  import('./email-confirmation.tsx').then((m) => m.EmailConfirmationPage),
)

const ConnectRequest = screenModule<React.ComponentProps<typeof ConnectRequestPage>>(() =>
  import('./connect-request.tsx').then((m) => m.ConnectRequestPage),
)

const screens: Record<Route, { fetch: () => Promise<unknown> | undefined }> = {
  '/': DashboardPage,
  '/dashboard': DashboardPage,
  '/organisation': DashboardPage,
  '/organisation/neu': DashboardPage,
  '/org': OrganizationHub,
  '/org/kunden': OrganizationHub,
  '/org/aktivitaet': OrganizationHub,
  '/org/team': OrganizationHub,
  '/org/guthaben': OrganizationHub,
  '/org/rechnungen': OrganizationHub,
  '/org/berichte': OrganizationHub,
  '/org/einstellungen': OrganizationHub,
  '/org/papierkorb': OrganizationHub,
  '/betreiber': AdminArea,
  '/start': FirstSite,
  '/einrichtung': FirstSetup,
  '/einladung': Invitation,
  '/passwort': PasswordReset,
  '/adresse': EmailConfirmation,
  '/oauth/authorize': { fetch: () => undefined },
  '/verbinden': ConnectRequest,
  '/konto': Account,
  '/uebersicht': Overview,
  '/audit': AuditPage,
  '/action': ActionCenter,
  '/lauf': RunPage,
  '/einstellungen': Settings,
  '/keywords': KeywordDiscovery,
  '/datenbank': KeywordLibrary,
  '/keyword': KeywordDetail,
  '/ergebnisse': ResultPages,
  '/rankings': Rankings,
  '/tools': Tools,
  '/chat': ChatPage,
  '/papierkorb': TrashPage,
  '/gebiet': AreaTracking,
  '/backlinks': Backlinks,
  '/wissen': Knowledge,
  '/content': Content,
  '/berichte': Reports,
  '/freigaben': Approvals,
  '/domain': DomainOverview,
  '/domains': Domains,
  '/ki/prompts': Visibility,
  '/ki/explorer': Tools,
  '/ki/tracking': Visibility,
  '/ki/zitate': Visibility,
  '/ki/checker': Tools,
}
// The schedule of the Site Audit is a screen of its own.
const screenOf = (route: Route, view?: string) =>
  route === '/audit' && view === 'automation' ? AuditAutomationScreen : screens[route]
function loadScreen(pathname: string) {
  const route = routeAt(pathname)
  if (route) screens[route].fetch()?.catch(() => undefined)
}
// The first hover, touch or focus of a link fetches the code of its screen.
function useScreenIntent() {
  useEffect(() => {
    const done = new AbortController()
    const intent = (event: Event) => {
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]')
      if (link && link.origin === location.origin) loadScreen(link.pathname)
    }
    document.addEventListener('pointerover', intent, { signal: done.signal, passive: true })
    document.addEventListener('focusin', intent, { signal: done.signal })
    return () => done.abort()
  }, [])
}
// A navigation keeps the current screen until the code of the next one is here. Without
// an answer the next screen shows its own loading state.
const patience = 400
// Counts them for the whole tab. An action can change what the session may see, and the
// page then starts anew while its navigation still waits for code.
const visits = { current: 0 }

const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
})
const feed = liveDashboard(queries)
const night = window.matchMedia('(prefers-color-scheme: dark)')
const followDevice = (changed: () => void) => {
  night.addEventListener('change', changed)
  return () => night.removeEventListener('change', changed)
}
function useShell(data?: Dashboard): Shell {
  const { supply, appearance, suffix, scope, preview, setPreview, locale, theme } = useAppearance(data)
  const device = useSyncExternalStore(followDevice, () => night.matches)
  const dark = theme === 'system' ? device : theme === 'dark'
  const t = language(locale, supply)
  useLayoutEffect(() => {
    document.documentElement.lang = locale
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    try {
      localStorage.setItem('cf.look', theme)
      localStorage.setItem('cf.words', locale)
    } catch {
      // Without storage the first picture after a reload follows the device.
    }
    if (!appearance && preview?.scope === scope) {
      localStorage.setItem('cf.theme' + suffix, theme)
      localStorage.setItem('cf.lang' + suffix, locale)
    }
  }, [locale, theme, dark, appearance, preview, scope, suffix])
  return {
    t,
    linked: supply === true,
    locale,
    theme,
    dark,
    setLocale: (next) => {
      loadLanguage(next)
        .then(() =>
          setPreview((now) => ({
            scope,
            locale: next,
            theme: now?.scope === scope ? now.theme : theme,
          })),
        )
        // Its file is gone, as after an update. Only a new page brings it back.
        .catch(() => feed.fail(new RequestError('update')))
    },
    setTheme: (next) => setPreview({ scope, locale, theme: next }),
  }
}

const AuditScreen = ({ t, automation }: { t: Shell['t']; automation: boolean | undefined }) =>
  automation ? <AuditAutomationScreen t={t} /> : <AuditPage t={t} />

function Screen({ path, ...rest }: { path: Route; t: Shell['t']; automation?: boolean }) {
  if (isHandledBefore(path)) return <Notice title={rest.t('notAvailable')} />
  return <SiteScreen path={path} {...rest} />
}
function SiteScreen({
  path,
  t,
  automation,
}: {
  path: Exclude<Route, HandledBefore>
  t: Shell['t']
  automation?: boolean
}) {
  switch (path) {
    // The dialog for a further organization opens over the dashboard (navigation.tsx).
    case '/organisation/neu':
    case '/dashboard':
    case '/':
      return <DashboardPage t={t} />
    case '/organisation':
      return <DashboardPage t={t} organization />
    case '/uebersicht':
      return <Overview t={t} />
    case '/audit':
      return <AuditScreen t={t} automation={automation} />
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
    case '/freigaben':
      return <Approvals t={t} />
    case '/domain':
      return <DomainOverview t={t} />
    case '/domains':
      return <Domains t={t} />
    case '/gebiet':
      return <AreaTracking t={t} />
    case '/ki/prompts':
    case '/ki/tracking':
    case '/ki/zitate':
      return <Visibility t={t} />
    case '/keywords':
      return <KeywordDiscovery t={t} />
    case '/datenbank':
      return <KeywordLibrary t={t} />
    case '/keyword':
      return <KeywordDetail t={t} />
    case '/ergebnisse':
      return <ResultPages t={t} />
    case '/rankings':
      return <Rankings t={t} />
    case '/tools':
      return <Tools t={t} />
    case '/chat':
      return <ChatPage t={t} />
    case '/papierkorb':
      return <TrashPage t={t} />
    case '/konto':
      return <Account t={t} />
    case '/einstellungen':
      return <Settings t={t} />
  }
}

// Handled by the session, invitation or organization view before Screen, or read as another
// address (currentPlace).
const handledBefore = [
  '/ki/explorer',
  '/ki/checker',
  '/betreiber',
  '/start',
  '/einrichtung',
  '/einladung',
  '/passwort',
  '/adresse',
  '/oauth/authorize',
  '/verbinden',
  '/org',
  '/org/kunden',
  '/org/aktivitaet',
  '/org/berichte',
  '/org/einstellungen',
  '/org/papierkorb',
  '/org/guthaben',
  '/org/rechnungen',
  '/org/team',
] as const satisfies Route[]
type HandledBefore = (typeof handledBefore)[number]
const isHandledBefore = (path: Route): path is HandledBefore =>
  handledBefore.some((route) => route === path)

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
        : initial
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
  const direct = path !== '/dashboard' && path !== '/organisation'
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

// Every list and choice gets the active websites only. An archived one opens by its address.
function useWebsites(session: Dashboard, place: { search: Search } | undefined) {
  const opened = place?.search.site
  const data = useMemo(
    () => ({
      ...session,
      sites: session.sites.filter((s) => !s.archived || s.workspaceId === opened),
    }),
    [session, opened],
  )
  const archived = useMemo(() => session.sites.filter((s) => s.archived), [session])
  return { data, archived }
}

function Personal({
  shell,
  data: session,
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
  useScreenIntent()
  // Going back or forward cancels a visit that still waits for its code. The end of the
  // session does so too (App).
  useEffect(() => {
    const cancel = () => void visits.current++
    window.addEventListener('popstate', cancel)
    return () => window.removeEventListener('popstate', cancel)
  }, [])
  // The version changes whenever a number table or a slug lookup arrives.
  const addresses = useSyncExternalStore(
    (listener) => addressStore.subscribe(listener),
    () => addressStore.version(),
  )
  const pending = useSyncExternalStore(
    (listener) => pendingView.subscribe(listener),
    () => pendingView.read(),
  )
  const book = useMemo(() => addressBook(session, addresses), [session, addresses])
  const reading = useMemo(
    () => fromPath(location.pathname, new URLSearchParams(location.searchStr), book),
    [location.pathname, location.searchStr, book],
  )
  const place = useMemo(
    () =>
      reading.state &&
      currentPlace(reading.state, session.directory?.organizations ?? [], session.sites),
    [reading.state, session],
  )
  const { data, archived } = useWebsites(session, place)
  const candidate = place?.route
  const destination = personalDestination(data, candidate)
  const { path } = destination
  const address = place?.search
  useEffect(() => {
    if (place) noteVisit(place.route, place.search)
  }, [place, location.pathname, location.searchStr])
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
    const visit = replace ? visits.current : ++visits.current
    const commit = (href: string) => {
      const show = () => {
        // A later navigation wins.
        if (visit !== visits.current) return
        if (replace) router.history.replace(href)
        else router.history.push(href)
      }
      const code = screenOf(target, next.ansicht).fetch()
      if (!code) return show()
      const late = new Promise((resolve) => setTimeout(resolve, patience))
      Promise.race([code, late]).then(show).catch(feed.fail)
    }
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
  // These screens need no website.
  const isStandalone = () =>
    (path === '/tools' && !!data.directory?.tools?.length) ||
    (creating && data.directory?.canCreate) ||
    (path === '/dashboard' && !data.sites.length) ||
    path === '/konto' ||
    path === '/start' ||
    ((path === '/betreiber' || path === '/einrichtung') && data.directory?.operator) ||
    Boolean(organization)
  const standalone = isStandalone()
  const filterScope = (target?: '/datenbank' | '/keywords', website = chosen) =>
    [
      target ?? path,
      target ? undefined : org,
      target ? 'websites' : (search.ansicht ?? 'websites'),
      target || direct ? website?.workspaceId : '',
    ].join('/')
  const loading = !reading.state && (reading.missing.length > 0 || !!reading.moved)
  function forbiddenRoute() {
    const feature = optionalPages[path]
    return (
      !candidate ||
      Boolean(direct && requested !== undefined && !active) ||
      (!chosen && !standalone) ||
      Boolean(isOrg && data.directory && !organization) ||
      ((path === '/betreiber' || path === '/einrichtung') && !data.directory?.operator) ||
      (path === '/start' && !administered({ data }).length) ||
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
      const target = currentPlace(pending, data.directory?.organizations ?? [], data.sites)
      const next = toPath(target.route, target.search, book, {
        site: chosen?.workspaceId,
        org: chosen?.organizationId,
      })
      if (next.missing.length) {
        load(data, next.missing)
          .then(() => {
            pendingView.clear()
            router.history.replace(toPath(target.route, target.search, book).href)
          })
          .catch(feed.fail)
        return undefined
      }
      // A target of a session that is still loading (an accepted invitation, a new
      // organization) gets a short grace period before the view falls back to /.
      const waiting = pendingView.age()
      if (next.href === '/' && target.route !== '/dashboard' && target.route !== '/' && waiting < 4000) {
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
    if (!place || reading.missing.length) return undefined
    const canonical = toPath(place.route, place.search, book)
    if (!canonical.missing.length && canonical.href !== currentAddress())
      router.history.replace(canonical.href)
    return undefined
  }, [pending, reading, place, book, data, chosen, location.pathname, location.searchStr])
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
  // A task beside the plan keeps the list, its scroll position and focus.
  const pageTask = path === '/action' && search.action === 'plan' ? undefined : search.task
  useEffect(() => {
    document.title = t(forbidden ? 'notAvailable' : pageTitles[path]) + ' · Crawl Foundry'
    focusTitle()
  }, [path, forbidden, t, requested, pageTask])
  function openSite(selected: Page['site'], target: Route = '/uebersicht', options: Search = {}) {
    go(target, { ...options, site: selected.workspaceId })
  }
  const common: SessionPage = {
    ...shell,
    data,
    archived,
    path,
    search,
    go,
    feed,
    generation,
    connected,
    openSite,
    demo: capabilities.data?.demo ?? false,
    sellsConnect: capabilities.data?.connect ?? false,
    formerConnect: capabilities.data?.formerConnect ?? false,
    href,
  }
  const content = (
    <Suspense fallback={<Loading label={t('loading')} />}>
      {organization ? (
        <OrganizationHub key={organization.organizationId} organization={organization} t={t} />
      ) : path === '/betreiber' ? (
        <AdminArea t={t} />
      ) : !chosen && (creating || path === '/dashboard') ? (
        <DashboardStart t={t} />
      ) : (
        <BinHead>
          <Screen
            // A tool keeps what was typed into it when another website is chosen there.
            key={[
              path === '/tools' ? '' : chosen?.workspaceId,
              ...[path, pageTask, search.tab],
              // The proposal opens inside the company page, which stays when it is closed.
              search.entry === 'proposal' ? '' : search.entry,
            ].join('-')}
            path={path}
            t={t}
            automation={search.ansicht === 'automation'}
          />
        </BinHead>
      )}
    </Suspense>
  )
  const screen = (
    <ContentBoundary address={location.href} t={t}>
      {content}
    </ContentBoundary>
  )
  if (loading || (pending && !pending.stay))
    return (
      <div className="entry">
        <Loading label={t('loading')} />
      </div>
    )
  // Both stay as they are while the first website arrives.
  if ((path === '/start' || path === '/einrichtung') && !forbidden)
    return (
      <SessionContext.Provider value={common}>
        <Suspense
          fallback={
            <div className="entry">
              <Loading label={t('loading')} />
            </div>
          }
        >
          {path === '/start' ? <FirstSite t={t} /> : <FirstSetup t={t} />}
        </Suspense>
      </SessionContext.Provider>
    )
  if (!chosen && standalone && !forbidden)
    return (
      <SessionContext.Provider value={common}>
        <AccountLayout>{screen}</AccountLayout>
        <ClosureToast />
        <HandoverWindow />
      </SessionContext.Provider>
    )
  if (!chosen || forbidden) return unavailable()
  function unavailable() {
    const funds = connectFunds(location.pathname, location.searchStr)
    const signOut = () => {
      feed.signOut(data.identity.session)
    }
    const empty = !data.sites.length
    return (
      <main className="entry" id="main" tabIndex={-1}>
        <div className="entry-wrap">
          <Brand home={() => go('/dashboard')} />
          <Panel>
            <Notice
              title={t(funds ? 'connectFundsUnavailable' : empty ? 'noSites' : 'notAvailable')}
              description={
                funds
                  ? t('connectFundsAccount', { name: data.identity.name })
                  : t(empty ? 'noAccess' : 'wrongTarget')
              }
            />
            <div className="toolbar">
              {funds && (
                <Button variant="primary" onClick={signOut}>
                  {t('cnSwitchAccount')}
                </Button>
              )}
              <Button
                variant={funds ? 'plain' : 'primary'}
                icon="dashboard"
                onClick={() => go('/dashboard')}
              >
                {t('dashboard')}
              </Button>
              {empty && data.directory?.operator && capabilities.data && !capabilities.data.demo && (
                <Button icon="monitor" href={href('/betreiber')} onClick={() => go('/betreiber')}>
                  {t('adArea')}
                </Button>
              )}
              {empty && data.directory?.tools?.length ? (
                <Button icon="tools" onClick={() => go('/tools')}>
                  {t('tools')}
                </Button>
              ) : null}
              {!funds && <Button onClick={signOut}>{t('signOut')}</Button>}
            </div>
          </Panel>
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
      <Layout>
        <ArchivedSite />
        {screen}
      </Layout>
      <ClosureToast />
      <HandoverWindow />
      <ConnectHost />
    </PageContext.Provider>
  )
}
function App() {
  const state = useSyncExternalStore(feed.subscribe, feed.getSnapshot)
  const shell = useShell(state.phase === 'ready' ? state.data : undefined)
  const { t } = shell
  const words = useMemo(() => sharedWords(t), [t])
  return (
    <SharedWordsProvider value={words}>
      <View state={state} shell={shell} />
    </SharedWordsProvider>
  )
}
const enter = (place: EntryPlace, replace = false, request?: string) => {
  // Keep Connect links through sign-in, signup and reloads. Only the form choice belongs in history.
  const keep = request && (place === '/' || place === '/signup' || place === '/forgot')
  const href = keep ? request : place
  const state = keep && place !== '/' ? { connectEntry: place } : undefined
  if (replace) router.history.replace(href, state)
  else router.history.push(href, state)
}
function View({ state, shell }: { state: ReturnType<typeof feed.getSnapshot>; shell: Shell }) {
  const { t } = shell
  const { pathname: path, searchStr } = useLocation()
  const step = useLocation({
    select: ({ state }) => {
      const entry = 'connectEntry' in state ? state.connectEntry : undefined
      return entry === '/signup' || entry === '/forgot' ? entry : undefined
    },
  })
  useLayoutEffect(() => addressStore.clear(), [state.generation])
  useEffect(() => {
    if (state.phase === 'login') visits.current++
  }, [state.phase])
  const version = useSyncExternalStore(invitationLink.subscribe, invitationLink.getVersion)
  const resetVersion = useSyncExternalStore(resetLink.subscribe, resetLink.getVersion)
  const emailVersion = useSyncExternalStore(emailLink.subscribe, emailLink.getVersion)
  // The pages for visitors end with the session.
  const visitor = path === '/signup' || path === '/forgot'
  useLayoutEffect(() => {
    if (visitor && state.phase === 'ready') router.history.replace('/')
  }, [visitor, state.phase])
  const oauthVersion = useSyncExternalStore(oauthConsentLink.subscribe, oauthConsentLink.getVersion)
  useLayoutEffect(() => {
    if (path !== '/invite') invitationLink.clear()
    if (path !== '/reset') resetLink.clear()
    if (path !== '/email') emailLink.clear()
    if (path !== '/oauth/consent') oauthConsentLink.clear()
    if (path === '/invite') document.title = t('orgInvitation') + ' · Crawl Foundry'
    else if (path === '/reset') document.title = t('rsTitle') + ' · Crawl Foundry'
    else if (path === '/email') document.title = t('emTitle') + ' · Crawl Foundry'
    else if (path === '/oauth/consent') document.title = t('oauthTitle') + ' · Crawl Foundry'
    else if (connectRequest(path)) document.title = t('cnAsk') + ' · Crawl Foundry'
  }, [path, t])
  if (path === '/oauth/consent' && state.phase === 'ready')
    return (
      <Suspense fallback={<Loading label={t('loading')} />}>
        <ConsentPage
          key={oauthVersion}
          t={t}
          version={oauthVersion}
          shell={shell}
          token={oauthConsentLink.read()}
          feed={feed}
          session={state.data.identity.session}
          person={state.data.identity.name}
          generation={state.generation}
        />
      </Suspense>
    )
  const asked = connectRequest(path)
  const target = asked ? path : connectFunds(path, searchStr)
  const entry = target && step ? step : path
  if (asked && state.phase === 'ready')
    return (
      <Suspense fallback={<Loading label={t('loading')} />}>
        <ConnectRequest key={asked} id={asked} shell={shell} t={t} feed={feed} data={state.data} />
      </Suspense>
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
  if (path === '/reset' && (state.phase === 'login' || state.phase === 'ready'))
    return (
      <Suspense fallback={<Loading label={t('loading')} />}>
        <PasswordReset key={resetVersion} shell={shell} token={resetLink.read()} t={t} feed={feed} />
      </Suspense>
    )
  if (path === '/email' && (state.phase === 'login' || state.phase === 'ready'))
    return (
      <Suspense fallback={<Loading label={t('loading')} />}>
        <EmailConfirmation
          key={emailVersion}
          shell={shell}
          token={emailLink.read()}
          t={t}
          feed={feed}
          session={state.phase === 'ready'}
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
      return (
        <SignIn
          shell={shell}
          feed={feed}
          place={entryPlaces.find((place) => place === entry) ?? '/'}
          go={target ? (place, replace) => enter(place, replace, target) : enter}
          entered={(next) => {
            if (target && next !== '/setup') router.history.replace(target)
            else if (next || visitor) router.history.replace(next ?? '/')
          }}
        />
      )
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
        <>
          <Personal
            key={state.generation}
            shell={shell}
            data={state.data}
            generation={state.generation}
            connected={state.connected}
          />
          <SpareCodes t={t} />
        </>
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
function RouterFailure() {
  const { t } = useShell()
  return <PageError t={t} />
}
const router = createRouter({
  defaultErrorComponent: RouterFailure,
  ...{ routeTree, history: createBrowserHistory(), defaultPreload: false },
  // The router would go to the top after every change of the address (page-place.ts).
  scrollRestoration: () => false,
})
const root = document.getElementById('root')
// Public links render on their own: no session, no router, no live data.
const PublicReport = lazy(() => import('./public-report.tsx').then((m) => ({ default: m.PublicReport })))
const GithubShare = lazy(() => import('./github-share.tsx').then((m) => ({ default: m.GithubShare })))
const Public = /^\/r\/[A-Za-z0-9_-]{12}$/.test(window.location.pathname)
  ? PublicReport
  : window.location.pathname === '/github/share'
    ? GithubShare
    : null
function start() {
  if (!root) return
  if (Public) {
    createRoot(root).render(
      <Suspense fallback={null}>
        <Public />
        <HintLayer />
      </Suspense>,
    )
    return
  }
  keepPlaces(router)
  loadScreen(window.location.pathname)
  // Before the first text, so a head is measured in its own font.
  document.fonts.load('1em Geist').catch(() => undefined)
  const page = createRoot(root)
  loadAnyLanguage(chosenLocale()).then(
    () =>
      page.render(
        <QueryClientProvider client={queries}>
          <RouterProvider router={router} />
          <HintLayer />
        </QueryClientProvider>,
      ),
    (error: unknown) => {
      page.render(<LanguageMissing />)
      reportError(error)
    },
  )
}
start()
