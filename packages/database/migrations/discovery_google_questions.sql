-- Only a delivered step is payable, including a valid empty result.
-- Keep the full supplier receipt, including reconciliation after a lost reply.
DO $$
DECLARE
 source text:=pg_get_functiondef('data.record_discovery_send(uuid,uuid,integer,integer,numeric,jsonb)'::regprocedure);
 marker constant text:='separate:=(late AND';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected discovery receipt definition';
 END IF;
 EXECUTE replace(source,marker,$edit$separate:=(t.kind='related' AND t.plan->>'channel'='cloud'
   AND t.plan->'requests'->at_step->>'product'='keywordSuggestions'
   AND t.plan->'requests'->at_step ? 'questions'
   AND NOT coalesce(t.progress->'steps' @> jsonb_build_array(at_step),false))
   OR (late AND$edit$);
END $$;

-- Use the same signed link, share and limits as admission.
CREATE FUNCTION data.google_question_terms(w uuid,gid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('payer',g.label,'availableCents',
   greatest(0,least(billing.connect_left(s.organization_id,billing.now_ms()),
     coalesce((l.status->>'availableCents')::bigint,0)-coalesce((
       SELECT sum(coalesce(o.charged,o.maximum)) FROM billing.connect_order o
       WHERE o.grant_id=g.id AND o.accepted_at>=l.status_at),0))))
 FROM app.workspace s JOIN billing.connect_share h ON h.organization_id=s.organization_id
 JOIN billing.connect_grant g ON g.id=h.grant_id JOIN billing.connect_local l ON l.grant_id=g.id
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND g.id=gid
   AND session_user='cf_app' AND app.ready() AND app.preferences(w)->>'canBuy'='true'
   AND data.connect_question_source(w,gid,false)
$$;
REVOKE ALL ON FUNCTION data.google_question_terms(uuid,uuid) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.google_question_terms(uuid,uuid) TO cf_app;
