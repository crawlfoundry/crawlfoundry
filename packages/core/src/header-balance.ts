import { setTimeout as delay } from 'node:timers/promises'
import { Cents, type OrganizationId } from '@crawlfoundry/contracts/access'
import type { HeaderBalance } from '@crawlfoundry/contracts/funds'
import {
  connectInstallation,
  supplierBalanceVisible,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { connectAction, type ConnectTest } from './connect.ts'
import { organizationService } from './organizations.ts'
import type { ProviderHub } from './provider-settings.ts'
import { accountBalance, later } from './providers/dataforseo-client.ts'
import type { Transport } from './providers/provider-http.ts'

type Balance = HeaderBalance['balance']
type Reading<T> = { value: T; checkedAt: number }

export const balancePace = {
  // A balance older than this is read again, in the background once one is known.
  refresh: 5 * 60_000,
  // After a burst of purchase checks the read gives way and tries again later.
  deferred: 60_000,
  // An old amount may still show, with its time, while the provider is away.
  keep: 60 * 60_000,
  // The header never waits longer for its first amount.
  wait: 4000,
}

// One remembered balance per process. Parallel requests share one read. Another
// account or a changed login starts empty, so it never shows the previous amount.
export function rememberedBalance<T>(pace = balancePace) {
  let entry: { key: string; due: number; reading?: Reading<T>; pending?: Promise<void> } | undefined
  return async (key: string, read: () => Promise<T | typeof later | null>) => {
    if (entry?.key !== key) entry = { key, due: 0 }
    const current = entry
    if (!current.pending && Date.now() >= current.due) {
      current.due = Date.now() + pace.refresh
      current.pending = read()
        .then((value) => {
          if (value === later) current.due = Date.now() + pace.deferred
          else if (value !== null) current.reading = { value, checkedAt: Date.now() }
        })
        // The reason stays out of the log. The operator tests the access in the settings.
        .catch(() => undefined)
        .finally(() => {
          delete current.pending
        })
    }
    if (!current.reading && current.pending) {
      const done = new AbortController()
      await Promise.race([
        current.pending,
        delay(pace.wait, undefined, { signal: done.signal }).catch(() => undefined),
      ])
      done.abort()
    }
    const { reading } = current
    return reading && Date.now() - reading.checkedAt < pace.keep ? reading : undefined
  }
}

const unknown = (reason: 'setup' | 'unavailable' | 'none'): Balance => ({ source: 'unknown', reason })

// The wallet with us comes first wherever it is in use. Only an installation
// that pays its data provider itself shows the balance of that account.
export function headerBalanceService(
  db: Database,
  key: Buffer,
  hub: Pick<ProviderHub, 'payingAccount' | 'linked'>,
  options: { connect?: ConnectTest | undefined; send?: Transport | undefined; live: boolean },
) {
  const { balance: wallet } = organizationService(db, key)
  const { connect, send, live } = options
  const supplier = rememberedBalance<string>()
  const cloud = rememberedBalance<Cents>()

  async function direct(actor: Principal, id: OrganizationId): Promise<Balance> {
    const visible = () => db.read(actor, (tx) => supplierBalanceVisible(tx, id))
    if (!(await visible())) return unknown('none')
    if (hub.linked()) {
      // The worker keeps it current together with the state of the connection.
      const known = await db.read(actor, (tx) => connectInstallation.balance(tx, id))
      return known && Date.now() - known.checkedAt < balancePace.keep
        ? { source: 'connect', ...known }
        : unknown('unavailable')
    }
    const account = hub.payingAccount(id)
    if (!account) return unknown('setup')
    // The disposable demo never contacts a real provider.
    if (!live && !send) return unknown('none')
    const reading = await supplier(account.key, () => accountBalance(account, send))
    // The first read may have waited while access was revoked.
    if (!(await visible())) return unknown('none')
    return reading
      ? {
          source: 'supplier',
          amountUsd: reading.value,
          eurPerUsd: account.eurPerUsd,
          checkedAt: reading.checkedAt,
        }
      : unknown('unavailable')
  }

  async function paired(actor: Principal, id: OrganizationId): Promise<Balance> {
    if (connect?.side !== 'local' || connect.simulated || connect.organizationId !== id)
      return unknown('none')
    // The existing Connect view decides who may ask for the balance.
    const view = await connectAction(db, actor, id, connect, { action: 'overview' }).catch(
      (error: unknown) => {
        if (error instanceof Fault && error.code === 'forbidden') return undefined
        throw error
      },
    )
    if (!view || !('kind' in view) || view.kind !== 'overview' || !view.steps.includes('balance'))
      return unknown('none')
    const reading = await cloud(connect.id, async () => {
      const reply = await connect.send({ action: 'balance-status' })
      return reply.kind === 'balance-status' ? Cents.nullable().parse(reply.availableCents) : null
    })
    return reading
      ? { source: 'connect', availableCents: reading.value, checkedAt: reading.checkedAt }
      : unknown('unavailable')
  }

  return async (actor: Principal, id: OrganizationId): Promise<HeaderBalance> => {
    // Also refuses people without billing access, customers and foreign organizations.
    const { availableCents } = await wallet(actor, id)
    const mode = db.serviceMode ?? 'selfhost'
    const balance: Balance =
      availableCents !== null
        ? { source: 'wallet', availableCents }
        : mode === 'selfhost'
          ? await direct(actor, id)
          : mode === 'connect-local'
            ? await paired(actor, id)
            : unknown('none')
    return { organizationId: id, balance }
  }
}
