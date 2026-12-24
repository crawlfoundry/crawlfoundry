import { admitComputers, runComputer, type ComputerDeps } from '@crawlfoundry/core/agent-computer'
import { logged } from '../job.ts'

// Runs on the own computers of organizations (docs/external-agent.md). They
// only wait here, so they take no place of the runs with our own model and no
// queue entry. A run left by a stopped service ends with its lease
// (jobs.recover_agent_runs).
export function computerWorker(deps: Omit<ComputerDeps, 'shutdown'>, every = 5000) {
  const running = new Set<Promise<unknown>>()
  const shutdown = new AbortController()
  let pass: Promise<void> | undefined
  const tick = () => {
    pass ??= (async () => {
      for (const run of await admitComputers({ ...deps, shutdown: shutdown.signal })) {
        const work = runComputer(run, { ...deps, shutdown: shutdown.signal })
          .catch(logged('agents.computer_run_failed'))
          .finally(() => running.delete(work))
        running.add(work)
      }
    })()
      .catch(logged('agents.computer_pass_failed'))
      .finally(() => {
        pass = undefined
      })
  }
  const timer = setInterval(tick, every)
  tick()
  return async () => {
    clearInterval(timer)
    await pass
    shutdown.abort()
    await Promise.all(running)
  }
}
