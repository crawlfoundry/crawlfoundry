import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import type { Client } from 'pg'
import type { deliveryOptions } from './queue.ts'

export const compactLevel = 441
export const compactFile = 'compact/441.sql'
export const compactHistory = 'bbd57c67a37ea94e8664ae93de5d310bf3c1be83e76c6dfb7c39d4f422fe7537'
export const compactDigest = '950a659233c7a6e399dfef64355adafeb54220419c54f01b0a69248e1861d7a5'

type Step = { name: string; digest: string }
export function planDigest(history: Step[]) {
  const identities = history.map(({ name, digest }) => [name, digest])
  return createHash('sha256').update(JSON.stringify(identities)).digest('hex')
}

export function historyDigest(history: Step[]) {
  return planDigest(history.slice(0, compactLevel))
}

// The signed application carries the hash of its complete ordered plan,
// including migrations after the compact cut. Source checkouts can append SQL.
declare const CF_MIGRATION_DIGEST: string
export async function packagedPlanMatches(history: Step[]) {
  if (typeof CF_MIGRATION_DIGEST === 'undefined') return true
  if (planDigest(history) !== CF_MIGRATION_DIGEST) return false
  const directory = new URL('../migrations/', import.meta.url)
  const files = await readdir(directory, { withFileTypes: true })
  const expected = new Set(history.map((step) => step.name))
  const compact = history.length >= compactLevel
  if (files.length !== expected.size + Number(compact)) return false
  if (
    files.some((f) =>
      f.name === 'compact' ? !compact || !f.isDirectory() : !f.isFile() || !expected.has(f.name),
    )
  )
    return false
  if (!compact) return true
  const extra = await readdir(new URL('compact/', directory), { withFileTypes: true })
  if (extra.length !== 1 || !extra[0]?.isFile() || 'compact/' + extra[0].name !== compactFile)
    return false
  const sql = await readFile(new URL(compactFile, directory), 'utf8')
  return verifiedCompact(sql.replaceAll('\r\n', '\n'), history)
}

// An empty ledger is necessary but insufficient. A previous attempt can
// have created our history table and empty queue infrastructure only.
export async function cleanBootstrap(db: Client, queues: typeof deliveryOptions, version: number) {
  const { rows } = await db.query<{ clean: boolean; queue: boolean }>(`
    SELECT to_regnamespace('pgboss') IS NOT NULL AS queue,
      NOT EXISTS(SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema','public')
        AND (nspname NOT IN ('cf_schema','pgboss') OR nspowner<>current_user::regrole))
      AND NOT EXISTS(SELECT FROM pg_roles r WHERE r.rolname IN ('cf_app','cf_worker','cf_auth','cf_agent')
        AND (has_database_privilege(r.oid,current_database(),'CREATE,TEMP')
          OR has_schema_privilege(r.oid,'public','CREATE')))
      AND NOT EXISTS(SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) g
        WHERE n.nspname IN ('cf_schema','pgboss') AND g.grantee<>n.nspowner
          AND (n.nspname<>'cf_schema' OR g.grantee NOT IN ('cf_app'::regrole,'cf_worker'::regrole)
            OR g.privilege_type<>'USAGE' OR g.is_grantable))
      AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public'
          OR (n.nspname IN ('cf_schema','pgboss') AND c.relpersistence<>'p')
          OR (n.nspname='cf_schema' AND c.oid<>'cf_schema.change'::regclass
          AND NOT EXISTS(SELECT FROM pg_index i WHERE i.indexrelid=c.oid AND i.indrelid='cf_schema.change'::regclass AND i.indisprimary)))
      AND NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace IN ('public'::regnamespace,'cf_schema'::regnamespace))
      AND NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='cf_schema.change'::regclass)
      AND EXISTS(SELECT FROM pg_class c JOIN pg_index i ON i.indrelid=c.oid
        WHERE c.oid='cf_schema.change'::regclass AND c.relkind='r' AND c.relowner=current_user::regrole
          AND NOT c.relrowsecurity AND c.relnatts=2 AND i.indisprimary AND i.indkey::text='1'
          AND NOT EXISTS(SELECT FROM aclexplode(c.relacl) g WHERE g.grantee<>c.relowner
            AND (g.grantee NOT IN ('cf_app'::regrole,'cf_worker'::regrole) OR g.privilege_type<>'SELECT' OR g.is_grantable)))
      AND NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='cf_schema.change'::regclass AND attnum>0 AND
        (NOT attnotnull OR attacl IS NOT NULL OR atthasdef OR
          (attname,atttypid) NOT IN (('id','integer'::regtype),('digest','text'::regtype))))
      AND NOT EXISTS(SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) g
        WHERE d.defaclrole=current_user::regrole AND g.grantee<>d.defaclrole) AS clean
  `)
  if (!rows[0]?.clean) return false
  if (!rows[0].queue) return true
  // Only the pinned queue tables can predate our application grants.
  // createQueue leaves existing rows untouched. A retry may find a subset
  // of the queues, but each must still have its initial delivery options.
  const result = await db.query(
    `SELECT FROM pgboss.version WHERE version=$1 AND NOT EXISTS(SELECT FROM pgboss.version WHERE version<>$1)
    AND NOT EXISTS(SELECT FROM pg_class c WHERE c.relnamespace='pgboss'::regnamespace
      AND (c.relowner<>current_user::regrole OR c.relrowsecurity OR c.relforcerowsecurity
        OR (c.relkind NOT IN ('i','I') AND NOT c.relispartition AND c.relname NOT IN
          ('version','queue','job','job_dependency','instance','schedule','subscription','bam','warning','queue_stats'))
        OR EXISTS(SELECT FROM aclexplode(c.relacl) g WHERE g.grantee<>c.relowner)
        OR EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attacl IS NOT NULL)))
    AND NOT EXISTS(SELECT FROM pg_proc p WHERE p.pronamespace='pgboss'::regnamespace
      AND (p.proowner<>current_user::regrole OR p.prosecdef OR EXISTS(
        SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) g WHERE g.grantee<>p.proowner)))
    AND NOT EXISTS(SELECT FROM pgboss.queue q
      WHERE q.partition OR q.table_name<>'job_common' OR q.policy<>'standard'
        OR q.retry_delay_max IS NOT NULL OR q.dead_letter IS NOT NULL OR q.heartbeat_seconds IS NOT NULL
        OR q.notify OR q.warning_queued<>0 OR q.paused_on IS NOT NULL
        OR ($2::jsonb->q.name) IS DISTINCT FROM jsonb_build_object(
          'retryLimit',q.retry_limit,'retryBackoff',q.retry_backoff,'retryDelay',q.retry_delay,
          'expireInSeconds',q.expire_seconds,'deleteAfterSeconds',q.deletion_seconds,
          'retentionSeconds',q.retention_seconds))
    AND NOT EXISTS(SELECT FROM pgboss.bam)
    AND NOT EXISTS(SELECT FROM pgboss.warning)
    AND NOT EXISTS(SELECT FROM pgboss.queue_stats)
    AND NOT EXISTS(SELECT FROM pgboss.job)
    AND NOT EXISTS(SELECT FROM pgboss.job_dependency)
    AND NOT EXISTS(SELECT FROM pgboss.instance)
    AND NOT EXISTS(SELECT FROM pgboss.schedule)
    AND NOT EXISTS(SELECT FROM pgboss.subscription)`,
    [version, queues],
  )
  return result.rowCount === 1
}

// Authenticate the complete input, including superseded statements that the
// installer does not execute. Body offsets refer to LF-normalized JS strings.
export function verifiedCompact(sql: string, history: { name: string; digest: string }[]) {
  return (
    history.length >= compactLevel &&
    createHash('sha256').update(sql).digest('hex') === compactDigest &&
    historyDigest(history) === compactHistory
  )
}

export function expandCompact(sql: string, steps: { source: string }[]) {
  return sql.replace(
    /\/\*@body (\d+) (\d+) (\d+)\*\//g,
    (_, id: string, start: string, length: string) => {
      const source = steps[Number(id) - 1]?.source
      if (!source || Number(start) + Number(length) > source.length)
        throw new Error('Invalid function body reference')
      return source.slice(Number(start), Number(start) + Number(length))
    },
  )
}
