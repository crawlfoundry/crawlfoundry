import { hc } from 'hono/client'
import type { AddressApi } from '@crawlfoundry/server/addresses'
import type { Site } from '@crawlfoundry/contracts/access'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  RenamedOrganization,
  RenamedWorkspace,
  Resolved,
  WorkspaceNumbers,
} from '@crawlfoundry/contracts/addresses'
import { read, RequestError } from './api.ts'
import type { AddressBook, Need, NumberKind } from './paths.ts'

// Session-wide tables that translate readable addresses without a request
// (ADR 0010). Only a workspace's numbers, a job number and an unknown or old slug
// are loaded, once per session and workspace revision.
type Table = { byId: Map<string, number>; byNumber: Map<number, string> }
type Numbers = Record<NumberKind, Table>
const numbers = new Map<string, Numbers | null>()
// An object keeps its number for good. A new workspace revision therefore reads
// the last loaded table of that workspace until a miss asks for a fresh one, so a
// background change never swaps the open screen for a loading state.
const latest = new Map<string, Numbers>()
const jobs = new Map<string, { org: string; number: number; workspaceId: string } | null>()
const slugs = new Map<string, { org: string; ws?: string } | null>()
const pending = new Map<string, Promise<void>>()
// An object newer than a loaded table (a package created a moment ago) reloads that
// table once. Objects still missing afterwards stay unknown without further requests.
const wanted = new Map<string, Set<string>>()
const probed = new Set<string>()
let version = 0
const listeners = new Set<() => void>()
function changed() {
  version += 1
  for (const listener of listeners) listener()
}
export const addressStore = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  version: () => version,
  // Access changes, a new session or a sign-out drop every loaded table.
  clear() {
    numbers.clear()
    latest.clear()
    jobs.clear()
    slugs.clear()
    pending.clear()
    wanted.clear()
    probed.clear()
    changed()
  },
}

const table = (rows: [string, number][]): Table => ({
  byId: new Map(rows),
  byNumber: new Map(rows.map(([id, n]) => [n, id])),
})
const numberKey = (site: Pick<Site, 'workspaceId' | 'revision' | 'accessRevision'>) =>
  site.workspaceId + ':' + site.revision + ':' + site.accessRevision
const accessKey = (site: Pick<Site, 'workspaceId' | 'accessRevision'>) =>
  site.workspaceId + ':' + site.accessRevision

function client(session: string, access?: string) {
  return hc<AddressApi>('/', {
    headers: { 'X-Crawl-Session': session, ...(access ? { 'X-Crawl-Access': access } : {}) },
  }).api.v1
}
export function slugApi(session: string) {
  return {
    renameWorkspace: (site: Site, slug: string) =>
      read(
        client(session, site.accessRevision).workspaces[':workspaceId'].slug.$post({
          param: { workspaceId: site.workspaceId },
          json: { slug },
        }),
        RenamedWorkspace,
      ),
    renameOrganization: (organizationId: string, access: string, slug: string) =>
      read(
        client(session, access).organizations[':organizationId'].slug.$post({
          param: { organizationId },
          json: { slug },
        }),
        RenamedOrganization,
      ),
  }
}

const missingAnswer = (error: unknown) =>
  error instanceof RequestError && (error.code === 'not_found' || error.code === 'forbidden')

function once(key: string, load: () => Promise<void>) {
  const running = pending.get(key)
  if (running) return running
  const next = load()
    .catch((error: unknown) => {
      if (!missingAnswer(error)) throw error
    })
    .finally(() => {
      pending.delete(key)
      changed()
    })
  pending.set(key, next)
  return next
}

export function load(data: Dashboard, needs: Need[]) {
  const session = data.identity.session
  const api = client(session)
  return Promise.all(
    needs.map((need) => {
      switch (need.kind) {
        case 'numbers': {
          const site = data.sites.find((s) => s.workspaceId === need.workspaceId)
          if (!site) return Promise.resolve()
          const key = numberKey(site)
          const probes = wanted.get(key)
          if (numbers.get(key) !== undefined && !probes?.size) return Promise.resolve()
          for (const probe of probes ?? []) probed.add(key + '|' + probe)
          wanted.delete(key)
          return once('n:' + key, async () => {
            try {
              const value = await read(
                client(session, site.accessRevision).workspaces[':workspaceId'].numbers.$get({
                  param: { workspaceId: site.workspaceId },
                }),
                WorkspaceNumbers,
              )
              const loaded = {
                run: table(value.runs),
                document: table(value.documents),
                package: table(value.packages),
              }
              numbers.set(key, loaded)
              latest.set(accessKey(site), loaded)
            } catch (error) {
              if (missingAnswer(error)) numbers.set(key, null)
              throw error
            }
          })
        }
        case 'operation':
        case 'job': {
          const key =
            need.kind === 'operation' ? need.operationId : need.organizationId + ':' + need.number
          return once('j:' + key, async () => {
            const org =
              need.kind === 'job'
                ? data.directory?.organizations.find((o) => o.organizationId === need.organizationId)
                    ?.slug
                : undefined
            const query =
              need.kind === 'operation'
                ? { operation: need.operationId }
                : org
                  ? { org, job: String(need.number) }
                  : undefined
            if (!query) {
              jobs.set(key, null)
              return
            }
            try {
              const value = await read(api.resolve.$get({ query }), Resolved)
              const entry =
                value.operationId && value.job && value.workspaceId
                  ? { org: value.organizationId, number: value.job, workspaceId: value.workspaceId }
                  : null
              jobs.set(key, entry)
              if (entry && value.operationId) {
                jobs.set(value.operationId, entry)
                jobs.set(value.organizationId + ':' + value.job, { ...entry })
                operations.set(value.organizationId + ':' + value.job, value.operationId)
              }
            } catch (error) {
              if (missingAnswer(error)) jobs.set(key, null)
              throw error
            }
          })
        }
        case 'slug': {
          const key = need.org + '/' + (need.ws ?? '')
          return once('s:' + key, async () => {
            try {
              const value = await read(
                api.resolve.$get({
                  query: need.ws ? { org: need.org, ws: need.ws } : { org: need.org },
                }),
                Resolved,
              )
              slugs.set(key, { org: value.org, ...(value.ws ? { ws: value.ws } : {}) })
            } catch (error) {
              if (missingAnswer(error)) slugs.set(key, null)
              throw error
            }
          })
        }
      }
    }),
  ).then(() => undefined)
}
const operations = new Map<string, string>()

// version only marks which loaded tables the book reflects.
export function addressBook(data: Dashboard, version = 0): AddressBook {
  void version
  const orgSlugs = new Map<string, string>()
  const orgIds = new Map<string, string>()
  for (const o of data.directory?.organizations ?? [])
    if (o.slug) {
      orgSlugs.set(o.organizationId, o.slug)
      orgIds.set(o.slug, o.organizationId)
    }
  const sites = new Map<string, { slug: string; org: string }>()
  const siteIds = new Map<string, string>()
  for (const s of data.sites) {
    if (s.orgSlug && !orgSlugs.has(s.organizationId)) {
      orgSlugs.set(s.organizationId, s.orgSlug)
      orgIds.set(s.orgSlug, s.organizationId)
    }
    if (!s.slug) continue
    sites.set(s.workspaceId, { slug: s.slug, org: s.organizationId })
    siteIds.set(s.organizationId + '/' + s.slug, s.workspaceId)
  }
  const tableOf = (workspaceId: string) => {
    const site = data.sites.find((s) => s.workspaceId === workspaceId)
    if (!site) return null
    const current = numbers.get(numberKey(site))
    return current === undefined ? latest.get(accessKey(site)) : current
  }
  // A miss in a loaded table asks for one reload before it counts as unknown.
  const miss = (workspaceId: string, probe: string) => {
    const site = data.sites.find((s) => s.workspaceId === workspaceId)
    if (!site) return null
    const key = numberKey(site)
    if (probed.has(key + '|' + probe)) return null
    const set = wanted.get(key) ?? new Set<string>()
    set.add(probe)
    wanted.set(key, set)
    return undefined
  }
  return {
    directory: Boolean(data.directory),
    orgSlug: (id) => orgSlugs.get(id),
    orgId: (slug) => orgIds.get(slug),
    site: (id) => sites.get(id),
    siteId: (org, slug) => siteIds.get(org + '/' + slug),
    number(kind, workspaceId, id) {
      const value = tableOf(workspaceId)
      if (!value) return value
      return value[kind].byId.get(id) ?? miss(workspaceId, kind + ':' + id)
    },
    object(kind, workspaceId, n) {
      const value = tableOf(workspaceId)
      if (!value) return value
      return value[kind].byNumber.get(n) ?? miss(workspaceId, kind + '#' + n)
    },
    job(operationId) {
      const value = jobs.get(operationId)
      return value === undefined ? undefined : value && { org: value.org, number: value.number }
    },
    operation(organizationId, n) {
      const value = jobs.get(organizationId + ':' + n)
      const id = operations.get(organizationId + ':' + n)
      return value === undefined
        ? undefined
        : value && id
          ? { id, workspaceId: value.workspaceId }
          : null
    },
    moved(org, ws) {
      const value = slugs.get(org + '/' + (ws ?? ''))
      if (value === undefined) return undefined
      if (!value || !orgIds.has(value.org)) return null
      if (ws && (!value.ws || !siteIds.has(orgIds.get(value.org) + '/' + value.ws))) return null
      if (value.org === org && value.ws === ws) return null
      return value
    },
  }
}
