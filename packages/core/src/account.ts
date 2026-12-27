import { randomBytes } from 'node:crypto'
import {
  AccountChange,
  EmailConfirmation,
  type AccountResult,
  type AccountSessions,
  type AccountState,
  type EmailConfirmed,
} from '@crawlfoundry/contracts/account'
import type { Language } from '@crawlfoundry/contracts/session'
import { account, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { device } from './device.ts'
import { enqueueMail } from './mail.ts'
import { link, personMail } from './person-mail.ts'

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

export async function personalSessions(db: Database, actor: Principal): Promise<AccountSessions> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const rows = await db.read(actor, account.sessions)
  return { sessions: rows.map(({ agent, ...row }) => ({ ...row, device: device(agent) })) }
}

// The answer is the same whether or not the address belongs to somebody else.
async function requestEmail(
  db: Database,
  actor: Principal,
  input: Extract<AccountChange, { action: 'email' }>,
  passwords: Passwords,
  origin: string,
  language: Language,
): Promise<AccountState | 'current' | 'same' | null> {
  const previousHash = await db.read(actor, account.credential)
  if (!(await passwords.verifyPassword({ hash: previousHash, password: input.current })))
    return 'current'
  const token = randomBytes(32).toString('base64url')
  const ticket = digest(token)
  return db.write(actor, async (tx, queue) => {
    const status = await account.requestEmail(tx, input.email, previousHash, ticket)
    if (status === 'conflict') return null
    if (status === 'same') return status
    if (status === 'rate_limited') throw new Fault(status, { retryAfter: 60 })
    if (status === 'mail_unavailable') throw new Fault(status)
    const state = await account.read(tx)
    const queued = await enqueueMail(tx, queue, {
      key: 'email-change:' + ticket,
      to: input.email,
      ...(await (status === 'sent'
        ? personMail(tx, state.email, 'confirm', link(origin, '/email', token), language)
        : personMail(tx, input.email, 'taken', undefined, language))),
    })
    if (!queued) throw new Fault('mail_unavailable')
    return state
  })
}

// Without a session. The old address learns that it no longer counts.
export async function confirmEmail(
  db: Database,
  body: EmailConfirmation,
  language: Language = 'en',
): Promise<EmailConfirmed> {
  const ticket = digest(EmailConfirmation.parse(body).token)
  return db.entry(async (tx) => {
    const changed = await account.confirmEmail(tx, ticket)
    if (!changed) throw new Fault('not_found')
    await enqueueMail(tx, db.queue, {
      key: 'email-changed:' + ticket,
      to: changed.previous,
      ...(await personMail(tx, changed.email, 'changed', undefined, language)),
    })
    return { email: changed.email }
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
  // Where mailed links lead. Without it the address cannot change.
  origin?: string,
  language: Language = 'en',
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
    if (!origin) throw new Fault('mail_unavailable')
    const result = await requestEmail(db, actor, change, passwords, origin, language)
    if (typeof result === 'string') return { ok: false, issue: result }
    state = result
  } else if (change.action === 'endSession') {
    state = await account.endSession(db, actor, change.id)
  } else if (change.action === 'cancelEmail') {
    state = await account.cancelEmail(db, actor)
  } else {
    state = await account.update(db, actor, change)
  }
  return state ? { ok: true, account: visible(state, demo) } : { ok: false, issue: 'conflict' }
}
