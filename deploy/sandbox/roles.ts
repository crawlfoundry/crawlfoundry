import { z } from 'zod'
import { Release } from '../manifest.ts'

// Both interpolations come from the strict UUID and SHA-256 manifest fields.
// Read only the installation identity, migration digests and access metadata.
export function repositoryRoles(epoch: string, migrations: z.infer<typeof Release>['migrations']) {
  return `BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SELECT EXISTS (SELECT FROM app.installation WHERE epoch='${z.uuid().parse(epoch)}'
  AND enabled AND NOT paused AND service_mode='selfhost' AND NOT billing.test_profile())
AND (SELECT count(*)=${migrations.length} AND min(id)=1 AND max(id)=count(*)
  AND string_agg(digest,'' ORDER BY id)='${Release.shape.migrations
    .parse(migrations)
    .map((m) => m.digest)
    .join('')}'
  FROM cf_schema.change)
AND EXISTS (SELECT FROM pg_roles r WHERE rolname='cf_agent' AND rolcanlogin AND NOT rolinherit
  AND NOT rolsuper AND NOT rolreplication AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole
  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
  AND has_database_privilege(r.oid,current_database(),'CONNECT')
  AND NOT has_database_privilege(r.oid,current_database(),'CREATE,TEMP')
  AND NOT EXISTS (SELECT FROM pg_namespace n WHERE has_schema_privilege(r.oid,n.oid,'CREATE'))
  AND has_schema_privilege(r.oid,'jobs','USAGE'))
AND NOT EXISTS (
  SELECT FROM (VALUES
    ('jobs.authorize_agent_sandbox(uuid,integer)','cf_agent'),
    ('jobs.authorize_repository_read(uuid,integer)','cf_agent'),
    ('jobs.record_repository_check(jsonb,text)','cf_agent'),
    ('jobs.settle_repository_check(uuid,integer,integer,integer,integer,text,bigint)','cf_agent'),
    ('app.repository_read_files(jsonb,boolean)','cf_app')) AS entry(fn,allowed)
  CROSS JOIN (VALUES ('cf_agent'),('cf_app'),('cf_worker')) AS runtime(login)
  WHERE has_function_privilege(login::name,fn,'EXECUTE') IS DISTINCT FROM (allowed=login)) AS ready;
ROLLBACK;
`
}
