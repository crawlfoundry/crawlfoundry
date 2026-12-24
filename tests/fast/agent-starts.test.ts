import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentId, type StartOutcome } from '@crawlfoundry/contracts/agents'
import { dueStarts, retryMs, spreadMs } from '@crawlfoundry/core/agent-starts'

const row = (slot: number | null = null, outcome: StartOutcome | null = null, checkedAt = slot) => ({
  agentId: AgentId.parse(randomUUID()),
  workspaceId: WorkspaceId.parse(randomUUID()),
  role: 'maker' as const,
  pace: 'daily' as const,
  timeZone: 'Europe/Berlin',
  slot,
  outcome,
  checkedAt,
})
// A Wednesday, 12:00 in Berlin. The planned hour is 8:00.
const now = Date.parse('2026-03-18T11:00:00Z')
const eight = Date.parse('2026-03-18T07:00:00Z')

await test('agents of many websites spread over the window and keep their minute', () => {
  const rows = Array.from({ length: 400 }, () => row())
  const slots = dueStarts(rows, now).map((s) => s.slot)
  assert.equal(slots.length, 400)
  assert.ok(slots.every((slot) => slot >= eight && slot < eight + spreadMs))
  const quarters = [0, 1, 2].map(
    (n) =>
      slots.filter((s) => s >= eight + n * (spreadMs / 3) && s < eight + (n + 1) * (spreadMs / 3))
        .length,
  )
  assert.ok(
    quarters.every((n) => n > 80),
    String(quarters),
  )
  assert.deepEqual(
    dueStarts(rows, now).map((s) => s.slot),
    slots,
  )
  // Within the window only those whose minute has come are due for today.
  const early = dueStarts(rows, eight + spreadMs / 2).filter((s) => s.slot >= eight).length
  assert.ok(early > 120 && early < 280, String(early))
})

await test('weeks of missed times are one start and a done time never repeats', () => {
  const old = row(eight - 21 * 86_400_000, 'started')
  const [due, ...more] = dueStarts([old], now)
  assert.ok(due && due.slot >= eight && !more.length)
  for (const outcome of ['started', 'waiting', 'nothing_to_do', 'stopped'] as const)
    assert.deepEqual(dueStarts([{ ...old, slot: due.slot, outcome, checkedAt: 1 }], now), [])
})

await test('a blocked time is checked again after a while, not on every pass', () => {
  const base = row()
  const [{ slot } = assert.fail()] = dueStarts([base], now)
  const blocked = { ...base, slot, outcome: 'balance' as const }
  assert.deepEqual(dueStarts([{ ...blocked, checkedAt: now - retryMs + 1 }], now), [])
  assert.equal(dueStarts([{ ...blocked, checkedAt: now - retryMs }], now).length, 1)
})
