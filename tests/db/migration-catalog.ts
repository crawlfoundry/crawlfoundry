import assert from 'node:assert/strict'
import type { Client } from 'pg'

// Two installations can agree on the same accidental grant. Check the
// effective execution rights by overload, including optional deployment roles.
export async function checkFunctionAccess(db: Client) {
  const { rows } = await db.query(`
    SELECT signature,rolname FROM pg_roles CROSS JOIN (VALUES
      ('jobs.record_agent_receipt(uuid,integer,uuid,jsonb)',ARRAY['cf_worker','cf_agent']),
      ('data.discovery_loss(uuid,uuid,integer)',ARRAY['cf_worker']),
      ('data.review_discovery(uuid,uuid,uuid,uuid,text,numeric,jsonb)',ARRAY['cf_worker']),
      ('jobs.market_due(text)',ARRAY['cf_worker']),
      ('billing.connect_review_next(uuid,uuid,text,integer)',ARRAY['cf_app']),
      ('app.operator_status(text)',ARRAY['cf_app']),
      ('app.automatic_backup()',ARRAY['cf_app']),
      ('app.request_backup()',ARRAY['cf_app']),
      ('app.backup_notice(boolean)',ARRAY['cf_worker']),
      ('app.backup_report(uuid,text,bigint,bigint,text,integer,bigint)',ARRAY['cf_backup']),
      ('billing.audit_capture(uuid)',ARRAY['cf_app']),
      ('billing.audit_total(integer,integer,integer,integer,integer)','{}'),
      ('billing.close_audit(jobs.operation,integer,integer,bigint,boolean)','{}'),
      ('billing.agent_receipt_hash(text)','{}'),
      ('billing.bind_agent_receipt()','{}'),
      ('billing.correct_spend(uuid,text,bigint,integer,integer)','{}'),
      ('data.discovery_fingerprint(data.discovery_task,data.discovery_send)','{}'),
      ('data.bind_discovery_review()','{}'),
      ('jobs.market_deadline(bigint,bigint)','{}'),
      ('jobs.market_evidence(jobs.market_order,jsonb,jsonb)','{}'),
      ('billing.connect_grant_control(uuid,uuid,text,jsonb)','{}'),
      ('billing.connect_book_hash(uuid)','{}')
    ) AS expected(signature,allowed)
    WHERE rolname ~ '^cf_' AND has_function_privilege(oid,signature::regprocedure,'EXECUTE')
      IS DISTINCT FROM (rolname='cf_migrate' OR rolname=ANY(allowed))`)
  assert.deepEqual(rows, [])
}

// Installation identity and timestamps vary between clean installs.
const perInstallation: Record<string, string[]> = {
  'app.installation': ['epoch'],
  'cf_schema.change': ['applied_at'],
  'billing.compute_price': ['created_at'],
  'pgboss.queue': ['created_on', 'updated_on'],
  'pgboss.version': ['bam_on'],
}

export async function migrationStartData(db: Client, epoch: string) {
  const identity = await db.query('SELECT epoch FROM app.installation')
  assert.deepEqual(identity.rows, [{ epoch }])
  const timestamps = await db.query(`
    SELECT FROM billing.compute_price WHERE created_at IS NULL OR created_at<=0
    UNION ALL SELECT FROM pgboss.queue WHERE NOT isfinite(created_on) OR NOT isfinite(updated_on)
    UNION ALL SELECT FROM pgboss.version WHERE bam_on IS NOT NULL AND NOT isfinite(bam_on)
  `)
  assert.equal(timestamps.rowCount, 0)
  // Include new tables automatically, even empty ones. ONLY counts each
  // partition once. Compare JSON as text to preserve bigint precision.
  const tables = await db.query<{ name: string; relkind: string }>(`
    SELECT format('%I.%I',n.nspname,c.relname) AS name,c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','m','S') AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
    ORDER BY 1
  `)
  const data: Record<string, string[]> = {}
  for (const { name, relkind } of tables.rows) {
    // Sequences have no composite row type. Their WAL counter can differ after restore.
    const result =
      relkind === 'S'
        ? await db.query<{ value: string }>(
            `SELECT jsonb_build_array(last_value,is_called)::text AS value FROM ONLY ${name}`,
          )
        : await db.query<{ value: string }>(
            `SELECT (to_jsonb(t)-$1::text[])::text AS value FROM ONLY ${name} t`,
            [perInstallation[name] ?? []],
          )
    data[name] = result.rows.map(({ value }) => value).sort()
  }
  return data
}

// Compare the installed objects, independently of migration digests, database
// names, physical object IDs and the data carried by a restored installation.
export async function migrationCatalog(db: Client) {
  const { rows } = await db.query<{ definition: string }>(`
    WITH namespaces AS (
      SELECT * FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
    ), relations AS (
      SELECT * FROM pg_class WHERE relnamespace IN (SELECT oid FROM namespaces)
    )
    SELECT json_build_array('schema',nspname,nspowner::regrole,nspacl)::text AS definition FROM namespaces
    UNION ALL
    SELECT json_build_array('database',datdba::regrole,datacl)::text FROM pg_database WHERE datname=current_database()
    UNION ALL
    SELECT json_build_array('default grants',defaclrole::regrole,defaclnamespace::regnamespace,
      defaclobjtype,defaclacl)::text FROM pg_default_acl
    UNION ALL
    SELECT json_build_array('relation',oid::regclass,relkind,relpersistence,relowner::regrole,relacl,reloptions,obj_description(oid,'pg_class'),
      relrowsecurity,relforcerowsecurity,pg_get_expr(relpartbound,oid),
      CASE WHEN relkind IN ('v','m') THEN pg_get_viewdef(oid)
           WHEN relkind IN ('i','I') THEN pg_get_indexdef(oid)
           WHEN relkind='p' THEN pg_get_partkeydef(oid) END)::text FROM relations
    UNION ALL
    SELECT json_build_array('column',a.attrelid::regclass,
      row_number() OVER (PARTITION BY a.attrelid ORDER BY a.attnum),a.attname,
      format_type(a.atttypid,a.atttypmod),a.attcollation::regcollation,a.attnotnull,
      a.attidentity,a.attgenerated,a.attacl,a.attstorage,a.attcompression,a.attstattarget,pg_get_expr(d.adbin,a.attrelid))::text
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped AND a.attrelid IN (SELECT oid FROM relations)
    UNION ALL
    SELECT json_build_array('constraint',conrelid::regclass,conname,convalidated,pg_get_constraintdef(oid))::text
    FROM pg_constraint WHERE connamespace IN (SELECT oid FROM namespaces)
    UNION ALL
    SELECT json_build_array('function',oid::regprocedure,proowner::regrole,proacl,pg_get_functiondef(oid))::text
    FROM pg_proc WHERE pronamespace IN (SELECT oid FROM namespaces) AND prokind<>'a'
    UNION ALL
    SELECT json_build_array('trigger',tgrelid::regclass,tgname,tgenabled,pg_get_triggerdef(oid))::text
    FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM relations)
    UNION ALL
    SELECT json_build_array('policy',schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check)::text
    FROM pg_policies WHERE schemaname IN (SELECT nspname FROM namespaces)
    UNION ALL
    SELECT json_build_array('enum',enumtypid::regtype,enumlabel,enumsortorder)::text
    FROM pg_enum WHERE enumtypid IN (SELECT oid FROM pg_type WHERE typnamespace IN (SELECT oid FROM namespaces))
  `)
  return rows.map(({ definition }) => definition).sort()
}
