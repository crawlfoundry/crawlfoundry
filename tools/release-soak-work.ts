import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { labProbe } from './release-observations.ts'
import { InvalidRun, burst, daily, jobLimit, type Config, type Lab } from './release-soak-host.ts'
import type { Api, Mode } from './release-soak-http.ts'

type Probe = ReturnType<typeof labProbe>
export const hour = 3600000
// Leave ten minutes of the rolling day for the final delivery and reconciliation.
export const admissionAt = (offset: number) => ((24 * hour - 600000) * offset) / (daily - 1)

export function request<T>() {
  const key = randomUUID()
  let confirmed: T | undefined
  return async (run: (key: string) => Promise<T>) => (confirmed ??= await run(key))
}

// Admit the full burst before the first delivery. A failed burst cannot be
// reconstructed. The day which follows may resume with the same request key.
export function queueWork(
  api: Pick<Api, 'sample' | 'refresh' | 'deny' | 'dashboard'>,
  lab: Pick<Lab, 'paused' | 'meter' | 'completed'>,
  probe: Probe,
) {
  const pending = new Set<string>()
  const seen = new Set<string>()
  let admit = request<string>()
  let started: number | undefined
  let accepted = 0
  let prepared = false
  async function submit() {
    const id = await admit(api.sample)
    if (seen.has(id)) throw new InvalidRun('Duplicate admission')
    seen.add(id)
    pending.add(id)
    probe.report({ type: 'accepted', id })
    admit = request<string>()
    accepted++
  }
  async function receipts() {
    if (!pending.size) return
    const completed = await lab.completed([...pending])
    for (const id of completed) {
      if (!pending.delete(id)) throw new InvalidRun('Unexpected receipt')
      probe.report({ type: 'completed', id, success: true })
    }
  }
  async function drain() {
    const until = performance.now() + 20 * 60000
    while (pending.size) {
      await receipts()
      if (performance.now() > until) throw new InvalidRun('Unresolved queue work')
      if (pending.size) await wait(1000)
    }
  }
  async function prepare() {
    await lab.paused(async () => {
      while (accepted < burst) await submit()
      const counts = await lab.meter()
      if (
        counts.due !== burst ||
        counts.active ||
        counts.queued !== burst ||
        counts.held !== burst ||
        counts.used
      )
        throw new InvalidRun('Burst is not due in full')
      probe.report({ type: 'burstDue', due: counts.due })
    })
    for (let i = 0; i < 100; i++) await probe.read('queue', 'dashboard', api.dashboard)
    if (!(await lab.meter()).held)
      throw new InvalidRun('No work was pending throughout dashboard sampling')
    await drain()
    prepared = true
  }
  const refusal = request<number>()
  async function day() {
    if (!prepared) throw new InvalidRun('Finish the burst first')
    const offset = () => performance.now() - (started ?? performance.now())
    while (accepted < jobLimit) {
      const due = admissionAt(accepted - burst)
      await wait(Math.max(0, due - offset()))
      await api.refresh()
      if (started !== undefined && (offset() - due > 60000 || offset() >= 24 * hour))
        throw new InvalidRun('Missed daily admission window')
      await submit()
      started ??= performance.now()
      if (pending.size >= 10) await receipts()
      if (pending.size >= burst) throw new InvalidRun('Excessive backlog')
    }
    await drain()
    if (offset() >= 24 * hour) throw new InvalidRun('Late completion')
    const counts = await lab.meter()
    if (counts.used !== jobLimit || counts.held || counts.queued || counts.active || counts.due)
      throw new InvalidRun('Inconsistent counters')
    const status = await refusal(api.deny)
    probe.report({ type: 'overBudget', status, error: 'limit_reached' })
  }
  return { prepare, day, progress: () => ({ accepted, completed: accepted - pending.size }) }
}

type Tracked = { site: string; operation: string; audit?: string }

export function crawlWork(
  config: Config,
  api: Pick<Api, 'baseline' | 'parallel' | 'checkTargets' | 'refresh' | 'operation' | 'reads' | 'pages'>,
  probe: Probe,
) {
  const sites = config.websites
  // Keep the accepted operation and each receipt across a driver retry.
  async function finish(run: Tracked, mode: Mode, baseline: boolean) {
    while (!run.audit) {
      await api.refresh()
      const state = await api.operation(run.site, run.operation)
      if (state.status !== 'completed') {
        await wait(10000)
        continue
      }
      if (!state.auditId) throw new InvalidRun('Missing audit result')
      const pages = await api.pages(run.site, state.auditId, mode, baseline)
      probe.report({ type: 'crawled', id: run.operation, pages })
      run.audit = state.auditId
    }
    return run.audit
  }
  function cohort(mode: Mode) {
    const first = request<string>()
    let baseline: Tracked | undefined
    const group = sites.parallel.map((target) => ({ target, submit: request<string>() }))
    const active: Tracked[] = []
    let overlap = false
    let sampled = false
    async function measure() {
      if (!baseline) {
        const id = await first((key) => api.baseline(mode, key))
        probe.report({ type: 'crawl', mode, transport: 'http', id })
        baseline = { site: sites.baseline.site, operation: id }
      }
      return finish(baseline, mode, true)
    }
    async function running() {
      const states = await Promise.all(active.map((row) => api.operation(row.site, row.operation)))
      if (states.length !== 4 || states.some((s) => s.status === 'completed'))
        throw new InvalidRun('Insufficient overlapping runs')
      return states.every((s) => s.status === 'running')
    }
    async function parallel() {
      if (!baseline?.audit) throw new InvalidRun('Missing baseline')
      await api.checkTargets()
      for (const row of group.slice(active.length)) {
        const id = await row.submit((key) => api.parallel(row.target, mode, key))
        probe.report({ type: 'crawl', mode, transport: 'http', id })
        active.push({ site: row.target.site, operation: id })
      }
      if (!sampled) {
        while (!(await running())) await wait(1000)
        overlap = true
        const actions = api.reads(mode, baseline.audit)
        for (let i = 0; i < 100; i++) {
          for (const name of ['dashboard', 'summary', 'details', 'board'] as const)
            await probe.read<unknown>(mode, name, actions[name])
        }
        if (!(await running())) throw new InvalidRun('Interactive reads did not overlap')
        sampled = true
      }
      for (const row of active) await finish(row, mode, false)
    }
    return { measure, parallel, canResume: () => !overlap || sampled }
  }
  return { plain: cohort('plain'), rendered: cohort('rendered') }
}
