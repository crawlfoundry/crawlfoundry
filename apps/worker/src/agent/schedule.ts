import { startPass } from '@crawlfoundry/core/agent-starts'
import type { Database } from '@crawlfoundry/database'
import { logged } from '../job.ts'
import { startStore } from './store.ts'

// Planned starts on customer computers. The regular worker owns them, because
// such an installation may run without the agent service. It only marks a task
// as due. The computer picks it up when it is online.
export function computerSchedule(db: Database, every = 60_000, clock = Date.now) {
  let pass: Promise<unknown> | undefined
  const tick = () => {
    pass ??= startPass({ store: startStore(db), own: true, clock })
      .catch(logged('agents.schedule_failed'))
      .finally(() => {
        pass = undefined
      })
  }
  const timer = setInterval(tick, every)
  tick()
  return async () => {
    clearInterval(timer)
    await pass
  }
}
