CREATE FUNCTION billing.connect_texts_released() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$;
REVOKE ALL ON FUNCTION billing.connect_texts_released() FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION app.setup_texts_released() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_texts_released() WHERE app.mail_operator() IS NOT NULL
 AND app.config('credential')::jsonb->>'kind'='session'
$$;
REVOKE ALL ON FUNCTION app.setup_texts_released() FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.setup_texts_released() TO cf_app;

-- The payer and every local limit belong to the same authenticated website.
CREATE FUNCTION billing.text_link(g billing.connect_grant,l billing.connect_local,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='selfhost' AND app.supply_source('answers')='connect' AND billing.connect_texts_released()
   AND g.side='local' AND g.id=l.grant_id AND billing.connect_link_live(g)
   AND l.status->>'state'='active' AND (l.status#>>'{tariff,validUntil}')::bigint>at_ms
   AND billing.connect_offered(l.status,'text')
   AND l.status->'products' @> '[{"product":"text","supplier":"openrouter","blocked":false}]',false)
$$;

CREATE FUNCTION jobs.connect_text_offer(w uuid,origin text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('grantId',g.id,'payer',g.label,'priceVersion',l.status#>'{tariff,priceVersion}',
   'validUntil',l.status#>'{tariff,validUntil}','rules',app.agent_model_rules(),
   'availableCents',greatest(0,least(billing.connect_left(s.organization_id,t.ms),
     coalesce((l.status->>'availableCents')::bigint,0)-coalesce((SELECT sum(coalesce(o.charged,o.maximum))
       FROM billing.connect_order o WHERE o.grant_id=g.id AND o.accepted_at>=l.status_at),0),
     (SELECT min(b.maximum-billing.used(b,t.ms)) FROM billing.applies(w,s.organization_id,s.customer_id,app.config('actor')) b
      WHERE b.unit='cents')))) || app.agent_model_choice(s.organization_id)
 FROM app.workspace s JOIN billing.connect_share x ON x.organization_id=s.organization_id
 JOIN billing.connect_grant g ON g.id=x.grant_id JOIN billing.connect_local l ON l.grant_id=g.id
 CROSS JOIN (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS ms) t
 WHERE session_user='cf_app' AND app.channel()='app' AND app.config('credential')::jsonb->>'kind'='session'
   AND s.id=w AND s.organization_id=app.config('org')::uuid AND w=app.module_site(jobs.brief_module(connect_text_offer.origin),false)
   AND app.preferences(w)->>'canBuy'='true' AND app.agents_enabled(s.organization_id)
   AND billing.text_link(g,l,t.ms)
$$;

-- Called inside the reservation savepoint. A refusal rolls back the holds as well.
CREATE FUNCTION jobs.reserve_connect_text(w uuid,ref uuid,origin text,cents integer,binding jsonb,at_ms bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE terms jsonb; team uuid:=app.config('org')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 terms:=jobs.connect_text_offer(w,origin);
 IF (origin IN ('stored','document','address','review') AND terms IS NOT NULL
    AND binding->>'priceHash'~'^[0-9a-f]{64}$' AND binding->>'model' IS NOT NULL
    AND (origin='review' OR (binding->>'language' IN ('de','en') AND (binding->>'note')::uuid IS NOT NULL))
    AND binding->'grantId'=terms->'grantId' AND binding->'priceVersion'=terms->'priceVersion'
    AND binding->'revision'=terms->'revision' AND binding->'rules'=terms->'rules'
    AND (binding->>'expiresAt')::bigint BETWEEN billing.now_ms()+1 AND (terms->>'validUntil')::bigint
    AND (binding->>'usd')::numeric>0 AND cents BETWEEN 1 AND (terms->>'availableCents')::integer
    AND cents=ceil((binding->>'usd')::numeric*100*(SELECT (l.status#>>'{tariff,eurPerUsd}')::numeric
        FROM billing.connect_local l WHERE l.grant_id=(terms->>'grantId')::uuid))) IS NOT TRUE THEN RETURN false; END IF;
 IF billing.connect_order_open(ref,team,'text','text',cents,at_ms)<>'ok' THEN RETURN false; END IF;
 UPDATE billing.connect_order SET text_intent=binding||jsonb_build_object('stamp',app.config('stamp'),'buyer',app.session_digest()),
    usd=(binding->>'usd')::numeric,price_version=(terms->>'priceVersion')::integer
 WHERE id=ref AND source='text' AND organization_id=team AND grant_id=(terms->>'grantId')::uuid AND state='open';
 IF NOT FOUND THEN RAISE check_violation; END IF;
 INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at,visibility_binding)
 VALUES(ref,'connect',cents,at_ms,jsonb_build_object('grantId',terms->'grantId','version',terms->'priceVersion',
    'priceVersion',terms->'priceVersion','validUntil',terms->'validUntil'));
 RETURN true;
END $$;

CREATE FUNCTION jobs.connect_text_current(ref uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.company_brief b JOIN app.provider_usage u ON u.id=b.id
   JOIN billing.connect_order o ON o.id=b.id AND o.organization_id=b.organization_id
   JOIN billing.connect_grant g ON g.id=o.grant_id JOIN billing.connect_local l ON l.grant_id=g.id
   JOIN billing.connect_share h ON h.grant_id=g.id AND h.organization_id=o.organization_id
   JOIN app.workspace s ON s.id=b.workspace_id AND s.organization_id=b.organization_id
   JOIN LATERAL app.authority(b.actor,s.id) x ON x.site=s.id AND x.org=b.organization_id
   JOIN app.membership m ON m.organization_id=b.organization_id AND m.user_id=b.actor
   WHERE session_user='cf_app' AND b.id=ref AND b.result IS NULL AND o.source='text' AND o.state='open'
     AND u.kind='connect' AND u.cost_cents IS NULL AND x.writable AND x.stamp=o.text_intent->>'stamp'
     AND b.customer_id=s.customer_id AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
     AND NOT jobs.buyer_signed_off(b.actor,o.text_intent->>'buyer',b.created_at)
     AND jobs.buyer_may_spend(s.id,s.organization_id,s.customer_id,b.actor,b.maximum_cents)
     AND NOT EXISTS(SELECT FROM app.organization org CROSS JOIN app.installation i
       WHERE org.id=b.organization_id AND jobs.brief_module(b.source)=ANY(org.disabled_modules||i.disabled_modules))
     AND CASE WHEN b.source='review' THEN EXISTS(SELECT FROM data.business_review r JOIN data.local_business d
       ON d.id=r.business_id AND d.removed_at IS NULL WHERE r.id=b.review_id AND r.workspace_id=s.id)
       ELSE true END
     AND app.agents_enabled(s.organization_id) AND app.agent_model_rules()=o.text_intent->'rules'
     AND app.agent_model_choice(s.organization_id)->'revision'=o.text_intent->'revision'
     AND billing.text_link(g,l,billing.now_ms()) AND o.price_version=(l.status#>>'{tariff,priceVersion}')::integer
     AND billing.now_ms()<(o.text_intent->>'expiresAt')::bigint
     AND (SELECT coalesce(sum(coalesce(y.charged,y.maximum)),0)<=g.monthly_limit
       AND coalesce(sum(coalesce(y.charged,y.maximum)) FILTER(WHERE y.organization_id=b.organization_id),0)<=h.monthly_limit
       AND coalesce(sum(coalesce(y.charged,y.maximum)) FILTER(WHERE y.accepted_at/86400000=billing.now_ms()/86400000),0)<=coalesce(g.daily_limit,g.monthly_limit)
       FROM billing.connect_order y WHERE y.accepted_at>=billing.month_start(billing.now_ms())))
$$;

-- Only the reserved destination can receive the result. No prompt or raw response is kept.
CREATE FUNCTION jobs.save_connect_text(ref uuid,answer jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b jobs.company_brief; details jsonb; at_ms bigint:=billing.now_ms(); doc uuid; words text; heading text;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT x.* INTO b FROM jobs.company_brief x JOIN billing.connect_order o ON o.id=x.id AND o.organization_id=x.organization_id
   JOIN billing.connect_grant g ON g.id=o.grant_id AND g.epoch=app.config('epoch')::uuid
   WHERE o.id=ref AND o.source='text' AND o.state='open' AND x.result IS NULL AND x.source<>'analysis' FOR UPDATE OF x;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF answer IS NOT NULL AND b.source='review' THEN
   IF jsonb_typeof(answer)<>'string' THEN RAISE check_violation; END IF;
   UPDATE data.business_review SET suggestion=save_connect_text.answer#>>'{}' WHERE id=b.review_id AND workspace_id=b.workspace_id;
   IF NOT FOUND THEN answer:=NULL; END IF;
 ELSIF answer IS NOT NULL THEN
   SELECT text_intent INTO STRICT details FROM billing.connect_order WHERE id=ref AND source='text';
   doc:=(details->>'note')::uuid;
   heading:=CASE details->>'language' WHEN 'de' THEN 'Zusammenfassung der Website' ELSE 'Summary of the website' END;
   SELECT string_agg(line,E'\n' ORDER BY i) INTO words FROM jsonb_array_elements_text(answer) WITH ORDINALITY p(line,i);
   IF length(words) NOT BETWEEN 1 AND 4000 OR words IS NULL THEN RAISE check_violation; END IF;
   IF EXISTS(SELECT FROM data.document WHERE workspace_id=b.workspace_id AND id=doc)
      OR EXISTS(SELECT FROM app.erasure WHERE digest=encode(sha256(convert_to(
        'document:'||b.workspace_id::text||':'||doc::text,'UTF8')),'hex')) THEN doc:=ref; END IF;
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
    SELECT s.id,doc,'note',heading,jsonb_build_object('kind','note','category','fact','chamber','client',
      'content',words,'origin',left(s.domain,240),'tags','[]'::jsonb,'reviewed',false),
      at_ms,at_ms,encode(sha256(convert_to(words,'UTF8')),'hex')
    FROM app.workspace s WHERE s.id=b.workspace_id AND s.organization_id=b.organization_id
      AND NOT EXISTS(SELECT FROM app.erasure WHERE digest=encode(sha256(convert_to('document:'||s.id::text||':'||doc::text,'UTF8')),'hex'))
    ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN answer:=NULL; END IF;
 END IF;
 UPDATE jobs.company_brief SET result=CASE WHEN answer IS NULL THEN 'failed' ELSE 'ready' END
   WHERE id=ref AND workspace_id=b.workspace_id AND organization_id=b.organization_id
   RETURNING result INTO b.result;
 UPDATE app.workspace SET revision=revision+1 WHERE id=b.workspace_id AND organization_id=b.organization_id;
 PERFORM pg_notify('cf_changes','');
 RETURN b.result;
END $$;

-- The server and upkeep both finish using the signed receipt, even after withdrawal.
CREATE FUNCTION jobs.settle_connect_text(ref uuid,sale uuid,cents integer,ending text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR app.ready() IS NOT TRUE OR NOT EXISTS(
  SELECT FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id
  WHERE o.id=ref AND o.source='text' AND g.epoch=app.config('epoch')::uuid) THEN RAISE insufficient_privilege; END IF;
 RETURN billing.connect_order_close(ref,sale,cents,ending,billing.now_ms());
END $$;

REVOKE ALL ON FUNCTION billing.text_link(billing.connect_grant,billing.connect_local,bigint),
 jobs.reserve_connect_text(uuid,uuid,text,integer,jsonb,bigint),jobs.connect_text_offer(uuid,text),
 jobs.connect_text_current(uuid),jobs.save_connect_text(uuid,jsonb),jobs.settle_connect_text(uuid,uuid,integer,text)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.connect_text_offer(uuid,text),jobs.connect_text_current(uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.save_connect_text(uuid,jsonb),jobs.settle_connect_text(uuid,uuid,integer,text) TO cf_app,cf_worker;

CREATE FUNCTION billing.unusable_text_limit() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT 20 $$;
REVOKE ALL ON FUNCTION billing.unusable_text_limit() FROM PUBLIC,cf_app,cf_worker;

-- Uncollected answers count on the UTC day of closure or expiry. Other losses use dispatch.
CREATE FUNCTION billing.connect_losses_ok(gid uuid,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*) FILTER(WHERE p.state='lost' OR (p.state='sent' AND p.sent_at<=at_ms-240000))<3
    AND count(*) FILTER(WHERE p.cost_usd>0 AND (p.state='failed' OR
      (p.state='answered' AND p.served_at IS NULL AND loss.at_time<=at_ms)))<billing.unusable_text_limit()
 FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
 JOIN billing.connect_grant g ON g.id=s.grant_id
 CROSS JOIN LATERAL (SELECT CASE WHEN p.state='answered' THEN least(s.settled_at,s.touched_at+604800000)
   ELSE p.sent_at END AS at_time) loss
 WHERE g.organization_id=(SELECT organization_id FROM billing.connect_grant WHERE id=gid)
   AND s.product IN ('text','agent') AND loss.at_time/86400000=at_ms/86400000
$$;
REVOKE ALL ON FUNCTION billing.connect_losses_ok(uuid,bigint) FROM PUBLIC,cf_app,cf_worker;

-- Allow one day beyond relay expiry, except on a restored installation.
CREATE FUNCTION billing.connect_abandoned(o billing.connect_order,g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.side='local' AND o.grant_id=g.id AND o.state='open' AND app.ready()
   AND ((g.revoked_at IS NOT NULL AND g.epoch<>app.config('epoch')::uuid)
     OR (o.accepted_at<billing.now_ms()-8*86400000 AND (g.revoked_at IS NOT NULL
       OR NOT EXISTS(SELECT FROM billing.connect_local l WHERE l.grant_id=g.id
         AND l.status_at>=billing.now_ms()-8*86400000))))
$$;
REVOKE ALL ON FUNCTION billing.connect_abandoned(billing.connect_order,billing.connect_grant) FROM PUBLIC,cf_app,cf_worker;

-- The shared account lock in connect_sale_open serializes the monthly share.
CREATE FUNCTION billing.connect_model_room(gid uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,(SELECT cents/4 FROM billing.connect_supply_limit WHERE epoch=app.config('epoch')::uuid)
    -coalesce((SELECT sum(coalesce(s.supplier_cents,s.exposure)) FROM billing.connect_sale s
      JOIN billing.connect_grant g ON g.id=s.grant_id
      WHERE g.organization_id=(SELECT organization_id FROM billing.connect_grant WHERE id=gid)
      AND s.product IN ('text','agent') AND s.sent_at>=billing.month_start(at_ms)
      AND s.state<>'denied'),0))
$$;
REVOKE ALL ON FUNCTION billing.connect_model_room(uuid,bigint) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- A sample installation also needs the written agreement for this product.
  ('billing.purchase_block(text,text,text,text)',
   $a$IF billing.test_profile() THEN RETURN NULL; END IF;$a$,
   $b$IF p_channel='connect' AND p_product='text' AND NOT billing.connect_texts_released() THEN RETURN 'closed'; END IF;
 IF p_channel='connect' AND p_product='text' AND NOT EXISTS(
      SELECT FROM billing.supplier_agreement a WHERE a.channel='connect' AND a.supplier='openrouter'
        AND p_supplier=a.supplier AND a.account_hash=p_account_hash AND a.epoch=i.epoch AND a.confirmed_by IS NULL
        AND 'text'=ANY(a.products) AND a.uses @> ARRAY['connect','wallet','app','export']
        AND a.starts_at<=billing.now_ms() AND (a.ends_at IS NULL OR a.ends_at>billing.now_ms())
        AND a.revoked_at IS NULL) THEN RETURN 'agreement'; END IF;
 IF billing.test_profile() THEN RETURN NULL; END IF;$b$),
  ('billing.connect_link_status(uuid,uuid,text,jsonb)',
   $a$billing.purchase_block('connect',o->>'supplier',o->>'product',o->>'accountHash') IS NOT NULL$a$,
   $b$billing.purchase_block('connect',o->>'supplier',o->>'product',o->>'accountHash') IS NOT NULL
       OR (o->>'product' IN ('text','agent') AND (billing.connect_model_room(gid,at_ms)=0
         OR NOT billing.connect_losses_ok(gid,at_ms)))$b$),
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$INSERT INTO billing.connect_sale(id,grant_id,operation_id,$a$,
   $b$IF p_product IN ('text','agent') AND (supply>billing.connect_model_room(gid,at_ms) OR NOT billing.connect_losses_ok(gid,at_ms)) THEN
     RETURN '{"state":"refused","reason":"supply"}';
   END IF;
   INSERT INTO billing.connect_sale(id,grant_id,operation_id,$b$),
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$IF NOT billing.ranking_sale_live(s)$a$,
   $b$IF s.product IN ('text','agent') AND NOT billing.connect_losses_ok(gid,billing.now_ms()) THEN RETURN '{"state":"refused"}'; END IF;
 IF s.product='text' AND (s.supplier<>'openrouter' OR NOT (
     (p_path IN ('text/brief','text/review') AND part=1 AND usd=(s.offer->>'externalUsd')::numeric)
     OR (p_path='text/knowledge' AND NOT EXISTS(SELECT FROM billing.connect_part x
       WHERE x.sale_id=s.id AND x.path<>p_path)))) THEN RETURN '{"state":"refused"}'; END IF;
 IF NOT billing.ranking_sale_live(s)$b$),
  -- Retrying a failed local save must not postpone expiry forever.
  ('billing.connect_part_read(uuid,uuid,text,uuid,integer)',
   $a$IF p.state='answered' AND s.state='sent' THEN$a$,
   $b$IF p.state='answered' AND s.state='sent' AND (s.product<>'text' OR p.served_at IS NULL) THEN$b$),
  -- Collection counts even if the installation never closes the sale.
  ('billing.connect_sale_close(uuid,text,integer,integer,numeric,boolean,jsonb)',
   $a$(NOT expired OR p.served_at IS NOT NULL)$a$,
   $b$CASE WHEN s.product='text' THEN p.served_at IS NOT NULL
       ELSE NOT expired OR p.served_at IS NOT NULL END$b$),
  ('billing.spent_before_local_volume(bigint)',
   $a$o.source<>'visibility'$a$,$b$o.source NOT IN ('visibility','text','agent')$b$),
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$>=20 THEN RETURN 'busy';$a$,
   $b$>=billing.unusable_text_limit() THEN RETURN 'busy';$b$),
  ('jobs.company_brief_paid(uuid)',
   $a$'exact',bool_and(b.charged_cents IS NOT NULL))$a$,
   $b$'exact',bool_and(b.charged_cents IS NOT NULL)) ||
     CASE WHEN bool_or(b.settled_at IS NULL AND EXISTS(SELECT FROM billing.connect_order o
       WHERE o.id=b.id AND o.organization_id=b.organization_id AND o.source='text' AND o.state='open'))
     THEN '{"open":true}'::jsonb ELSE '{}'::jsonb END$b$),
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$answer:='limit';$a$,
   $b$IF binding->>'channel'='connect' THEN
     IF starts_itself IS NOT FALSE OR version IS NOT NULL THEN RETURN 'channel'; END IF;
     IF origin<>'review' AND EXISTS(SELECT FROM jobs.company_brief x JOIN billing.connect_order o ON o.id=x.id
       WHERE x.workspace_id=w AND x.organization_id=team AND x.source NOT IN ('review','analysis')
        AND o.source='text' AND o.state='open') THEN RETURN 'open'; END IF;
     answer:='account';
     IF NOT jobs.reserve_connect_text(w,ref,origin,cents,binding,now_ms) THEN RAISE SQLSTATE 'CF001'; END IF;
   END IF;
   answer:='limit';$b$),
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$IF app.reserve_provider_usage('openrouter',ref,supplier_cents,binding)<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;$a$,
   $b$IF binding->>'channel' IS DISTINCT FROM 'connect' THEN
     IF app.reserve_provider_usage('openrouter',ref,supplier_cents,binding)<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;
   END IF;$b$),
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$cents,version,held,review);$a$,
   $b$cents,CASE WHEN binding->>'channel'='connect' THEN (binding->>'priceVersion')::integer ELSE version END,held,review);$b$),
  -- Texts have a price version but the charge belongs to Connect.
  ('billing.spending_between(uuid,text,bigint,date)',
   $a$THEN d.cents ELSE q.connect END$a$,
   $b$THEN d.cents
     WHEN d.ended IS NOT NULL AND d.tool IN ('companyBrief','reviewAnswer','websiteAnalysis') AND NOT d.direct
       THEN (SELECT o.charged FROM billing.connect_order o
         WHERE o.id=d.id AND o.organization_id=team AND o.source='text' AND o.settled_at<=as_of)
     ELSE q.connect END$b$),
  -- Replaced backups cannot collect. Otherwise allow a day beyond relay expiry.
  ('jobs.close_company_briefs()',
   $a$FOR ref IN SELECT b.id FROM jobs.company_brief b$a$,
   $b$FOR ref IN SELECT o.id FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id
     WHERE o.source='text' AND billing.connect_abandoned(o,g)
     ORDER BY o.accepted_at,o.id LIMIT 20 FOR UPDATE OF o SKIP LOCKED LOOP
     UPDATE jobs.company_brief SET result=coalesce(result,'failed') WHERE id=ref AND settled_at IS NULL;
     PERFORM billing.connect_order_close(ref,NULL,0,'unresolved',billing.now_ms());
   END LOOP;
   FOR ref IN SELECT b.id FROM jobs.company_brief b$b$),
  ('jobs.close_company_briefs()',
   $a$WHERE b.settled_at IS NULL$a$,
   $b$WHERE b.settled_at IS NULL AND NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=b.id AND o.source='text')$b$),
  ('jobs.settle_company_brief(uuid,text,integer,integer,numeric)',
   $a$IF b.price_version IS NOT NULL THEN$a$,
   $b$IF EXISTS(SELECT FROM billing.connect_order o WHERE o.id=ref AND o.source='text') THEN
   IF b.result IS NULL OR charge IS NULL OR charge IS DISTINCT FROM supplier_cents OR NOT EXISTS(
      SELECT FROM billing.connect_order o WHERE o.id=ref AND o.organization_id=b.organization_id
       AND o.state<>'open' AND o.charged=charge) THEN RAISE insufficient_privilege; END IF;
 ELSIF b.price_version IS NOT NULL THEN$b$),
  ('billing.connect_order_close(uuid,uuid,integer,text,bigint)',
   $a$sale_id=sale WHERE id=oid;$a$,
   $b$sale_id=sale WHERE id=oid;
 IF o.source='text' THEN
   PERFORM jobs.settle_company_brief(oid,'failed',cents,cents,NULL);
   UPDATE billing.connect_order SET text_intent=NULL WHERE id=oid AND organization_id=o.organization_id;
 END IF;$b$),
  ('billing.connect_orders_due()',
   $a$'link',t.grant_id)),'[]') FROM (SELECT o.id,o.grant_id$a$,
   $b$'link',t.grant_id)||t.extra),'[]') FROM (SELECT o.id,o.grant_id,
    CASE WHEN o.source='text' THEN jsonb_build_object('text',(SELECT CASE
      WHEN b.result IS NOT NULL THEN 'saved' WHEN b.source='review' THEN 'review' ELSE 'brief' END
      FROM jobs.company_brief b WHERE b.id=o.id AND b.organization_id=o.organization_id))
     ELSE '{}'::jsonb END AS extra$b$),
  ('billing.connect_orders_due()',
   $a$WHEN 'visibility' THEN billing.connect_answers_open(o.id)$a$,
   $b$WHEN 'visibility' THEN billing.connect_answers_open(o.id)
   WHEN 'text' THEN NOT EXISTS(SELECT FROM jobs.company_brief b WHERE b.id=o.id AND b.organization_id=o.organization_id
      AND b.source<>'analysis' AND (b.result IS NOT NULL OR o.accepted_at<=billing.now_ms()-600000))
   WHEN 'agent' THEN NOT EXISTS(SELECT FROM jobs.agent_run r WHERE r.id=o.id AND r.organization_id=o.organization_id AND r.finished_at IS NOT NULL)$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
