import { randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicFile } from './files.ts'

export const TrackingIdentity = z.strictObject({ version: z.literal('3.5.1'), id: z.uuid() })
export type TrackingIdentity = z.infer<typeof TrackingIdentity>
export const Tracking = TrackingIdentity.extend({
  state: z.enum(['preparing', 'enabled', 'disabled']),
})
export type Tracking = z.infer<typeof Tracking>
export const trackingFiles = ['tracking.yaml', 'tracking-runtime.mjs']
export const trackingSecret = () => randomBytes(32).toString('hex')
const password = z.string().regex(/^[a-f0-9]{64}$/)

export function trackingKeys(id: string, origin: string, epoch: string) {
  const identity = { id: z.uuid().parse(id), epoch: z.uuid().parse(epoch) }
  return {
    tracking: { ...identity, origin, password: trackingSecret() },
    umami: { ...identity, database: trackingSecret(), appSecret: trackingSecret() },
  }
}

// Called under the installation lock after clusterSql has revoked the old login.
// The inactive profile stays offline until both new files and accounts are ready.
export function publishTrackingKeys(
  { home, origin, epoch }: { home: string; origin: string; epoch: string },
  profile: Tracking,
) {
  if (profile.state === 'enabled') throw new Error('Stop tracking before replacing credentials')
  const keys = trackingKeys(profile.id, origin, epoch)
  const identity = z.object({ id: z.literal(profile.id), epoch: z.literal(epoch) })
  const files = (['umami', 'tracking'] as const).map((name) => {
    const path = join(home, 'secrets', name)
    const old = lstatSync(path, { throwIfNoEntry: false })
    if (old) {
      try {
        if (!old.isFile() || old.nlink !== 1 || old.size > 16384) throw new Error()
        identity.parse(JSON.parse(readFileSync(path, 'utf8')))
      } catch {
        throw new Error('Review the inactive tracking credentials')
      }
    }
    return { path, name, old }
  })
  // Windows refuses to rename over a read-only file. Retire only revoked
  // credentials of this profile. A retry tolerates either file being absent.
  for (const { path, name, old } of files) {
    if (old && process.platform === 'win32') unlinkSync(path)
    atomicFile(path, JSON.stringify(keys[name]) + '\n', 0o444)
  }
  return keys
}

// Only controller-generated UUIDs and hex secrets reach SQL, always through psql stdin.
// Bind both cluster roles to this profile before changing an existing database.
function ownership(id: string) {
  return `
    IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('cf_umami', 'cf_umami_owner')
         AND shobj_description(oid, 'pg_authid') = '${z.uuid().parse(id)}'
         AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)) <> 2
       OR EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.roleid, m.member)
                    WHERE r.rolname IN ('cf_umami', 'cf_umami_owner'))
    THEN RAISE EXCEPTION 'Unexpected tracking roles'; END IF;`
}
export function clusterSql(profile: Tracking) {
  const fresh = profile.state === 'preparing'
  const create = fresh
    ? `
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('cf_umami','cf_umami_owner'))
       AND NOT EXISTS (SELECT FROM pg_database WHERE datname = 'cf_umami') THEN
      CREATE ROLE cf_umami_owner NOLOGIN NOINHERIT CONNECTION LIMIT 4;
      CREATE ROLE cf_umami NOLOGIN NOINHERIT CONNECTION LIMIT 12;
      COMMENT ON ROLE cf_umami_owner IS '${z.uuid().parse(profile.id)}';
      COMMENT ON ROLE cf_umami IS '${profile.id}';
    END IF;`
    : ''
  return `
DO $$ BEGIN
${create}
${ownership(profile.id)}
END $$;
ALTER ROLE cf_umami_owner NOLOGIN PASSWORD NULL;
ALTER ROLE cf_umami NOLOGIN PASSWORD NULL;
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
${
  fresh
    ? `SELECT 'CREATE DATABASE cf_umami OWNER cf_umami_owner TEMPLATE template0 ALLOW_CONNECTIONS false'
 WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='cf_umami') \\gexec`
    : ''
}
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_database WHERE datname='cf_umami' AND datdba='cf_umami_owner'::regrole)
  THEN RAISE EXCEPTION 'Unexpected tracking database'; END IF;
END $$;
REVOKE ALL ON DATABASE cf_umami FROM PUBLIC, cf_migrate, cf_app, cf_auth, cf_worker, cf_umami;
ALTER DATABASE cf_umami ALLOW_CONNECTIONS true;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename IN ('cf_umami','cf_umami_owner');
`
}

// A killed installer cannot leave a permanent migration login behind.
export function migrationSql(value?: string) {
  return value === undefined
    ? `
ALTER ROLE cf_umami_owner NOLOGIN PASSWORD NULL;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='cf_umami_owner';
`
    : `
SELECT format('ALTER ROLE cf_umami_owner LOGIN PASSWORD %L VALID UNTIL %L',
  '${password.parse(value)}', now() + interval '10 minutes') \\gexec
`
}

// Run account changes as the restricted database owner, including after pg_restore.
// The server never owns its schema, writes users, issues API keys or runs migrations.
export function accountsSql(id: string, keys?: ReturnType<typeof trackingKeys>) {
  const uid = z.uuid().parse(id)
  const technical = password.parse(keys?.tracking.password ?? trackingSecret())
  const login = keys
    ? `ALTER ROLE cf_umami LOGIN PASSWORD '${password.parse(keys.umami.database)}';`
    : ''
  return `
BEGIN;
SET LOCAL ROLE cf_umami_owner;
LOCK TABLE public."user" IN EXCLUSIVE MODE;
DO $$ BEGIN
  UPDATE public."user" SET password=public.crypt(encode(public.gen_random_bytes(32),'hex'), public.gen_salt('bf',12)),
    deleted_at=clock_timestamp()
    WHERE user_id='41e2b680-648e-4b09-bcd7-3e2b10c06264' AND username='admin' AND role='admin';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing seed account'; END IF;
  INSERT INTO public."user"(user_id,username,password,role)
    VALUES ('${uid}','cftracking',public.crypt('${technical}',public.gen_salt('bf',12)),'user')
    ON CONFLICT (user_id) DO UPDATE SET password=excluded.password
    WHERE "user".username='cftracking' AND "user".role='user' AND "user".deleted_at IS NULL;
  IF NOT FOUND OR (SELECT count(*) FROM public."user") <> 2
    THEN RAISE EXCEPTION 'Unexpected tracking account'; END IF;
END $$;
DELETE FROM public.api_key;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, cf_umami;
GRANT USAGE ON SCHEMA public TO cf_umami;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO cf_umami;
REVOKE ALL ON TABLE public._prisma_migrations FROM cf_umami;
GRANT INSERT ON TABLE public.website TO cf_umami;
GRANT INSERT, UPDATE ON TABLE public.session, public.session_link, public.website_event,
  public.event_data, public.session_data TO cf_umami;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cf_umami;
${keys ? 'GRANT CONNECT ON DATABASE cf_umami TO cf_umami;' : ''}
RESET ROLE;
${login}
COMMIT;
`
}

export function checkTrackingSql(id: string, enabled = true) {
  return `
DO $$ BEGIN
${ownership(id)}
  IF NOT EXISTS (SELECT FROM pg_database WHERE datname='cf_umami' AND datdba='cf_umami_owner'::regrole)
    OR EXISTS (SELECT FROM pg_roles WHERE rolname='cf_umami_owner' AND rolcanlogin)
    OR EXISTS (SELECT FROM pg_roles WHERE rolname='cf_umami' AND rolcanlogin <> ${enabled ? 'true' : 'false'})
    OR has_database_privilege('cf_umami','cf_umami','CONNECT') <> ${enabled ? 'true' : 'false'}
    OR has_database_privilege('cf_umami','cf_umami','CREATE')
    OR (SELECT count(*) FROM public."user") <> 2
    OR NOT EXISTS (SELECT FROM public."user" WHERE username='admin' AND role='admin'
                  AND user_id='41e2b680-648e-4b09-bcd7-3e2b10c06264' AND deleted_at IS NOT NULL)
    OR NOT EXISTS (SELECT FROM public."user" WHERE user_id='${z.uuid().parse(id)}' AND role='user'
                  AND username='cftracking' AND deleted_at IS NULL)
    OR has_schema_privilege('cf_umami','public','CREATE')
    OR has_table_privilege('cf_umami','public."user"','INSERT,UPDATE,DELETE')
    OR has_table_privilege('cf_umami','public._prisma_migrations','SELECT')
    OR EXISTS (SELECT FROM pg_database WHERE datname <> 'cf_umami' AND datallowconn
                AND (has_database_privilege('cf_umami',oid,'CONNECT') OR
                     has_database_privilege('cf_umami_owner',oid,'CONNECT')))
    OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('cf_app','cf_worker','cf_auth','cf_migrate')
                AND has_database_privilege(oid,'cf_umami','CONNECT'))
  THEN RAISE EXCEPTION 'Unsafe tracking access'; END IF;
END $$;
`
}
