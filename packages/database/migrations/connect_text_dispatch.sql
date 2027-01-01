-- Overruns stop the responsible link. Other losses still count across the payer's links.
CREATE FUNCTION billing.connect_losses_ok(gid uuid,at_ms bigint,wanted text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (wanted NOT IN ('text','agent') OR count(*) FILTER(WHERE s.product IN ('text','agent')
      AND (p.state='lost' OR (p.state='sent' AND p.sent_at<=at_ms-240000)))<3)
    AND count(*) FILTER(WHERE p.cost_usd>0 AND (
      (s.grant_id=gid AND p.state='failed' AND p.cost_usd>p.maximum_usd)
      OR (wanted IN ('text','agent','visibility','visibility_app','marketLinks') AND (
        (s.product IN ('text','agent','visibility') AND p.state='failed' AND p.cost_usd<=p.maximum_usd)
        OR (p.state='answered' AND p.served_at IS NULL AND loss.at_time<=at_ms)))))
      <billing.unusable_text_limit()
 FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
 JOIN billing.connect_grant g ON g.id=s.grant_id
 CROSS JOIN LATERAL (SELECT CASE WHEN p.state='answered' THEN least(s.settled_at,s.touched_at+604800000)
   ELSE p.sent_at END AS at_time) loss
 WHERE g.organization_id=(SELECT organization_id FROM billing.connect_grant WHERE id=gid)
   AND (s.product IN ('text','agent','visibility','visibility_app')
     OR (s.grant_id=gid AND p.state='failed' AND p.cost_usd>p.maximum_usd))
   AND loss.at_time/86400000=at_ms/86400000
$$;
REVOKE ALL ON FUNCTION billing.connect_losses_ok(uuid,bigint,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE OR REPLACE FUNCTION billing.connect_losses_ok(gid uuid,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_losses_ok(gid,at_ms,'text')
$$;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('billing.connect_link_status(uuid,uuid,text,jsonb)',
   $a$OR (o->>'product' IN ('text','agent') AND (billing.connect_model_room(gid,at_ms)=0
         OR NOT billing.connect_losses_ok(gid,at_ms)))$a$,
   $b$OR (o->>'product' IN ('text','agent') AND billing.connect_model_room(gid,at_ms)=0)
       OR NOT billing.connect_losses_ok(gid,at_ms,o->>'product')$b$),
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$IF p_product IN ('text','agent') AND (supply>billing.connect_model_room(gid,at_ms) OR NOT billing.connect_losses_ok(gid,at_ms)) THEN$a$,
   $b$IF (p_product IN ('text','agent') AND supply>billing.connect_model_room(gid,at_ms))
     OR NOT billing.connect_losses_ok(gid,at_ms,p_product) THEN$b$),
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$IF s.product IN ('text','agent') AND NOT billing.connect_losses_ok(gid,billing.now_ms())$a$,
   $b$IF NOT billing.connect_losses_ok(gid,billing.now_ms(),s.product)$b$),
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$sum(coalesce(x.cost_usd,x.maximum_usd))$a$,
   $b$sum(least(coalesce(x.cost_usd,x.maximum_usd),x.maximum_usd))$b$),
  ('billing.connect_sale_ready(uuid)',
   $a$AND (s.product<>'agent' OR (billing.now_ms()<s.sent_at+900000 AND billing.connect_losses_ok(g.id,billing.now_ms())))$a$,
   $b$AND (s.product<>'agent' OR billing.now_ms()<s.sent_at+900000)
    AND billing.connect_losses_ok(g.id,billing.now_ms(),s.product)$b$),
  -- Keep the supplier receipt, but never deliver or charge an over-cap model answer.
  ('billing.connect_part_close(uuid,integer,text,numeric,jsonb,text)',
   $a$UPDATE billing.connect_part SET state=outcome,$a$,
   $b$IF EXISTS(SELECT FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
    WHERE p.sale_id=sale AND p.n=part AND p.state='sent' AND cost>p.maximum_usd
      AND s.product='visibility' AND s.supplier='dataforseo' AND p.path ~ '/llm_responses/live$') THEN
   outcome:='failed'; data:=NULL;
 END IF;
 UPDATE billing.connect_part SET state=outcome,$b$)
 ) v(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

-- The worker deduplicates operator mail by UTC receipt day.
CREATE FUNCTION billing.connect_price_warning() RETURNS TABLE(day text,operator text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_char(to_timestamp(p.closed_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),
   (SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id)
 FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
 JOIN billing.connect_grant g ON g.id=s.grant_id
 WHERE session_user='cf_worker' AND app.ready() AND g.epoch=app.config('epoch')::uuid
   AND s.product='visibility' AND s.supplier='dataforseo' AND p.path ~ '/llm_responses/live$'
   AND p.state='failed' AND p.cost_usd>p.maximum_usd AND p.closed_at>=billing.now_ms()-86400000
 ORDER BY p.closed_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION billing.connect_price_warning() FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_price_warning() TO cf_worker;
