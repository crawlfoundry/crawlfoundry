import { createHash } from 'node:crypto'
import type { Client } from 'pg'
import { WelcomePeer } from '@crawlfoundry/contracts/welcome-owner'
import type { Command } from './maintenance-command.ts'
import { installationOwner } from './maintenance-sites.ts'

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')

// Each side checks its own owner and redeemed grant. No remote login, private
// key, operator e-mail or supplier account leaves the originating database.
export async function welcomePeer(
  db: Client,
  epoch: string,
  { side, grant, organization }: Extract<Command, { action: 'welcome-peer' }>,
) {
  const result = await db.query<{
    actor: string
    login: string
    team: string
    incarnation: string
    installation: string
    terms: unknown[]
    until: string
  }>(
    `SELECT g.approver AS actor,a.id AS login,g.organization_id AS team,g.incarnation,g.installation,
       jsonb_build_array(g.agreement_id,g.agreement_until,g.key_hash,g.price_version,g.daily_limit,
         g.issued_at,g.expires_at) AS terms,least(g.agreement_until,g.expires_at) AS until
     FROM billing.connect_grant g JOIN app.installation i ON i.epoch=g.epoch AND i.operator_id=g.approver
     JOIN app.membership m ON m.user_id=g.approver AND m.organization_id=g.organization_id
     JOIN auth.account a ON a."userId"=m.user_id AND a."providerId"='credential' AND a."accountId"=m.user_id
     WHERE i.enabled AND i.service_mode='connect-'||g.side AND g.side=$1 AND g.id=$2 AND g.organization_id=$3
       AND m.scope='all' AND m.level<>'customer' AND a.password IS NOT NULL
       AND g.price_version>1 AND g.redeemed_at IS NOT NULL AND billing.connect_valid(g)
     FOR SHARE OF g,m,a`,
    [side, grant, organization],
  )
  const row = result.rows[0]
  if (!row || result.rowCount !== 1) throw new Error('Current owner and redeemed Connect grant required')
  return WelcomePeer.parse({
    side,
    epoch,
    grant,
    installation: row.installation,
    until: Number(row.until),
    owner: digest([side, row.actor]),
    role: digest([row.login, row.team, row.incarnation]),
    pairing: digest(row.terms),
  })
}

// The maintenance transaction holds the installation lock. Re-run the same
// checks for a retry, even when the previous evidence is already recorded.
export async function welcomeOwner(
  db: Client,
  epoch: string,
  cmd: Extract<Command, { action: 'welcome-owner' }>,
) {
  const { relay, local, organization, approval } = cmd
  if (
    relay.side !== 'cloud' ||
    local.side !== 'local' ||
    relay.grant !== local.grant ||
    relay.installation !== local.epoch ||
    local.installation !== local.epoch ||
    relay.pairing !== local.pairing ||
    relay.until !== local.until ||
    new Set([epoch, relay.epoch, local.epoch]).size !== 3
  )
    throw new Error('Review both sides of the Connect pairing')
  const actor = await installationOwner(db, cmd)
  const login = await db.query<{ login: string; incarnation: string; verified: boolean }>(
    `SELECT a.id AS login,m.incarnation,u."emailVerified" AS verified
     FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id
     JOIN app.membership m ON m.user_id=u.id AND m.organization_id=$2
     JOIN auth.account a ON a."userId"=u.id AND a."accountId"=u.id AND a."providerId"='credential'
     WHERE i.service_mode='cloud' AND u.id=$1 AND m.level<>'customer' AND a.password IS NOT NULL
       AND NOT billing.test_profile() AND $3>floor(extract(epoch FROM clock_timestamp())*1000)
       AND NOT EXISTS(SELECT FROM app.system_event WHERE event='welcome_source_lost')
     FOR SHARE OF a`,
    [actor, organization, relay.until],
  )
  const account = login.rows[0]
  if (!account || login.rowCount !== 1)
    throw new Error('Current Cloud owner and reconciled source required')
  const binding = digest([epoch, actor, account.login, organization, account.incarnation, relay, local])
  if (approval && approval.binding !== binding) throw new Error('Review the current owner binding')
  const identity = [actor, organization, relay.owner, local.owner]
  const prior = await db.query<{ matches: boolean }>(
    `SELECT (beneficiary,organization_id,relay_owner,local_owner)=($1,$2,$3,$4) AS matches
     FROM billing.welcome_identity WHERE beneficiary=$1 OR relay_owner=$3 OR local_owner=$4`,
    identity,
  )
  if (prior.rowCount && !prior.rows[0]?.matches) throw new Error('Owner link requires manual review')
  const proof = await db.query<{ binding: string; evidence_hash: string }>(
    `SELECT binding,evidence_hash FROM billing.welcome_proof
     WHERE (epoch=$1 AND grant_id=$2) OR evidence_hash=$3`,
    [epoch, relay.grant, approval?.evidenceHash ?? null],
  )
  const previous = proof.rows[0]
  if (
    previous &&
    (proof.rowCount !== 1 ||
      previous.binding !== binding ||
      (approval && previous.evidence_hash !== approval.evidenceHash))
  )
    throw new Error('Review the grant and written approval')
  if (approval && !previous) {
    if (!prior.rowCount)
      await db.query(
        `INSERT INTO billing.welcome_identity(beneficiary,organization_id,relay_owner,local_owner)
        VALUES($1,$2,$3,$4)`,
        identity,
      )
    await db.query(
      `INSERT INTO billing.welcome_proof(binding,evidence_hash,beneficiary,epoch,grant_id,at)
       VALUES($1,$2,$3,$4,$5,floor(extract(epoch FROM clock_timestamp())*1000))`,
      [binding, approval.evidenceHash, actor, epoch, relay.grant],
    )
  }
  return { binding, linked: !!previous || !!approval, emailVerified: account.verified }
}

// Compare the complete register before retiring the source. Keep earlier
// recovery fingerprints unchanged when there is no register to transfer.
export async function welcomeJournal(db: Client) {
  if (!(await db.query("SELECT 1 WHERE to_regclass('billing.welcome_identity') IS NOT NULL")).rowCount)
    return
  const result = await db.query<{ value: string | null; lost: boolean }>(`
    SELECT EXISTS(SELECT FROM app.system_event WHERE event='welcome_source_lost') AS lost,
      encode(sha256(string_agg(sha256(convert_to(jsonb_build_array(i,p)::text,'UTF8')),
      ''::bytea ORDER BY p.binding COLLATE "C",i.beneficiary COLLATE "C")),'hex') AS value
    FROM billing.welcome_identity i LEFT JOIN billing.welcome_proof p USING(beneficiary)`)
  const record = result.rows[0]
  return record?.lost ? digest(['source-lost', record.value]) : record?.value
}
