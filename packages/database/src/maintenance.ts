import { readerKeyPrefix } from '@crawlfoundry/contracts/settings'
import { Issuance, resourceFor } from './settings.ts'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { z } from 'zod'
import type { Client } from 'pg'
import { administer } from './admin.ts'
import {
  HttpsOrigin,
  HttpsProfile,
  PublicHttpsOrigin,
  PublicHttpsProfile,
  PublicCadence,
  publicInterval,
  publicLifetime,
  PreviewOrigin,
  Slot,
} from '@crawlfoundry/contracts/fetch'
import { validateHistory } from './migrate.ts'

const email = z
  .email()
  .max(254)
  .toLowerCase()
  .refine((value) => value.indexOf('@') <= 64)
const owner = { email, organization: z.uuid().toLowerCase() }
const secret = z.string().min(64).max(512)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const evidence = z.union([
  digest,
  z.strictObject({ userId: z.string().min(1).max(200), organization: owner.organization.nullable() }),
])
const recovery = {
  email,
  organization: owner.organization.optional(),
  operatorProof: evidence,
  ownerProof: evidence.optional(),
  keywordJournal: digest.optional(),
}
export const Maintenance = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('site'), ...owner, origin: PreviewOrigin, activate: z.boolean() }),
  z
    .strictObject({
      action: z.literal('approve-public-https'),
      ...owner,
      workspace: z.uuid().toLowerCase(),
      origin: PublicHttpsOrigin,
      verification: z.literal('file').optional(),
      cadence: PublicCadence.optional(),
      minutes: z.int().min(1),
      confirmed: z.literal(true),
    })
    .refine(
      ({ minutes, cadence }) =>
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
    hash: secret,
    reconciled: z.literal(true),
    backupAt: z.int().positive(),
  }),
  z.strictObject({
    action: z.literal('recover-organization'),
    ...owner,
    ownerProof: evidence,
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
type Command = z.infer<typeof Maintenance>
async function log(db: Client, event: string, actor?: string, target?: string, at = Date.now()) {
  await db.query('INSERT INTO app.system_event(at,event,actor,target) VALUES($1,$2,$3,$4)', [
    at,
    event,
    actor,
    target,
  ])
}
// A stopped source may still have the schema preceding either purchase type.
// Neither a zero price nor an empty prepaid wallet proves provider settlement.
async function hasKeywordOrders(db: Client) {
  return (await db.query("SELECT 1 WHERE to_regclass('jobs.keyword_order') IS NOT NULL")).rowCount === 1
}

async function hasMarketOrders(db: Client) {
  return (await db.query("SELECT 1 WHERE to_regclass('jobs.market_order') IS NOT NULL")).rowCount === 1
}

async function pendingKeywords(db: Client) {
  if (!(await hasKeywordOrders(db))) return 0
  const result = await db.query<{ pending: number }>(`SELECT count(*)::int AS pending FROM (
    SELECT id FROM jobs.keyword_order WHERE settled_at IS NULL AND state<>'quoted'
    UNION SELECT order_id FROM billing.keyword_hold WHERE NOT settled
  ) pending_orders`)
  return z.int().nonnegative().parse(result.rows[0]?.pending)
}

async function pendingMarket(db: Client) {
  if (!(await hasMarketOrders(db))) return 0
  const result = await db.query<{ pending: number }>(`SELECT count(*)::int AS pending FROM (
    SELECT id FROM jobs.market_order WHERE settled_at IS NULL AND state<>'quoted'
    UNION SELECT order_id FROM billing.market_hold WHERE NOT settled
  ) pending_orders`)
  return z.int().nonnegative().parse(result.rows[0]?.pending)
}

// Keep the existing operator entry point for older developer installations.
export async function requireKeywordIdle(db: Client) {
  if (await pendingKeywords(db))
    throw new Error('Reconcile pending keyword orders and reservations before continuing')
  if (await pendingMarket(db))
    throw new Error('Reconcile pending market orders and reservations before continuing')
}

// The operator can reconcile a dispatch by its reference. Do not copy
// credentials, query terms, user identities or raw payloads into status.
async function keywordAlerts(db: Client) {
  if (!(await hasKeywordOrders(db))) return []
  const result =
    await db.query(`SELECT id AS reference,state,sent_at::text AS "sentAt",price AS "maximumCents",
    charged AS "chargedCents",receipt->>'costCents' AS "supplierCents",
    (SELECT count(DISTINCT record->>'taskId')::int FROM jsonb_array_elements(receipt->'tickets') record) AS tickets
    FROM jobs.keyword_order WHERE alerted OR state='unresolved' ORDER BY sent_at ASC LIMIT 10`)
  return z
    .array(
      z.strictObject({
        reference: z.uuid(),
        state: z.string(),
        sentAt: z.string().nullable(),
        maximumCents: z.int(),
        chargedCents: z.int().nullable(),
        supplierCents: z.string().nullable(),
        tickets: z.int(),
      }),
    )
    .parse(result.rows)
}

async function marketAlerts(db: Client) {
  if (!(await hasMarketOrders(db))) return []
  const result = await db.query(`SELECT id AS reference,sent_at::text AS "sentAt",
    price AS "maximumCents",CASE WHEN plan->>'simulated'='true' THEN charged END AS "chargedCents"
    FROM jobs.market_order WHERE state='unresolved' ORDER BY sent_at,id LIMIT 10`)
  return z
    .array(
      z.strictObject({
        reference: z.uuid(),
        sentAt: z.string().nullable(),
        maximumCents: z.int(),
        chargedCents: z.int().nullable(),
      }),
    )
    .parse(result.rows)
}

// Discovery tasks with a paid request without receipt. The task keeps the
// maximum in the operator ledger, the customer hold ends at heldUntil.
async function discoveryAlerts(db: Client) {
  if ((await db.query("SELECT 1 WHERE to_regclass('data.discovery_send') IS NOT NULL")).rowCount !== 1)
    return []
  const result = await db.query(`SELECT t.id AS reference,t.kind,t.finished_at::text AS "finishedAt",
    t.maximum_cents AS "maximumCents",t.charged_cents AS "chargedCents",t.held_cents AS "heldCents",
    t.held_until::text AS "heldUntil",
    (SELECT count(*)::int FROM data.discovery_send s WHERE s.task_id=t.id AND s.state='sent') AS open
    FROM data.discovery_task t WHERE t.state='unresolved'
      AND t.finished_at<extract(epoch FROM statement_timestamp())*1000-3600000
    ORDER BY t.finished_at DESC LIMIT 10`)
  return z
    .array(
      z.strictObject({
        reference: z.uuid(),
        kind: z.string(),
        finishedAt: z.string().nullable(),
        maximumCents: z.int(),
        chargedCents: z.int().nullable(),
        heldCents: z.int(),
        heldUntil: z.string().nullable(),
        open: z.int(),
      }),
    )
    .parse(result.rows)
}

async function status(db: Client) {
  const keywordPending = await pendingKeywords(db)
  const marketPending = await pendingMarket(db)
  const review = await keywordAlerts(db)
  const marketReview = await marketAlerts(db)
  const discoveryReview = await discoveryAlerts(db)
  const result = await db.query(`SELECT paused,operator_id IS NOT NULL AS installed,
    backup_at::text AS "backupAt",verified_at::text AS "verifiedAt",
    (SELECT max(at)::text FROM app.system_event WHERE event='backup_failed' AND at>=coalesce(recovered_at,0)) AS "failedAt",
    (SELECT count(*)::int FROM cf_schema.change) AS schema,
    (SELECT coalesce(bool_or(ready AND seen>extract(epoch FROM statement_timestamp())*1000-45000),false) FROM app.service_check WHERE name='worker') AS worker,
    (SELECT coalesce(bool_or(ready AND seen>extract(epoch FROM statement_timestamp())*1000-45000),false) FROM app.service_check WHERE name='browser') AS browser,
    (SELECT count(*)::int FROM auth."user") AS users,
    (SELECT count(*)::int FROM app.workspace) AS sites,
    (SELECT count(*)::int FROM data.audit) AS audits,
    (SELECT count(*)::int FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown')) AS pending,
    (SELECT coalesce(sum(reserved),0)::text FROM billing.wallet) AS reserved
    FROM app.installation`)
  const state = z
    .strictObject({
      paused: z.boolean(),
      installed: z.boolean(),
      schema: z.int(),
      worker: z.boolean(),
      browser: z.boolean(),
      users: z.int(),
      sites: z.int(),
      audits: z.int(),
      pending: z.int(),
      reserved: z.string(),
      backupAt: z.string().nullable(),
      verifiedAt: z.string().nullable(),
      failedAt: z.string().nullable(),
    })
    .parse(result.rows[0])
  return {
    ...state,
    pending: state.pending + keywordPending + marketPending,
    ...(keywordPending ? { keywordPending } : {}),
    ...(marketPending ? { marketPending } : {}),
    ...(review.length ? { keywordAlerts: review } : {}),
    ...(marketReview.length ? { marketAlerts: marketReview } : {}),
    ...(discoveryReview.length ? { discoveryAlerts: discoveryReview } : {}),
  }
}
async function user(db: Client, mail: string) {
  const result = await db.query<{ id: string }>('SELECT id FROM auth."user" WHERE email=$1 FOR UPDATE', [
    mail,
  ])
  return z.string().parse(result.rows[0]?.id)
}
async function password(db: Client, id: string, hash: string, mode: 'reset' | 'recovery') {
  if (
    (
      await db.query(
        `UPDATE auth.account SET password=$2,"updatedAt"=now()
         WHERE "userId"=$1 AND "providerId"='credential' AND "accountId"=$1
           AND (password IS NULL)=$3::boolean`,
        [id, hash, mode === 'recovery'],
      )
    ).rowCount !== 1
  )
    throw new Error('Missing local identity')
  await db.query('DELETE FROM auth.session WHERE "userId"=$1', [id])
  await db.query('UPDATE app.access_grant SET revoked=true WHERE user_id=$1 AND NOT revoked', [id])
  await log(db, 'password_reset', id)
}

// The stopped source vouches for each current role separately. Only opaque,
// destination-specific account digests and organization IDs leave its database.
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const roleDigest = (epoch: string, id: string, mail: string, organization: string | null) =>
  fingerprint(['recovery-role', epoch, id, mail, organization])
const accountDigest = (epoch: string, id: string, mail: string) =>
  fingerprint(['recovery-account', epoch, id, mail])

// Only an epoch-bound digest leaves the database, never orders, results or rates.
// A purchase settled after the backup must not silently restore spendable funds.
async function keywordJournal(db: Client, epoch: string) {
  if (!(await hasKeywordOrders(db))) return
  const result = await db.query<{ value: string | null }>(`
    SELECT encode(sha256(string_agg(sha256(convert_to((jsonb_build_array(
      o.id,o.organization_id,o.workspace_id,o.customer_id,o.epoch,o.actor,o.price_version,
      o.price,o.charged,o.settled_at,j.entry,j.amount,j.created_at
    ) || CASE WHEN o.plan#>'{rates,direct}' IS NOT NULL THEN
      -- A late direct invoice resolves exposure without changing the wallet journal.
      jsonb_build_array(o.state,o.exposure,o.accepted_at,o.sent_at,o.receipt)
    ELSE '[]'::jsonb END)::text,'UTF8')),''::bytea ORDER BY j.order_id,j.entry COLLATE "C")),'hex') AS value
    FROM billing.keyword_journal j JOIN jobs.keyword_order o ON o.id=j.order_id`)
  const value = result.rows[0]?.value
  return value ? fingerprint(['keyword-journal', epoch, value]) : undefined
}

// Preserve the keywordJournal wire field and its exact digest on pre-market backups.
async function purchaseJournal(db: Client, epoch: string) {
  const keywords = await keywordJournal(db, epoch)
  if (!(await hasMarketOrders(db))) return keywords
  const result = await db.query<{ value: string | null }>(`
    SELECT encode(sha256(string_agg(sha256(convert_to(jsonb_build_array(
      o.id,o.organization_id,o.workspace_id,o.customer_id,o.epoch,o.purchase_key,o.state,o.plan->'simulated',
      o.price_version,o.price,o.charged,o.accepted_at,o.sent_at,o.settled_at,o.receipt,
      e.id,e.kind,e.cents,e.at,e.price_version,e.beneficiary
    )::text,'UTF8')),''::bytea ORDER BY o.id,e.id)),'hex') AS value
    FROM jobs.market_order o LEFT JOIN billing.ledger_event e
      ON o.id=e.source_id AND o.organization_id=e.organization_id AND e.source='market'
    WHERE o.accepted_at IS NOT NULL`)
  const market = result.rows[0]?.value
  return market ? fingerprint(['purchase-journal', epoch, keywords, market]) : keywords
}

async function recoveryRoles(db: Client, targetEpoch: string) {
  // The source can still run the previous schema without app.has_login.
  const source = await db.query<{ id: string; email: string }>(
    `SELECT u.id,u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id
     JOIN auth.account a ON a."userId"=u.id AND a."providerId"='credential' AND a."accountId"=u.id
     WHERE i.enabled AND i.epoch<>$1 AND a.password IS NOT NULL FOR SHARE OF u,a`,
    [targetEpoch],
  )
  const actor = source.rows[0]
  if (!actor || source.rowCount !== 1) return null
  const operator = roleDigest(targetEpoch, actor.id, actor.email, null)
  const current = await db.query<{ organization: string; id: string; email: string }>(
    `SELECT m.organization_id AS organization,min(u.id) AS id,min(u.email) AS email
     FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
     LEFT JOIN auth.account a ON a."userId"=u.id AND a."providerId"='credential' AND a."accountId"=u.id
     WHERE m.role='owner' AND m.active GROUP BY m.organization_id
     HAVING count(*)=1 AND bool_and(m.scope='all' AND a.password IS NOT NULL) ORDER BY m.organization_id`,
  )
  const owners = current.rows.map(({ organization, id, email }) => ({
    organization,
    account: accountDigest(targetEpoch, id, email),
    digest: roleDigest(targetEpoch, id, email, organization),
  }))
  const journal = await purchaseJournal(db, targetEpoch)
  return {
    operator,
    owners,
    ...(journal ? { keywordJournal: journal } : {}),
    fingerprint: fingerprint(journal ? [operator, owners, journal] : [operator, owners]),
  }
}

// A role transfer can name a user who joined after the archive was taken.
// Check every destination organization before making the old source unusable.
async function recoveryTargets(db: Client, epoch: string) {
  const teams = await db.query<{ id: string }>('SELECT id FROM app.organization ORDER BY id')
  const credentials = await db.query<{ id: string; email: string }>(
    `SELECT u.id,u.email FROM auth."user" u
     JOIN auth.account a ON a."userId"=u.id AND a."providerId"='credential'
     JOIN app.system_event p ON p.event='restore_paused' AND p.target=$1
     GROUP BY u.id,u.email HAVING count(*)=1 AND bool_and(a.password IS NULL
       AND a."accountId"=u.id AND a."createdAt"<=to_timestamp(p.at/1000.0))`,
    [epoch],
  )
  return {
    organizations: teams.rows.map((row) => row.id),
    accounts: credentials.rows.map(({ id, email }) => accountDigest(epoch, id, email)),
  }
}

function confirmRole(
  proof: z.infer<typeof evidence> | undefined,
  epoch: string,
  id: string,
  mail: string,
  org: string | null,
) {
  const valid =
    typeof proof === 'string'
      ? proof === roleDigest(epoch, id, mail, org)
      : proof?.userId === id && proof.organization === org
  if (!valid) throw new Error('Reconciliation required for this account and role')
}

async function releaseOwner(db: Client, org: string, id: string, mail: string, operator: string) {
  // An old handoff must never overwrite a later transfer or an active team.
  const locked = await db.query('SELECT FROM app.organization WHERE id=$1 FOR UPDATE', [org])
  if (
    locked.rowCount !== 1 ||
    (await db.query('SELECT FROM app.membership WHERE organization_id=$1 AND active', [org])).rowCount
  )
    throw new Error('Organization is not awaiting recovery')
  const permission = { role: 'owner', scope: 'all', level: 'manage', billing: true, targets: [] }
  await db.query('SELECT app.assign_member($1,$2,$3::jsonb)', [org, id, JSON.stringify(permission)])
  await db.query("SELECT app.org_event($1,'permissions',$2,$3,$4,NULL,'owner/all/manage/true')", [
    org,
    operator,
    id,
    mail,
  ])
}

async function recoverOrganization(
  db: Client,
  epoch: string,
  cmd: Extract<Command, { action: 'recover-organization' }>,
) {
  await validateHistory(db, { exact: true })
  const id = await user(db, cmd.email)
  confirmRole(cmd.ownerProof, epoch, id, cmd.email, cmd.organization)
  const account = await db.query<{ operator: string; needs_password: boolean }>(
    `SELECT i.operator_id AS operator, a.password IS NULL AS needs_password
     FROM app.installation i JOIN app.system_event p ON p.event='restore_paused' AND p.target=i.epoch
     JOIN auth.account a ON a."userId"=$1 AND a."providerId"='credential' AND a."accountId"=$1
     WHERE i.enabled AND NOT i.paused AND i.operator_id=p.actor AND i.recovered_at IS NOT NULL
       AND a."createdAt"<=to_timestamp(p.at/1000.0)
       AND EXISTS(SELECT FROM app.system_event e WHERE e.event='restore_approved' AND e.actor=i.operator_id
                  AND e.at=i.recovered_at) FOR UPDATE OF a`,
    [id],
  )
  const row = account.rows[0]
  if (!row || account.rowCount !== 1 || row.needs_password !== (cmd.hash !== undefined))
    throw new Error('Supply a new password only for an unconfirmed local account')
  await releaseOwner(db, cmd.organization, id, cmd.email, row.operator)
  // Keep the new password of a previously released account. In either case,
  // sessions open before this explicit role approval cannot use the new rights.
  if (cmd.hash) await password(db, id, cmd.hash, 'recovery')
  else await db.query('DELETE FROM auth.session WHERE "userId"=$1', [id])
  return { released: true }
}

async function validateRecovery(
  db: Client,
  cmd: Extract<Command, { action: 'resume' | 'preflight' | 'replay' }>,
) {
  await validateHistory(db, { exact: true })
  await requireKeywordIdle(db)
  const id = await user(db, cmd.email)
  const check = await db.query<{ epoch: string }>(
    `SELECT i.epoch FROM app.installation i
    WHERE i.enabled AND i.paused AND i.operator_id IS NULL
      AND EXISTS(SELECT FROM app.system_event e WHERE e.event='restore_paused' AND e.target=i.epoch AND e.actor=$1)
      AND EXISTS(SELECT FROM auth.account a WHERE a."userId"=$1 AND a."providerId"='credential'
                  AND a."accountId"=$1 AND a.password IS NULL)
      AND ($2::uuid IS NULL OR EXISTS (SELECT FROM app.organization WHERE id=$2))
      AND NOT EXISTS (SELECT FROM auth.session)
      AND NOT EXISTS (SELECT FROM app.access_grant WHERE NOT revoked)
      AND NOT EXISTS (SELECT FROM app.membership WHERE active)
      AND NOT EXISTS (SELECT FROM billing.wallet WHERE reserved<>0)
      AND NOT EXISTS (SELECT FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown')
        AND (price<>0 OR coalesce(input->>'mode','') NOT IN ('sample','http','export')))`,
    [id, cmd.organization ?? null],
  )
  const epoch = check.rows[0]?.epoch
  if (
    !epoch ||
    check.rowCount !== 1 ||
    !!cmd.organization !== !!cmd.ownerProof ||
    (cmd.ownerProof && typeof cmd.ownerProof !== typeof cmd.operatorProof)
  )
    throw new Error('Reconciliation required')
  confirmRole(cmd.operatorProof, epoch, id, cmd.email, null)
  if (typeof cmd.operatorProof === 'string' && cmd.keywordJournal !== (await purchaseJournal(db, epoch)))
    throw new Error('Purchase journal mismatch. Reconcile bookings or use a newer backup.')
  if (cmd.organization) confirmRole(cmd.ownerProof, epoch, id, cmd.email, cmd.organization)
  return id
}
async function resume(db: Client, cmd: Extract<Command, { action: 'resume' }>) {
  const id = await validateRecovery(db, cmd)
  // Abandon free local jobs. Never retry a historical dispatch.
  await db.query(`DO $$
  DECLARE j jobs.operation; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  BEGIN
   FOR j IN SELECT * FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown') ORDER BY id FOR UPDATE LOOP
     PERFORM billing.settle(j,0,NULL,at_ms);
     UPDATE jobs.operation SET lease_until=NULL,
       status=CASE WHEN j.cancel_requested_at IS NULL THEN 'blocked' ELSE 'cancelled' END,
       reason=CASE WHEN j.cancel_requested_at IS NULL THEN 'access_changed' END WHERE id=j.id;
     UPDATE jobs.intent SET resolved_at=at_ms WHERE operation_id=j.id;
     UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id;
   END LOOP;
  END $$`)
  await password(db, id, cmd.hash, 'recovery')
  if (cmd.organization) await releaseOwner(db, cmd.organization, id, cmd.email, id)
  const approvedAt = Date.now()
  await db.query(
    'UPDATE app.installation SET paused=false,operator_id=$1,recovered_at=$2,source_backup_at=$3,verified_at=NULL,backup_at=NULL',
    [id, approvedAt, cmd.backupAt],
  )
  await log(db, 'restore_approved', id, cmd.organization, approvedAt)
}

async function installationOwner(db: Client, cmd: { email: string; organization: string }) {
  const result = await db.query<{ actor: string }>(
    `SELECT u.id AS actor FROM app.installation i
 JOIN auth."user" u ON u.id=i.operator_id JOIN app.membership m ON m.user_id=u.id
 JOIN billing.wallet w ON w.organization_id=m.organization_id
 WHERE i.enabled AND NOT i.paused AND u.email=$1 AND m.organization_id=$2 AND m.active
   AND m.role='owner' AND m.scope='all' AND w.price=0 FOR UPDATE OF u,w,m`,
    [cmd.email, cmd.organization],
  )
  if (result.rowCount !== 1) throw new Error('Active installation owner and organization required')
  return z.string().parse(result.rows[0]?.actor)
}

async function workspaceOperator(db: Client, workspace: string, mail?: string) {
  const result = await db.query<{ org: string; actor: string }>(
    `SELECT w.organization_id AS org,u.id AS actor FROM app.workspace w
     JOIN app.membership m ON m.organization_id=w.organization_id AND m.role='owner' AND m.active AND m.scope='all'
     JOIN app.installation i ON i.operator_id=m.user_id AND i.enabled AND NOT i.paused
     JOIN auth."user" u ON u.id=i.operator_id
     WHERE w.id=$1 AND ($2::text IS NULL OR u.email=$2) FOR UPDATE OF w,m,u`,
    [workspace, mail ?? null],
  )
  const row = result.rows[0]
  if (!row || result.rowCount !== 1) throw new Error('Active installation owner required')
  return row
}
async function attachSite(db: Client, cmd: Extract<Command, { action: 'site' }>) {
  const id = await installationOwner(db, cmd)
  const domain = new URL(cmd.origin).hostname
  const found = await db.query<{ id: string; organization_id: string; origin: string | null }>(
    'SELECT id,organization_id,origin FROM app.workspace WHERE origin IS NOT NULL OR domain=$1 FOR UPDATE',
    [domain],
  )
  const prior = found.rows[0]
  if (prior) {
    if (
      found.rowCount !== 1 ||
      prior.organization_id !== cmd.organization ||
      prior.origin !== cmd.origin
    )
      throw new Error('Choose a distinct name for the single isolated site')
    return { workspace: prior.id, ready: true }
  }
  if (!cmd.activate) return { ready: true }
  const workspace = randomUUID(),
    customer = randomUUID()
  await db.query('INSERT INTO app.customer(id,organization_id) VALUES($1,$2)', [
    customer,
    cmd.organization,
  ])
  await db.query(
    'INSERT INTO app.workspace(id,organization_id,customer_id,domain,origin) VALUES($1,$2,$3,$4,$5)',
    [workspace, cmd.organization, customer, domain, cmd.origin],
  )
  await db.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES
  (gen_random_uuid(),'workspace',$1,'jobs','parallel',1),
  (gen_random_uuid(),'host',$2,'jobs','parallel',1),
  (gen_random_uuid(),'host',$2,'jobs','daily',100)`,
    [workspace, domain],
  )
  await db.query("SELECT pg_notify('cf_changes','')")
  await log(db, 'site_created', id, workspace)
  return { workspace, ready: true }
}
async function approvePublicHttps(
  db: Client,
  cmd: Extract<Command, { action: 'approve-public-https' }>,
) {
  const actor = await installationOwner(db, cmd)
  const { workspace, organization, origin } = cmd
  const approvalId = randomUUID()
  const file = cmd.verification === 'file' ? randomBytes(32).toString('hex') : null
  const binding = await db.query<{ customer_id: string; source: string | null; authority: string }>(
    `SELECT w.customer_id,s.id AS source,CASE WHEN $6 THEN app.public_file_authority($4,w.id,$5)
        ELSE app.public_https_authority($4,s.id,$5) END AS authority
       FROM app.workspace w LEFT JOIN data.measurement_source s ON NOT $6 AND s.workspace_id=w.id AND s.feature='googleSearch'
       WHERE w.id=$1 AND w.organization_id=$2 AND 'https://'||w.domain=$3 AND w.offline AND w.origin IS NULL
       FOR UPDATE OF w`,
    [workspace, organization, origin, actor, approvalId, !!file],
  )
  const source = binding.rows[0]
  if (binding.rowCount !== 1 || !source?.authority)
    throw new Error(
      file
        ? 'Choose your exact website and an active owner account'
        : 'Connect your own Search Console account and the exact domain or HTTPS root first',
    )
  // Host counters survive renewals, transfers and changes of organization.
  await db.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES
      (gen_random_uuid(),'host',$1,'jobs','parallel',1),(gen_random_uuid(),'host',$1,'jobs','daily',100)
      ON CONFLICT(kind,subject,unit,period) DO UPDATE SET maximum=least(billing.budget.maximum,excluded.maximum)`,
    [new URL(origin).hostname],
  )
  await db.query(
    `UPDATE app.public_https_approval SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000),
       seen=NULL,lease=NULL,lease_until=NULL,request=NULL
       WHERE revoked_at IS NULL AND (workspace_id=$1 OR (origin=$2 AND
         (expires_at<=extract(epoch FROM clock_timestamp())*1000 OR epoch<>app.config('epoch')::uuid)))`,
    [workspace, origin],
  )
  const result = await db.query<{ version: number; expires: string }>(
    `WITH instant AS (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms)
     INSERT INTO app.public_https_approval(id,workspace_id,organization_id,customer_id,epoch,actor,
       version,origin,source_id,authority,approved_at,expires_at,file_digest,cadence)
     SELECT $1,$2,$3,$4,app.config('epoch')::uuid,$5,
       (SELECT coalesce(max(version),0)+1 FROM app.public_https_approval WHERE workspace_id=$2),
       $6,$7,$8,t.ms,t.ms+$9::bigint*60000,$10,$11 FROM instant t
     ON CONFLICT DO NOTHING RETURNING version,expires_at::text AS expires`,
    [
      approvalId,
      workspace,
      organization,
      source.customer_id,
      actor,
      origin,
      source.source,
      source.authority,
      cmd.minutes,
      file && createHash('sha256').update(file).digest('hex'),
      cmd.cadence ?? null,
    ],
  )
  const approval = result.rows[0]
  if (!approval) throw new Error('Another approval is still active for this host')
  const profile = PublicHttpsProfile.parse({
    kind: 'public',
    approvalId,
    workspaceId: workspace,
    organizationId: organization,
    origin,
    expiresAt: Number(approval.expires),
    ...(cmd.cadence ? { cadence: cmd.cadence } : {}),
  })
  await db.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [workspace])
  await log(db, 'public_https_approved', actor, approvalId)
  await db.query("SELECT pg_notify('cf_changes','')")
  return { profile, version: approval.version, ...(file ? { file } : {}) }
}
async function revokePublicHttps(db: Client, cmd: Extract<Command, { action: 'revoke-public-https' }>) {
  const { actor, org } = await workspaceOperator(db, cmd.workspace, cmd.email)
  if (org !== cmd.organization) throw new Error('Wrong organization')
  const revoked = await db.query(
    `UPDATE app.public_https_approval SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000),
       seen=NULL,lease=NULL,lease_until=NULL,request=NULL
       WHERE id=$1 AND workspace_id=$2 AND organization_id=$3 AND revoked_at IS NULL`,
    [cmd.approvalId, cmd.workspace, org],
  )
  if (revoked.rowCount !== 1) throw new Error('Current public HTTPS approval required')
  await db.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [cmd.workspace])
  await log(db, 'public_https_revoked', actor, cmd.approvalId)
  await db.query("SELECT pg_notify('cf_changes','')")
  return { revoked: true }
}
async function approveHttps(db: Client, cmd: Extract<Command, { action: 'approve-https-lab' }>) {
  const actor = await installationOwner(db, cmd)
  const { workspace, organization, origin, slot } = cmd
  const site = await db.query<{ offline: boolean }>(
    `SELECT offline FROM app.workspace WHERE id=$1 AND organization_id=$2
       AND 'https://'||domain=$3 AND (offline OR origin=$3) FOR UPDATE`,
    [workspace, organization, origin],
  )
  if (!site.rows[0]) throw new Error('Choose the exact isolated website')
  // Changing the origin invalidates reader grants. A renewal on the same origin need not.
  if (site.rows[0].offline)
    await db.query('UPDATE app.workspace SET origin=$2,offline=false WHERE id=$1', [workspace, origin])
  await db.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES
      (gen_random_uuid(),'host',$1,'jobs','parallel',1),(gen_random_uuid(),'host',$1,'jobs','daily',100)
      ON CONFLICT(kind,subject,unit,period) DO NOTHING`,
    [new URL(origin).hostname],
  )
  await db.query(
    `UPDATE app.https_approval SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000),seen=NULL
       WHERE workspace_id=$1 AND revoked_at IS NULL`,
    [workspace],
  )
  const result = await db.query<{ id: string; version: number; expires: string }>(
    `WITH instant AS (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms)
     INSERT INTO app.https_approval(workspace_id,organization_id,epoch,actor,membership,member_revision,
       version,origin,slot,approved_at,expires_at)
     SELECT $1,$2,i.epoch,m.user_id,m.incarnation,m.revision,
       (SELECT coalesce(max(version),0)+1 FROM app.https_approval WHERE workspace_id=$1),
       $4,$5,t.ms,t.ms+$6::bigint*60000
     FROM app.installation i JOIN app.membership m ON m.user_id=i.operator_id CROSS JOIN instant t
     WHERE m.organization_id=$2 AND m.user_id=$3 AND m.active AND m.role='owner' AND m.scope='all'
     RETURNING id,version,expires_at::text AS expires`,
    [workspace, organization, actor, origin, slot, cmd.minutes],
  )
  const approval = result.rows[0]
  if (!approval) throw new Error('Owner authorization changed')
  const profile = HttpsProfile.parse({
    approvalId: approval.id,
    workspaceId: workspace,
    organizationId: organization,
    origin,
    slot,
    expiresAt: Number(approval.expires),
  })
  await db.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [workspace])
  await log(db, 'https_approved', actor, approval.id)
  await db.query("SELECT pg_notify('cf_changes','')")
  return { profile, version: approval.version }
}
async function revokeHttps(db: Client, cmd: Extract<Command, { action: 'revoke-https-lab' }>) {
  const { actor, org } = await workspaceOperator(db, cmd.workspace, cmd.email)
  if (org !== cmd.organization) throw new Error('Wrong organization')
  const revoked = await db.query<{ origin: string }>(
    `UPDATE app.https_approval SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000),seen=NULL
     WHERE id=$1 AND workspace_id=$2 AND organization_id=$3 AND revoked_at IS NULL RETURNING origin`,
    [cmd.approvalId, cmd.workspace, org],
  )
  if (!revoked.rows[0]) throw new Error('Current HTTPS approval required')
  await db.query(
    `UPDATE app.workspace SET origin=NULL,offline=true,revision=revision+1
     WHERE id=$1 AND organization_id=$2 AND origin=$3`,
    [cmd.workspace, org, revoked.rows[0].origin],
  )
  await log(db, 'https_revoked', actor, cmd.approvalId)
  await db.query("SELECT pg_notify('cf_changes','')")
  return { revoked: true }
}
async function erasePackage(db: Client, cmd: Extract<Command, { action: 'erase' }>) {
  const owner = await installationOwner(db, cmd)
  const link = [cmd.workspace, cmd.package.toLowerCase()]
  if (
    (
      await db.query('SELECT FROM app.workspace WHERE id=$1 AND organization_id=$2 FOR UPDATE', [
        cmd.workspace,
        cmd.organization,
      ])
    ).rowCount !== 1
  )
    throw new Error('Review the workspace selection')
  if (
    (
      await db.query(
        `SELECT FROM jobs.operation WHERE workspace_id=$1 AND (input->>'packageId')::uuid=$2::uuid
      AND status IN ('queued','running','acceptance_unknown')`,
        link,
      )
    ).rowCount
  )
    throw new Error('Wait for pending operations')
  if (
    (await db.query('DELETE FROM data.work_package WHERE workspace_id=$1 AND id=$2', link)).rowCount !==
    1
  )
    throw new Error('Review the package selection')
  await db.query(
    `UPDATE jobs.operation SET input=input-'packageId' WHERE workspace_id=$1 AND (input->>'packageId')::uuid=$2::uuid`,
    link,
  )
  await db.query('SELECT data.compact($1)', [cmd.workspace])
  await db.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [cmd.workspace])
  await db.query("SELECT pg_notify('cf_changes','')")
  await log(db, 'package_erased', owner, cmd.workspace)
  const receipt = createHash('sha256').update(link.join(':').toLowerCase()).digest('hex')
  await db.query('INSERT INTO app.erasure(digest,erased_at) VALUES($1,$2) ON CONFLICT DO NOTHING', [
    receipt,
    Date.now(),
  ])
  return { erased: true, receipt }
}

// A restored package must be discarded even if its deletion came after the dump.
// The retirement transfer carries only non-reversible digests of two random IDs.
async function replay(db: Client, cmd: Extract<Command, { action: 'replay' }>) {
  const actor = await validateRecovery(db, cmd)
  const matches = await db.query<{ workspace_id: string; id: string }>(
    `
   SELECT p.workspace_id,p.id FROM data.work_package p JOIN app.workspace w ON w.id=p.workspace_id
   WHERE encode(sha256(convert_to(p.workspace_id::text||':'||p.id::text,'UTF8')),'hex')=ANY($1::text[])
   ORDER BY p.workspace_id,p.id FOR UPDATE OF p,w`,
    [cmd.receipts],
  )
  for (const row of matches.rows) {
    const link = [row.workspace_id, row.id]
    await db.query('DELETE FROM data.work_package WHERE workspace_id=$1 AND id=$2', link)
    await db.query(
      `UPDATE jobs.operation SET input=input-'packageId' WHERE workspace_id=$1 AND (input->>'packageId')::uuid=$2`,
      link,
    )
    await db.query('SELECT data.compact($1)', [row.workspace_id])
    await db.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [row.workspace_id])
    await log(db, 'package_erased', actor, row.workspace_id)
  }
  const terms = await db.query<{ workspace_id: string }>(
    `
     DELETE FROM data.keyword WHERE encode(sha256(convert_to('keyword:'||workspace_id::text||':'||id::text,'UTF8')),'hex')=ANY($1::text[])
     RETURNING workspace_id`,
    [cmd.receipts],
  )
  const sources = await db.query<{ workspace_id: string }>(
    'DELETE FROM data.measurement_source WHERE fingerprint=ANY($1::text[]) RETURNING workspace_id',
    [cmd.receipts],
  )
  const records = await db.query<{ workspace_id: string }>(
    `DELETE FROM data.document WHERE encode(sha256(convert_to('document:'||workspace_id::text||':'||id::text,'UTF8')),'hex')=ANY($1::text[])
     RETURNING workspace_id`,
    [cmd.receipts],
  )
  // A partial receipt transfer may contain only the retired prompt. The
  // answers must disappear with it, even when their receipts arrive later.
  const answers = await db.query<{ workspace_id: string }>(
    `
    WITH gone AS (
      DELETE FROM data.document a WHERE a.kind='answer' AND NOT EXISTS (
        SELECT FROM data.document p WHERE p.workspace_id=a.workspace_id AND p.kind='prompt' AND p.id=(a.body->>'prompt')::uuid
      ) RETURNING a.workspace_id,a.id
    ), retired AS (
      INSERT INTO app.erasure(digest,erased_at)
      SELECT encode(sha256(convert_to('document:'||workspace_id::text||':'||id::text,'UTF8')),'hex'),$1 FROM gone
      ON CONFLICT DO NOTHING
    ) SELECT workspace_id FROM gone`,
    [Date.now()],
  )
  for (const workspace of new Set(
    [...terms.rows, ...sources.rows, ...records.rows, ...answers.rows].map((row) => row.workspace_id),
  )) {
    await db.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [workspace])
  }
  await db.query(
    'INSERT INTO app.erasure(digest,erased_at) SELECT unnest($1::text[]),$2 ON CONFLICT DO NOTHING',
    [cmd.receipts, Date.now()],
  )
  return {
    removed:
      matches.rows.length +
      terms.rows.length +
      sources.rows.length +
      records.rows.length +
      answers.rows.length,
  }
}

export async function maintain(url: string, epoch: string, input: Command) {
  const cmd = Maintenance.parse(input)
  return administer(url, async (db) => {
    const checked = await db.query<{ paused: boolean; enabled: boolean }>(
      "SELECT paused,enabled, set_config('cf.epoch',epoch::text,true),set_config('cf.policy',policy,true) FROM app.installation WHERE epoch=$1 FOR UPDATE",
      [epoch],
    )
    if (checked.rowCount !== 1) throw new Error('Epoch mismatch')
    const paused = z.boolean().parse(checked.rows[0]?.paused)
    if (cmd.action === 'status') return status(db)
    if (cmd.action === 'recovery-roles') {
      await requireKeywordIdle(db)
      const current = await recoveryRoles(db, cmd.targetEpoch)
      if (!current) throw new Error('Current operator required')
      return current
    }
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
    if (cmd.action === 'preflight') {
      await validateRecovery(db, cmd)
      return typeof cmd.operatorProof === 'string'
        ? { ready: true, ...(await recoveryTargets(db, epoch)) }
        : { ready: true }
    }
    if (cmd.action === 'replay') return replay(db, cmd)
    if (cmd.action === 'retire') {
      if (
        checked.rows[0]?.enabled &&
        ((await pendingKeywords(db)) ||
          (await pendingMarket(db)) ||
          (await recoveryRoles(db, cmd.targetEpoch))?.fingerprint !== cmd.fingerprint)
      )
        return {
          retired: false,
          reason: 'roles_changed',
          targetEpoch: cmd.targetEpoch,
          fingerprint: cmd.fingerprint,
        }
      await db.query(`UPDATE app.installation SET paused=true,enabled=false,operator_id=NULL,setup_hash=NULL,setup_until=NULL;
      DELETE FROM auth.session; DELETE FROM auth.verification; UPDATE app.access_grant SET revoked=true WHERE NOT revoked`)
      const list = await db.query<{ digest: string }>('SELECT digest FROM app.erasure ORDER BY digest')
      return { retired: true, receipts: list.rows.map((row) => row.digest) }
    }
    if (paused && !['resume', 'restart', 'drain', 'backup', 'verified'].includes(cmd.action))
      throw new Error('Installation paused')
    switch (cmd.action) {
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
      case 'grant': {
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
        break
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
      case 'drain': {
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
        if (activity.pending > 0 || activity.reserved !== '0')
          throw new Error('Wait for pending operations')
        await db.query('UPDATE app.installation SET paused=true')
        await log(db, 'update_started')
        break
      }
      case 'restart':
        if (
          (
            await db.query(
              'SELECT 1 FROM app.installation WHERE operator_id IS NOT NULL AND enabled AND policy=$1',
              [cmd.policy],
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
        break
    }
    return { ok: true }
  })
}
