-- Rechecks and exports keep their own slots (ADR 0008): the newest recheck
-- and the two newest exports keep their details. data.compact is the
-- audit_retention_tiers.sql text with one change: a recheck and an export no
-- longer share one count, so a newer recheck no longer pushes the second
-- export out (and an export no longer pushes out the recheck).
CREATE OR REPLACE FUNCTION data.compact(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE removed uuid[]; reduced uuid[]; now_ms numeric := extract(epoch FROM statement_timestamp())*1000;
BEGIN
 -- A reduced run lost its links and keeps its summary.
 UPDATE data.audit r SET stats=data.run_stats(w,r.id) WHERE r.workspace_id=w AND r.id IN (
   SELECT q.id FROM data.audit q WHERE q.workspace_id=w AND (q.stats IS NULL OR NOT q.stats ? 'levels'
       OR (jsonb_typeof(q.stats->'links')='object' AND jsonb_typeof(q.stats->'sitemap')='object'
         AND NOT q.stats->'links' ? 'orphans'))
     AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=q.id)
     AND NOT EXISTS(SELECT FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=q.id
       AND l.links_removed_at IS NOT NULL)
   ORDER BY q.checked_at DESC LIMIT 10);
 WITH kept AS (
    SELECT r.id,r.checked_at,r.revision,r.source,r.coverage,
      r.coverage='partial' AND (r.source='export' OR coalesce(j.input ? 'packageId',false)) AS subset
    FROM data.audit r LEFT JOIN jobs.operation j ON j.id=r.operation_id AND j.workspace_id=r.workspace_id
    WHERE r.workspace_id=w AND r.rule_version IS NOT NULL
      AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=r.id)
 ), recent AS (
    SELECT k.*,row_number() OVER (PARTITION BY k.subset,k.subset AND k.source='export'
      ORDER BY k.checked_at DESC,k.revision DESC) AS position
    FROM kept k
 ), whole AS (
    SELECT k.id FROM kept k WHERE NOT k.subset AND k.coverage='complete'
    ORDER BY k.checked_at DESC,k.revision DESC LIMIT 1
 ), tiers AS (
    SELECT r.id,r.checked_at,r.revision,r.subset,
      CASE WHEN data.expiry(r.checked_at)<=now_ms THEN 'removed'
        WHEN r.subset THEN CASE WHEN r.position<=CASE WHEN r.source='export' THEN 2 ELSE 1 END
          THEN 'full' ELSE 'removed' END
        WHEN r.position<=3 OR r.id IN (SELECT id FROM whole) THEN 'full'
        ELSE 'later' END AS tier
    FROM recent r
 ), slots AS (
    SELECT t.id,t.checked_at,
      row_number() OVER (ORDER BY t.checked_at DESC,t.revision DESC)
        +(SELECT count(*) FROM tiers f WHERE f.tier='full' AND NOT f.subset) AS slot
    FROM tiers t WHERE t.tier='later'
 )
 SELECT
   ARRAY(SELECT id FROM (SELECT t.id,t.checked_at FROM tiers t WHERE t.tier='removed'
     UNION ALL SELECT s.id,s.checked_at FROM slots s WHERE s.slot>10) d ORDER BY d.checked_at LIMIT 10),
   ARRAY(SELECT s.id FROM slots s WHERE s.slot<=10 AND EXISTS(SELECT FROM data.audit_link_run l
     WHERE l.workspace_id=w AND l.audit_id=s.id AND l.links_removed_at IS NULL) ORDER BY s.checked_at LIMIT 10)
 INTO removed,reduced;
 DELETE FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=ANY(removed);
 DELETE FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=ANY(removed);
 IF cardinality(reduced)>0 THEN
   DELETE FROM data.audit_edge e WHERE e.workspace_id=w AND e.audit_id=ANY(reduced);
   DELETE FROM data.edge_template t WHERE t.workspace_id=w AND t.audit_id=ANY(reduced);
   UPDATE data.audit_link_run l SET links_removed_at=floor(now_ms)
   WHERE l.workspace_id=w AND l.audit_id=ANY(reduced);
 END IF;
 UPDATE data.evidence SET snapshot=NULL,selection_digest=NULL,audit_id=NULL,checked_at=NULL,outcome=NULL WHERE id IN
  (SELECT e.id FROM data.evidence e WHERE e.workspace_id=w AND e.audit_id IS NOT NULL
    AND e.expires_at<=now_ms ORDER BY e.expires_at LIMIT 100);
 DELETE FROM data.url_ref u WHERE u.workspace_id=w AND u.id IN (
   SELECT z.id FROM data.url_ref z WHERE z.workspace_id=w AND NOT EXISTS (
   SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.url_id=z.id)
   AND NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.baseline AND z.id::text IN (e.snapshot->>'urlId',e.snapshot->>'fromUrlId'))
   LIMIT 1000
 );
END $$;
