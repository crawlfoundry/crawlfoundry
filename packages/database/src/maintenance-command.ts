import { z } from 'zod'
import { UpdateNotice } from '@crawlfoundry/contracts/update-notice'
import { ErasureReceipts, RecoveryReview } from '@crawlfoundry/contracts/recovery'
import { RedeliveryOrder } from '@crawlfoundry/contracts/keyword-orders'
import { WelcomeOwner, WelcomePeerCheck } from '@crawlfoundry/contracts/welcome-owner'
import { ApproveAgentSeller, RevokeAgentSeller } from '@crawlfoundry/contracts/agent-contract'
import {
  CheckRankingProbe,
  CloseSales,
  EndAgreement,
  LimitConnect,
  OpenSales,
  RankingProbe,
  RecordAgreement,
  SupplierApproval,
  SupplierRevocation,
} from '@crawlfoundry/contracts/supplier-contract'
import {
  ApproveCloud,
  BankCommand,
  ContinueConnectBook,
  CreditCloud,
  CreditConnect,
  ReconcileConnect,
  ReconcileCloud,
  RevokeCloud,
  StatementCommand,
} from '@crawlfoundry/contracts/bank'
import type { Client } from 'pg'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import {
  HttpsOrigin,
  PublicHttpsOrigin,
  PublicCadence,
  publicInterval,
  publicLifetime,
  ownedPageLimit,
  PreviewOrigin,
  Slot,
} from '@crawlfoundry/contracts/fetch'

const email = z
  .email()
  .max(254)
  .toLowerCase()
  .refine((value) => value.indexOf('@') <= 64)
const owner = { email, organization: z.uuid().toLowerCase() }
const secret = z.string().min(64).max(512)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const evidence = z.union([
  digest,
  z.strictObject({ userId: z.string().min(1).max(200), organization: owner.organization.nullable() }),
])
const recovery = {
  email,
  organization: owner.organization.optional(),
  operatorProof: evidence,
  ownerProof: evidence.optional(),
  keywordJournal: digest.optional(),
  review: RecoveryReview.optional(),
}
export const Maintenance = z.discriminatedUnion('action', [
  WelcomeOwner,
  WelcomePeerCheck,
  ApproveAgentSeller,
  RevokeAgentSeller,
  SupplierApproval,
  SupplierRevocation,
  CheckRankingProbe,
  RankingProbe,
  z.strictObject({ action: z.literal('model-account') }),
  RecordAgreement,
  EndAgreement,
  OpenSales,
  CloseSales,
  LimitConnect,
  BankCommand,
  ContinueConnectBook,
  ApproveCloud,
  CreditCloud,
  CreditConnect,
  ReconcileConnect,
  ReconcileCloud,
  RevokeCloud,
  StatementCommand,
  z.strictObject({ action: z.literal('status'), recovery: z.literal(true).optional() }),
  z.strictObject({ action: z.literal('update-notice'), notice: UpdateNotice }),
  z
    .strictObject({
      action: z.literal('check-redelivery'),
      ...owner,
      workspace: z.uuid().toLowerCase(),
      order: RedeliveryOrder,
      area: z.literal(true).optional(),
      discovery: z.literal(true).optional(),
    })
    .refine((c) => !(c.area && c.discovery)),
  z.strictObject({
    action: z.literal('check-invoice'),
    ...owner,
    workspace: z.uuid().toLowerCase(),
    grant: z.uuid().toLowerCase().optional(),
    checks: z.literal(true).optional(),
    fromMs: z.int().nonnegative(),
    untilMs: z.int().positive(),
  }),
  z.strictObject({ action: z.literal('rankings-short-lists') }),
  z.strictObject({ action: z.literal('agent-receipts'), ...owner, workspace: z.uuid().toLowerCase() }),
  z.strictObject({
    action: z.literal('reconcile-agent'),
    ...owner,
    workspace: z.uuid().toLowerCase(),
    confirmed: z.literal(true),
    receipt: z
      .strictObject({
        runId: z.uuid().toLowerCase(),
        ref: z.uuid().toLowerCase(),
        accountId: z.uuid().toLowerCase().optional(),
        model: z.string().min(1).max(100).optional(),
        externalId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{5,159}$/),
        evidenceSha256: digest,
        outcome: z.enum(['charged', 'not_charged']),
        amountUsd: DecimalAmount,
      })
      .refine((value) =>
        value.outcome === 'not_charged' ? value.amountUsd === '0' : /[1-9]/.test(value.amountUsd),
      ),
  }),
  z.strictObject({ action: z.literal('site'), ...owner, origin: PreviewOrigin, activate: z.boolean() }),
  z
    .strictObject({
      action: z.literal('approve-public-https'),
      ...owner,
      workspace: z.uuid().toLowerCase(),
      origin: PublicHttpsOrigin,
      verification: z.literal('file').optional(),
      maxPages: z.literal(ownedPageLimit).optional(),
      cadence: PublicCadence.optional(),
      minutes: z.int().min(1),
      confirmed: z.literal(true),
    })
    .refine(
      ({ minutes, cadence, verification, maxPages }) =>
        (!maxPages || (verification === 'file' && !cadence)) &&
        minutes * 60_000 <= publicLifetime(cadence) &&
        (!cadence || minutes * 60_000 >= publicInterval[cadence] + 600_000),
    ),
  z.strictObject({
    action: z.literal('revoke-public-https'),
    ...owner,
    workspace: z.uuid().toLowerCase(),
    approvalId: z.uuid().toLowerCase(),
  }),
  z.strictObject({
    action: z.literal('approve-https-lab'),
    ...owner,
    workspace: z.uuid().toLowerCase(),
    origin: HttpsOrigin,
    slot: Slot,
    minutes: z.int().min(1).max(1440),
    confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('revoke-https-lab'),
    ...owner,
    workspace: z.uuid().toLowerCase(),
    approvalId: z.uuid().toLowerCase(),
  }),
  z.strictObject({
    action: z.literal('erase'),
    ...owner,
    workspace: z.uuid(),
    package: z.uuid(),
    confirmed: z.literal(true),
  }),
  z.strictObject({ action: z.literal('reset'), email, hash: secret }),
  z.strictObject({ action: z.literal('reader'), email, hash: secret, workspace: z.uuid() }),
  z.strictObject({
    action: z.literal('grant'),
    email,
    workspace: z.uuid(),
    client: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/),
    kind: z.enum(['mcp', 'api']),
    origin: z.url(),
  }),
  z.strictObject({ action: z.literal('revoke'), id: z.uuid() }),
  z.strictObject({
    action: z.literal('resume'),
    ...recovery,
    erasureReceipts: ErasureReceipts.optional(),
    retiredConnect: z
      .strictObject({ sourceEpoch: z.uuid(), targetEpoch: z.uuid(), id: z.uuid() })
      .optional(),
    hash: secret,
    reconciled: z.literal(true),
    backupAt: z.int().positive(),
  }),
  z.strictObject({
    action: z.literal('recover-organization'),
    ...owner,
    ownerProof: evidence,
    review: RecoveryReview.optional(),
    erasureReceipts: ErasureReceipts.optional(),
    hash: secret.optional(),
    reconciled: z.literal(true),
  }),
  z.strictObject({ action: z.literal('backup'), at: z.int().positive() }),
  z.strictObject({
    action: z.literal('verified'),
    at: z.int().positive(),
    archiveAt: z.int().positive(),
  }),
  z.strictObject({ action: z.literal('backup_failed') }),
  z.strictObject({ action: z.literal('candidates'), email }),
  z.strictObject({ action: z.literal('preflight'), ...recovery }),
  z.strictObject({ action: z.literal('approved'), backupAt: z.int().positive() }),
  z.strictObject({
    action: z.literal('replay'),
    ...recovery,
    receipts: z
      .array(z.string().regex(/^[0-9a-f]{64}$/))
      .min(1)
      .max(32),
  }),
  z.strictObject({ action: z.literal('recovery-roles'), targetEpoch: z.uuid() }),
  z.strictObject({ action: z.literal('retire'), targetEpoch: z.uuid(), fingerprint: digest }),
  z.strictObject({ action: z.literal('drain') }),
  z.strictObject({ action: z.literal('restart'), policy: z.string().min(1) }),
])
export type Command = z.infer<typeof Maintenance>
export async function log(db: Client, event: string, actor?: string, target?: string, at = Date.now()) {
  await db.query('INSERT INTO app.system_event(at,event,actor,target) VALUES($1,$2,$3,$4)', [
    at,
    event,
    actor,
    target,
  ])
}
