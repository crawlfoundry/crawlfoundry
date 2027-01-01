import type { Client } from 'pg'
import { z } from 'zod'
import type { Command } from './maintenance-command.ts'
import type { AgentCall } from './agents.ts'

export async function pendingAgents(db: Client, org: string, workspace: string) {
  const pending = await db.query(
    `SELECT r.id AS "runId",d.model,d.account_id AS "accountId",r.maximum_cents AS "runMaximumCents",d.ref,d.round,
       d.prior_cents AS "priorCents",d.channel,d.eur_per_usd AS "eurPerUsd",
       EXISTS(SELECT FROM billing.agent_sale s WHERE s.wake_id=r.wake_id) AS "walletSale",
       u.created_at::text AS "reservedAt",u.maximum_cents AS "operatorMaximumCents",
       u.cost_cents AS "operatorCents",u.receipt->>'hash' AS "externalIdSha256",u.receipt->>'usd' AS "reportedUsd"
     FROM jobs.agent_run r LEFT JOIN LATERAL (
       SELECT ref,round,model,account_id,prior_cents,channel,eur_per_usd FROM billing.agent_dispatch
       WHERE run_id=r.id ORDER BY round DESC LIMIT 1
     ) d ON true LEFT JOIN app.provider_usage u ON u.id=d.ref
     WHERE r.organization_id=$1 AND r.workspace_id=$2 AND r.runner='platform'
       AND r.state='running' AND r.failure='acceptance_unknown'
     ORDER BY d.ref IS NULL,r.created_at,r.id LIMIT 50`,
    [org, workspace],
  )
  return { pending: z.array(z.record(z.string(), z.unknown())).parse(pending.rows) }
}

export type AgentPricing = {
  operatorCents(usd: string, eurPerUsd: string): number
  runCents(
    usd: string,
    eurPerUsd: string,
    price: {
      billed: true
      channel: AgentCall['channel']
      priceVersion: number
    },
  ): number
}

// Called only inside the operator transaction, after locking the installation,
// current operator membership and workspace. The receipt never supplies a rate.
export async function reconcileAgent(
  db: Client,
  cmd: Extract<Command, { action: 'reconcile-agent' }>,
  actor: string,
  pricing: AgentPricing,
) {
  const { runId, ref, externalId, evidenceSha256, outcome, amountUsd, accountId, model } = cmd.receipt
  const prior = await db.query<{ same: boolean; charged: number; operator: number }>(
    `SELECT p.external_id=$5 AND p.evidence=$6 AND p.amount_usd=$7 AND p.outcome=$8
       AND (NOT EXISTS(SELECT FROM billing.agent_sale s WHERE s.wake_id=r.wake_id)
         OR (d.account_id=$9 AND d.model=$10)) AS same,
       p.charged_cents AS charged,p.operator_cents AS operator
     FROM billing.agent_receipt p JOIN billing.agent_dispatch d ON d.ref=p.ref
     JOIN jobs.agent_run r ON r.id=d.run_id
     WHERE r.id=$1 AND d.ref=$2 AND r.workspace_id=$3 AND r.organization_id=$4`,
    [
      runId,
      ref,
      cmd.workspace,
      cmd.organization,
      externalId,
      evidenceSha256,
      amountUsd,
      outcome,
      accountId,
      model,
    ],
  )
  const saved = prior.rows[0]
  if (saved) {
    if (!saved.same) throw new Error('Agent receipt conflict')
    return { status: 'same', chargedCents: saved.charged, operatorCents: saved.operator }
  }
  const pending = await db.query(
    `SELECT r.maximum_cents AS cap,r.price_version AS version,d.channel,d.eur_per_usd AS fx,
        d.prior_cents AS previous,d.maximum_cents AS maximum,u.maximum_cents AS exposure,u.cost_cents AS recorded,
        s.wake_id IS NOT NULL AS "isSale",
        CASE WHEN s.wake_id IS NOT NULL THEN billing.agent_sale_cost(r,true,d.ref,$6::numeric) END AS sale,
        EXISTS(SELECT FROM billing.agent_instruction i WHERE i.wake_id=r.wake_id) AS instruction
     FROM jobs.agent_run r JOIN billing.agent_dispatch d ON d.run_id=r.id
     JOIN app.provider_usage u ON u.id=d.ref
     LEFT JOIN billing.agent_sale s ON s.wake_id=r.wake_id
     WHERE r.id=$1 AND d.ref=$2 AND r.workspace_id=$3 AND r.organization_id=$4
       AND r.runner='platform' AND r.state='running' AND r.failure='acceptance_unknown'
       AND NOT jobs.sale_overdue(r)
       AND (s.wake_id IS NULL OR (d.account_id=$7 AND d.model=$8))
       AND r.generation=d.generation+1 AND r.settled_at IS NULL AND u.kind='openrouter'
       AND (u.receipt->>'hash' IS NULL OR u.receipt->>'hash'=billing.agent_receipt_hash($5))
       AND (u.receipt->>'usd' IS NULL OR (u.receipt->>'usd')::numeric=$6::numeric)
       AND NOT EXISTS (SELECT FROM billing.agent_dispatch e JOIN app.provider_usage v ON v.id=e.ref
         WHERE e.run_id=r.id AND e.ref<>d.ref AND (e.round>d.round OR v.cost_cents IS NULL))
     FOR UPDATE OF r,u`,
    [runId, ref, cmd.workspace, cmd.organization, externalId, amountUsd, accountId, model],
  )
  const call = z
    .strictObject({
      cap: z.int().nonnegative(),
      version: z.int().positive().nullable(),
      channel: z.enum(['selfhost', 'connect', 'cloud']),
      fx: z.string(),
      previous: z.int().nonnegative(),
      maximum: z.int().positive(),
      exposure: z.int().positive(),
      recorded: z.int().nonnegative().nullable(),
      instruction: z.boolean(),
      isSale: z.boolean(),
      sale: z.int().nonnegative().nullable(),
    })
    .parse(pending.rows[0])
  const operatorCents = pricing.operatorCents(amountUsd, call.fx)
  const current =
    call.cap > 0
      ? pricing.runCents(amountUsd, call.fx, {
          billed: true,
          channel: call.channel,
          priceVersion: z.int().positive().parse(call.version),
        })
      : 0
  // A supplier receipt cannot replace the undelivered Cloud instruction.
  const chargedCents = call.sale ?? (call.instruction ? 0 : call.previous + current)
  if (
    (call.isSale && call.sale === null) ||
    operatorCents > call.exposure ||
    current > call.maximum ||
    chargedCents > call.cap ||
    (call.recorded !== null && call.recorded !== operatorCents)
  )
    throw new Error('Agent receipt outside reservation')
  const at = Date.now()
  await db.query(
    `INSERT INTO billing.agent_receipt
     (ref,external_id,evidence,amount_usd,outcome,operator_cents,charged_cents,actor,at_ms)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [ref, externalId, evidenceSha256, amountUsd, outcome, operatorCents, chargedCents, actor, at],
  )
  if (call.recorded === null) {
    const settled = await db.query(
      'UPDATE app.provider_usage SET cost_cents=$2,settled_at=$3 WHERE id=$1 AND cost_cents IS NULL',
      [ref, operatorCents, at],
    )
    if (settled.rowCount !== 1) throw new Error('Agent usage changed')
  }
  // The missing model response cannot complete a task. Close the failed run
  // through the normal wallet, counter, wake and agent-budget settlement.
  const closed = await db.query(
    `SELECT jobs.finish_agent_run(r,'failed',$2,NULL,NULL,'model_unavailable',$3)
     FROM jobs.agent_run r WHERE r.id=$1 AND r.failure='acceptance_unknown' AND r.settled_at IS NULL`,
    [runId, chargedCents, at],
  )
  if (closed.rowCount !== 1) throw new Error('Agent run changed')
  return { status: 'reconciled', chargedCents, operatorCents }
}
