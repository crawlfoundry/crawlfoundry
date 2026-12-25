-- Google index monitoring and the deletion of a website. Registered after index_monitor.sql,
-- index_alerts.sql and closure_commands.sql, never before all of them.
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}',v.note FROM (VALUES
 (1,'data.index_change','cascade',NULL,'with data.index_page'),
 (2,'data.index_page','cascade',NULL,'with data.index_monitor'),
 (3,'data.index_day','cascade',NULL,'with data.index_monitor'),
 (4,'data.index_monitor','erase','workspace_id=$1',''),
 -- A digest of the property and numbers. Several websites can share one property.
 (5,'data.index_quota','shared',NULL,'requests per property, digest only'),
 (6,'data.index_quota_stop','shared',NULL,'pause per property, digest only')) v(n,relation,mode,site,note);

-- A closed website asks Google nothing and reads no list. app.authority stays open for the worker
-- while something already bought is on its way, so the monitoring checks the closure itself.
DO $$
DECLARE source text:=pg_get_functiondef('data.index_authority(uuid)'::regprocedure);
 mark constant text:='CROSS JOIN LATERAL app.authority(g.user_id,w.id) a';
BEGIN
 IF cardinality(string_to_array(source,mark))<>2 THEN RAISE EXCEPTION 'Unexpected definition of data.index_authority'; END IF;
 EXECUTE replace(source,mark,'CROSS JOIN LATERAL (SELECT x.* FROM app.authority(g.user_id,w.id) x WHERE NOT app.closed_to(w.id,g.user_id)) a');
END $$;
