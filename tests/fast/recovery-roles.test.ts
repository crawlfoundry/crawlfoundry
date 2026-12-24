import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { recoveryReview } from '../recovery-review.ts'
import { recoveryReceipts, reviewedReceipts } from '../../deploy/receipts.ts'
import {
  RoleEvidence,
  organizationProof,
  preflightRoles,
  readRecoveryReview,
  readRoles,
  recoveryProofs,
  requireActiveSource,
  retireSource,
  saveRoles,
} from '../../deploy/recovery-roles.ts'

const key = () => randomBytes(32).toString('hex')
const team = randomUUID()
const other = randomUUID()
const operator = key()
const member = key()
const owners = [{ organization: team, account: member, digest: key() }]
const source = 'cf0000000000000001'
const manual = { mode: 'manual' } as const
const fingerprint = createHash('sha256')
  .update(JSON.stringify([operator, owners]))
  .digest('hex')
const confirmed = RoleEvidence.parse({
  mode: 'source',
  sourceEpoch: randomUUID(),
  roles: { operator, owners, fingerprint },
})

await test('a stopped source cannot be overridden by a manual role or a different organization', () => {
  assert.deepEqual(recoveryProofs(confirmed), { operatorProof: operator })
  assert.deepEqual(recoveryProofs(confirmed, team), {
    operatorProof: operator,
    organization: team,
    ownerProof: owners[0]?.digest,
  })
  assert.throws(() => recoveryProofs(confirmed, other))
  assert.throws(() => recoveryProofs(confirmed, team, randomUUID()))
  assert.throws(() => organizationProof(confirmed, team, team + ':' + randomUUID()))
  assert.throws(() =>
    RoleEvidence.parse({ ...confirmed, roles: { operator, owners, fingerprint: key() } }),
  )
  assert.throws(() =>
    RoleEvidence.parse({
      ...confirmed,
      roles: { operator, owners: [...owners, ...owners], fingerprint },
    }),
  )
})

await test('source-loss approval explicitly binds each verified identity and organization', async () => {
  const actor = randomUUID()
  assert.throws(() => recoveryProofs(manual))
  assert.throws(() => recoveryProofs(manual, team, actor))
  assert.throws(() => recoveryProofs(manual, undefined, actor, team + ':' + actor))
  for (const scope of [
    'true',
    actor,
    other + ':' + actor,
    team + ':',
    team + ':' + actor + ':' + actor,
  ]) {
    assert.throws(() => organizationProof(manual, team, scope))
  }
  const request = {
    email: 'operator@demo.example',
    organization: team,
    verifiedOperator: actor,
    verifiedOwner: team + ':' + actor,
  }
  await using copy = await recoveryFolder()
  const target = { home: copy.home, id: 'cf0000000000000002', epoch: randomUUID() }
  const record = recoveryReview(target.epoch, Date.now() - 1, actor, team)
  const info = {
    target: target.id,
    source,
    epoch: target.epoch,
    at: record.backupAt,
    fingerprint: record.archiveSha256,
  }
  const file = join(copy.home, 'review.json')
  const write = (value: string) => writeFile(file, value, { mode: 0o600 })
  const read = () => readRecoveryReview(file, info)
  assert.throws(() => readRecoveryReview(undefined, info), /recovery-review/)
  for (const stale of [
    { source: 'cf0000000000000003' },
    { target: source },
    { epoch: randomUUID() },
    { backupAt: record.backupAt - 1 },
    { archiveSha256: key() },
    { sourceRetired: false },
    { reconciled: false },
    { from: record.backupAt },
    { through: record.backupAt - 1 },
    { reviewedAt: Date.now() + 60000 },
    { rolesAndRevocations: undefined },
    { erasures: undefined },
    { erasureReceiptsSha256: undefined },
    { erasureReceiptsSha256: 'invalid' },
    { paymentsAndReservations: undefined },
    { approvalsAndPublications: undefined },
    { callsAndReceipts: undefined },
  ]) {
    await write(JSON.stringify({ ...record, ...stale }))
    assert.throws(read)
  }
  await write(JSON.stringify(record).replace('{', '{"reconciled":false,'))
  assert.throws(read)
  await write(JSON.stringify(record))
  const reviewed = { ...manual, review: read() }
  assert.deepEqual(reviewed.review, record)
  const legacy = { ...info, fingerprint: undefined }
  assert.throws(() => readRecoveryReview(file, legacy), /Restore the original archive/)
  assert.deepEqual(readRecoveryReview(file, legacy, manual), record)
  assert.throws(() =>
    readRecoveryReview(file, info, { ...manual, review: { ...record, erasureReceiptsSha256: key() } }),
  )
  assert.throws(() =>
    readRecoveryReview(file, legacy, { ...manual, review: { ...record, archiveSha256: key() } }),
  )
  assert.throws(() => preflightRoles(manual, request, () => ({ ready: true })), /review/)
  assert.throws(() => preflightRoles(reviewed, request, () => ({ ready: false })))
  assert.deepEqual(
    preflightRoles(reviewed, request, () => ({ ready: true })),
    {
      email: request.email,
      organization: team,
      operatorProof: { userId: actor, organization: null },
      ownerProof: { userId: actor, organization: team },
      review: record,
    },
  )
  saveRoles(target, source, manual)
  assert.deepEqual(readRoles(target, source), manual)
  const historical = structuredClone(record)
  delete historical.erasureReceiptsSha256
  const previous = { ...manual, review: historical }
  saveRoles(target, source, previous)
  assert.deepEqual(readRoles(target, source), previous)
  assert.deepEqual(readRecoveryReview(file, legacy, previous), record)
  saveRoles(target, source, reviewed)
  assert.throws(() =>
    saveRoles(target, source, { ...manual, review: { ...record, erasureReceiptsSha256: key() } }),
  )
  const saved = readRoles(target, source)
  assert.deepEqual(saved, reviewed)
  assert.throws(() => organizationProof(saved, other), /Verify/)
  assert.deepEqual(organizationProof(saved, other, other + ':' + actor), {
    userId: actor,
    organization: other,
  })
})

await test('source-loss retries compare the exact set before overwriting local replay evidence', async () => {
  await using copy = await recoveryFolder()
  const epoch = randomUUID()
  const empty = recoveryReview(epoch, Date.now(), randomUUID())
  const first = '1'.repeat(64)
  const last = 'a'.repeat(64)
  const review = {
    ...empty,
    erasureReceiptsSha256: createHash('sha256')
      .update(first + '\n' + last + '\n')
      .digest('hex'),
  }
  const read = (items: string[]) => reviewedReceipts(copy.home, epoch, { receipt: items }, review)
  const file = join(copy.home, 'receipts.txt')
  const input = { 'receipt-file': [file] }
  const fromFile = () => reviewedReceipts(copy.home, epoch, input, review)
  await writeFile(file, '', { mode: 0o600 })
  assert.deepEqual(reviewedReceipts(copy.home, epoch, input, empty), [])
  assert.throws(fromFile, /entire erasure list/)
  assert.throws(
    () => reviewedReceipts(copy.home, epoch, { ...input, receipt: [last] }, review),
    /never both/,
  )
  assert.throws(
    () => reviewedReceipts(copy.home, epoch, { 'receipt-file': [file, file] }, review),
    /one complete/,
  )
  await writeFile(file, first + '\n' + last + '\n')
  assert.deepEqual(fromFile(), [first, last])
  assert.deepEqual(reviewedReceipts(copy.home, epoch, {}, empty), [])
  assert.throws(() => reviewedReceipts(copy.home, epoch, { receipt: [first] }, empty))
  assert.throws(() => read([]))
  assert.throws(() => read([first, first]))
  assert.throws(() => read([first, key()]))
  const stored = recoveryReceipts(copy.home, epoch, read([last, first, last]))
  assert.deepEqual(stored, [last, first])
  assert.throws(() => read([key()]))
  assert.throws(() => reviewedReceipts(copy.home, randomUUID(), {}, review))
  assert.deepEqual(read([]), stored)
  assert.deepEqual(read([first]), stored)
  await writeFile(file, first + '\n')
  assert.throws(fromFile, /entire erasure list/)
  await writeFile(file, (first + '\n').repeat(16_385))
  assert.throws(fromFile, /private recovery record/)
  assert.deepEqual(read([]), stored)
  await writeFile(join(copy.home, 'erasure-replay.json'), JSON.stringify({ epoch, receipts: [last] }))
  assert.throws(() => read([]))
  assert.deepEqual(read([first]), stored)
})

async function recoveryFolder() {
  const base = resolve('.agent-work/staging')
  await mkdir(base, { recursive: true })
  const parent = await realpath(base)
  const home = await mkdtemp(join(parent, 'role-recovery-'))
  await mkdir(join(home, 'secrets'), { mode: 0o700 })
  return {
    home,
    async [Symbol.asyncDispose]() {
      assert.equal(dirname(home), parent)
      assert.equal(await realpath(home), home)
      await rm(home, { recursive: true, maxRetries: 3 })
    },
  }
}

await test('interrupted role handoff is bound to the exact source, destination and recovery epoch', async () => {
  await using folder = await recoveryFolder()
  const { home } = folder
  const target = { home, id: 'cf0000000000000002', epoch: randomUUID() }
  assert.equal(confirmed.mode, 'source')
  saveRoles(target, source, confirmed)
  assert.deepEqual(readRoles(target, source), confirmed)
  assert.throws(() => saveRoles(target, source, { ...confirmed, sourceEpoch: randomUUID() }))
  assert.throws(() => readRoles(target, 'cf0000000000000003'))
  assert.throws(() => readRoles({ ...target, id: source }, source))
  assert.throws(() => readRoles({ ...target, epoch: randomUUID() }, source))
  assert.throws(() => saveRoles(target, source, manual))
  const path = join(home, 'recovery-roles.json')
  const original = await readFile(path, 'utf8')
  await writeFile(path, original.replace(JSON.stringify(confirmed), JSON.stringify(manual)))
  assert.throws(() => readRoles(target, source), /does not match/)
  await writeFile(path, original.replace(operator, key()))
  assert.throws(() => readRoles(target, source))
  await writeFile(path, 'incomplete')
  assert.throws(() => readRoles(target, source))
  await writeFile(path, original)
  await writeFile(join(home, 'secrets', 'recovery-roles'), key())
  assert.throws(() => readRoles(target, source), /does not match/)
})

await test('the controller permits a source restart only after a definite, matching retirement refusal', async () => {
  await using initial = await recoveryFolder()
  await using copy = await recoveryFolder()
  const old = { home: initial.home, id: source, epoch: randomUUID() }
  const target = { home: copy.home, id: 'cf0000000000000002', epoch: randomUUID() }
  const start = () => requireActiveSource(old.home)
  let probes = 0,
    attempts = 0
  const request = { email: 'operator@demo.example' }
  const available = { ready: true, organizations: [team], accounts: [member] }
  const refusal = { retired: false, reason: 'roles_changed', targetEpoch: target.epoch, fingerprint }
  const run = (answer: () => unknown, ready = available) =>
    retireSource(
      target,
      old,
      request,
      (command) => {
        assert.deepEqual(command, { action: 'preflight', ...request, operatorProof: operator })
        return ready
      },
      (command) => {
        if (command.action === 'recovery-roles') {
          probes++
          return { operator, owners, fingerprint }
        }
        assert.deepEqual(command, { action: 'retire', targetEpoch: target.epoch, fingerprint })
        assert.throws(start, /retired/)
        attempts++
        return answer()
      },
    )
  for (const unavailable of [
    { ...available, accounts: [key()] },
    { ...available, organizations: [team, other] },
  ]) {
    assert.throws(() => run(() => assert.fail(), unavailable), /Current owner unavailable/)
    assert.doesNotThrow(start)
  }
  assert.equal(attempts, 0)
  assert.throws(() => run(() => refusal), /roles changed/)
  assert.doesNotThrow(start)
  assert.throws(
    () =>
      run(() => {
        throw new Error('lost reply')
      }),
    /lost reply/,
  )
  assert.throws(start, /retired/)
  assert.throws(() => run(() => ({ ...refusal, targetEpoch: randomUUID() })))
  assert.throws(() => run(() => ({ ...refusal, fingerprint: key() })))
  assert.throws(start, /retired/)
  assert.deepEqual(
    run(() => ({ retired: true, receipts: [] })),
    { receipts: [], admission: { ...request, operatorProof: operator } },
  )
  assert.throws(start, /retired/)
  const retiredConnect = { sourceEpoch: old.epoch, targetEpoch: target.epoch, id: randomUUID() }
  for (const field of ['sourceEpoch', 'targetEpoch']) {
    assert.throws(() =>
      run(() => ({
        retired: true,
        receipts: [],
        retiredConnect: { ...retiredConnect, [field]: randomUUID() },
      })),
    )
    assert.throws(start, /retired/)
  }
  assert.deepEqual(
    run(() => ({ retired: true, receipts: [], retiredConnect })),
    {
      receipts: [],
      admission: { ...request, operatorProof: operator },
      retiredConnect,
    },
  )
  assert.equal(probes, 4)
})
