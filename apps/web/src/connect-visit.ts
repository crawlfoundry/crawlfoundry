import { useSyncExternalStore } from 'react'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { GoogleProvider } from '@crawlfoundry/contracts/google'
import type { Provider } from '@crawlfoundry/contracts/sources'
import { routes, searchSchema, usePage, type Search } from './context.ts'
import { isSiteSetup, setupWords, type SiteSetupWord } from './setup-words.ts'

// Connecting a service opens one window over every view. Google and Bing leave the app for the
// sign-in. This remembers where somebody started, so the window opens again over the same view,
// also after a reload. The server only returns to the overview and says what the provider
// answered. No keys, no names, no properties.
const key = 'connect-visit'
const Visit = z.strictObject({
  person: z.string(),
  // The website that gets connected. Without one the window asks first.
  site: WorkspaceId.optional(),
  service: z.enum(setupWords.website),
  // The Google service somebody asked for. The other one is offered beside it.
  provider: GoogleProvider,
  // A connected source gets a new access and keeps its data.
  change: z.boolean(),
  // The trial sign-in of the operator. Its window stands in the admin area.
  probe: z.boolean(),
  path: z.enum(routes),
  search: searchSchema,
  // On the way to the provider.
  away: z.boolean(),
  answer: searchSchema.pick({ google: true, bing: true, missing: true, reason: true }).optional(),
})
export type ConnectVisit = z.infer<typeof Visit>
export type SignInAnswer = NonNullable<ConnectVisit['answer']>

let visit: ConnectVisit | undefined
const listeners = new Set<() => void>()
function set(next: ConnectVisit | undefined) {
  if (next === visit) return
  visit = next
  try {
    if (next) sessionStorage.setItem(key, JSON.stringify(next))
    else sessionStorage.removeItem(key)
  } catch {
    // Without storage the window works until the page is left.
  }
  for (const listener of listeners) listener()
}
// The back button on the page of the provider leads here without an answer. The window then
// stays closed instead of sending somebody straight back.
export function rememberedVisit(raw: string | null, answered: boolean) {
  if (!raw) return undefined
  try {
    const found = Visit.safeParse(JSON.parse(raw)).data
    return found?.away && !answered ? undefined : found
  } catch {
    return undefined
  }
}
try {
  const { searchParams } = new URL(window.location.href)
  const answered = searchParams.has('google') || searchParams.has('bing')
  visit = rememberedVisit(sessionStorage.getItem(key), answered)
} catch {
  visit = undefined
}

type Place = { person: string; site: WorkspaceId } & Pick<ConnectVisit, 'path' | 'search'>
// Where an answer belongs. A sign-in that this tab did not start stays on the view the server
// chose.
export function answeredVisit(
  started: ConnectVisit | undefined,
  answer: SignInAnswer,
  here: Place,
): ConnectVisit | undefined {
  const returned =
    here.path === '/uebersicht' || (here.path === '/einstellungen' && here.search.s === 'connections')
  if (started?.person === here.person && (!returned || started.site === here.site)) {
    // The address keeps the answer until the view it belongs to is loaded.
    const known = !started.away && JSON.stringify(started.answer) === JSON.stringify(answer)
    return known ? started : { ...started, away: false, answer }
  }
  if (!returned) return undefined
  const { tab, s } = here.search
  return {
    ...here,
    service: answer.bing ? 'bing' : 'google',
    provider: tab === 'besucher' ? 'ga4' : 'gsc',
    change: false,
    probe: false,
    search: { site: here.site, tab, s },
    away: false,
    answer,
  }
}
export function arrive(answer: SignInAnswer, here: Place) {
  const next = answeredVisit(visit, answer, here)
  set(next)
  return next
}
// `now` names what the sign-in is for, so the way back opens at that place.
export function leaveForProvider(now: Partial<Pick<ConnectVisit, 'provider' | 'change'>> = {}) {
  if (visit) set({ ...visit, ...now, answer: undefined, away: true })
}
// Back from the setup of the operator, the website goes on where it was.
export function resumeVisit(paused: ConnectVisit) {
  set({ ...paused, probe: false, away: false, answer: undefined })
}
export const closeVisit = () => set(undefined)
export const currentVisit = () => visit
// The operator signs in once to prove the access of the installation.
export function startProbe(service: 'google' | 'bing', { person, site, path, search }: Place) {
  set({
    ...{ person, site, service, provider: 'gsc', change: false, probe: true },
    ...{ path, search: withoutAnswer(search), away: true },
  })
}

export function useConnectVisit() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => visit,
  )
}

// The settings of a website and of an organization name the open window in their address.
export const addressed = (path: string, search: Search) =>
  (path === '/einstellungen' || path === '/org/einstellungen') && search.s === 'connections'
// The window that belongs to a connected source.
export function windowOf(provider: Provider): [SiteSetupWord, ConnectOptions?] {
  if (provider === 'gsc' || provider === 'ga4') return ['google', { provider }]
  return [provider === 'tracking' ? 'visitors' : provider]
}
export type ConnectOptions = {
  // Another website than the one of this view. null: the window asks which one.
  site?: WorkspaceId | null
  provider?: GoogleProvider
  change?: boolean
}
// The one way to connect a service, from every view.
export function useConnect() {
  const { data, site, path, search, go } = usePage()
  return (
    service: SiteSetupWord,
    { site: other = site.workspaceId, provider = 'gsc', change = false }: ConnectOptions = {},
  ) => {
    const target = other ?? undefined
    const named = addressed(path, search)
    const next: Search = {
      ...withoutAnswer(search),
      ...(named && { setup: service }),
      ...(path === '/org/einstellungen' && { site: target }),
    }
    set({
      ...{ person: data.identity.subject, site: target, service, provider, change, probe: false },
      ...{ path, search: next, away: false },
    })
    if (named) go(path, next, true)
  }
}
// What the open window goes on with, once somebody chose the website or the service.
export function useChoose() {
  const { path, search, go } = usePage()
  return (next: Partial<Pick<ConnectVisit, 'site' | 'service' | 'provider'>>) => {
    if (!visit) return
    const { site, service } = { ...visit, ...next }
    set({ ...visit, ...next })
    if (!setupOf(path, search)) return
    const org = path === '/org/einstellungen' && { site }
    go(path, { ...search, setup: service, ...org }, true)
  }
}
// Whoever opens the address of a window gets it over the same view.
export function openAddressed(
  { person, site, path, search }: Omit<Place, 'site'> & { site: WorkspaceId | undefined },
  service: SiteSetupWord,
) {
  set({
    ...{ person, site, service, provider: 'gsc', change: false, probe: false },
    ...{ path, search, away: false },
  })
}
export const setupOf = (path: string, search: Search) =>
  addressed(path, search) && isSiteSetup(search.setup) ? search.setup : undefined
export const withoutAnswer = (search: Search): Search => ({
  ...search,
  google: undefined,
  bing: undefined,
  missing: undefined,
  reason: undefined,
})
