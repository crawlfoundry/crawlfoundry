import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maintain } from '@crawlfoundry/database/operator'
import { prepareBankCommand, compareStatement } from '../deploy/bank.ts'

const email = 'owner@demo.example'
const hash = () => createHash('sha256').update(randomUUID()).digest('hex')

/** Synthetic documents through the same parser and operator as the packaged CLI. */
export function cloudBank(
  migrate: string,
  scope: {
    epoch: string
    organization: string
    workspace: string
    accountId: string
    priceVersion: number
  },
) {
  const { accountId, priceVersion, ...tenant } = scope
  const common = { ...tenant, channel: 'cloud', mode: 'live', currency: 'EUR', accountHash: hash() }
  const grant = randomUUID()
  const approval = {
    ...common,
    id: grant,
    accountId,
    priceVersion,
    taxVersion: 'test-1',
    agreementHash: hash(),
    legalHash: hash(),
    taxHash: hash(),
    expiresAtMs: Date.now() + 3600000,
  }
  const payment = (id = randomUUID()) => ({
    ...common,
    id,
    paymentId: id,
    linked: null,
    reference: randomUUID(),
    basis: 'payment',
    kind: 'payment',
    taxVersion: approval.taxVersion,
    grossCents: 1190,
    taxCents: 190,
    netCents: 1000,
    feeCents: 23,
    bookedAtMs: Date.now(),
  })
  function command(
    action: Parameters<typeof prepareBankCommand>[0],
    document: object,
    extra: object = {},
  ) {
    mkdirSync('.agent-work/staging', { recursive: true })
    using folder = mkdtempDisposableSync('.agent-work/staging/cloud-')
    const file = join(folder.path, 'private')
    writeFileSync(file, JSON.stringify(document))
    return prepareBankCommand(action, {
      ...tenant,
      email,
      receipt: [file],
      confirm: action !== 'check-statement',
      ...extra,
    })
  }
  const post = (prepared: ReturnType<typeof command>) =>
    maintain(migrate, tenant.epoch, prepared.command)
  return {
    common,
    approval,
    payment,
    command,
    approve: (override: object = {}, extra: object = {}) =>
      post(command('approve-cloud-funding', { ...approval, ...override }, extra)),
    revoke: () => post(command('revoke-cloud-funding', {}, { grant })),
    credit: (entry: object = payment(), extra: object = {}) =>
      post(command('credit-cloud-payment', entry, { grant, ...extra })),
    record: (entry: object) => post(command('record-payment', entry)),
    async statement(input: object) {
      const prepared = command('check-statement', { ...common, ...input })
      if (prepared.action !== 'check-statement') throw new Error('Statement expected')
      return compareStatement(prepared, await post(prepared))
    },
  }
}
