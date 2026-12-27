-- Final results keep their publication date. Show pending work without interim figures.
CREATE OR REPLACE FUNCTION data.report_impact(w uuid,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'number',p.number,'state',m.state,'readAt',m.read_at,'liveAt',m.live_at,'dueAt',m.due_at,'reason',m.reason,
   'days',jsonb_build_object('before',m.before_days,'after',m.after_days),
   'before',CASE WHEN x.complete THEN m.before END,'after',CASE WHEN x.complete THEN m.after END
 ) ORDER BY x.reported,m.package_id),'[]'::jsonb)
 FROM data.impact_measurement m
 JOIN data.work_package p ON p.workspace_id=m.workspace_id AND p.id=m.package_id
 CROSS JOIN LATERAL (SELECT CASE WHEN m.state='done' THEN m.read_at ELSE m.live_at END AS reported,
   m.state='done' AND m.before_days=28 AND m.after_days=28 AS complete) x
 WHERE m.workspace_id=w AND m.state<>'ended' AND x.reported>=lo AND x.reported<hi
   AND NOT data.withheld_work(w,m.package_id)
$$;
