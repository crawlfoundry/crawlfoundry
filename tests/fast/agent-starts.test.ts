import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentId, StartTask, StartQuote, Wake, type StartOutcome } from '@crawlfoundry/contracts/agents'
import { defaultAgentModel, schedulePass } from '@crawlfoundry/core/agent-loop'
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

await test('wallet confirmation binds the offer and cannot combine payers or exceed five euros', () => {
  const approval = { expiresAt: now + 300000, proof: 'a'.repeat(64) }
  const input = { key: randomUUID(), maximumCents: 500, wallet: approval }
  assert.deepEqual(StartTask.parse(input), input)
  for (const extra of [
    { maximumCents: 501 },
    { maximumCents: 0 },
    { connect: approval },
    { direct: approval },
    { wallet: { expiresAt: now } },
    { wallet: { ...approval, payer: 'wallet' } },
    { wallet: { ...approval, proof: 'changed' } },
  ])
    assert.equal(StartTask.safeParse({ ...input, ...extra }).success, false)
  const rates = {
    eurPerUsd: '1',
    inputUsdPer1M: '2',
    outputUsdPer1M: '6',
    fetchedAt: now,
    tariff: 'b'.repeat(64),
  }
  const quote = { agentId: row().agentId, maximumCents: 500, availableCents: 500, plannedAt: null }
  const wallet = { ...approval, payer: 'wallet', model: 'test/model', markupPercent: 50, rates }
  assert.deepEqual(StartQuote.parse({ ...quote, wallet }).wallet, wallet)
  for (const patch of [{ rates: undefined }, { payer: 'connect' }, { privateAccount: 'hidden' }])
    assert.equal(StartQuote.safeParse({ ...quote, wallet: { ...wallet, ...patch } }).success, false)
  assert.deepEqual(StartQuote.parse(quote), quote)
  assert.equal(
    StartQuote.safeParse({ ...quote, wallet: { ...wallet, markupPercent: 40 } }).success,
    false,
  )
  const connect = { ...approval, model: 'test/model', markupPercent: 40 }
  assert.deepEqual(StartQuote.parse({ ...quote, connect }), { ...quote, connect })
})

await test('an instruction keeps its own price beside a pending wallet run', async () => {
  const { workspaceId, agentId } = row()
  const wake = Wake.parse({
    wakeId: randomUUID(),
    packageId: PackageId.parse(randomUUID()),
    targetAgent: agentId,
    reason: 'user_start_now',
    byActor: 'user:fixture',
    maximumCents: 50,
    requestedAt: now,
    note: null,
    runId: null,
    state: 'open',
  })
  const admitted: (number | null)[] = []
  await schedulePass({
    store: {
      schedule: () => Promise.resolve([]),
      openWakes: () =>
        Promise.resolve([
          { ...wake, workspaceId, instructionVersion: 3, legacyModel: defaultAgentModel },
        ]),
      price: () => Promise.resolve({ billed: true, channel: 'cloud', priceVersion: 4 } as const),
      admit: (run) => {
        admitted.push(run.priceVersion)
        return Promise.resolve('admitted' as const)
      },
    },
    models: { available: () => [], open: () => null },
    clock: () => now,
    knowledgeVersion: 'fixture',
  })
  assert.deepEqual(admitted, [3])
})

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
