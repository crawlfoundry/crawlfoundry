import type { Client } from 'pg'

// PostgreSQL 18 catalog deparsers preserve the final definitions, including
// dynamically rewritten functions. No legacy UPDATE, DROP or backfill is replayed.
export async function compactSchema(db: Client, sources: string[]) {
  const output: string[] = []
  async function section(sql: string) {
    const { rows } = await db.query<{ ddl: string }>(sql)
    output.push(...rows.map(({ ddl }) => ddl).sort())
  }
  const own = "('app','auth','billing','data','jobs')"
  const managed = "('app','auth','billing','data','jobs','pgboss','cf_schema')"
  await section(
    `SELECT format('CREATE SCHEMA %I;',nspname) ddl FROM pg_namespace WHERE nspname IN ${own}`,
  )
  await section(`SELECT format('CREATE TABLE %s (%s%s%s)%s;', c.oid::regclass, chr(10),
      string_agg('  '||quote_ident(a.attname)||' '||format_type(a.atttypid,a.atttypmod)||
        CASE WHEN a.attcollation<>t.typcollation THEN ' COLLATE '||a.attcollation::regcollation ELSE '' END||
        CASE WHEN a.attgenerated='s' THEN ' GENERATED ALWAYS AS ('||pg_get_expr(d.adbin,d.adrelid)||') STORED'
             WHEN d.oid IS NOT NULL THEN ' DEFAULT '||pg_get_expr(d.adbin,d.adrelid) ELSE '' END||
        coalesce(' CONSTRAINT '||quote_ident(nn.conname)||' NOT NULL',''), ','||chr(10) ORDER BY a.attnum),
      chr(10),coalesce(' WITH ('||array_to_string(c.reloptions,', ')||')','')) ddl
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON c.oid=a.attrelid AND a.attnum>0 AND NOT a.attisdropped
    JOIN pg_type t ON t.oid=a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    LEFT JOIN pg_constraint nn ON nn.conrelid=c.oid AND nn.contype='n' AND nn.conkey=ARRAY[a.attnum]
    WHERE n.nspname IN ${own} AND c.relkind='r' GROUP BY c.oid`)
  await section(`SELECT format('CREATE VIEW %s WITH (%s) AS %s',c.oid::regclass,
        array_to_string(c.reloptions,', '),pg_get_viewdef(c.oid)) ddl
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${own} AND c.relkind='v'`)
  // Mutually recursive SQL functions can be defined in either order. The
  // setting is local to this transaction and only applies to this section.
  output.push('SET LOCAL check_function_bodies = off;')
  const functions = await db.query<{ body: string; definition: string }>(`
    SELECT prosrc body,pg_get_functiondef(p.oid) definition FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ${own}`)
  output.push(
    ...functions.rows
      .map(({ definition, body }) => {
        const offset = definition.indexOf('$function$' + body + '$function$')
        if (offset >= 0 && body.length > 40) {
          for (let index = 0; index < sources.length; index++) {
            const start = sources[index]!.indexOf(body)
            if (start === -1) continue
            const tag = '/*@body ' + (index + 1) + ' ' + start + ' ' + body.length + '*/'
            return (
              definition
                .replace('$function$' + body + '$function$', () => '$function$' + tag + '$function$')
                .trim() + ';'
            )
          }
        }
        return definition.trim() + ';'
      })
      .sort(),
  )
  output.push('SET LOCAL check_function_bodies = on;')
  for (const kind of ["'p','u','c'", "'f'"]) {
    await section(`SELECT format('ALTER TABLE %s ADD CONSTRAINT %I %s;',c.conrelid::regclass,
      c.conname,pg_get_constraintdef(c.oid)) ddl
      FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
      WHERE n.nspname IN ${own} AND c.contype IN (${kind})`)
    if (kind === "'p','u','c'") {
      await section(`SELECT pg_get_indexdef(c.oid)||';' ddl FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind='i' AND n.nspname IN ${own}
        AND NOT EXISTS(SELECT FROM pg_constraint WHERE conindid=c.oid AND contype IN ('u','p'))`)
    }
  }
  output.push('-- @installation')
  await section(`SELECT format('INSERT INTO billing.compute_price VALUES (%s,%s,%s,%s,%s,floor(extract(epoch FROM clock_timestamp())*1000));',
        version,pages_per_1000,rendered_per_1000,lighthouse_per_100,active::text) ddl FROM billing.compute_price
    UNION ALL SELECT format('INSERT INTO billing.limit_default VALUES (%L,%L,%L,%s);',kind,unit,period,maximum) FROM billing.limit_default
    UNION ALL SELECT format('INSERT INTO app.automation_policy VALUES (true,%s,%s,%s);',site_runs,account_runs,updated_at) FROM app.automation_policy
    UNION ALL SELECT format('INSERT INTO app.autocomplete_pace VALUES (true,%s);',next_at) FROM app.autocomplete_pace`)
  await section(`SELECT pg_get_triggerdef(t.oid)||';' ddl FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${own} AND NOT t.tgisinternal`)
  await section(`SELECT format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s%s%s;',policyname,schemaname,tablename,
      permissive,cmd,array_to_string(roles,','),coalesce(' USING ('||qual||')',''),
      coalesce(' WITH CHECK ('||with_check||')','')) ddl FROM pg_policies WHERE schemaname IN ${managed}`)
  await section(`SELECT format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY;',c.oid::regclass)||
      CASE WHEN relforcerowsecurity THEN format(' ALTER TABLE %s FORCE ROW LEVEL SECURITY;',c.oid::regclass) ELSE '' END ddl
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${managed} AND relrowsecurity`)
  await section(`SELECT format('COMMENT ON TABLE %s IS %L;',c.oid::regclass,obj_description(c.oid,'pg_class')) ddl
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${own}
      AND obj_description(c.oid,'pg_class') IS NOT NULL`)
  // Preserve explicit owner-only ACLs as well as role and column grants.
  await section(`SELECT format('REVOKE ALL ON %s FROM PUBLIC;',c.oid::regclass) ddl FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${managed} AND c.relacl IS NOT NULL`)
  await section(`WITH objects AS (
      SELECT 'SCHEMA '||quote_ident(nspname) AS target,nspacl acl,NULL::text col
        FROM pg_namespace WHERE nspname IN ${managed}
      UNION ALL SELECT 'TABLE '||c.oid::regclass,c.relacl,NULL FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ${managed}
      UNION ALL SELECT 'TABLE '||c.oid::regclass,a.attacl,quote_ident(a.attname)
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
        WHERE n.nspname IN ${managed} AND a.attnum>0 AND NOT a.attisdropped
      UNION ALL SELECT 'FUNCTION '||p.oid::regprocedure,p.proacl,NULL FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ${managed}
    ), grants AS (
      SELECT target,col,g.grantee,min(g.ordinality) AS seq,
          string_agg(g.privilege_type||coalesce(' ('||col||')',''),', ' ORDER BY g.ordinality) AS privileges
      FROM objects CROSS JOIN LATERAL aclexplode(acl) WITH ORDINALITY AS g
      WHERE g.grantee<>'cf_migrate'::regrole GROUP BY target,col,g.grantee
    )
    SELECT string_agg(format('GRANT %s ON %s TO %s;',privileges,target,grantee::regrole),chr(10) ORDER BY seq) ddl
    FROM grants GROUP BY target,col`)
  return output.map(preserveGroups).join('\n') + '\n'
}

// The PostgreSQL deparser expands BETWEEN and row comparisons. Re-parsing
// their AND / OR chains would flatten the expression trees. Recover those
// forms here so pg_get_constraintdef and pg_get_triggerdef remain identical.
function preserveGroups(sql: string) {
  if (sql.startsWith('ALTER TABLE') && sql.includes(' CHECK ')) {
    return sql.replace(
      /\(\(([a-z_]+(?:\(\w+(?:\(\w+\))?\))?) >= (\d+)\) AND \(\1 <= ([\w':]+)\)\)/g,
      '($1 BETWEEN $2 AND $3)',
    )
  }
  if (sql.startsWith('CREATE') && sql.includes(' TRIGGER ')) {
    for (const keys of [
      ['input', 'price', 'owner_verified_at'],
      ['active', 'role', 'scope', 'level'],
      ['organization_id', 'customer_id', 'domain'],
    ]) {
      const group = keys
        .map((k) => '(old.' + k + ' IS DISTINCT FROM new.' + k + ')')
        .reduce((a, b) => '(' + a + ' OR ' + b + ')')
      const row = (name: string) => '(' + keys.map((k) => name + '.' + k).join(',') + ')'
      sql = sql.replace(group, '(' + row('old') + ' IS DISTINCT FROM ' + row('new') + ')')
    }
  }
  return sql
}
