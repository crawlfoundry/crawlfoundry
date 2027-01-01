import type { PackageId } from '@crawlfoundry/contracts/access'
import { StaleLease, type Lease } from './agent-call.ts'
import type { RunStore } from './agent-loop.ts'
import { runToolCall, type StepInput, type ToolContext } from './agent-tools.ts'

// The last step of a task run carries the run's cost. Earlier steps are
// written as they happen, so the timeline keeps its order.
export class StepLog {
  #held: { task: PackageId; step: StepInput } | null = null
  wrote = false
  readonly write: (task: PackageId, step: StepInput, cost?: number) => Promise<unknown>
  readonly task: PackageId | null
  constructor(write: StepLog['write'], task: PackageId | null) {
    this.write = write
    this.task = task
  }
  async record(task: PackageId, step: StepInput) {
    if (task !== this.task) {
      await this.write(task, step)
      return
    }
    this.wrote = true
    const previous = this.#held
    this.#held = { task, step }
    if (previous) await this.write(previous.task, previous.step)
  }
  async close(cost: number | undefined, closing: StepInput | null, write = this.write) {
    const held = this.#held
    const last =
      held ?? (this.task && !this.wrote && closing ? { task: this.task, step: closing } : null)
    this.#held = null
    try {
      if (last) await write(last.task, last.step, cost)
    } catch (error) {
      if (error instanceof StaleLease) this.#held = held
      throw error
    }
  }
  // Returns the way back to this point.
  mark() {
    const held = this.#held
    const wrote = this.wrote
    return () => {
      this.#held = held
      this.wrote = wrote
    }
  }
}
// Ends the history of a run and answers whether a pause ended it. The pause can
// arrive right before this write. Then only the step of saved work follows.
export async function closeSteps(
  run: { store: RunStore; lease: Lease; steps: StepLog | null; clock: () => number },
  pausing: () => Promise<boolean>,
  cost: number | undefined,
  closing: StepInput | null,
) {
  const { store, lease, steps, clock } = run
  if (!(await pausing()))
    try {
      await steps?.close(cost, closing)
      return false
    } catch (error) {
      if (!(error instanceof StaleLease) || !(await pausing())) throw error
    }
  if (store.closeStep)
    await steps?.close(cost, null, (_task, step) =>
      store.closeStep!(lease, { ...step, ...(cost !== undefined && { costCents: cost }) }, clock()),
    )
  return true
}
// A platform tool saves all its writes in one transaction. A repeated or refused
// attempt starts again from the same tasks and steps in memory.
export async function callTool(
  store: RunStore,
  ctx: ToolContext,
  steps: StepLog | null,
  offered: Parameters<typeof runToolCall>[1],
  call: Parameters<typeof runToolCall>[2],
  max: number,
) {
  const invoke = () => runToolCall(ctx, offered, call, max)
  const saves = offered.find((t) => t.name === call.name)?.effect === 'platform'
  // The app owns the file transaction. Never hold a worker connection during GitHub reads.
  if (!store.atomicTool || !saves || call.name === 'sandbox_python' || call.name === 'propose_change')
    return invoke()
  const before = [...ctx.tasks].map(
    ([id, state]) => [id, { ...state, steps: [...state.steps] }] as const,
  )
  const back = steps?.mark()
  const restore = () => {
    ctx.tasks.clear()
    for (const [id, state] of before) ctx.tasks.set(id, { ...state, steps: [...state.steps] })
    back?.()
  }
  try {
    return await store.atomicTool(() => {
      restore()
      return invoke()
    })
  } catch (error) {
    restore()
    throw error
  }
}
