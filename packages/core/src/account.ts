import { isDeepStrictEqual } from 'node:util'
import { createHmac, randomInt } from 'node:crypto'
import {
  AccountChange,
  PersonalExtract,
  EmailConfirmation,
  type AccountResult,
  type AccountSessions,
  type AccountState,
  type EmailConfirmed,
} from '@crawlfoundry/contracts/account'
import type { Language } from '@crawlfoundry/contracts/session'
import {
  account,
  bind,
  chat,
  chatgpt,
  domainProfile,
  search,
  sessionScope,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { device } from './device.ts'
import { limitCode } from './signup.ts'
import { queuePerson } from './person-mail.ts'

type Passwords = {
  verifyPassword: (input: { hash: string; password: string }) => Promise<boolean>
  hashPassword: (value: string) => Promise<string>
}

function visible(state: AccountState, demo: boolean): AccountState {
  return { ...state, passwordEnabled: !demo && state.passwordEnabled }
}

export async function personalAccount(db: Database, actor: Principal, demo: boolean) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return visible(await db.read(actor, account.read), demo)
}

export function personalSession(actor: Principal) {
  if (
    actor.kind !== 'session' ||
    Object.keys(actor).some(
      (key) => !['kind', 'sessionId', 'subject', 'name', 'expectedAccess'].includes(key),
    )
  )
    throw new Fault('forbidden')
  return actor
}

export async function personalExtract(db: Database, principal: Principal) {
  const actor = personalSession(principal)
  const access = (tx: Tx) => sessionScope(tx, 'revisions')
  const result = await db.read(actor, async (tx) => {
    const { name, email, createdAt, appearance, purchases, balanceHidden, aiHidden, alertsOff } =
      await account.read(tx)
    const snapshot = await access(tx)
    const chats = []
    const searches = []
    const openings = []
    for (const s of snapshot.scopes) {
      if (s.actor !== actor.subject) throw new Fault('forbidden')
      await bind(tx, s, 'read')
      chats.push(...(await chat.histories(tx, s)))
      const recent = await search.extract(tx, s)
      if (recent.items.length) searches.push(recent)
      for (const { domain, last_at } of await domainProfile.recent(tx, s, null))
        openings.push({ organizationId: s.org, workspaceId: s.site, domain, lastAt: last_at })
    }
    const ai = await chatgpt.extract(tx)
    const value = PersonalExtract.parse({
      ...(ai && { ai }),
      account: { name, email, createdAt, appearance, purchases, balanceHidden, aiHidden },
      alertsByEmail: !alertsOff,
      chats,
      searches,
      openings,
    })
    return { value, snapshot }
  })
  // A membership or module can change while a large transcript is being read.
  if (!isDeepStrictEqual(result.snapshot, await db.read(actor, access))) throw new Fault('forbidden')
  return result.value
}

export async function personalSessions(db: Database, actor: Principal): Promise<AccountSessions> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const rows = await db.read(actor, account.sessions)
  return { sessions: rows.map(({ agent, ...row }) => ({ ...row, device: device(agent) })) }
}

function proof(key: Buffer, actor: Principal, code: string) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return createHmac('sha256', key)
    .update('email-change:' + actor.sessionId + ':' + code)
    .digest('hex')
}

// The answer is the same whether or not the address belongs to somebody else.
async function requestEmail(
  db: Database,
  actor: Principal,
  input: Extract<AccountChange, { action: 'email' }>,
  passwords: Passwords,
  key: Buffer,
  language: Language,
  visitor: string,
  named: boolean,
): Promise<AccountState | 'current' | 'same' | null> {
  const previousHash = await db.read(actor, account.credential)
  if (!(await passwords.verifyPassword({ hash: previousHash, password: input.current })))
    return 'current'
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const ticket = proof(key, actor, code)
  return db.write(actor, async (tx, queue) => {
    const status = await account.requestEmail(tx, input.email, previousHash, ticket)
    if (status === 'conflict') return null
    if (status === 'same') return status
    if (status === 'rate_limited')
      throw new Fault(status, { retryAfter: await account.emailRetryAfter(tx) })
    if (status === 'mail_unavailable') throw new Fault(status)
    await limitCode(tx, key, visitor, input.email, named)
    const state = await account.read(tx)
    const queued = await queuePerson(tx, queue, key, {
      key: 'email-change:' + ticket,
      to: input.email,
      language,
      ...(status === 'sent'
        ? { template: 'address' as const, code, preference: state.email }
        : { template: 'taken' as const }),
    })
    if (!queued) throw new Fault('mail_unavailable')
    if ('issue' in queued) throw new Fault('limit_reached')
    return state
  })
}

async function finishEmail(db: Database, tx: Tx, ticket: string, language: Language) {
  const changed = await account.confirmEmail(tx, ticket)
  if (!changed) return null
  const notice = await queuePerson(tx, db.queue, undefined, {
    key: 'email-changed:' + ticket,
    to: changed.previous,
    preference: changed.email,
    template: 'changed',
    language,
  })
  if (notice && 'issue' in notice) throw new Fault('limit_reached')
  return { email: changed.email }
}

// Only previously issued links work without a session.
export async function confirmEmail(
  db: Database,
  body: EmailConfirmation,
  language: Language = 'en',
): Promise<EmailConfirmed> {
  const ticket = digest(EmailConfirmation.parse(body).token)
  return db.entry(async (tx) => {
    const changed = await finishEmail(db, tx, ticket, language)
    if (!changed) throw new Fault('not_found')
    return changed
  })
}

// The original selection total can only narrow admission. The server still
// verifies the part's own quote, actual payer, access and funds independently.
export async function checkQuietPurchase(tx: Tx, total: number, amount: number, cap?: number) {
  if (!Number.isSafeInteger(total) || total < amount || (cap !== undefined && total >= cap))
    throw new Fault('conflict')
  const preference = await account.lockedPurchases(tx)
  if (!preference.quiet || total >= preference.limitCents) throw new Fault('conflict')
}

export async function changeAccount(
  db: Database,
  actor: Principal,
  input: AccountChange,
  demo: boolean,
  passwords: Passwords,
  key?: Buffer,
  language: Language = 'en',
  visitor = '',
  named = false,
): Promise<AccountResult> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const change = AccountChange.parse(input)
  let state: AccountState | null
  if (change.action === 'password') {
    if (demo) throw new Fault('forbidden')
    const previousHash = await db.read(actor, account.credential)
    // Both expensive operations run outside transactions. SQL checks the session and hash again.
    const valid = await passwords.verifyPassword({ hash: previousHash, password: change.current })
    if (!valid || change.current.normalize('NFKC') === change.password.normalize('NFKC')) {
      if ((await db.read(actor, account.credential)) !== previousHash)
        return { ok: false, issue: 'conflict' }
      return { ok: false, issue: valid ? 'same' : 'current' }
    }
    const replacement = await passwords.hashPassword(change.password)
    state = await account.update(db, actor, { action: 'password', previousHash, replacement })
  } else if (change.action === 'email') {
    if (demo) throw new Fault('forbidden')
    if (!key) throw new Fault('mail_unavailable')
    const result = await requestEmail(db, actor, change, passwords, key, language, visitor, named)
    if (typeof result === 'string') return { ok: false, issue: result }
    state = result
  } else if (change.action === 'confirmEmail') {
    if (demo || !key) throw new Fault('forbidden')
    const ticket = proof(key, actor, change.code)
    state = await db.write(actor, async (tx) =>
      (await finishEmail(db, tx, ticket, language)) ? account.read(tx) : null,
    )
    if (!state) return { ok: false, issue: 'code' }
  } else if (change.action === 'endSession') {
    state = await account.endSession(db, actor, change.id)
  } else if (change.action === 'cancelEmail') {
    state = await account.cancelEmail(db, actor)
  } else {
    state = await account.update(db, actor, change)
  }
  return state ? { ok: true, account: visible(state, demo) } : { ok: false, issue: 'conflict' }
}
