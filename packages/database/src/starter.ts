import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  StarterEvent,
  StarterKey,
  StarterResponse,
  StarterView,
  type StarterMessage,
} from '@crawlfoundry/contracts/computer'
import { quote as chatQuote, type Lease } from './chat.ts'
import type { ChatId } from '@crawlfoundry/contracts/chat'
import type { Database, Tx } from './connection.ts'

async function read(tx: Tx, query: ReturnType<typeof sql>) {
  const { rows } = await tx.execute(sql`SELECT ${query} AS value`)
  return rows[0]?.value
}

export async function view(tx: Tx) {
  return StarterView.omit({ enabled: true, reopenCommand: true }).parse(
    await read(tx, sql`app.starter_view()`),
  )
}

export async function control(tx: Tx, action: 'code' | 'remove' | 'cancel', input: object) {
  const raw = await read(tx, sql`app.starter_control(${action},${JSON.stringify(input)}::jsonb)::float8`)
  return z.int().nonnegative().parse(raw)
}

export async function pair(tx: Tx, code: string, group: string, key: string, platform: string) {
  const raw = await read(tx, sql`app.starter_connect(${code},${group},${key},${platform})`)
  return StarterKey.nullable().parse(raw)
}

const response = z.union([StarterResponse, z.strictObject({ op: z.literal('wait'), device: z.uuid() })])
export async function message(tx: Tx, device: string, input: StarterMessage) {
  const raw = await read(tx, sql`app.starter_message(${device},${JSON.stringify(input)}::jsonb)`)
  return response.nullable().parse(raw)
}

export type Identity = Omit<Lease, 'proof' | 'turnId'> & { turnId: string; proof?: string }
const packet = z.strictObject({
  device: z.uuid(),
  expiresAt: z.int().positive(),
  seq: z.int().nonnegative(),
  event: StarterEvent.nullable(),
})
export async function exchange(
  tx: Tx,
  identity: Identity,
  action: 'offer' | 'read' | 'answer' | 'close',
  input: object = {},
) {
  const raw = await read(
    tx,
    sql`jobs.starter_exchange(
    ${JSON.stringify(identity)}::jsonb,${action},${JSON.stringify(input)}::jsonb)`,
  )
  return packet.nullable().parse(raw)
}

// One LISTEN connection per process. Register before reading to avoid losing a wakeup.
type Watch = (device: string) => void
type Group = { watchers: Set<Watch>; listening: ReturnType<Database['listen']> }
const groups = new WeakMap<Database, Group>()
export async function watching<T>(
  db: Database,
  work: (sleep: (device: string, ms: number, signal: AbortSignal) => Promise<void>) => Promise<T>,
) {
  let group = groups.get(db)
  if (!group) {
    const watchers = new Set<Watch>()
    const listening = db.listen((device) => {
      if (device) for (const wake of watchers) wake(device)
    }, 'cf_starter')
    groups.set(db, (group = { watchers, listening }))
  }
  let pending = new Set<string>()
  let target: string | undefined
  let resume: (() => void) | undefined
  const wake = (device: string) => {
    if (device === target && resume) resume()
    else if (!target || device === target) pending.add(device)
  }
  group.watchers.add(wake)
  try {
    await group.listening
    return await work(
      (device, ms, signal) =>
        new Promise<void>((done) => {
          target = device
          const early = pending.has(device)
          pending = new Set()
          if (early || ms <= 0 || signal.aborted) return done()
          function finish() {
            clearTimeout(timer)
            signal.removeEventListener('abort', finish)
            resume = undefined
            done()
          }
          const timer = setTimeout(finish, ms)
          resume = finish
          signal.addEventListener('abort', finish, { once: true })
        }),
    )
  } finally {
    group.watchers.delete(wake)
    if (!group.watchers.size) {
      groups.delete(db)
      const stop = await group.listening
      await stop()
    }
  }
}

// Selection is transaction local. The existing sale still requires the approved receipt and cap.
export async function quote(tx: Tx, id: ChatId, payWith?: 'wallet') {
  await tx.execute(sql`SELECT set_config('cf.wallet_turn',${payWith === 'wallet' ? id : ''},true)`)
  return chatQuote(tx, id)
}
