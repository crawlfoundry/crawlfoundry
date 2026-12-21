import { AccountChange, type AccountResult, type AccountState } from '@crawlfoundry/contracts/account'
import { account, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'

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
  } else {
    state = await account.update(db, actor, change)
  }
  return state ? { ok: true, account: visible(state, demo) } : { ok: false, issue: 'conflict' }
}
