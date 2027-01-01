import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { PagePath, PublicHttpsOrigin } from '@crawlfoundry/contracts/fetch'
import {
  admissions,
  company,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, noCrawler } from './fault.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// One page a person names. This server never opens an address itself. It orders the page,
// and the worker reads it through the protected fetch service (company-brief.ts).
const pageWait = 45_000

// What an address lacks that cannot be read.
export const publicAddress = 'needs_public_https_address_without_query'
// Its host is the reason: local, internal or reserved for examples and tests.
export const reservedHost = 'host_is_not_a_public_domain'
export function addressIssue(raw: string) {
  const host = URL.parse(
    /^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : 'https://' + raw.trim(),
  )?.hostname
  return host && !PublicHttpsOrigin.safeParse('https://' + host).success ? reservedHost : publicAddress
}
// An address as people type it. Only a clean public HTTPS page is read.
export function briefAddress(raw: string) {
  const value = raw.trim()
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : 'https://' + value)
  if (!url || url.username || url.password || url.search) return undefined
  if (url.protocol === 'http:' && !url.port) url.protocol = 'https:'
  const origin = PublicHttpsOrigin.safeParse(url.origin).data
  const path = PagePath.safeParse(url.pathname).data
  return origin && path ? { origin, path } : undefined
}

type Page = Awaited<ReturnType<typeof company.readPage>>
export async function readAddress(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  purpose: company.PagePurpose,
  url: string,
  {
    id = randomUUID(),
    allow,
  }: { id?: string; allow?: (tx: Tx, s: Scope, host: string) => Promise<void> } = {},
) {
  const target = briefAddress(url)
  if (!target)
    throw new Fault('invalid_request', { fields: [{ path: 'url', issue: addressIssue(url) }] })
  const feature = purpose === 'content' ? 'content' : purpose === 'brand' ? 'reports' : 'knowledge'
  const status = await moduleCommand(feature, db, actor, site, async (tx, s) => {
    await allow?.(tx, s, new URL(target.origin).hostname)
    if (!(await company.pageReady(tx, s, purpose))) {
      if ((await admissions.siteCrawlRefusal(tx, s, feature)) === 'not_configured') throw noCrawler()
      throw new Fault('unavailable')
    }
    return company.requestPage(tx, s, id, purpose, target)
  })
  if (status === 'limited') throw new Fault('rate_limited', { retryAfter: 60 })
  for (const end = Date.now() + pageWait; Date.now() < end; await delay(500)) {
    const page = await moduleQuery(feature, db, actor, site, z.custom<Page>(), (tx, s) =>
      company.readPage(tx, s, id),
    )
    if (!page || page.state === 'failed') return undefined
    if (page.output === 'timeout') break
    if (page.output) return page.output
  }
  if (purpose === 'content')
    throw new Fault('unavailable', { fields: [{ path: 'url', issue: 'page_timeout' }] })
  return undefined
}
