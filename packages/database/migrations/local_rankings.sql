-- Search results and ranking checks may measure a named place. Keyword data
-- stays national. Campaigns keep their own national rule in rank_campaign.sql.
CREATE OR REPLACE FUNCTION jobs.keyword_selection_valid(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
  WHERE (j.sent_at IS NULL OR i->>'unit' IS NOT NULL) AND NOT EXISTS(
  SELECT FROM data.keyword k WHERE k.workspace_id=j.workspace_id AND k.id=(i->>'id')::uuid
   AND (k.location='' OR j.plan#>>'{quote,kind}'<>'metrics')
   AND (j.plan#>>'{quote,kind}'<>'tracking' OR k.tracked)
   AND (j.sent_at IS NOT NULL OR k.version=(i->>'version')::integer OR (
     j.accepted_at IS NOT NULL AND k.version=(i->>'version')::integer+(
       SELECT count(*) FROM data.keyword_reading r JOIN jobs.keyword_order other ON other.id=r.order_id
       WHERE r.workspace_id=j.workspace_id AND r.keyword_id=k.id AND other.workspace_id=j.workspace_id
         AND other.organization_id=j.organization_id AND other.customer_id=j.customer_id AND other.epoch=j.epoch
         AND other.settled_at>=j.accepted_at AND (r.kind='metrics')<>(j.plan#>>'{quote,kind}'='metrics')
     )
   ))))
$$;

CREATE OR REPLACE FUNCTION jobs.offer_keywords(w uuid,terms jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE q jsonb:=terms->'quote'; team uuid:=app.config('org')::uuid;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); who text:=app.config('actor');
BEGIN
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 IF q->>'workspaceId' IS DISTINCT FROM w::text OR q->>'organizationId' IS DISTINCT FROM team::text
    OR jsonb_array_length(q->'items') NOT BETWEEN 1 AND 100
    OR (q->>'expiresAt')::bigint NOT BETWEEN at_ms+1 AND at_ms+300000
    OR abs((q->>'createdAt')::bigint-at_ms)>30000
    OR (terms->>'exposureCents')::integer<1
    OR q->>'priceVersion' IS DISTINCT FROM terms#>>'{rates,priceVersion}'
    OR EXISTS(SELECT FROM jsonb_array_elements(q->'items') i WHERE NOT EXISTS(
      SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=(i->>'id')::uuid AND k.version=(i->>'version')::integer
       AND (k.location='' OR q->>'kind'<>'metrics') AND (q->>'kind'<>'tracking' OR k.tracked)))
 THEN RAISE insufficient_privilege; END IF;
 DELETE FROM jobs.keyword_order WHERE workspace_id=w AND state='quoted' AND expires_at<=at_ms;
 IF (SELECT count(*) FROM jobs.keyword_order WHERE workspace_id=w AND actor=who AND state='quoted')>=30
 THEN RETURN false; END IF;
 INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
   modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at)
 SELECT (q->>'id')::uuid,w,team,a.customer_id,app.config('epoch')::uuid,who,app.session_digest(),
   app.config('stamp'),app.module_stamp(team),terms->>'scope',terms,'quoted',(q->>'maximumCents')::int,
   (q->>'priceVersion')::int,(terms->>'exposureCents')::int,(q->>'createdAt')::bigint,(q->>'expiresAt')::bigint
 FROM app.workspace a WHERE a.id=w AND a.organization_id=team;
 RETURN FOUND;
END $$;
