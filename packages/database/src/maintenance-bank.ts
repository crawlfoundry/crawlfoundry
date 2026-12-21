import { createHash } from 'node:crypto'
import type { Client } from 'pg'
import type { z } from 'zod'
import { connectStatement } from '@crawlfoundry/contracts/bank'
import type {
  ApproveCloud,
  BankCommand,
  ContinueConnectBook,
  CreditCloud,
  RevokeCloud,
  StatementCommand,
} from '@crawlfoundry/contracts/bank'
import { workspaceOperator } from './maintenance-sites.ts'
import { requireKeywordIdle } from './maintenance-status.ts'
import { administer } from './admin.ts'

// The caller verifies the original locally. The database receives only
// bounded posting fields and fingerprints. No routing details or free text.
export async function recordBankEntry(
  db: Client,
  epoch: string,
  cmd: z.infer<typeof BankCommand | typeof CreditCloud>,
) {
  const b = cmd.entry
  const { org, actor } = await workspaceOperator(db, b.workspace, cmd.email)
  if (org !== b.organization || epoch !== b.epoch) throw new Error('Payment scope mismatch')
  const entry = {
    id: b.id,
    organization_id: org,
    epoch,
    channel: b.channel,
    account_hash: b.accountHash,
    payment_id: b.paymentId,
    linked: b.linked,
    kind: b.kind,
    basis: b.basis,
    ledger_id: b.channel === 'connect' ? b.id : null,
    bank_reference: b.bankReference,
    evidence_hash: b.evidenceHash,
    gross: b.grossCents,
    net: b.netCents,
    tax: b.taxCents,
    fee: b.feeCents,
    tax_version: b.taxVersion,
    at: b.bookedAtMs,
    actor,
  }
  const record = 'jsonb_populate_record(NULL::billing.bank_entry,$1::jsonb)'
  const posted =
    cmd.action === 'credit-cloud-payment'
      ? await db.query<{ status: string }>(`SELECT billing.credit_cloud($2::uuid,${record}) AS status`, [
          entry,
          cmd.grant,
        ])
      : await db.query<{ status: string }>(
          `SELECT billing.record_bank_entry(${record},$2::integer) AS status`,
          [entry, b.cumulativeGrossCents ?? null],
        )
  return { status: posted.rows[0]!.status, evidenceSha256: b.evidenceHash }
}

export async function cloudFunding(
  db: Client,
  epoch: string,
  cmd: z.infer<typeof ApproveCloud | typeof RevokeCloud>,
) {
  const scope = cmd.action === 'approve-cloud-funding' ? cmd.approval : cmd
  const { org, actor } = await workspaceOperator(db, scope.workspace, cmd.email)
  if (org !== scope.organization) throw new Error('Approval scope mismatch')
  if (cmd.action === 'revoke-cloud-funding') {
    const changed = await db.query(
      `UPDATE billing.cloud_approval SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000)
      WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL AND epoch=$3 AND billing.cloud_installation($1,$3)`,
      [org, cmd.grant, epoch],
    )
    if (changed.rowCount !== 1) throw new Error('Active funding approval required')
    return { status: 'revoked' }
  }
  const a = cmd.approval
  if (a.epoch !== epoch) throw new Error('Approval epoch mismatch')
  const result = await db.query<{ status: string }>(
    'SELECT billing.approve_cloud(jsonb_populate_record(NULL::billing.cloud_approval,$1::jsonb)) AS status',
    [
      {
        id: a.id,
        organization_id: org,
        epoch,
        approver: actor,
        account_id: a.accountId,
        account_hash: a.accountHash,
        price_version: a.priceVersion,
        tax_version: a.taxVersion,
        agreement_hash: a.agreementHash,
        legal_hash: a.legalHash,
        tax_hash: a.taxHash,
        evidence_hash: a.evidenceHash,
        expires_at: a.expiresAtMs,
      },
    ],
  )
  return { status: result.rows[0]!.status, evidenceSha256: a.evidenceHash }
}

const postingMatches = `(e.id IS NOT NULL AND e.tranche=b.payment_id AND e.cents=b.net AND e.at=b.at
  AND e.gross=b.gross AND e.tax=b.tax AND e.fee=b.fee AND e.tax_version=b.tax_version AND e.currency='EUR'
  AND e.kind=CASE b.kind WHEN 'payment' THEN 'paid' WHEN 'reinstate' THEN 'reinstate' ELSE 'reverse' END
  AND b.net=(SELECT sum(t.cents) FROM billing.ledger_transfer t WHERE t.event_id=e.id))`

// Check the complete statement inside the same transaction that locks the
// installation and wallet. No historical credential is consulted or renewed.
export async function continueConnectBook(
  db: Client,
  epoch: string,
  cmd: z.infer<typeof ContinueConnectBook>,
) {
  const { org, actor } = await workspaceOperator(db, cmd.workspace, cmd.email)
  if (org !== cmd.organization || epoch !== cmd.epoch) throw new Error('Connect book scope mismatch')
  const { grant, accountHash, agreement, sourceEpoch, evidenceHash, statementHash } = cmd
  const scope = [
    org,
    epoch,
    sourceEpoch,
    accountHash,
    agreement,
    grant,
    actor,
    evidenceHash,
    statementHash,
  ]
  const approval = await db.query<{ same: boolean | null }>(
    `SELECT CASE WHEN c.grant_id IS NOT NULL THEN
       c.grant_id=$6 AND c.actor=$7 AND c.evidence_hash=$8 AND c.statement_hash=$9 END AS same
     FROM app.installation i JOIN billing.connect_handoff h ON h.target_epoch=i.epoch
     JOIN billing.wallet w ON w.organization_id=h.organization_id
     JOIN billing.connect_grant g ON g.organization_id=h.organization_id AND g.epoch=i.epoch
     LEFT JOIN billing.connect_continuation c ON c.organization_id=h.organization_id AND c.target_epoch=i.epoch
     WHERE h.organization_id=$1 AND i.epoch=$2 AND h.source_epoch=$3
       AND i.service_mode='connect-cloud' AND i.operator_id=$7 AND i.enabled AND NOT i.paused
       AND i.source_backup_at IS NOT NULL AND i.recovered_at<=$10
       AND $10<=floor(extract(epoch FROM statement_timestamp())*1000)
       AND NOT billing.test_profile() AND g.side='cloud' AND g.price_version>1
       AND g.id=$6 AND g.approver=$7 AND g.redeemed_at IS NOT NULL AND g.issued_at>=i.recovered_at
       AND g.account_hash=$4 AND g.agreement_id=$5 AND billing.connect_valid(g)
     FOR UPDATE OF w,g`,
    [...scope, cmd.untilMs],
  )
  const prior = approval.rows[0]
  if (!prior || prior.same === false)
    throw new Error('Verified retirement and a fresh Connect pairing required')
  if (prior.same) return { status: 'same', evidenceSha256: evidenceHash }
  await requireKeywordIdle(db)
  const movements = await db.query<Record<string, unknown>>(
    `SELECT b.id,b.payment_id AS "paymentId",b.kind,b.gross AS "grossCents",b.net AS "netCents",
       b.tax AS "taxCents",b.fee AS "feeCents",b.tax_version AS "taxVersion",b.at::float8 AS "bookedAtMs",
       b.bank_reference AS "bankReference",b.evidence_hash AS "evidenceHash",
       (b.account_hash=$3 AND b.epoch IN (SELECT billing.connect_epochs($1,$2,$3))
        AND b.at>=$4 AND b.at<$5 AND ${postingMatches}) AS valid
     FROM billing.bank_entry b LEFT JOIN billing.ledger_event e ON e.id=b.ledger_id AND e.organization_id=b.organization_id
     WHERE b.organization_id=$1 AND b.channel='connect' AND b.kind NOT IN ('hold','release') LIMIT 5001`,
    [org, sourceEpoch, accountHash, cmd.fromMs, cmd.untilMs],
  )
  const lines = movements.rows.map(({ valid, ...line }) => {
    if (valid !== true) throw new Error('Unmatched Connect posting')
    return line
  })
  if (createHash('sha256').update(connectStatement(lines)).digest('hex') !== statementHash)
    throw new Error('Incomplete Connect statement')
  const saved = await db.query(
    `INSERT INTO billing.connect_continuation(organization_id,target_epoch,account_hash,agreement_id,
       grant_id,actor,evidence_hash,statement_hash,at)
     SELECT h.organization_id,h.target_epoch,$4,$5,$6,$7,$8,$9,floor(extract(epoch FROM clock_timestamp())*1000)
     FROM billing.connect_handoff h JOIN billing.wallet w USING(organization_id)
     WHERE h.organization_id=$1 AND h.target_epoch=$2 AND h.source_epoch=$3 AND w.reserved=0
       AND h.book_hash=billing.connect_book_hash($1)
       AND NOT EXISTS(SELECT FROM billing.connect_payment p WHERE p.organization_id=$1
          AND (p.account_hash<>$4 OR p.agreement_id<>$5))
       AND NOT EXISTS(SELECT FROM billing.bank_entry b WHERE b.organization_id=$1 AND b.channel='connect'
          AND b.kind='hold' AND NOT EXISTS(SELECT FROM billing.bank_entry r WHERE r.linked=b.id))`,
    scope,
  )
  if (saved.rowCount !== 1) throw new Error('Reconcile the original Connect book first')
  const verified = await db.query(
    `SELECT FROM billing.connect_grant g JOIN billing.wallet w USING(organization_id)
     WHERE g.id=$1 AND billing.connect_funds(g,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)=w.balance`,
    [grant],
  )
  if (verified.rowCount !== 1) throw new Error('Unreconciled Connect wallet')
  return { status: 'continued', evidenceSha256: evidenceHash }
}

const statementScope = `b.organization_id=$1 AND b.channel=$3 AND b.account_hash=$4
  AND (b.epoch=$2 OR ($3='connect' AND b.epoch IN (SELECT billing.connect_epochs($1,$2,$4))))`

export function statementEvidence(url: string, epoch: string, cmd: z.infer<typeof StatementCommand>) {
  return administer(
    url,
    async (db) => {
      const { org } = await workspaceOperator(db, cmd.workspace, cmd.email, 'read-only')
      if (org !== cmd.organization || cmd.epoch !== epoch) throw new Error('Statement scope mismatch')
      const active = await db.query(
        "SELECT FROM app.installation WHERE epoch=$1 AND enabled AND NOT paused AND NOT billing.test_profile() AND current_setting('transaction_read_only')='on'",
        [epoch],
      )
      if (!active.rowCount) throw new Error('Active live account required')
      const scope = [org, epoch, cmd.channel, cmd.accountHash]
      const state = await db.query<{
        known: boolean
        wallet: boolean
        openHolds: number
        debtCents: string
      }>(
        `
   WITH entries AS (SELECT b.*,coalesce(c.ledger_id,b.ledger_id) AS posting FROM billing.bank_entry b
      LEFT JOIN billing.cloud_entry c ON c.bank_id=b.id AND c.organization_id=b.organization_id
      WHERE ${statementScope})
   SELECT EXISTS (SELECT FROM entries WHERE kind='payment') AS known,
    CASE WHEN $3='cloud' AND NOT EXISTS(SELECT FROM entries WHERE posting IS NOT NULL) THEN true ELSE
      (billing.reconciliation($1,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)->>'matched')::boolean END wallet,
    (SELECT count(*)::integer FROM entries h WHERE kind='hold' AND NOT EXISTS(SELECT FROM entries b WHERE b.linked=h.id)) AS "openHolds",
    (SELECT coalesce(sum(f.debt),0)::bigint::text FROM billing.funding($1) f JOIN entries p ON p.posting=f.grant_id WHERE p.kind='payment') AS "debtCents"`,
        scope,
      )
      const result = await db.query<Record<string, unknown>>(
        `
   SELECT b.bank_reference AS hash,b.kind,b.gross AS "grossCents",b.fee AS "feeCents",b.at::text AS "bookedAtMs",
      b.net AS "netCents",b.tax AS "taxCents",
      ((b.channel='cloud' AND p.ledger_id IS NULL AND c.ledger_id IS NULL) OR ${postingMatches}) AS valid
   FROM billing.bank_entry b LEFT JOIN billing.cloud_entry c ON c.bank_id=b.id AND c.organization_id=b.organization_id
     LEFT JOIN billing.cloud_entry p ON p.bank_id=b.payment_id AND p.organization_id=b.organization_id
     LEFT JOIN billing.ledger_event e ON e.id=coalesce(c.ledger_id,b.ledger_id) AND e.organization_id=b.organization_id
   WHERE ${statementScope}
    AND b.kind NOT IN ('hold','release') AND b.at>=$5 AND b.at<$6 ORDER BY b.at,b.id LIMIT 5001`,
        [...scope, cmd.fromMs, cmd.untilMs],
      )
      if (result.rows.length > 5000) throw new Error('Choose a shorter statement period')
      return { ...state.rows[0], entries: result.rows }
    },
    'read-only',
  )
}
