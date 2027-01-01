import { createHash } from 'node:crypto'
import { erasureLines } from '@crawlfoundry/contracts/recovery'
import { z } from 'zod'
import type { Client } from 'pg'
import { validateHistory } from './migrate.ts'
import { log, type evidence, type Command } from './maintenance-command.ts'
import { hasKeywordOrders, hasMarketOrders, requireKeywordIdle } from './maintenance-status.ts'
import { usageJournal } from './maintenance-usage.ts'
import { checkJournal } from './maintenance-checks.ts'
import { localVolumeJournal } from './maintenance-local-volume.ts'
import { discoveryJournal } from './maintenance-discovery.ts'
import { installationOwner } from './maintenance-sites.ts'
import { acceptBooks, connectBooks } from './maintenance-handoff.ts'
import { welcomeJournal } from './maintenance-welcome.ts'
import { blockingOperations, labOrders, studyOrders, walletReservations } from './recovery-check.ts'

export async function user(db: Client, mail: string) {
  const result = await db.query<{ id: string }>('SELECT id FROM auth."user" WHERE email=$1 FOR UPDATE', [
    mail,
  ])
  return z.string().parse(result.rows[0]?.id)
}
export async function password(db: Client, id: string, hash: string, mode: 'reset' | 'recovery') {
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
  // Whoever runs commands on the server may also come back without the lost device.
  await db.query('DELETE FROM auth."twoFactor" WHERE "userId"=$1', [id])
  await db.query('UPDATE auth."user" SET "twoFactorEnabled"=false WHERE id=$1', [id])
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
    ) || CASE WHEN o.plan#>'{rates,direct}' IS NOT NULL OR (o.receipt IS NOT NULL
      AND o.plan#>>'{rates,channel}'='cloud' AND o.plan#>'{rates,simulated}'='false'::jsonb) THEN
      -- A late direct or Cloud invoice changes supplier costs without changing the wallet journal.
      jsonb_build_array(o.state,o.exposure,o.accepted_at,o.sent_at,o.receipt)
    ELSE '[]'::jsonb END)::text,'UTF8')),''::bytea ORDER BY j.order_id,j.entry COLLATE "C")),'hex') AS value
    FROM billing.keyword_journal j JOIN jobs.keyword_order o ON o.id=j.order_id`)
  const value = result.rows[0]?.value
  return value ? fingerprint(['keyword-journal', epoch, value]) : undefined
}

// Preserve the keywordJournal wire field and its exact digest on pre-market backups.
async function orderJournal(db: Client, epoch: string) {
  const keywords = await keywordJournal(db, epoch)
  const discovery = await discoveryJournal(db)
  const searches = discovery
    ? fingerprint(['discovery-journal/v1', epoch, keywords, discovery])
    : keywords
  const usage = await usageJournal(db)
  const direct = usage ? fingerprint(['usage-journal/v1', epoch, searches, usage]) : searches
  if (!(await hasMarketOrders(db))) return direct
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
  return market ? fingerprint(['purchase-journal', epoch, direct, market]) : direct
}

async function purchaseJournal(db: Client, epoch: string) {
  let purchases = await orderJournal(db, epoch)
  if (
    (
      await db.query<{ installed: boolean }>(
        "SELECT to_regclass('jobs.competitor_study') IS NOT NULL AS installed",
      )
    ).rows[0]?.installed
  ) {
    const { rows } = await db.query<{ value: string | null }>(`
      SELECT encode(sha256(string_agg(sha256(convert_to(jsonb_build_array(id,organization_id,workspace_id,customer_id,
       maximum_cents,created_at,settled_at,charged_cents,usd)::text,'UTF8')),''::bytea ORDER BY id)),'hex') AS value
      FROM jobs.company_brief WHERE source='study'`)
    if (rows[0]?.value) purchases = fingerprint(['study-orders/v1', epoch, purchases, rows[0].value])
  }
  const checks = await checkJournal(db)
  const checked = checks ? fingerprint(['check-journal/v1', epoch, purchases, checks]) : purchases
  const volume = await localVolumeJournal(db)
  const orders = volume ? fingerprint(['volume-journal/v1', epoch, checked, volume]) : checked
  const books = await connectBooks(db)
  const journal = books.length ? fingerprint(['connect-books/v1', epoch, orders, books]) : orders
  const welcome = await welcomeJournal(db)
  return { journal: welcome ? fingerprint(['welcome', epoch, journal, welcome]) : journal, books }
}

export async function recoveryRoles(db: Client, targetEpoch: string) {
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
  const { journal } = await purchaseJournal(db, targetEpoch)
  return {
    operator,
    owners,
    ...(journal ? { keywordJournal: journal } : {}),
    fingerprint: fingerprint(journal ? [operator, owners, journal] : [operator, owners]),
  }
}

// A role transfer can name a user who joined after the archive was taken.
// Check every destination organization before making the old source unusable.
export async function recoveryTargets(db: Client, epoch: string) {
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

// The controller checks the archive fingerprint and source/target installation
// IDs. Here bind the independent review to the actual paused database and each
// released role. Never infer a clean interval from an empty local journal.
async function checkLostSource(
  db: Client,
  epoch: string,
  account: string,
  cmd: Extract<Command, { action: 'resume' | 'preflight' | 'replay' | 'recover-organization' }>,
) {
  const review = cmd.review
  const later = cmd.action === 'recover-organization'
  if (
    !review?.erasureReceiptsSha256 ||
    cmd.action === 'replay' ||
    review.epoch !== epoch ||
    review.organization !== (cmd.organization ?? null) ||
    review.owner !== (cmd.organization ? account : null) ||
    (!later && review.operator !== account) ||
    (cmd.action === 'resume' && review.backupAt !== cmd.backupAt)
  )
    throw new Error('Independent reconciliation required for this recovery and role')
  const checked = await db.query(
    `SELECT FROM app.installation i JOIN app.system_event p ON p.target=i.epoch AND p.event='restore_paused'
     WHERE i.epoch=$1 AND p.actor=$2 AND $3<=p.at AND $4>=coalesce(i.recovered_at,p.at)
       AND (i.source_backup_at IS NULL OR i.source_backup_at=$3)
       AND $5<=floor(extract(epoch FROM clock_timestamp())*1000)
       AND NOT EXISTS(SELECT FROM app.system_event WHERE id=$6)`,
    [epoch, review.operator, review.backupAt, review.through, review.reviewedAt, review.id],
  )
  if (checked.rowCount !== 1) throw new Error('Reconciliation required after the current recovery')
  if (cmd.action === 'resume' || later) {
    // The operator and the installation epoch are locked. Replay the entire
    // reviewed set and approve in the same transaction, or roll both back.
    const receipts = [...new Set(cmd.erasureReceipts)]
    if (
      createHash('sha256').update(erasureLines(receipts)).digest('hex') !== review.erasureReceiptsSha256
    )
      throw new Error('Reconciliation required for the complete erasure list')
    if (!later) {
      for (let first = 0; first < receipts.length; first += 32)
        await eraseBatch(db, account, { receipts: receipts.slice(first, first + 32) })
    }
    // A retry can legitimately remove zero rows. Verify the receipts, not
    // the number removed. Later owner approvals are strictly read-only here.
    if (receipts.length) {
      const verified = await db.query('SELECT FROM app.erasure WHERE digest=ANY($1::text[])', [receipts])
      if (verified.rowCount !== receipts.length) throw new Error('Incomplete erasure replay')
    }
    await db.query('INSERT INTO app.system_event(id,at,event,actor,target) VALUES($1,$2,$3,$4,$5)', [
      review.id,
      review.reviewedAt,
      later ? 'owner_reviewed' : 'restore_reviewed',
      account,
      later ? cmd.organization : epoch,
    ])
  }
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

export async function recoverOrganization(
  db: Client,
  epoch: string,
  cmd: Extract<Command, { action: 'recover-organization' }>,
) {
  await validateHistory(db, { exact: true })
  const id = await user(db, cmd.email)
  confirmRole(cmd.ownerProof, epoch, id, cmd.email, cmd.organization)
  const account = await db.query<{ operator: string; needs_password: boolean; manual: boolean }>(
    `SELECT i.operator_id AS operator, a.password IS NULL AS needs_password,
      EXISTS(SELECT FROM app.system_event WHERE event='restore_reviewed' AND target=i.epoch) AS manual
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
  if (typeof cmd.ownerProof !== 'string') await checkLostSource(db, epoch, id, cmd)
  else if (row.manual || cmd.review || cmd.erasureReceipts)
    throw new Error('Independent reconciliation required for this owner')
  await releaseOwner(db, cmd.organization, id, cmd.email, row.operator)
  // Keep the new password of a previously released account. In either case,
  // sessions open before this explicit role approval cannot use the new rights.
  if (cmd.hash) await password(db, id, cmd.hash, 'recovery')
  else await db.query('DELETE FROM auth.session WHERE "userId"=$1', [id])
  return { released: true }
}

export async function validateRecovery(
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
      AND NOT (${studyOrders}) AND NOT EXISTS (${walletReservations})
      AND NOT EXISTS (${labOrders})
      AND NOT EXISTS (${blockingOperations})`,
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
  if (cmd.organization) confirmRole(cmd.ownerProof, epoch, id, cmd.email, cmd.organization)
  if (typeof cmd.operatorProof === 'string') {
    if (cmd.review || (cmd.action === 'resume' && cmd.erasureReceipts))
      throw new Error('Reconciliation must use the stopped source')
    const { journal, books } = await purchaseJournal(db, epoch)
    if (cmd.keywordJournal !== journal)
      throw new Error('Purchase journal mismatch. Reconcile bookings or use a newer backup.')
    if (cmd.action === 'resume') await acceptBooks(db, cmd, epoch, books)
  } else if (cmd.action === 'resume' && cmd.retiredConnect) {
    throw new Error('Manual recovery cannot release Connect payments')
  } else await checkLostSource(db, epoch, id, cmd)
  return id
}
export async function resume(db: Client, cmd: Extract<Command, { action: 'resume' }>) {
  const id = await validateRecovery(db, cmd)
  await db.query(`DELETE FROM jobs.answer_lab WHERE state='preview';
    UPDATE data.answer_lab SET state='stopped',reason='expired'
      WHERE id IN (SELECT run_id FROM jobs.answer_lab WHERE order_id IS NULL AND state IN ('queued','running','waiting'));
    UPDATE jobs.answer_lab SET state='stopped',stop=true,reason='expired',lease_until=NULL,generation=NULL
      WHERE order_id IS NULL AND state IN ('queued','running','waiting');
    UPDATE data.answer_lab_check SET dirty=true`)
  // Abandon free local jobs. Never retry a historical dispatch.
  await db.query(`DO $$
  DECLARE j jobs.operation; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  BEGIN
   -- The source could have sent these messages or revoked these recipients after the snapshot.
   DELETE FROM app.mail_setting;
   UPDATE app.mail_outbox SET state='failed',failure='setup',finished_at=at_ms,text_body='',html_body=NULL
    WHERE state='pending';
   UPDATE app.report_plan SET recipients='[]',version=version+1,updated_at=at_ms
    WHERE jsonb_array_length(recipients)>0;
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
  // A manual recovery cannot prove that the backup held every assignment.
  if (typeof cmd.operatorProof !== 'string')
    await db.query(
      `INSERT INTO app.system_event(at,event,actor,target)
      SELECT $1,'welcome_source_lost',operator_id,epoch FROM app.installation WHERE service_mode='cloud'`,
      [approvedAt],
    )
}
export async function erasePackage(db: Client, cmd: Extract<Command, { action: 'erase' }>) {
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
export async function replay(db: Client, cmd: Extract<Command, { action: 'replay' }>) {
  const actor = await validateRecovery(db, cmd)
  return eraseBatch(db, actor, cmd)
}

async function eraseBatch(db: Client, actor: string, cmd: { receipts: string[] }) {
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
  // Websites, customers, organizations and accounts deleted after the backup are closed
  // at once. The worker erases them again.
  const closed = await db.query<{ count: number }>('SELECT app.repeat_erasures($1::text[]) AS count', [
    cmd.receipts,
  ])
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
      answers.rows.length +
      (closed.rows[0]?.count ?? 0),
  }
}
