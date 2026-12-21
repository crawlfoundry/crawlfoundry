import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  RoleEvidence,
  organizationProof,
  preflightRoles,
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
  assert.throws(() => preflightRoles(manual, request, () => ({ ready: false })))
  assert.deepEqual(
    preflightRoles(manual, request, () => ({ ready: true })),
    {
      email: request.email,
      organization: team,
      operatorProof: { userId: actor, organization: null },
      ownerProof: { userId: actor, organization: team },
    },
  )
  await using copy = await recoveryFolder()
  const target = { home: copy.home, id: 'cf0000000000000002', epoch: randomUUID() }
  saveRoles(target, source, manual)
  const saved = readRoles(target, source)
  assert.throws(() => organizationProof(saved, other), /Verify/)
  assert.deepEqual(organizationProof(saved, other, other + ':' + actor), {
    userId: actor,
    organization: other,
  })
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
