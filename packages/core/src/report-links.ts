import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  CreatedPublicLink,
  CreatePublicLink,
  OpenPublicReport,
  PublicLinkId,
  PublicLinkInfo,
  PublicLinks,
  PublicReportResult,
  publicLinkDays,
} from '@crawlfoundry/contracts/shared-reports'
import { reportLibrary, reportLinks, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

const derive = promisify(scrypt) as (secret: string, salt: Buffer, size: number) => Promise<Buffer>
const day = 86_400_000
const digest = (secret: string) => createHash('sha256').update(secret, 'utf8').digest('hex')
const token = (bytes: number) => randomBytes(bytes).toString('base64url')

async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const key = await derive(password.normalize('NFKC'), salt, 32)
  return 'scrypt$' + salt.toString('base64url') + '$' + key.toString('base64url')
}
async function checkPassword(password: string, stored: string) {
  const [kind, salt, key] = stored.split('$')
  if (kind !== 'scrypt' || !salt || !key) return false
  const expected = Buffer.from(key, 'base64url')
  const actual = await derive(
    password.normalize('NFKC'),
    Buffer.from(salt, 'base64url'),
    expected.length,
  )
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export function listLinks(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), PublicLinks, async (tx, s) => {
    const value = await reportLinks.list(tx, s, DocumentId.parse(report))
    return value ?? undefined
  })
}

// A new link: readable id, secret for the fragment and its stored digest.
export function newLink(expiry: CreatePublicLink['expiry'], now: number) {
  const days = publicLinkDays[expiry]
  const secret = token(32)
  return {
    id: token(9),
    secret,
    digest: digest(secret),
    expiresAt: days === null ? null : now + days * day,
  }
}

export async function createLink(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  report: DocumentId,
  input: CreatePublicLink,
  now = Date.now(),
) {
  const request = CreatePublicLink.parse(input)
  const link = newLink(request.expiry, now)
  const password = request.password ? await hashPassword(request.password) : null
  const document = DocumentId.parse(report)
  const stored = await moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    // The address opens the whole report, so nobody gets it who may not see all of it.
    const whole = await reportLibrary.shareable(tx, s, document)
    if (whole !== true) throw new Fault(whole === null ? 'not_found' : 'not_shared')
    return reportLinks.create(tx, s, document, {
      id: link.id,
      digest: link.digest,
      password,
      expiresAt: link.expiresAt,
    })
  })
  if ('error' in stored && stored.error === 'not_shared')
    throw new Fault('not_shared', { reason: 'report_private' })
  if ('error' in stored) throw new Fault(stored.error)
  return CreatedPublicLink.parse({ ...stored, secret: link.secret })
}

export async function revokeLink(db: Database, actor: Principal, id: WorkspaceId, link: string) {
  const target = PublicLinkId.parse(link)
  const value = await moduleCommand('reports', db, actor, WorkspaceId.parse(id), (tx, s) =>
    reportLinks.revoke(tx, s, target),
  )
  if (!value) throw new Fault('not_found')
  return PublicLinkInfo.parse(value)
}

// Per process. Opening is cheap but a password guess must stay expensive. The per
// address window catches spraying across links, the per link window guessing on one.
type Window = { until: number; used: number }
const opened = new Map<string, Window>()
const guesses = new Map<string, Window>()
export function spend(map: Map<string, Window>, key: string, limit: number, span: number, now: number) {
  if (map.size > 20000) for (const [name, entry] of map) if (entry.until <= now) map.delete(name)
  const entry = map.get(key)
  if (!entry || entry.until <= now) {
    map.set(key, { until: now + span, used: 1 })
    return true
  }
  if (entry.used >= limit) return false
  entry.used += 1
  return true
}
export const publicLimits = { perAddress: 60, perLink: 120, guesses: 10, guessWindow: 900_000 }

const unknownDigest = digest('')
export async function openReport(
  db: Database,
  input: OpenPublicReport,
  address: string,
  now = Date.now(),
) {
  const request = OpenPublicReport.parse(input)
  if (
    !spend(opened, 'a:' + address, publicLimits.perAddress, 60_000, now) ||
    !spend(opened, 'l:' + request.id, publicLimits.perLink, 60_000, now)
  )
    throw new Fault('rate_limited', { retryAfter: 60 })
  const stored = await db.entry((tx) => reportLinks.lookup(tx, request.id, digest(request.secret)))
  // Compare against a fixed digest for an unknown link, so both paths do the same work.
  const expected = Buffer.from(stored?.digest ?? unknownDigest, 'hex')
  const matches = timingSafeEqual(expected, Buffer.from(digest(request.secret), 'hex'))
  if (!stored || !matches) throw new Fault('not_found')
  if (stored.password) {
    if (request.password === undefined)
      return PublicReportResult.parse({ state: 'password', retry: false })
    if (!spend(guesses, request.id, publicLimits.guesses, publicLimits.guessWindow, now))
      throw new Fault('rate_limited', { retryAfter: publicLimits.guessWindow / 1000 })
    if (!(await checkPassword(request.password, stored.password)))
      return PublicReportResult.parse({ state: 'password', retry: true })
  }
  await db.entry((tx) => reportLinks.viewed(tx, request.id))
  return PublicReportResult.parse({ state: 'ready', report: stored.content })
}
