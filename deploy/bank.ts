import { createHash } from 'node:crypto'
import { statSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { cloudReceipt, connectReceipt } from '@crawlfoundry/core/invoice'
import {
  bankHash,
  bankLine,
  bankReceipt,
  bankScope,
  connectMovement,
  connectStatement,
  continuedBook,
  ContinueConnectBook,
  cloudApproval,
  ApproveCloud,
  BankCommand,
  CreditCloud,
  CreditConnect,
  ReconcileConnect,
  ReconcileCloud,
  RevokeCloud,
  StatementCommand,
  statementPeriod,
  validPeriod,
} from '@crawlfoundry/contracts/bank'

const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{5,159}$/)
const args = z.object({
  email: z.email(),
  organization: bankScope.organization,
  workspace: bankScope.workspace,
  receipt: z.tuple([z.string().min(1)]),
  confirm: z.boolean().optional(),
  grant: z.uuid().optional(),
})
const receipt = z.strictObject({ ...bankReceipt, reference })
const statement = z
  .strictObject({
    ...bankScope,
    ...statementPeriod,
    openingCents: z.int(),
    closingCents: z.int(),
    entries: z.array(z.strictObject({ ...bankLine, reference })).max(5000),
  })
  .refine(validPeriod)
const continuation = z.strictObject({
  ...continuedBook,
  openingCents: z.int(),
  closingCents: z.int(),
  entries: z
    .array(connectMovement.omit({ bankReference: true }).extend({ reference }))
    .min(1)
    .max(5000),
})
const posted = z.strictObject({
  ...bankLine,
  bookedAtMs: z.coerce.number().int().positive(),
  hash: bankHash,
  netCents: z.int().positive(),
  taxCents: z.int().nonnegative(),
  valid: z.boolean().nullable(),
})
const snapshot = z.strictObject({
  known: z.boolean(),
  wallet: z.boolean().nullable(),
  openHolds: z.int().nonnegative(),
  debtCents: z.coerce.number().int().nonnegative(),
  entries: z.array(posted).max(5000),
})
const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')

function document(file: string) {
  const info = statSync(file)
  if (!info.isFile() || !info.size || info.size > 2 * 1024 * 1024)
    throw new Error('Supply one receipt of up to 2 MiB')
  const bytes = readFileSync(file)
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  let fields = (source.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length ?? 0) + 1
  const value: unknown = JSON.parse(
    source,
    function (this: unknown, _key: string, v: unknown, ctx?: { source?: string }) {
      if (!Array.isArray(this)) fields--
      if (typeof v === 'number' && (!Number.isSafeInteger(v) || String(v) !== ctx?.source))
        throw new Error('Use plain integer cents and timestamps')
      return v
    },
  )
  if (fields !== 0) throw new Error('Repeated bank field')
  return { value, evidenceHash: sha(bytes) }
}

export function prepareBankCommand(
  action:
    | 'record-payment'
    | 'check-statement'
    | 'credit-cloud-payment'
    | 'credit-connect-payment'
    | 'reconcile-connect'
    | 'reconcile-cloud'
    | 'continue-connect-book'
    | 'approve-cloud-funding'
    | 'revoke-cloud-funding',
  options: unknown,
) {
  if (action === 'revoke-cloud-funding') {
    const { email, organization, workspace, grant, confirm } = args
      .omit({ receipt: true })
      .parse(options)
    return {
      action,
      command: RevokeCloud.parse({ action, email, organization, workspace, grant, confirmed: confirm }),
    }
  }
  const {
    email,
    organization,
    workspace,
    receipt: [file],
    confirm,
    grant,
  } = args.parse(options)
  if (action !== 'check-statement' && !confirm)
    throw new Error('Verify the settled original before using --confirm')
  const needsGrant = [
    'credit-cloud-payment',
    'credit-connect-payment',
    'reconcile-connect',
    'continue-connect-book',
  ].includes(action)
  if (needsGrant !== Boolean(grant))
    throw new Error('Supply --grant only for wallet credits or Connect reconciliation')
  if (action === 'check-statement' && confirm) throw new Error('Read-only checks take no confirmation')
  const { value, evidenceHash } = document(file)
  if (action === 'reconcile-cloud') {
    const receipt = cloudReceipt(value)
    if (receipt.organization !== organization || receipt.workspace !== workspace)
      throw new Error('Supplier invoice scope mismatch')
    return {
      action,
      command: ReconcileCloud.parse({ action, email, confirmed: true, ...receipt, evidenceHash }),
    }
  }
  if (action === 'reconcile-connect') {
    const receipt = connectReceipt(value)
    if (receipt.organization !== organization || receipt.workspace !== workspace)
      throw new Error('Supplier invoice scope mismatch')
    return {
      action,
      command: ReconcileConnect.parse({
        action,
        email,
        grant,
        confirmed: true,
        ...receipt,
        evidenceHash,
      }),
    }
  }
  const scope = z.object(bankScope).parse(value)
  if (scope.organization !== organization || scope.workspace !== workspace)
    throw new Error('Payment scope mismatch')
  if (action === 'continue-connect-book') {
    const { openingCents, closingCents, entries, ...book } = continuation.parse(value)
    let closing = BigInt(openingCents)
    const movements = entries.map(({ reference, ...line }) => {
      if (line.bookedAtMs < book.fromMs || line.bookedAtMs >= book.untilMs)
        throw new Error('Entry outside statement period')
      closing += BigInt(change(line))
      return { ...line, bankReference: sha(reference) }
    })
    if (closing !== BigInt(closingCents)) throw new Error('Statement closing balance mismatch')
    return {
      action,
      command: ContinueConnectBook.parse({
        action,
        email,
        grant,
        confirmed: true,
        ...book,
        evidenceHash,
        statementHash: sha(connectStatement(movements)),
      }),
    }
  }
  if (action === 'approve-cloud-funding') {
    const approval = cloudApproval.parse(value)
    return {
      action,
      command: ApproveCloud.parse({
        action,
        email,
        confirmed: true,
        approval: { ...approval, evidenceHash },
      }),
    }
  }
  if (
    action === 'record-payment' ||
    action === 'credit-cloud-payment' ||
    action === 'credit-connect-payment'
  ) {
    const schema =
      action === 'credit-connect-payment' ? receipt.extend({ agreement: z.uuid() }) : receipt
    const { reference, ...entry } = schema.parse(value)
    const input = {
      action,
      email,
      confirmed: true,
      entry: { ...entry, bankReference: sha(reference), evidenceHash },
    }
    if (action === 'credit-connect-payment')
      return { action, command: CreditConnect.parse({ ...input, grant }) }
    return action === 'credit-cloud-payment'
      ? { action, command: CreditCloud.parse({ ...input, grant }) }
      : { action, command: BankCommand.parse(input) }
  }
  const input = statement.parse(value)
  const { fromMs, untilMs } = input
  if (input.entries.some((item) => item.bookedAtMs < fromMs || item.bookedAtMs >= untilMs))
    throw new Error('Entry outside statement period')
  return {
    action,
    command: StatementCommand.parse({ action, ...scope, email, fromMs, untilMs }),
    input,
    evidenceHash,
  }
}

type Line = z.infer<typeof statement>['entries'][number]
const change = (v: Omit<Line, 'reference'>) =>
  (v.kind === 'payment' || v.kind === 'reinstate' ? v.grossCents : -v.grossCents) - v.feeCents

// A statement contains settled movements only. Internal holds neither appear
// as bank movements nor make a missing refund disappear.
export function compareStatement(
  statement: Extract<ReturnType<typeof prepareBankCommand>, { action: 'check-statement' }>,
  evidence: unknown,
) {
  const { input, evidenceHash } = statement
  const { known, wallet, openHolds, debtCents, entries } = snapshot.parse(evidence)
  const findings: { issue: string; referenceSha256?: string }[] = []
  const byHash = new Map(entries.map((row) => [row.hash, row]))
  if (!known) findings.push({ issue: 'unknown_account' })
  if (!wallet) findings.push({ issue: 'wallet' })
  const seen = new Set<string>()
  let closing = BigInt(input.openingCents)
  for (const line of input.entries) {
    const key = sha(line.reference)
    const ref = { referenceSha256: key }
    closing += BigInt(change(line))
    if (seen.has(key)) {
      findings.push({ issue: 'duplicate_statement', ...ref })
      continue
    }
    seen.add(key)
    const local = byHash.get(key)
    if (!local) {
      findings.push({ issue: 'missing_local', ...ref })
      continue
    }
    if (local.kind !== line.kind || local.bookedAtMs !== line.bookedAtMs)
      findings.push({ issue: 'identity', ...ref })
    if (local.grossCents !== line.grossCents || local.feeCents !== line.feeCents)
      findings.push({ issue: 'amount', ...ref })
  }
  for (const entry of entries) {
    if (!seen.has(entry.hash)) findings.push({ issue: 'missing_statement', referenceSha256: entry.hash })
    if (!entry.valid || entry.netCents + entry.taxCents !== entry.grossCents)
      findings.push({ issue: 'ledger', referenceSha256: entry.hash })
  }
  if (closing !== BigInt(input.closingCents)) findings.push({ issue: 'closing_balance' })
  return {
    matched: findings.length === 0,
    evidenceSha256: evidenceHash,
    channel: input.channel,
    statementLines: input.entries.length,
    localLines: entries.length,
    openHolds,
    debtCents,
    findings,
  }
}
