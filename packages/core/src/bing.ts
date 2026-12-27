import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  BingConnection,
  BingDay,
  BingLinks,
  BingLogin,
  BingReport,
  BingRows,
  BingStart,
  BingWeek,
  type BingOutcome,
  type BingRowKind,
} from '@crawlfoundry/contracts/bing'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { SignInReason } from '@crawlfoundry/contracts/provider-settings'
import {
  accountContext,
  callbackFor,
  revisionFor,
  signInState,
  denied,
  signInFailure,
  exchangeResult,
} from './sign-in.ts'
import {
  bing as stored,
  google,
  providerSettings,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { digest } from './access.ts'
import { bingPeriod } from './bing-period.ts'
import { Fault, ProviderError } from './fault.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { bingAuth, bingReport, bingSite, type BingApp } from './providers/bing-webmaster.ts'
import { transportFor, type Transport } from './providers/provider-http.ts'
import { manage, openSealed, problem, seal } from './sources.ts'

const feature = 'googleSearch'
export type BingService = ReturnType<typeof bingService>
// The own website at Bing. A person signs in at Bing, everybody else reads what was stored.
export function bingService(
  db: Database,
  origin: string,
  key: Buffer,
  options: { app: () => BingApp | undefined; send?: Transport | undefined },
) {
  const network = (authorize: () => Promise<boolean>) => transportFor(authorize, 20000)(options.send)
  // Asked after access, so nobody learns from outside what this installation uses.
  function login() {
    const app = options.app()
    if (!app) throw new Fault('unavailable')
    const callback = callbackFor('bing', origin)
    const auth = bingAuth(app, callback)
    const context = (org: string, account: string) => accountContext(org, account, 'bing', app.clientId)
    return {
      ...auth,
      clientId: app.clientId,
      revision: revisionFor(key, 'bing', callback, app),
      seal: (org: string, account: string, refresh: string) => seal(key, refresh, context(org, account)),
      open(org: string, account: string, sealed: string) {
        try {
          return openSealed(key, sealed, context(org, account))
        } catch {
          // Sealed for another client of the operator.
          throw new ProviderError('access')
        }
      },
    }
  }
  const manages = (actor: Principal, site: WorkspaceId) => () =>
    moduleCommand(feature, db, actor, site, manage).then(
      () => true,
      () => false,
    )
  const read = (actor: Principal, site: WorkspaceId) =>
    moduleQuery(feature, db, actor, site, BingConnection, async (tx, s) => ({
      ...{ workspaceId: site, configured: !!options.app() },
      ...(await stored.state(tx, s)),
    }))

  type Task = { org: string; domain: string; account: string; sealed: string; address: string }
  const report = (send: Transport, auth: ReturnType<typeof login>, task: Task) =>
    Promise.resolve()
      .then(() => auth.access(send, auth.open(task.org, task.account, task.sealed)))
      .then((token) => bingReport(send, token, task.address, task.domain))
      .catch(problem)
  async function refresh(actor: Principal, site: WorkspaceId) {
    const { task, org, domain, auth } = await moduleCommand(feature, db, actor, site, async (tx, s) => ({
      ...{ org: s.org, domain: s.domain, task: await stored.open(tx, s), auth: login() },
    }))
    if (task.status === 'wait') throw new Fault('rate_limited', { retryAfter: task.seconds })
    if (task.status !== 'open') return read(actor, site)
    const send = network(() =>
      moduleQuery(feature, db, actor, site, z.boolean(), (tx, s) =>
        stored.held(tx, s, task.lease),
      ).catch(() => false),
    )
    const answer = await report(send, auth, { ...task, org, domain })
    await moduleCommand(feature, db, actor, site, (tx, s) => stored.close(tx, s, task.lease, answer))
    return read(actor, site)
  }

  // One step of the daily fetch. False when nothing is due.
  async function work(signal: AbortSignal) {
    if (signal.aborted || !options.app()) return false
    const task = await stored.take(db)
    if (!task) return false
    const send = network(async () => !signal.aborted && (await stored.active(db, task)))
    const answer = await report(send, login(), task)
    // A stopped process stores nothing. Its lease ends by itself and the website stays due.
    if (signal.aborted) return false
    await stored.finish(db, task, answer)
    return true
  }

  // Reads through a stored sign-in of the organization, if one of them covers this website.
  async function connect(actor: Principal, site: WorkspaceId) {
    const { org, domain, logins, auth } = await moduleCommand(
      feature,
      db,
      actor,
      site,
      async (tx, s) => ({
        ...{ org: s.org, domain: s.domain, logins: await stored.usable(tx, s), auth: login() },
      }),
    )
    const send = network(manages(actor, site))
    for (const { id, sealed } of logins) {
      // A withdrawn sign-in does not keep the next one from being tried.
      const address = await Promise.resolve()
        .then(() => auth.access(send, auth.open(org, id, sealed)))
        .then((token) => bingSite(send, token, domain))
        .catch(() => null)
      if (!address) continue
      await moduleCommand(feature, db, actor, site, (tx, s) => stored.link(tx, s, id, address))
      return refresh(actor, site)
    }
    return read(actor, site)
  }

  async function begin(actor: Principal, site: WorkspaceId, raw: BingLogin) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const { shared } = BingLogin.parse(raw)
    const { auth, state } = await moduleCommand(feature, db, actor, site, async (tx, s) => {
      await manage(tx, s)
      // Signing in again repairs every website that reads with the own sign-in of this one.
      const renew = (await stored.usable(tx, s)).find(({ own, current }) => own && current)?.id
      const provider = 'bing' as const
      const request = renew ? { provider, renew } : { provider, label: 'Bing', shared }
      const auth = login()
      const state = signInState(auth.revision)
      await google.begin(tx, s, request, digest(state))
      return { auth, state }
    })
    return BingStart.parse({ url: auth.start(state) })
  }
  async function finish(
    actor: Principal,
    state: string,
    code: string | null,
    errorCode: string | null = null,
  ): Promise<{ site: WorkspaceId; outcome: BingOutcome; reason?: SignInReason }> {
    if (actor.kind !== 'session' || !/^[a-zA-Z0-9_-]{43}$/.test(state)) throw new Fault('forbidden')
    // Burn the state before leaving the installation, including cancellations.
    const pending = await db.write(actor, (tx) => google.finish(tx, digest(state)))
    if (pending?.provider !== 'bing') throw new Fault('forbidden')
    const { site, org, stamp, renews } = pending
    const auth = login()
    if (signInState(auth.revision, state) !== state) throw new Fault('forbidden')
    const record = (reason: SignInReason | null, part?: 'answer') =>
      db.write(actor, (tx) => exchangeResult(tx, auth.revision, digest(state), reason, part))
    if (!code || !/^[!-~]{1,4096}$/.test(code)) {
      const reason = SignInReason.parse(denied(errorCode, null, false))
      await record(reason, 'answer')
      return { site, outcome: reason === 'cancelled' ? 'cancelled' : 'failed', reason }
    }
    const restricted = { ...actor, expectedAccess: stamp }
    const { domain } = await moduleCommand(feature, db, restricted, site, manage)
    const send = network(manages(restricted, site))
    let grant: Awaited<ReturnType<typeof auth.complete>>
    try {
      grant = await auth.complete(send, code)
    } catch (error) {
      const reason = SignInReason.parse(signInFailure(error))
      await record(reason)
      return { site, outcome: 'failed', reason }
    }
    const { refresh } = grant
    let address: string | null
    try {
      address = await bingSite(send, grant.access, domain)
    } catch {
      await record(null)
      return { site, outcome: 'failed', reason: 'unavailable' }
    }
    // A sign-in without this website is of no use here and is not kept.
    if (!address) {
      await record(null)
      return { site, outcome: 'missing' }
    }
    const place = address
    const account = renews ?? randomUUID()
    const sealed = auth.seal(org, account, refresh)
    await moduleCommand(feature, db, restricted, site, async (tx, s) => {
      await manage(tx, s)
      if (s.org !== org) throw new Fault('forbidden')
      await exchangeResult(tx, auth.revision, digest(state), null)
      const store = renews ? google.renew : google.register
      await store(tx, s, 'bing', account, digest(state), sealed)
      await providerSettings.bindClient(tx, account, 'bing', sealed, auth.clientId)
      await stored.link(tx, s, account, place)
    })
    return { site, outcome: 'connected' }
  }
  const disconnect = (actor: Principal, site: WorkspaceId) =>
    moduleCommand(feature, db, actor, site, stored.leave)

  const days = (actor: Principal, site: WorkspaceId, from: string, to: string) =>
    moduleQuery(feature, db, actor, site, z.array(BingDay), (tx, s) => stored.days(tx, s, from, to))
  type Part = Parameters<typeof stored.links>[2]
  const rows = (actor: Principal, site: WorkspaceId, kind: BingRowKind, weeks: number, part: Part) =>
    moduleQuery(feature, db, actor, site, BingRows, (tx, s) => stored.rows(tx, s, kind, weeks, part))
  // Totals, course and index of one period, in whole weeks up to the last day with values.
  const summary = (actor: Principal, site: WorkspaceId, weeks: number) =>
    moduleQuery(feature, db, actor, site, BingReport, async (tx, s) => {
      const { connection } = await stored.state(tx, s)
      if (!connection?.from || !connection.to) return { workspaceId: site, course: null, index: null }
      const start = shiftDay(connection.to, 1 - weeks * 14)
      const found = await stored.days(tx, s, start, connection.to)
      const places = await stored.course(tx, s, 'query', null, weeks * 2)
      return {
        workspaceId: site,
        ...bingPeriod(found, places, { from: connection.from, to: connection.to, weeks }),
      }
    })
  // One search query or page, or the whole website, week by week.
  const course = (
    actor: Principal,
    site: WorkspaceId,
    kind: BingRowKind,
    name: string | null,
    weeks: number,
  ) =>
    moduleQuery(feature, db, actor, site, z.array(BingWeek), (tx, s) =>
      stored.course(tx, s, kind, name, weeks),
    )
  const links = (actor: Principal, site: WorkspaceId, part: Part) =>
    moduleQuery(feature, db, actor, site, BingLinks, (tx, s) => stored.links(tx, s, part))
  return {
    read,
    refresh,
    work,
    connect,
    begin,
    finish,
    disconnect,
    days,
    rows,
    links,
    summary,
    course,
  }
}
