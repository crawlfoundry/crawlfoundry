import { authorizeTexts } from './text-drafts.ts'
import type { Query, QueryClient } from '@tanstack/react-query'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import { Signal, type Version } from '@crawlfoundry/contracts/access'
import { api, RequestError } from './api.ts'
import { keepAuthorizedDrafts } from './draft.ts'
import { chosenLocale, loadLanguage } from './language.ts'

type LiveState =
  | { phase: 'loading' | 'login' | 'error'; error?: unknown; generation: number }
  | { phase: 'ready'; data: Dashboard; generation: number; connected: boolean }

const refused = (error: unknown, ...codes: RequestError['code'][]) =>
  error instanceof RequestError && codes.includes(error.code)
const outdated = ({ state }: Query) => state.isInvalidated
const failed = ({ state }: Query) => state.status === 'error'
const filled = ({ state }: Query) => state.data !== undefined

function scopeKey(session: string, versions: Version[], orgAccess?: string) {
  return JSON.stringify([session, orgAccess, versions.map((v) => [v.workspaceId, v.accessRevision])])
}

// Results whose key does not carry the revision of the website. A newer one reads them again in
// place, so the page keeps its rows until the new ones arrive. Offers and previews of a price
// are left out: an open purchase keeps the terms the person is reading.
const results = new Set<unknown>([
  'rankings',
  'dv-modules',
  'dv-comparison',
  'dv-status',
  'dv-trends',
  'dv-list',
  'target-lists',
  'competitor-figures',
  'competitor-gaps',
  'ca-opened',
  'supplied',
  'supplied-orders',
])

// What the person may see and do. Modules and other settings of the installation are left out:
// the server refuses whatever they turn off.
const rights = ({ sites, directory }: Dashboard) => [
  ...sites.map((s) => [s.organizationId, s.workspaceId].join()),
  ...(directory?.organizations ?? []).map((o) =>
    [o.organizationId, o.role, o.level, o.scope, o.billing].join(),
  ),
  ...(directory?.operator ? ['operator'] : []),
]
function narrowed(before: Dashboard, after: Dashboard) {
  const kept = new Set(rights(after))
  return rights(before).some((right) => !kept.has(right))
}

export function liveDashboard(queries: QueryClient) {
  let state: LiveState = { phase: 'loading', generation: 0 }
  let signedIn = false
  let stream: EventSource | undefined
  let fallback: number | undefined
  let timeout: number | undefined
  let scheduled: number | undefined
  let reading = false
  let sequence = 0
  let generation = 0
  let active = false
  let connected = false
  let authorization: string | undefined
  let requiredOrgRevision: string | undefined
  let holds = 0
  let owned = 0
  let limit: number | undefined
  const waiting: (() => void)[] = []
  // A rejected feature read first re-reads the session once; only the session
  // read itself or a repeated rejection shows the login.
  let recheckedAt = 0
  const latest = new Map<string, number>()
  const listeners = new Set<() => void>()
  const emit = (next: LiveState) => {
    if (next.phase === 'ready') {
      signedIn = true
      authorizeTexts(next.data.identity.subject, next.data.sites)
      keepAuthorizedDrafts(next.data)
    }
    if (next.phase === 'login') keepAuthorizedDrafts()
    state = next
    for (const listener of listeners) listener()
  }
  function disconnect() {
    stream?.close()
    stream = undefined
    connected = false
    window.clearInterval(fallback)
    window.clearTimeout(timeout)
    window.clearTimeout(scheduled)
    scheduled = undefined
    reading = false
    fallback = undefined
  }
  function clear(phase: 'loading' | 'login' | 'error', error?: unknown) {
    disconnect()
    sequence++
    generation++
    authorization = undefined
    requiredOrgRevision = undefined
    latest.clear()
    queries.clear()
    settle()
    emit({ phase, generation, error })
  }
  function confirm() {
    window.clearTimeout(timeout)
    timeout = window.setTimeout(() => {
      clear('error', new RequestError('network'))
      startFallback()
    }, 45000)
  }
  function startFallback() {
    if (fallback === undefined && active)
      fallback = window.setInterval(
        () => {
          if (!document.hidden) refresh()
        },
        3000 + Math.floor(Math.random() * 2000),
      )
  }
  function fail(error: unknown, session = false) {
    if (!session && standing() && refused(error, 'unauthorized', 'forbidden')) return renew()
    if (error instanceof RequestError && error.code === 'unauthorized') {
      if (!session && state.phase === 'ready' && Date.now() - recheckedAt > 15000) {
        recheckedAt = Date.now()
        restart()
        return
      }
      clear('login', signedIn ? error : undefined)
      return
    }
    clear('error', error)
    if (!(error instanceof RequestError && error.code === 'update')) startFallback()
  }
  const held = () => holds > 0 && state.phase === 'ready'
  // Give a short burst of revisions time to settle, then spread the reads across
  // tabs. Access changes, writes and focus checks bypass this timer.
  function schedule() {
    if (scheduled === undefined)
      scheduled = window.setTimeout(refresh, held() ? 5000 : 125 + Math.floor(Math.random() * 1250))
  }
  // A command of many requests changes the site with each of them. The page behind it
  // would reload every time and slow the command down, so it follows at a calmer pace.
  async function hold<T>(send: () => Promise<T>) {
    holds++
    try {
      return await send()
    } finally {
      holds--
      if (!holds && scheduled !== undefined) {
        window.clearTimeout(scheduled)
        scheduled = undefined
        schedule()
      }
    }
  }
  // A command of this page may change what its person may see. That ends the stream and every
  // read under the old authorization, like a change by somebody else, but the page stays while
  // the new one loads. Whatever was taken away leaves with it.
  async function own<T>(send: () => Promise<T>) {
    owned++
    try {
      return await send()
    } finally {
      if (active && state.phase === 'ready' && !document.hidden) await new Promise<void>(renew)
      owned--
    }
  }
  const standing = () => owned > 0 && state.phase === 'ready'
  // Without an answer in time the page empties, as after a change by somebody else.
  function renew(done?: () => void) {
    if (done) waiting.push(done)
    limit ??= window.setTimeout(restart, 5000)
    refresh()
  }
  function settle() {
    window.clearTimeout(limit)
    limit = undefined
    for (const done of waiting.splice(0)) done()
  }
  function hangUp() {
    stream?.close()
    stream = undefined
  }
  function adopt(before: Dashboard, data: Dashboard) {
    // The stream of the old authorization would still report its end.
    hangUp()
    if (narrowed(before, data)) {
      queries.clear()
      generation++
      emit({ phase: 'ready', generation, data, connected })
      return
    }
    queries.invalidateQueries({ refetchType: 'none' }).catch(() => undefined)
    emit({ phase: 'ready', generation, data, connected })
    // By now the page asks for everything that carries the new authorization in its key. What it
    // still shows from before is read again, and an answer that is refused takes its rows along.
    // A part that only shows its error keeps it, a new attempt would empty the page around it.
    window.setTimeout(() => {
      queries.removeQueries({ type: 'inactive', predicate: outdated })
      queries
        .refetchQueries({ type: 'active', predicate: (q) => outdated(q) && (filled(q) || !failed(q)) })
        .then(() => queries.resetQueries({ predicate: (q) => outdated(q) && filled(q) && failed(q) }))
        .catch(() => undefined)
    })
  }
  // Stop delayed reads before refreshing the dashboard. A module may
  // have been disabled without changing membership or session.
  function cancelOutdated() {
    queries
      .cancelQueries({
        predicate: ({ queryKey: key }) =>
          key[0] === 'feature' &&
          typeof key[2] === 'string' &&
          typeof key[4] === 'number' &&
          key[4] < (latest.get(key[2]) ?? -1),
      })
      .catch(() => undefined)
  }
  let leaving = false
  // A finished measurement shows on the open page without a reload.
  function follow(before: Dashboard['sites'], after: Dashboard['sites']) {
    const known = new Map<unknown, number>(before.map((v) => [v.workspaceId, v.revision]))
    const moved = new Set<unknown>(
      after
        .filter((v) => v.revision > (known.get(v.workspaceId) ?? v.revision))
        .map((v) => v.workspaceId),
    )
    if (moved.size)
      queries
        .invalidateQueries({
          predicate: ({ queryKey: key }) =>
            results.has(key[0]) && !key.includes('measure-price') && key.some((part) => moved.has(part)),
        })
        .catch(() => undefined)
  }
  // A browser choice made after this write belongs to the confirmed version.
  // Leave any newer default from another device in place.
  function applyAppearance(
    session: string,
    expected: string | null,
    appearance: Dashboard['appearance'],
  ) {
    if (
      state.phase === 'ready' &&
      state.data.identity.session === session &&
      (state.data.appearance?.version ?? null) === expected &&
      appearance
    )
      emit({ ...state, data: { ...state.data, appearance } })
    refresh()
  }
  function refresh() {
    window.clearTimeout(scheduled)
    scheduled = undefined
    if (!active || document.hidden) return
    cancelOutdated()
    reading = true
    const serial = ++sequence
    const expected = generation
    queries
      .fetchQuery({
        queryKey: ['dashboard', generation, serial],
        queryFn: async ({ signal }) => {
          const data = await api.dashboard(signal)
          // Without its file the page stays in the language it already shows.
          await loadLanguage(chosenLocale(data)).catch(() => undefined)
          return data
        },
        retry: false,
        gcTime: 0,
      })
      .then((data) => {
        if (!active || serial !== sequence || expected !== generation) return
        reading = false
        const signature = scopeKey(data.identity.session, data.sites, data.orgAccess)
        const before = state.phase === 'ready' ? state.data : undefined
        const changed = !!authorization && signature !== authorization
        if (changed && !(standing() && before?.identity.session === data.identity.session)) {
          restart()
          return
        }
        const orgChanged = requiredOrgRevision !== undefined && requiredOrgRevision !== data.orgRevision
        requiredOrgRevision = undefined
        if (orgChanged || data.sites.some((v) => v.revision < (latest.get(v.workspaceId) ?? 0))) {
          refresh()
          return
        }
        authorization = signature
        for (const v of data.sites) latest.set(v.workspaceId, v.revision)
        confirm()
        if (changed && before) adopt(before, data)
        else emit({ phase: 'ready', generation, data, connected })
        follow(before?.sites ?? [], data.sites)
        if (!stream) connect()
        settle()
      })
      .catch((error: unknown) => {
        if (serial !== sequence || !active) return
        // The own command went through while this read was on its way.
        if (standing() && refused(error, 'conflict')) schedule()
        else fail(error, true)
      })
  }
  function connect() {
    if (stream || !active || document.hidden) return
    const source = new EventSource('/api/v1/events')
    stream = source
    let opening = true
    source.onopen = () => {
      if (stream !== source) return
      connected = true
      window.clearInterval(fallback)
      fallback = undefined
      if (!opening) refresh()
      opening = false
    }
    source.onmessage = (event) => {
      if (stream !== source) return
      let data: unknown
      try {
        data = JSON.parse(String(event.data))
      } catch {
        fail(new RequestError('proxy'))
        return
      }
      const eventData = Signal.safeParse(data)
      if (!eventData.success) {
        fail(new RequestError('proxy'))
        return
      }
      const notice = eventData.data
      if (notice.type === 'revoked') {
        if (leaving) return
        if (standing()) {
          hangUp()
          return renew()
        }
        clear('loading')
        refresh()
        return
      }
      const fingerprint = scopeKey(notice.session, notice.versions, notice.orgAccess)
      if (authorization && fingerprint !== authorization) {
        if (standing()) {
          hangUp()
          return renew()
        }
        restart()
        return
      }
      authorization = fingerprint
      confirm()
      // A lost worker cannot publish its expiry. Even a delayed positive
      // response must be superseded on the next authorized heartbeat.
      const recheckWorker = state.phase === 'ready' && state.data.sites.some((site) => site.httpReady)
      if (
        notice.versions.some((v) => v.revision > (latest.get(v.workspaceId) ?? -1)) ||
        state.phase !== 'ready' ||
        state.data.orgRevision !== notice.orgRevision ||
        recheckWorker
      ) {
        for (const v of notice.versions)
          latest.set(v.workspaceId, Math.max(v.revision, latest.get(v.workspaceId) ?? -1))
        // On hold the next refresh is seconds away. A read stopped now would leave its
        // part of the page empty until then, so the refresh stops it instead.
        if (!held()) cancelOutdated()
        // An in-flight read may already include the new result. Validate
        // all advertised revisions before committing it to the screen.
        if (reading && recheckWorker) refresh()
        else if (reading) requiredOrgRevision = notice.orgRevision
        else schedule()
      } else if (!state.connected) emit({ ...state, connected: true })
    }
    source.onerror = () => {
      if (stream !== source) return
      connected = false
      if (source.readyState === EventSource.CLOSED) {
        source.close()
        stream = undefined
      }
      if (state.phase === 'ready') emit({ ...state, connected: false })
      startFallback()
      schedule()
    }
  }
  function restart() {
    clear('loading')
    if (!active || document.hidden) return
    connect()
    refresh()
  }
  // Leaving the page drops everything. A hidden tab only pauses the stream
  // and keeps the screen, so a background tab never falls back to the start
  // screen and simply re-validates when it is shown again.
  function hidden(event: Event) {
    // A page the browser discards needs no cleaning. One kept for the back button does.
    if (event instanceof PageTransitionEvent && !event.persisted) return
    document.documentElement.dataset.hidden = 'true'
    clear('loading')
  }
  function pause() {
    disconnect()
    if (state.phase === 'ready') emit({ ...state, connected: false })
  }
  function resume() {
    delete document.documentElement.dataset.hidden
    if (state.phase !== 'ready') {
      restart()
      return
    }
    connect()
    refresh()
  }
  const visibility = () => (document.hidden ? pause() : resume())
  // A missed visibility event must not leave the start screen standing.
  const focus = () => {
    if (state.phase === 'ready') refresh()
    else if (state.phase === 'loading' && !document.hidden) restart()
  }
  function subscribe(listener: () => void) {
    listeners.add(listener)
    if (!active) {
      active = true
      document.addEventListener('visibilitychange', visibility)
      window.addEventListener('pagehide', hidden)
      window.addEventListener('pageshow', resume)
      window.addEventListener('focus', focus)
      restart()
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        active = false
        clear('loading')
        document.removeEventListener('visibilitychange', visibility)
        window.removeEventListener('pagehide', hidden)
        window.removeEventListener('pageshow', resume)
        window.removeEventListener('focus', focus)
      }
    }
  }
  // After confirmed logout, clear the session without reopening the protected feed.
  const signedOut = () => {
    signedIn = false
    authorizeTexts('', [])
    clear('login')
  }
  // The stream can report the ended session before the answer arrives. Nobody asks again then.
  function signOut(session: string, done?: () => void) {
    leaving = true
    api
      .logout(session)
      .then(signedOut)
      .finally(() => {
        leaving = false
        done?.()
      })
      .catch(fail)
  }
  return {
    getSnapshot: () => state,
    subscribe,
    applyAppearance,
    refresh,
    hold,
    own,
    restart,
    signOut,
    fail,
  }
}
export type Feed = ReturnType<typeof liveDashboard>
