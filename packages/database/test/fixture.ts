import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { Client } from 'pg'
import { WorkspaceId, OrganizationId } from '@crawlfoundry/contracts/access'
import { HttpsProfile } from '@crawlfoundry/contracts/fetch'
import type { Database, Principal } from '../src/connection.ts'
import { maintain } from '../src/maintenance.ts'
import { heartbeat } from '../src/installation.ts'
export { welcomeGifts } from './welcome-gifts.ts'

const key = () => randomBytes(32).toString('hex')
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
function member(name: string) {
  return { kind: 'session', subject: randomUUID(), sessionId: randomUUID(), name } as const
}
export function localGrant(kind: 'mcp' | 'api', resource: string) {
  const token = key()
  const identity = { kind, digest: hash(token), client: 'audit-reader', resource } satisfies Principal
  return { id: randomUUID(), token, identity }
}

export type Fixture = Awaited<ReturnType<typeof seed>>
// Convert only the two seeded example sites into isolated lab fixtures. Use
// the same approval command and exact browser heartbeat as the local operator.
export async function authorizedHttps(
  t: { urls: { migrate: string }; epoch: string; fixture: Fixture },
  db: Client,
  worker: Database,
  workspace = t.fixture.a,
) {
  const { a, b, owner, org } = t.fixture
  if (workspace !== a && workspace !== b) throw new Error('Expected the seeded lab workspace')
  await db.query('UPDATE app.installation SET operator_id=$1 WHERE operator_id IS NULL', [owner.subject])
  await db.query('UPDATE app.workspace SET offline=true WHERE id=$1 AND origin IS NULL', [workspace])
  const approval = await maintain(t.urls.migrate, t.epoch, {
    action: 'approve-https-lab',
    email: 'owner@demo.example',
    organization: org,
    workspace,
    origin: workspace === a ? 'https://garten.example' : 'https://radhaus.example',
    slot: 4,
    minutes: 60,
    confirmed: true,
  })
  if (!('profile' in approval)) throw new Error('Expected an HTTPS approval')
  const profile = HttpsProfile.parse(approval.profile)
  await heartbeat(worker, true, profile)
  return profile
}
export async function seed(
  url: string,
  epoch: string,
  options: { price?: number; origin?: string; passwordHash?: string } = {},
) {
  const db = new Client({ connectionString: url })
  await db.connect()
  const org = OrganizationId.parse(randomUUID()),
    foreignOrg = OrganizationId.parse(randomUUID())
  const a = WorkspaceId.parse(randomUUID()),
    b = WorkspaceId.parse(randomUUID()),
    c = WorkspaceId.parse(randomUUID())
  const customerA = randomUUID(),
    customerB = randomUUID(),
    customerC = randomUUID()
  const owner = member('Robin Keller'),
    editor = member('Jana Wolf'),
    reader = member('Eli Bach'),
    other = member('Alex Jordan')
  const origin = options.origin ?? 'http://127.0.0.1:3100'
  const grant = localGrant('mcp', origin + '/mcp'),
    grantB = localGrant('mcp', origin + '/mcp'),
    modernGrant = localGrant('mcp', origin + '/mcp'),
    apiKey = localGrant('api', origin + '/api/v1')
  const teams = { owner, editor, reader, other }
  try {
    await db.query('BEGIN')
    await db.query("INSERT INTO app.organization VALUES ($1,'Studio Nord'),($2,'Atelier West')", [
      org,
      foreignOrg,
    ])
    await db.query('INSERT INTO app.customer VALUES ($1,$2),($3,$2),($4,$5)', [
      customerA,
      org,
      customerB,
      customerC,
      foreignOrg,
    ])
    await db.query(
      `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
    VALUES($1,$2,$3,'garten.example'),($4,$2,$5,'radhaus.example'),($6,$7,$8,'atelier.example')`,
      [a, org, customerA, b, customerB, c, foreignOrg, customerC],
    )
    await db.query(
      'INSERT INTO billing.wallet(organization_id,balance,price) VALUES ($1,$2,$3),($4,$2,$3)',
      [org, options.price ? 1000 : 0, options.price ?? 0, foreignOrg],
    )
    for (const [name, person] of Object.entries(teams)) {
      const who = person.subject
      const payer = person === other ? foreignOrg : org
      await db.query(
        `INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt")
     VALUES($1,$2,$3,true,now(),now())`,
        [who, person.name, name + '@demo.example'],
      )
      if (options.passwordHash) {
        await db.query(
          `INSERT INTO auth.account(id,"accountId","providerId","userId",password,"createdAt","updatedAt")
     VALUES($1,$2,'credential',$2,$3,now(),now())`,
          [randomUUID(), who, options.passwordHash],
        )
      }
      await db.query(
        `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
     VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
        [person.sessionId, key(), who],
      )
      await db.query(
        `INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES($1,$2,$3,$4,$5)`,
        [
          who,
          payer,
          person === owner || person === other ? 'owner' : 'member',
          person === editor ? 'customer' : person === reader ? 'site' : 'all',
          person === reader ? 'read' : 'edit',
        ],
      )
    }
    // Seeded people are existing members, so they may spend. New ones start at zero.
    await db.query(`UPDATE billing.budget SET maximum=2147483647 WHERE kind='member'`)
    await db.query(
      'INSERT INTO app.assignment(user_id,organization_id,target) VALUES($1,$2,$3),($4,$2,$5)',
      [editor.subject, org, customerA, reader.subject, a],
    )
    for (const item of [grant, grantB, modernGrant, apiKey]) {
      const { client, resource, kind, digest } = item.identity
      await db.query(
        `INSERT INTO app.access_grant(id,user_id,workspace_id,organization_id,kind,client,resource,scope,token_hash,epoch,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'audit:read',$8,$9,now()+interval '1 hour')`,
        [
          item.id,
          item === grantB ? owner.subject : editor.subject,
          item === grantB ? b : a,
          org,
          kind,
          client,
          resource,
          digest,
          epoch,
        ],
      )
    }
    await db.query('COMMIT')
  } finally {
    await db.end()
  }
  return {
    org,
    foreignOrg,
    a,
    b,
    c,
    customerA,
    customerB,
    customerC,
    ...teams,
    grant,
    grantB,
    modernGrant,
    apiKey,
  }
}
