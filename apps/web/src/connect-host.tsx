import { Suspense, useEffect, useLayoutEffect } from 'react'
import {
  addressed,
  arrive,
  closeVisit,
  currentVisit,
  openAddressed,
  resumeVisit,
  setupOf,
  useChoose,
  useConnectVisit,
  withoutAnswer,
  type ConnectVisit,
} from './connect-visit.ts'
import { usePage } from './context.ts'
import { InSite } from './in-site.tsx'
import type { AccessSetUp } from './instance-providers.tsx'
import { screenModule } from './screen-module.tsx'
import { SiteNotice, type SiteWindow } from './site-parts.tsx'
import type { SiteQuestion } from './site-question.tsx'
import { isSourceKind, sourceNames } from './source-link.ts'

const Google = screenModule<SiteWindow>(() => import('./google-guide.tsx').then((m) => m.GoogleGuide))
const Bing = screenModule<SiteWindow>(() => import('./bing-guide.tsx').then((m) => m.BingGuide))
const Visitors = screenModule<SiteWindow>(() =>
  import('./visitors-guide.tsx').then((m) => m.VisitorsGuide),
)
const Access = screenModule<Parameters<typeof AccessSetUp>[0]>(() =>
  import('./instance-providers.tsx').then((m) => m.AccessSetUp),
)
const Question = screenModule<Parameters<typeof SiteQuestion>[0]>(() =>
  import('./site-question.tsx').then((m) => m.SiteQuestion),
)

// What the question for the website is about.
function about({ service, provider }: ConnectVisit, visitors: string) {
  if (service === 'bing') return { service, name: 'Bing' } as const
  if (service === 'google' && provider === 'gsc')
    return { service: 'gsc', name: 'Google Search Console' } as const
  const name = isSourceKind(service)
    ? sourceNames[service]
    : service === 'google'
      ? 'Google Analytics'
      : visitors
  return { service: 'analytics', name } as const
}

// The window that connects a service lies over every view. It takes the answer of a sign-in
// from the address once, goes back to where somebody started and opens there. In the settings
// for connections the address names the open window.
export function ConnectHost() {
  const { data, site, path, search, go, t } = usePage()
  const choose = useChoose()
  const visit = useConnectVisit()
  const person = data.identity.subject
  const { google, bing, missing, reason } = search
  const answered = !!google || !!bing
  useLayoutEffect(() => {
    if (!google && !bing) return
    const here = { person, site: site.workspaceId, path, search }
    const next = arrive({ google, bing, missing, reason }, here)
    if (next) go(next.path, next.search, true)
    else go(path, withoutAnswer(search), true)
  }, [google, bing, missing, reason, person, site.workspaceId, path, search, go])

  const word = setupOf(path, search)
  const named = addressed(path, search)
  const place =
    path === '/org/einstellungen'
      ? data.sites.find((row) => row.workspaceId === search.site)?.workspaceId
      : site.workspaceId
  useLayoutEffect(() => {
    if (answered || !word) return
    const known = currentVisit()
    if (known?.person === person && known.service === word && known.site === place) return
    openAddressed({ person, site: place, path, search }, word)
    // Only another address opens another window. What happens inside it leaves the rest alone.
  }, [answered, word, place, person])

  // Leaving the view leaves the window, also when the browser brings this page back from its
  // memory instead of loading it. Where the address names the window, it decides.
  useEffect(() => {
    if (named) return
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) closeVisit()
    }
    window.addEventListener('popstate', closeVisit)
    window.addEventListener('pageshow', restored)
    return () => {
      window.removeEventListener('popstate', closeVisit)
      window.removeEventListener('pageshow', restored)
    }
  }, [named])
  // An address opened by hand leads to another view, and the window stays behind.
  const elsewhere =
    !answered &&
    visit !== undefined &&
    (visit.path !== path ||
      visit.search.tab !== search.tab ||
      visit.search.s !== search.s ||
      (!named && visit.search.site !== search.site))
  useEffect(() => {
    if (elsewhere) closeVisit()
  }, [elsewhere])
  if (!visit || answered || elsewhere || visit.person !== person || (named && !word)) return null

  // The button that opened the window is gone after a sign-in and after connecting.
  const close = (done: boolean) => {
    closeVisit()
    if (named) {
      const rest = path === '/org/einstellungen' ? { ...search, site: undefined } : search
      go(path, { ...rest, setup: undefined }, true)
    }
    requestAnimationFrame(() => {
      if (done || document.activeElement === document.body)
        document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
    })
  }
  const { service, site: wanted } = visit
  if (visit.probe && (service === 'google' || service === 'bing'))
    // The admin area shows this window itself.
    return path === '/betreiber' ? null : (
      <Suspense fallback={null}>
        <Access t={t} word={service} close={() => resumeVisit(visit)} />
      </Suspense>
    )
  if (!wanted) {
    const organization = data.directory?.organizations.find(
      (row) => row.organizationId === (search.org ?? site.organizationId),
    )
    return organization ? (
      <Suspense fallback={null}>
        <Question
          t={t}
          {...about(visit, t('gsVisitorsName'))}
          broken={visit.change}
          organization={organization}
          choose={(next) => choose({ site: next })}
          close={() => close(false)}
        />
      </Suspense>
    ) : null
  }
  const target = data.sites.find((row) => row.workspaceId === wanted)
  if (!target?.canManage)
    return (
      <SiteNotice
        name={target?.domain ?? t('gsUnknown')}
        icon="shield"
        state="late"
        title={t('gsNoRight')}
        why={t('gsNoRightWhy')}
        close={() => close(false)}
      />
    )
  const Shown = service === 'google' ? Google : service === 'bing' ? Bing : Visitors
  return (
    <InSite site={target}>
      <Suspense fallback={null}>
        <Shown key={target.workspaceId} t={t} visit={visit} close={close} />
      </Suspense>
    </InSite>
  )
}
