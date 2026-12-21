import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { prepareBankCommand, compareStatement } from '../../deploy/bank.ts'

const scope = {
  organization: randomUUID(),
  workspace: randomUUID(),
  epoch: randomUUID(),
  channel: 'connect',
  mode: 'live',
  currency: 'EUR',
  accountHash: 'a'.repeat(64),
}
const incoming = {
  reference: 'transfer-original',
  kind: 'payment',
  bookedAtMs: 1000,
  grossCents: 1190,
  feeCents: 23,
}
const returned = {
  reference: 'refund-one',
  kind: 'refund',
  bookedAtMs: 1200,
  grossCents: 595,
  feeCents: 0,
}
const statement = {
  ...scope,
  fromMs: 1000,
  untilMs: 1300,
  openingCents: 100,
  closingCents: 672,
  entries: [incoming, returned],
}
function row({ reference, ...line }: typeof incoming, taxCents: number) {
  return {
    ...line,
    hash: createHash('sha256').update(reference).digest('hex'),
    taxCents,
    netCents: line.grossCents - taxCents,
    valid: true,
  }
}
const evidence = {
  known: true,
  wallet: true,
  debtCents: 0,
  openHolds: 1,
  entries: [row(incoming, 190), row(returned, 95)],
}

await test('EUR statements compare each signed amount, fee and closing balance without forwarding the file', () => {
  mkdirSync('.agent-work/staging', { recursive: true })
  using folder = mkdtempDisposableSync('.agent-work/staging/statement-')
  const file = join(folder.path, 'private')
  const options = {
    organization: scope.organization,
    workspace: scope.workspace,
    email: 'owner@demo.example',
    receipt: [file],
  }
  const read = (doc = statement) => {
    writeFileSync(file, JSON.stringify(doc))
    const result = prepareBankCommand('check-statement', options)
    assert.equal(result.action, 'check-statement')
    return result
  }
  const prepared = read()
  const result = compareStatement(prepared, evidence)
  assert.equal(result.matched, true)
  assert.equal(result.openHolds, 1)
  assert.deepEqual(compareStatement(read(), evidence), result)
  for (const line of statement.entries)
    assert.ok(!JSON.stringify([result, prepared.command]).includes(line.reference))
  assert.ok(!('entries' in prepared.command))
  const issues = (statementInput = statement, input = evidence) =>
    compareStatement(read(statementInput), input).findings.map((f) => f.issue)
  assert.deepEqual(issues({ ...statement, closingCents: 0 }), ['closing_balance'])
  assert.deepEqual(issues({ ...statement, entries: [incoming, returned, returned] }), [
    'duplicate_statement',
    'closing_balance',
  ])
  assert.deepEqual(issues({ ...statement, entries: [incoming, { ...returned, feeCents: 1 }] }), [
    'amount',
    'closing_balance',
  ])
  assert.deepEqual(
    issues({ ...statement, entries: [incoming, { ...returned, reference: 'ref-other' }] }),
    ['missing_local', 'missing_statement'],
  )
  assert.deepEqual(issues({ ...statement, entries: [incoming, { ...returned, bookedAtMs: 1201 }] }), [
    'identity',
  ])
  assert.deepEqual(issues(statement, { ...evidence, wallet: false }), ['wallet'])
  assert.deepEqual(issues(statement, { ...evidence, known: false }), ['unknown_account'])
  assert.deepEqual(
    issues(statement, {
      ...evidence,
      entries: [evidence.entries[0]!, { ...evidence.entries[1]!, valid: false }],
    }),
    ['ledger'],
  )
  assert.throws(() => read({ ...statement, entries: [{ ...incoming, bookedAtMs: 1300 }] }))
  assert.throws(() => read({ ...statement, mode: 'test' }))
  assert.throws(() => read({ ...statement, currency: 'USD' }))
  assert.throws(() => read({ ...statement, organization: randomUUID() }))
  for (const raw of [
    '"feeCents":23,"feeCents":23',
    '"feeCents":23.00000000000000001',
    '"feeCents":2.3e1',
  ]) {
    writeFileSync(file, JSON.stringify(statement).replace('"feeCents":23', raw))
    assert.throws(() => prepareBankCommand('check-statement', options))
  }
})
