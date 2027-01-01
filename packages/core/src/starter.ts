import type { z } from 'zod'
import {
  StarterPairing,
  StarterView,
  starterCommand,
  type StarterControl,
  type StarterMessage,
  type StarterPair,
  type StarterResponse,
} from '@crawlfoundry/contracts/computer'
import { computers, type Database, type Principal } from '@crawlfoundry/database'
import { computerOptions, deviceKey, pairingCode } from './computers.ts'
import { personalSession } from './account.ts'
import { digest } from './digest.ts'
import { Fault } from './fault.ts'

const store = computers.starter
const enabled = () => computerOptions(process.env).subscription
export function starterService(db: Database, origin: string, subscription = enabled()) {
  const available = () => subscription && enabled()
  const allowed = /^(?:https:\/\/[a-zA-Z0-9.-]+|https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]))(?::\d+)?$/
  const reopenCommand =
    allowed.test(origin) && URL.parse(origin)?.origin === origin ? starterCommand(origin) : null
  function requireEnabled() {
    if (!available()) throw new Fault('unavailable')
  }

  return {
    view: (actor: Principal) =>
      db.read(personalSession(actor), async (tx) => {
        const view = await store.view(tx)
        const enabled = available()
        return StarterView.parse({ ...view, enabled, reopenCommand: enabled ? reopenCommand : null })
      }),
    async code(actor: Principal) {
      requireEnabled()
      if (!reopenCommand) throw new Fault('not_configured')
      const code = pairingCode()
      const expiresAt = await db.write(personalSession(actor), (tx) =>
        store.control(tx, 'code', { hash: digest(code), group: digest(code.slice(0, 4)) }),
      )
      return StarterPairing.parse({ command: `${reopenCommand} ${origin} ${code}`, expiresAt })
    },
    async control(actor: Principal, input: z.infer<typeof StarterControl>) {
      const changed = await db.write(personalSession(actor), (tx) =>
        store.control(tx, input.action, input),
      )
      return { removed: changed === 1 }
    },
    async pair(request: Request, input: z.infer<typeof StarterPair>) {
      const code = /^Pair ([A-Z2-9]{4}(?:-[A-Z2-9]{4}){3})$/.exec(
        request.headers.get('authorization') ?? '',
      )?.[1]
      if (!code) throw new Fault('unauthorized')
      requireEnabled()
      const link = await db.entry((tx) =>
        store.pair(tx, digest(code), digest(code.slice(0, 4)), input.keyHash, input.platform),
      )
      if (!link) throw new Fault('forbidden')
      return link
    },
    async message(request: Request, input: StarterMessage): Promise<StarterResponse> {
      const key = deviceKey(request)
      const until = Date.now() + 25_000
      const receive = async () => {
        if (!available() || request.signal.aborted) return { op: 'stop' as const }
        const reply = await db.entry((tx) => store.message(tx, key, input))
        if (!reply) throw new Fault('unauthorized')
        return reply
      }
      const first = await receive()
      if (first.op !== 'wait') return first
      return store.watching<StarterResponse>(db, async (sleep) => {
        while (Date.now() < until && !request.signal.aborted) {
          const next = await receive()
          if (next.op !== 'wait') return next
          await sleep(next.device, until - Date.now(), request.signal)
        }
        if (input.op !== 'wait') throw new Fault('unavailable')
        return { op: 'task', task: null }
      })
    },
  }
}
