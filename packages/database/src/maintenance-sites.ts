import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { z } from 'zod'
import type { Client } from 'pg'
import { auditPageLimit, HttpsProfile, PublicHttpsProfile } from '@crawlfoundry/contracts/fetch'
import { type Command, log } from './maintenance-command.ts'

export async function installationOwner(db: Client, cmd: { email: string; organization: string }) {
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

export async function workspaceOperator(
  db: Client,
  workspace: string,
  mail?: string,
  mode?: 'read-only',
) {
  // Purchases and limits lock the wallet before the membership and the website.
  if (mode !== 'read-only')
    await db.query(
      `SELECT FROM billing.wallet WHERE organization_id=
       (SELECT organization_id FROM app.workspace WHERE id=$1) FOR UPDATE`,
      [workspace],
    )
  const result = await db.query<{ org: string; actor: string }>(
    `SELECT w.organization_id AS org,u.id AS actor FROM app.workspace w
     JOIN app.membership m ON m.organization_id=w.organization_id AND m.role='owner' AND m.active AND m.scope='all'
     JOIN app.installation i ON i.operator_id=m.user_id AND i.enabled AND NOT i.paused
     JOIN auth."user" u ON u.id=i.operator_id
     WHERE w.id=$1 AND ($2::text IS NULL OR u.email=$2) ${mode === 'read-only' ? '' : 'FOR UPDATE OF w,m,u'}`,
    [workspace, mail ?? null],
  )
  const row = result.rows[0]
  if (!row || result.rowCount !== 1) throw new Error('Active installation owner required')
  return row
}
export async function attachSite(db: Client, cmd: Extract<Command, { action: 'site' }>) {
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
export async function approvePublicHttps(
  db: Client,
  cmd: Extract<Command, { action: 'approve-public-https' }>,
) {
  const actor = await installationOwner(db, cmd)
  const { workspace, organization, origin } = cmd
  const approvalId = randomUUID()
  if (cmd.maxPages) {
    const { rows } = await db.query<{ allowed: boolean }>(
      "SELECT app.service_mode()='selfhost' AND billing.compute_rates() IS NULL AS allowed",
    )
    if (!rows[0]?.allowed) throw new Error('Large crawls require unpriced self-hosted computing')
  }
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
  if ((binding.rowCount !== 1 || !source?.authority) && file)
    throw new Error('Choose your exact website and an active owner account')
  if (binding.rowCount !== 1 || !source?.authority)
    throw new Error('Connect your own Search Console account and the exact domain or HTTPS root first')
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
       version,origin,source_id,authority,approved_at,expires_at,file_digest,cadence,max_pages)
     SELECT $1,$2,$3,$4,app.config('epoch')::uuid,$5,
       (SELECT coalesce(max(version),0)+1 FROM app.public_https_approval WHERE workspace_id=$2),
       $6,$7,$8,t.ms,t.ms+$9::bigint*60000,$10,$11,$12 FROM instant t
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
      cmd.maxPages ?? auditPageLimit,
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
export async function revokePublicHttps(
  db: Client,
  cmd: Extract<Command, { action: 'revoke-public-https' }>,
) {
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
export async function approveHttps(db: Client, cmd: Extract<Command, { action: 'approve-https-lab' }>) {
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
export async function revokeHttps(db: Client, cmd: Extract<Command, { action: 'revoke-https-lab' }>) {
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
