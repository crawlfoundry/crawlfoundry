import { z } from 'zod'

// The restore target also needs a name for grants replayed by pg_restore.
export const backupRole = `DO $$ BEGIN
 IF to_regrole('cf_backup') IS NULL THEN
   CREATE ROLE cf_backup NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS CONNECTION LIMIT 5;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='cf_backup' AND
  (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit OR NOT rolbypassrls))
  OR EXISTS(SELECT FROM pg_auth_members WHERE 'cf_backup'::regrole IN (member,roleid))
 THEN RAISE EXCEPTION 'Unexpected backup role'; END IF;
END $$;`

function grants(schemas: string) {
  return `DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO cf_backup',current_database()); END $$;
 GRANT USAGE ON SCHEMA ${schemas} TO cf_backup;
 GRANT SELECT ON ALL TABLES IN SCHEMA ${schemas} TO cf_backup;
 GRANT SELECT ON ALL SEQUENCES IN SCHEMA ${schemas} TO cf_backup;`
}
export const trackingRead = grants('public')

export function configureBackup(password: string | undefined, second: boolean) {
  const enable = password !== undefined
  // One reporter plus an exporting transaction and pg_dump per database.
  const login = enable
    ? `LOGIN PASSWORD '${z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .parse(password)}'`
    : 'NOLOGIN PASSWORD NULL'
  return `BEGIN;
 ${backupRole}
 ALTER ROLE cf_backup ${login} CONNECTION LIMIT 5;
 REVOKE CONNECT ON DATABASE postgres,template1 FROM PUBLIC;
 ${
   enable
     ? grants('cf_schema,app,auth,billing,data,jobs,pgboss') +
       'GRANT EXECUTE ON FUNCTION app.backup_report(uuid,text,bigint,bigint,text,integer,bigint) TO cf_backup;'
     : ''
 }
 UPDATE app.installation SET backup_state=
 jsonb_build_object('next',floor(extract(epoch FROM statement_timestamp())*1000)+60000,
 'since',floor(extract(epoch FROM statement_timestamp())*1000))
 ||(coalesce(backup_state,'{}'::jsonb)${enable ? '' : "-'requested'-'running'-'notice'-'since'-'pendingSince'-'late'-'overdueSince'"})
 ${second ? '' : "-'copyNext'-'copyDelay'-'copyFailed'-'copied'"}
 ||jsonb_build_object('mode','${enable ? 'on' : 'off'}','second',${second && enable},'seen',floor(extract(epoch FROM statement_timestamp())*1000));
 COMMIT;`
}
