import { reconcileCloud } from './maintenance-cloud-invoice.ts'
import { readerKeyPrefix } from '@crawlfoundry/contracts/settings'
import { OperatorRefusal } from '@crawlfoundry/contracts/operator-refusal'
import type { CheckRankingProbe } from '@crawlfoundry/contracts/supplier-contract'
import type { UpdateNotice } from '@crawlfoundry/contracts/update-notice'
import { Issuance, resourceFor } from './settings.ts'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { z } from 'zod'
import type { Client } from 'pg'
import { administer } from './admin.ts'
import { retireConnect } from './maintenance-handoff.ts'
import { welcomePeer, welcomeOwner } from './maintenance-welcome.ts'
import {
  limitConnect,
  recordAgreement,
  revokeAgreement,
  setPurchaseChannel,
} from './purchase-channel.ts'
import { recordSupplierContract, revokeSupplierContract } from './supplier-contract.ts'
import { validateHistory } from './migrate.ts'
import { type Command, Maintenance, log } from './maintenance-command.ts'
import { status, requireKeywordIdle, pendingKeywords, pendingMarket } from './maintenance-status.ts'
import { pendingChecks } from './maintenance-checks.ts'
import { pendingLocalVolume } from './maintenance-local-volume.ts'
import { pendingDiscovery } from './maintenance-discovery.ts'
import { pendingAgents, reconcileAgent, type AgentPricing } from './maintenance-agent.ts'
import { agentSeller } from './maintenance-agent-contract.ts'
import { invoiceEvidence, invoiceRef } from './maintenance-invoice.ts'
import { shortLists } from './maintenance-rankings.ts'
import {
  cloudFunding,
  continueConnectBook,
  recordBankEntry,
  reconcileConnect,
  statementEvidence,
} from './maintenance-bank.ts'
import {
  recoveryRoles,
  user,
  validateRecovery,
  recoveryTargets,
  replay,
  recoverOrganization,
  erasePackage,
  password,
  resume,
} from './maintenance-recovery.ts'
import {
  attachSite,
  approveHttps,
  revokeHttps,
  approvePublicHttps,
  revokePublicHttps,
  workspaceOperator,
} from './maintenance-sites.ts'

export { requireKeywordIdle } from './maintenance-status.ts'
export { Maintenance } from './maintenance-command.ts'

export async function maintain(url: string, epoch: string, input: Command, pricing?: AgentPricing) {
  const cmd = Maintenance.parse(input)
  if (cmd.action === 'check-ranking-probe')
    return administer(url, (db) => checkRankingProbe(db, epoch, cmd), 'read-only')
  if (cmd.action === 'check-statement') return statementEvidence(url, epoch, cmd)
  if (cmd.action === 'check-invoice' && cmd.grant)
    return administer(url, (db) => invoiceEvidence(db, cmd, epoch), 'read-only')
  if (cmd.action === 'rankings-short-lists') return administer(url, shortLists, 'read-only')
  return administer(url, async (db) => {
    if (cmd.action === 'restart' || cmd.action === 'resume') {
      const idle = await db.query("SELECT WHERE pg_try_advisory_xact_lock(hashtext('cf.schema'))")
      if (!idle.rowCount) throw new Error('Migration already running')
    }
    const checked = await db.query<{ paused: boolean; enabled: boolean }>(
      "SELECT paused,enabled, set_config('cf.epoch',epoch::text,true),set_config('cf.policy',policy,true) FROM app.installation WHERE epoch=$1 FOR UPDATE",
      [epoch],
    )
    if (checked.rowCount !== 1) throw new Error('Epoch mismatch')
    const paused = z.boolean().parse(checked.rows[0]?.paused)
    if (cmd.action === 'status') return status(db, cmd.recovery)
    if (cmd.action === 'recovery-roles') {
      await requireKeywordIdle(db)
      const current = await recoveryRoles(db, cmd.targetEpoch)
      if (!current) throw new Error('Current operator required')
      return current
    }
    if (cmd.action === 'candidates' || cmd.action === 'approved' || cmd.action === 'preflight')
      return inspectRecovery(db, epoch, paused, cmd)
    if (cmd.action === 'replay') return replay(db, cmd)
    if (cmd.action === 'retire') return retireInstallation(db, cmd, checked.rows[0]?.enabled)
    if (paused && !['resume', 'restart', 'drain', 'backup', 'verified'].includes(cmd.action))
      throw new OperatorRefusal('recovery', 'Installation paused')
    if (managesSales(cmd)) return manageSales(db, epoch, cmd)
    return executeMaintenance(db, epoch, paused, cmd, pricing)
  })
}

// Keep all changes inside the same installation lock as admission and recovery.
async function executeMaintenance(
  db: Client,
  epoch: string,
  paused: boolean,
  cmd: Exclude<
    Command,
    {
      action:
        | 'approved'
        | 'candidates'
        | 'check-statement'
        | 'check-ranking-probe'
        | 'preflight'
        | 'rankings-short-lists'
        | 'recovery-roles'
        | 'replay'
        | 'retire'
        | 'status'
        | SalesAction
    }
  >,
  pricing?: AgentPricing,
) {
  switch (cmd.action) {
    case 'update-notice':
      await saveNotice(db, epoch, cmd.notice)
      break
    case 'welcome-peer':
      return welcomePeer(db, epoch, cmd)
    case 'welcome-owner':
      return welcomeOwner(db, epoch, cmd)
    case 'approve-agent-seller':
    case 'revoke-agent-seller':
      return agentSeller(db, epoch, cmd)
    case 'approve-supplier': {
      if (cmd.scope.epoch !== epoch) throw new Error('Supplier approval epoch mismatch')
      const id = await recordSupplierContract(db, cmd.scope, cmd.evidenceHash)
      return { id, expiresAt: cmd.scope.expiresAt }
    }
    case 'revoke-supplier': {
      const revoked = await revokeSupplierContract(db, epoch, cmd.id)
      return { revoked }
    }
    case 'approve-cloud-funding':
    case 'revoke-cloud-funding':
      return cloudFunding(db, epoch, cmd)
    case 'continue-connect-book':
      return continueConnectBook(db, epoch, cmd)
    case 'reconcile-cloud':
      return reconcileCloud(db, epoch, cmd)
    case 'reconcile-connect':
      return reconcileConnect(db, epoch, cmd)
    case 'credit-cloud-payment':
    case 'credit-connect-payment':
    case 'record-payment':
      return recordBankEntry(db, epoch, cmd)
    case 'check-redelivery':
    case 'check-invoice':
    case 'agent-receipts':
    case 'reconcile-agent':
      return workspaceEvidence(db, cmd, pricing)
    case 'recover-organization':
      return recoverOrganization(db, epoch, cmd)
    case 'site':
      return attachSite(db, cmd)
    case 'approve-https-lab':
      return approveHttps(db, cmd)
    case 'revoke-https-lab':
      return revokeHttps(db, cmd)
    case 'approve-public-https':
      return approvePublicHttps(db, cmd)
    case 'revoke-public-https':
      return revokePublicHttps(db, cmd)
    case 'erase':
      return erasePackage(db, cmd)
    case 'reset':
      await password(db, await user(db, cmd.email), cmd.hash, 'reset')
      break
    case 'reader': {
      const id = randomUUID()
      const { org } = await workspaceOperator(db, cmd.workspace)
      await db.query(
        `INSERT INTO auth."user"(id,name,email,"createdAt","updatedAt") VALUES($1,split_part($2,'@',1),$2,now(),now())`,
        [id, cmd.email],
      )
      await db.query(
        `INSERT INTO auth.account(id,"accountId","providerId","userId",password,"createdAt","updatedAt")
          VALUES($1,$2,'credential',$2,$3,now(),now())`,
        [randomUUID(), id, cmd.hash],
      )
      await db.query(
        "INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES($1,$2,'member','site','read')",
        [id, org],
      )
      await db.query('INSERT INTO app.assignment(user_id,organization_id,target) VALUES($1,$2,$3)', [
        id,
        org,
        cmd.workspace,
      ])
      await log(db, 'user_created', id, cmd.workspace)
      break
    }
    case 'grant':
      return issueGrant(db, cmd)
    case 'revoke': {
      if (
        (
          await db.query(
            `WITH changed AS (UPDATE app.access_grant SET revoked=true WHERE id=$1 AND NOT revoked RETURNING workspace_id)
            UPDATE app.workspace SET revision=revision+1 FROM changed WHERE id=changed.workspace_id`,
            [cmd.id],
          )
        ).rowCount !== 1
      )
        throw new Error('Missing grant')
      await log(db, 'grant_revoked', undefined, cmd.id)
      break
    }
    case 'resume':
      return resumeInstallation(db, cmd, paused)
    case 'backup':
      await db.query('UPDATE app.installation SET backup_at=$1', [cmd.at])
      await log(db, 'backup_created')
      break
    case 'verified':
      if (
        (
          await db.query(
            'UPDATE app.installation SET verified_at=$1 WHERE backup_at=$2 AND $1::bigint>=backup_at',
            [cmd.at, cmd.archiveAt],
          )
        ).rowCount
      )
        await log(db, 'backup_verified')
      break
    case 'backup_failed':
      await log(db, 'backup_failed')
      break
    case 'drain':
      return drainForUpdate(db, paused)
    case 'restart':
      return restartAfterUpdate(db, cmd.policy, paused)
  }
  return { ok: true }
}

const salesActions = [
  'probe-seranking',
  'model-account',
  'record-agreement',
  'end-agreement',
  'open-sales',
  'close-sales',
  'limit-connect',
] as const
type SalesAction = (typeof salesActions)[number]
const managesSales = (cmd: Command): cmd is Extract<Command, { action: SalesAction }> =>
  salesActions.some((action) => action === cmd.action)

// The CLI holds the installation lock across this read and the paid export.
// The two unique constraints apply across epochs, including after a restore.
async function checkRankingProbe(db: Client, epoch: string, probe: Omit<CheckRankingProbe, 'action'>) {
  if (probe.epoch !== epoch) throw new Error('Supplier probe epoch mismatch')
  const { rowCount } = await db.query(
    `SELECT FROM app.installation i WHERE i.epoch=$1 AND i.enabled AND NOT i.paused
       AND (i.service_mode='cloud' OR (i.service_mode='connect-cloud' AND $2='connect'))
       AND NOT EXISTS (SELECT FROM billing.purchase_channel c WHERE c.epoch=i.epoch
         AND c.channel=$2 AND c.supplier='seranking' AND c.open)
       AND NOT EXISTS (SELECT FROM billing.ranking_probe p WHERE p.channel<>$2
         AND (p.account_hash=$3 OR p.key_hash=$4))`,
    [epoch, probe.channel, probe.accountHash, probe.keyHash],
  )
  return { ready: rowCount === 1 }
}

// The supplier's written consent, the switch of each sales channel and our own
// monthly purchase limit.
async function manageSales(db: Client, epoch: string, cmd: Extract<Command, { action: SalesAction }>) {
  switch (cmd.action) {
    case 'probe-seranking': {
      if (!(await checkRankingProbe(db, epoch, cmd)).ready) throw new Error('Supplier probe unavailable')
      const result = await db.query<{ price_version: number }>(
        `INSERT INTO billing.ranking_probe AS p
         (channel,epoch,account_hash,key_hash,sealed,basis,credits,eur,consumed,proof,checked_at)
         SELECT $1,epoch,$3,$4,$5,$6,$7,$8,$9,$10,billing.now_ms() FROM app.installation
         WHERE epoch=$2 AND (service_mode='cloud' OR (service_mode='connect-cloud' AND $1='connect'))
         ON CONFLICT(channel) DO UPDATE SET epoch=excluded.epoch,account_hash=excluded.account_hash,
          key_hash=excluded.key_hash,sealed=excluded.sealed,basis=excluded.basis,credits=excluded.credits,
          eur=excluded.eur,consumed=excluded.consumed,proof=excluded.proof,checked_at=excluded.checked_at,
          price_version=p.price_version+1,grant_id=gen_random_uuid() RETURNING price_version`,
        [
          cmd.channel,
          epoch,
          cmd.accountHash,
          cmd.keyHash,
          cmd.sealed,
          cmd.basis,
          cmd.credits,
          cmd.eurPer1000Units,
          cmd.consumed,
          cmd.proof,
        ],
      )
      if (!result.rowCount) throw new Error('Supplier probe unavailable')
      await setPurchaseChannel(db, {
        channel: cmd.channel,
        supplier: 'seranking',
        open: false,
        by: 'operator',
      })
      return {
        accountHash: cmd.accountHash,
        consumed: cmd.consumed,
        priceVersion: result.rows[0]!.price_version,
      }
    }
    case 'model-account': {
      const { rows } = await db.query<{ accountHash: string | null }>(
        'SELECT billing.model_account() AS "accountHash"',
      )
      return { accountHash: rows[0]?.accountHash ?? null }
    }
    case 'record-agreement': {
      if (cmd.agreement.epoch !== epoch) throw new Error('Supplier agreement epoch mismatch')
      const id = await recordAgreement(db, cmd.agreement, cmd.evidenceHash)
      return { id, endsAt: cmd.agreement.endsAt }
    }
    case 'end-agreement':
      return { ended: await revokeAgreement(db, epoch, cmd.id) }
    case 'open-sales':
    case 'close-sales': {
      const open = cmd.action === 'open-sales'
      const { channel, supplier } = cmd
      const changed = await setPurchaseChannel(db, { channel, supplier, open, by: 'operator' })
      return { open, changed }
    }
    case 'limit-connect':
      await limitConnect(db, cmd.cents, 'operator')
      return { cents: cmd.cents }
  }
}

async function saveNotice(db: Client, epoch: string, notice: UpdateNotice) {
  if (
    Math.abs(Date.now() - notice.checkedAt) > 60000 ||
    (notice.status === 'unknown' && notice.reason === 'stale')
  )
    throw new Error('Repeat the update check')
  const saved = await db.query(
    `INSERT INTO app.update_notice AS n(epoch,value)
     SELECT epoch,$2::jsonb FROM app.installation
     WHERE epoch=$1 AND operator_id IS NOT NULL AND enabled AND NOT paused
     ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,value=excluded.value
     WHERE n.epoch<>excluded.epoch OR (n.value->>'checkedAt')::bigint <= (excluded.value->>'checkedAt')::bigint`,
    [epoch, JSON.stringify(notice)],
  )
  if (saved.rowCount !== 1) throw new Error('Update preview unavailable')
}

async function retireInstallation(
  db: Client,
  cmd: Extract<Command, { action: 'retire' }>,
  enabled: boolean | undefined,
) {
  if (
    enabled &&
    ((await pendingKeywords(db)) ||
      (await pendingMarket(db)) ||
      (await pendingChecks(db)) ||
      (await pendingLocalVolume(db)) ||
      (await pendingDiscovery(db)) ||
      (await recoveryRoles(db, cmd.targetEpoch))?.fingerprint !== cmd.fingerprint)
  )
    return {
      retired: false,
      reason: 'roles_changed',
      targetEpoch: cmd.targetEpoch,
      fingerprint: cmd.fingerprint,
    }
  const retiredConnect = await retireConnect(db, cmd.targetEpoch, !!enabled)
  await db.query(`UPDATE app.installation SET paused=true,enabled=false,operator_id=NULL,setup_hash=NULL,setup_until=NULL;
      DELETE FROM auth.session; DELETE FROM auth.verification; UPDATE app.access_grant SET revoked=true WHERE NOT revoked`)
  const list = await db.query<{ digest: string }>('SELECT digest FROM app.erasure ORDER BY digest')
  return {
    retired: true,
    receipts: list.rows.map((row) => row.digest),
    ...(retiredConnect && { retiredConnect }),
  }
}

async function inspectRecovery(
  db: Client,
  epoch: string,
  paused: boolean,
  cmd: Extract<Command, { action: 'candidates' | 'approved' | 'preflight' }>,
) {
  if (cmd.action === 'candidates') {
    if (!paused) throw new Error('Recovery is not pending')
    const person = await user(db, cmd.email)
    const operator = await db.query(
      "SELECT FROM app.system_event WHERE event='restore_paused' AND target=$1 AND actor=$2",
      [epoch, person],
    )
    const matches = await db.query(
      `SELECT m.organization_id AS id,o.name
    FROM app.membership m JOIN auth."user" u ON u.id=m.user_id JOIN app.organization o ON o.id=m.organization_id
    WHERE u.email=$1 AND m.role='owner' AND NOT m.active ORDER BY m.organization_id`,
      [cmd.email],
    )
    return {
      account: person,
      archivedOperator: operator.rowCount === 1,
      organizations: z.array(z.strictObject({ id: z.uuid(), name: z.string() })).parse(matches.rows),
    }
  }
  if (cmd.action === 'approved') {
    await validateHistory(db, { exact: true })
    const approved = await db.query(
      `SELECT FROM app.installation i JOIN app.system_event e ON e.actor=i.operator_id AND e.event='restore_approved'
    WHERE i.enabled AND NOT i.paused AND e.at=i.recovered_at AND i.source_backup_at=$1
    AND EXISTS(SELECT FROM app.system_event e2 WHERE e2.event='restore_paused' AND e2.target=i.epoch
      AND e2.actor=i.operator_id AND e2.at<=e.at) LIMIT 1`,
      [cmd.backupAt],
    )
    if (approved.rowCount !== 1) throw new Error('Recovery approval pending')
    return { approved: true }
  }
  await validateRecovery(db, cmd)
  return typeof cmd.operatorProof === 'string'
    ? { ready: true, ...(await recoveryTargets(db, epoch)) }
    : { ready: true }
}

async function workspaceEvidence(
  db: Client,
  cmd: Extract<
    Command,
    { action: 'check-redelivery' | 'check-invoice' | 'agent-receipts' | 'reconcile-agent' }
  >,
  pricing?: AgentPricing,
) {
  if (cmd.action === 'reconcile-agent')
    await db.query(
      `SELECT billing.lock_agent_sale(id) FROM jobs.agent_run
       WHERE id=$1 AND organization_id=$2 AND workspace_id=$3 AND failure='acceptance_unknown'`,
      [cmd.receipt.runId, cmd.organization, cmd.workspace],
    )
  const { org, actor } = await workspaceOperator(db, cmd.workspace, cmd.email)
  if (org !== cmd.organization) throw new Error('Organization mismatch')
  if (cmd.action === 'check-redelivery') {
    // Preflight under the installation operator. The worker rechecks scope,
    // access, original tickets, account and leases on every supplier read.
    const byRef = cmd.order.length === 64
    const key = byRef ? invoiceRef('r.id') : 'r.id'
    const query = cmd.discovery
      ? `SELECT r.id FROM data.discovery_task r JOIN data.discovery_send s ON s.task_id=r.id
         WHERE ${key}=$1 AND r.workspace_id=$2 AND r.organization_id=$3 AND r.plan->>'epoch'=app.config('epoch')
           AND app.service_mode()='selfhost' AND r.plan->>'channel'='selfhost' AND r.plan->>'meter'='dataforseo'
           AND r.kind IN ('metrics','related','competitor') AND r.state='unresolved' AND r.lease IS NULL
           AND s.state='sent' AND s.part=0 AND s.receipt IS NULL AND s.review_at IS NOT NULL
           AND s.review_hash=data.discovery_fingerprint(r,s)
           AND s.review_at<=floor(extract(epoch FROM statement_timestamp())*1000)-300000
           AND s.sent_at>floor(extract(epoch FROM statement_timestamp())*1000)-30::bigint*86400000`
      : cmd.area
        ? `SELECT r.id FROM jobs.area_run r JOIN jobs.area_schedule c ON c.id=r.schedule_id
         WHERE ${key}=$1 AND r.workspace_id=$2 AND r.organization_id=$3 AND r.epoch=app.config('epoch')::uuid
           AND app.service_mode()='selfhost' AND c.workspace_id=r.workspace_id AND c.organization_id=r.organization_id
           AND c.customer_id=r.customer_id AND c.epoch=r.epoch AND c.approval_hash=r.approval_hash
           AND r.surface='organic' AND c.simulated IS FALSE AND r.cost_cents>0 AND r.state IN ('partial','failed','ready')
           AND r.position_index=c.units_per_run
           AND cardinality(r.documents)*c.points_count=c.units_per_run
           AND NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=r.id)
           AND r.accepted_at>floor(extract(epoch FROM statement_timestamp())*1000)-30::bigint*86400000
           AND jobs.area_denial(c,c.approved_rates,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) IS NULL
           AND jobs.missing_area_points(r) IS NOT NULL`
        : `SELECT r.id FROM jobs.keyword_order r
       WHERE ${key}=$1 AND workspace_id=$2 AND organization_id=$3 AND epoch=app.config('epoch')::uuid
         AND app.service_mode()='selfhost' AND sent_at>floor(extract(epoch FROM statement_timestamp())*1000)-30::bigint*86400000
         AND state IN ('partial','failed','completed') AND settled_at IS NOT NULL AND price=0
         AND plan#>>'{quote,kind}' IN ('tracking','serp') AND plan#>>'{quote,channel}'='selfhost'
         AND plan#>>'{quote,simulated}'='false' AND grant_id IS NULL AND session_hash IS NOT NULL`
    const result = await db.query<{ id: string }>(query + ' LIMIT 2', [cmd.order, cmd.workspace, org])
    if (result.rowCount !== 1) return { eligible: false }
    return byRef ? { eligible: true, order: result.rows[0]!.id } : { eligible: true }
  }
  if (cmd.action === 'check-invoice') return invoiceEvidence(db, cmd)
  if (cmd.action === 'agent-receipts') return pendingAgents(db, org, cmd.workspace)
  if (!pricing) throw new Error('Agent pricing required')
  return reconcileAgent(db, cmd, actor, pricing)
}

async function issueGrant(db: Client, cmd: Extract<Command, { action: 'grant' }>) {
  const { actor } = await workspaceOperator(db, cmd.workspace, cmd.email)
  const token = readerKeyPrefix + randomBytes(32).toString('hex')
  const resource = resourceFor(cmd.origin, cmd.kind)
  const added = await db
    .query<{ value: unknown }>('SELECT app.issue_reader($1,$2,$3,$4,$5,$6,$7) AS value', [
      actor,
      cmd.workspace,
      cmd.kind,
      cmd.client,
      resource,
      createHash('sha256').update(token).digest('hex'),
      randomUUID(),
    ])
    .catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === '42501')
        throw new Error('Active owner required')
      throw error
    })
  const result = Issuance.parse(added.rows[0]?.value)
  if ('error' in result) throw new Error('Review active grants before issuing a key')
  return { ...result, token, workspace: cmd.workspace, resource, client: cmd.client }
}

async function resumeInstallation(
  db: Client,
  cmd: Extract<Command, { action: 'resume' }>,
  paused: boolean,
) {
  if (!paused) {
    const prior = await db.query(
      `SELECT FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id
          JOIN app.system_event e ON e.actor=i.operator_id AND e.event='restore_approved'
          JOIN auth.account a ON a."userId"=i.operator_id AND a."providerId"='credential'
          WHERE u.email=$1 AND e.target IS NOT DISTINCT FROM $2::uuid AND i.enabled AND e.at=i.recovered_at AND i.source_backup_at=$3 AND a.password=$4 LIMIT 1`,
      [cmd.email, cmd.organization ?? null, cmd.backupAt, cmd.hash],
    )
    if (prior.rowCount !== 1) throw new Error('Invalid recovery state')
    return { ok: true, alreadyApproved: true }
  }
  await resume(db, cmd)
  return { ok: true }
}

async function drainForUpdate(db: Client, paused: boolean) {
  if (
    !(
      await db.query<{ idle: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtextextended('cf.automatic_backup',0)) AS idle",
      )
    ).rows[0]?.idle
  )
    throw new OperatorRefusal('recovery', 'Wait for the automatic backup')
  if (
    (await db.query('SELECT FROM app.installation WHERE enabled AND operator_id IS NOT NULL'))
      .rowCount !== 1
  )
    throw new Error('Complete setup before updating')
  if (paused) {
    await requireKeywordIdle(db)
    return { ok: true, alreadyPaused: true }
  }
  await validateHistory(db, { exact: true })
  const activity = await status(db)
  if (activity.pending > 0 || activity.reserved !== '0') throw new Error('Wait for pending operations')
  await db.query('UPDATE app.installation SET paused=true')
  await log(db, 'update_started')
  return { ok: true }
}

async function restartAfterUpdate(db: Client, policy: string, paused: boolean) {
  if (
    (
      await db.query(
        'SELECT 1 FROM app.installation WHERE operator_id IS NOT NULL AND enabled AND policy=$1',
        [policy],
      )
    ).rowCount !== 1
  )
    throw new Error('Reconciliation required')
  await validateHistory(db, { exact: true })
  if (!paused) return { ok: true, alreadyActive: true }
  await requireKeywordIdle(db)
  if (
    (
      await db.query(
        "SELECT FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown') UNION ALL SELECT FROM billing.wallet WHERE reserved<>0",
      )
    ).rowCount
  )
    throw new Error('Wait for pending operations')
  await db.query('DELETE FROM app.service_check; UPDATE app.installation SET paused=false')
  await log(db, 'update_finished')
  return { ok: true }
}
