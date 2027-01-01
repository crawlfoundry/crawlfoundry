import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  Settings,
  RegisterSite,
  RegisteredSite,
  Preferences,
  PreferencePatch,
  Readers,
  Issued,
  AccessRequest,
  approvedFeatures,
  readerKeyPrefix,
  Revoke,
  Revoked,
} from '@crawlfoundry/contracts/settings'
import { Connections, RemoveConnection } from '@crawlfoundry/contracts/connections'
import {
  google,
  sources,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, digest, workspaceQuery, workspaceCommand } from './access.ts'

export function getSettings(db: Database, actor: Principal, id: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(id), Settings, settings.options)
}
async function connectionSettings(tx: Tx, s: Scope) {
  if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
  return {
    workspaceId: s.site,
    organizationId: s.org,
    sites: await sources.labels(tx, s),
    gsc: await google.list(tx, s, 'gsc'),
    ga4: await google.list(tx, s, 'ga4'),
  }
}
export function getConnections(db: Database, actor: Principal, id: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(id), Connections, connectionSettings)
}
export function removeConnection(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  raw: RemoveConnection,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const input = RemoveConnection.parse(raw)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    const ok =
      input.kind === 'website' ? await sources.detach(tx, s, input) : await google.forget(tx, s, input)
    if (!ok) throw new Fault('conflict')
    return Connections.parse(await connectionSettings(tx, s))
  })
}
export function updateSettings(db: Database, actor: Principal, id: WorkspaceId, body: PreferencePatch) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const { was, revision, tracking, domain, ...change } = PreferencePatch.parse(body)
    if (tracking || domain) {
      const current = await settings.options(tx, s)
      if (!current.canManage) throw new Fault('forbidden')
      if (current.revision !== revision) throw new Fault('conflict')
      if (domain) {
        if (!(await settings.correctDomain(tx, s, revision, domain))) throw new Fault('conflict')
        // The domain trigger has invalidated this request's access stamp.
        return Settings.parse({ ...current, domain, revision: revision + 1 })
      }
      if (!tracking || !(await settings.saveTracking(tx, s, tracking, revision)))
        throw new Fault('conflict')
      return settings.options(tx, s)
    }
    const attempt = async () => {
      const current = await settings.preferences(tx, s)
      if (!current.canManage) throw new Fault('forbidden')
      const held = Preferences.strip().parse(current)
      const untouched =
        was &&
        Object.entries(was).every(([key, value]) =>
          isDeepStrictEqual(value, held[key as keyof Preferences]),
        )
      if (held.revision !== revision && !untouched) throw new Fault('conflict')
      return settings.save(tx, s, Preferences.parse({ ...held, ...change }))
    }
    // The first attempt keeps the website locked, so the second sees what came in between.
    const result = (await attempt()) ?? (await attempt())
    if (!result) throw new Fault('conflict')
    return result
  })
}
async function owner(tx: Tx, s: Scope) {
  if (!(await settings.preferences(tx, s)).owner) throw new Fault('forbidden')
}
export function registerSite(db: Database, actor: Principal, id: WorkspaceId, body: RegisterSite) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const { domain, organizationId } = RegisterSite.parse(body)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    // The database admits the owner and admins only.
    if (s.org !== organizationId) throw new Fault('forbidden')
    const result = await settings.register(tx, s, domain)
    if ('error' in result) throw new Fault(result.error)
    return RegisteredSite.parse({ ...result, domain, organizationId })
  })
}
export function listReaders(db: Database, actor: Principal, id: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(id), Readers, async (tx, s) => {
    await owner(tx, s)
    return settings.readers(tx, s)
  })
}
export function issueReader(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  body: AccessRequest,
  origin: string,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const request = AccessRequest.parse(body)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    await owner(tx, s)
    if (request.domain !== s.domain) throw new Fault('conflict')
    const { client, kind, scope } = request
    const resource = settings.resourceFor(origin, kind)
    const token = readerKeyPrefix + randomBytes(32).toString('hex')
    const result = await settings.issue(tx, s, request, resource, digest(token))
    if ('error' in result) throw new Fault(result.error)
    return Issued.parse({
      ...result,
      token,
      client,
      kind,
      resource,
      scope,
      ...(request.measurements && { measurements: approvedFeatures(request.measurements) }),
      workspaceId: s.site,
      lastUsed: null,
      maximumCents: 0,
    })
  })
}
// Every request still resolves the key against live grants and memberships.
// This only records when the key was last used.
export function touchReader(db: Database, actor: Principal) {
  if (actor.kind !== 'mcp' && actor.kind !== 'api') throw new Fault('forbidden')
  return db.write(actor, (tx) => settings.touch(tx))
}
export function revokeReader(db: Database, actor: Principal, id: WorkspaceId, key: string) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    await owner(tx, s)
    const { id } = Revoke.parse({ id: key })
    if (!(await settings.revoke(tx, s, id))) throw new Fault('not_found')
    return Revoked.parse({ workspaceId: s.site, id, revoked: true })
  })
}
