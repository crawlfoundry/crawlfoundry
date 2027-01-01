-- The job carries only the IDs. Never broadcast questions or session data.
ALTER POLICY agent_delivery ON pgboss.job_common
 USING (current_user='cf_agent' AND name IN ('agent-v1','chat-v1'))
 WITH CHECK (current_user='cf_agent' AND name IN ('agent-v1','chat-v1'));

CREATE FUNCTION app.chat_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_notify('cf_changes','chat');
 IF TG_TABLE_NAME='chat_turn' AND TG_OP='INSERT' THEN
   PERFORM pg_notify('cf_chat','wake');
 ELSIF TG_OP='DELETE' OR TG_TABLE_NAME='chat_turn' THEN
   PERFORM pg_notify('cf_chat','check');
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.chat_change() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER chat_state AFTER INSERT OR UPDATE ON app.chat_turn
 FOR EACH ROW EXECUTE FUNCTION app.chat_change();
CREATE TRIGGER chat_text AFTER INSERT OR UPDATE ON app.chat_part
 FOR EACH ROW EXECUTE FUNCTION app.chat_change();
CREATE TRIGGER chat_removed AFTER DELETE ON app.chat
 FOR EACH ROW EXECUTE FUNCTION app.chat_change();

CREATE FUNCTION app.chat_feedback(target uuid,turn uuid,vote text,why text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.chat_turn t SET feedback=vote,feedback_reason=why
 WHERE t.chat_id=target AND t.id=turn AND t.finished_at IS NOT NULL AND app.chat_access(target,false);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.chat_feedback(uuid,uuid,text,text) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.chat_feedback(uuid,uuid,text,text) TO cf_app;

-- Direct supplier invoices only. The existing usage record survives transcript removal.
ALTER TABLE app.provider_usage ADD COLUMN chat_binding jsonb;
CREATE UNIQUE INDEX chat_request ON app.provider_usage
 ((chat_binding->>'turn'),(chat_binding->>'round')) WHERE chat_binding IS NOT NULL;
-- @online
CREATE INDEX chat_cost ON app.provider_usage ((chat_binding->>'org'),created_at)
 WHERE chat_binding IS NOT NULL;
CREATE TRIGGER fixed_chat_usage BEFORE UPDATE ON app.provider_usage FOR EACH ROW
 WHEN (OLD.chat_binding IS NOT NULL AND (NEW.chat_binding IS DISTINCT FROM OLD.chat_binding
   OR OLD.cost_cents IS NOT NULL OR OLD.receipt IS NOT NULL AND NEW.receipt IS DISTINCT FROM OLD.receipt
   OR session_user NOT IN ('cf_worker','cf_agent','cf_migrate')))
 EXECUTE FUNCTION billing.immutable_posting();

-- Keep the original membership, session, model and generation checks.
DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.chat_model_allowed(uuid,text)',$a$service_mode='selfhost' AND local_chat IS NOT NULL$a$,
    $b$service_mode='selfhost' AND app.agent_source()='own_key' AND local_chat IS NOT NULL$b$),
   ('app.chat_model_allowed(uuid,text)',$a$app.service_mode() IN ('selfhost','cloud') AND app.agent_source() IN ('cloud','own_key')$a$,
    $b$app.service_mode()='selfhost' AND app.agent_source()='own_key'$b$),
   ('app.chat_settings(uuid)',$a$app.agent_source() IN ('cloud','own_key') AND app.service_mode() IN ('selfhost','cloud')$a$,
    $b$app.agent_source()='own_key' AND app.service_mode()='selfhost'$b$),
   ('app.accept_chat(uuid,jsonb)',$a$OR details->>'priceReceipt' IS NOT NULL$a$,
    $b$OR (details->>'model'='local') IS DISTINCT FROM (details->>'priceReceipt' IS NULL)
    OR (details->>'model'<>'local' AND app.chat_provider_ready() IS NOT TRUE)$b$),
   ('app.chat_live(app.chat,app.chat_turn)',$a$AND t.price_receipt IS NULL$a$,
    $b$AND (t.model='local')=(t.price_receipt IS NULL)$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.name;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

-- Agent runs and chat reservations share the same website ceiling.
CREATE OR REPLACE FUNCTION jobs.site_used(w uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(coalesce(r.charged_cents,r.maximum_cents)),0)::bigint +
   (SELECT coalesce(sum(coalesce(u.cost_cents,u.maximum_cents)),0)::bigint FROM app.provider_usage u
    WHERE u.chat_binding IS NOT NULL AND u.chat_binding->>'site'=w::text
      AND u.chat_binding->>'org'=(SELECT organization_id::text FROM app.workspace WHERE id=w)
      AND u.created_at>=app.utc_month_start(at_ms))
 FROM jobs.agent_run r WHERE r.workspace_id=w AND r.created_at>=app.utc_month_start(at_ms)
$$;

-- Bind a preview to the exact settings, catalog, releases, next turn and five-minute window.
CREATE FUNCTION app.chat_terms(c app.chat,n integer,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE profile jsonb; desk jsonb; stamp text; available bigint; shared uuid[];
 cfg jsonb; model text; common jsonb;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 until_ms bigint:=(at_ms/300000+1)*300000;
BEGIN
 SELECT o.chat_settings,app.chat_model(o.id,c.tier) INTO cfg,model FROM app.organization o
 WHERE o.id=c.organization_id;
 IF model IS NULL THEN RETURN '{"reason":"unavailable"}'; END IF;
 IF model<>'local' THEN
   profile:=jobs.agent_profile(c.workspace_id);
   IF profile IS NULL THEN RETURN '{"reason":"unavailable"}'; END IF;
   IF profile->>'operator' IS DISTINCT FROM c.user_id OR profile->>'org' IS DISTINCT FROM c.organization_id::text
   THEN RETURN '{"reason":"forbidden"}'; END IF;
   desk:=app.agent_model_desk(c.organization_id);
 END IF;
 SELECT array_agg(a.id ORDER BY a.id) INTO shared FROM billing.supplier_agreement a
 WHERE a.epoch=app.config('epoch')::uuid AND a.uses && ARRAY['chat','mcp'] AND a.revoked_at IS NULL
 AND a.starts_at<=now_ms AND (a.ends_at IS NULL OR a.ends_at>now_ms);
 stamp:=encode(sha256(convert_to(jsonb_build_array(profile,desk,shared,c.id,c.tier,c.limit_cents,n,until_ms,
   cfg->'version',model,app.agent_model_rules(),app.agent_model_choice(c.organization_id))::text,'UTF8')),'hex');
 common:=jsonb_build_object('stamp',stamp,'number',n,'until',until_ms);
 IF model='local' THEN RETURN common||'{"payer":null}'::jsonb; END IF;
 SELECT least(
   (profile->>'limit')::bigint-app.provider_spent('openrouter',app.month_start(now_ms)),
   least(c.limit_cents,(cfg->>'conversationCents')::integer)-coalesce(sum(cost) FILTER (WHERE chat_id=c.id::text),0),
   (cfg->>'organizationMonthlyCents')::integer-coalesce(sum(cost) FILTER (WHERE created_at>=app.utc_month_start(now_ms)),0),
   (SELECT monthly_cents FROM app.agent_site_cap WHERE workspace_id=c.workspace_id)
     -jobs.site_used(c.workspace_id,now_ms)
 ) INTO available FROM (
   SELECT coalesce(cost_cents,maximum_cents) AS cost,chat_binding->>'chat' AS chat_id,
     created_at FROM app.provider_usage
   WHERE chat_binding IS NOT NULL AND chat_binding->>'org'=c.organization_id::text
     AND (created_at>=app.utc_month_start(now_ms) OR chat_binding->>'chat'=c.id::text)
 ) u;
 RETURN common||jsonb_build_object('payer','direct','models',jsonb_build_object('fast',cfg->'fast','deep',cfg->'deep'),
   'desk',desk,'rules',app.agent_model_rules(),'selection',app.agent_model_choice(c.organization_id)->'selection',
   'grantId',profile->>'grantId','version',profile->'version','eurPerUsd',profile->>'eurPerUsd',
   'available',greatest(available,0));
END $$;
REVOKE ALL ON FUNCTION app.chat_terms(app.chat,integer,bigint) FROM PUBLIC,cf_worker,cf_auth,cf_app;

CREATE FUNCTION app.chat_quote(target uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.chat; n integer;
BEGIN
 -- Lock in the same order as settings changes and keep the revision through admission.
 PERFORM FROM app.organization o JOIN app.chat a ON a.organization_id=o.id
 WHERE a.id=target AND app.chat_access(a.id,true) FOR SHARE OF o;
 IF NOT FOUND THEN RETURN '{"reason":"forbidden"}'; END IF;
 SELECT * INTO c FROM app.chat WHERE id=target AND app.chat_access(target,true) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"reason":"forbidden"}'; END IF;
 IF EXISTS(SELECT FROM app.chat_turn WHERE chat_id=target AND finished_at IS NULL) THEN
   IF app.chat_model(c.organization_id,c.tier) IS NULL THEN RETURN '{"reason":"unavailable"}'; END IF;
   RETURN '{"reason":"limit_reached"}';
 END IF;
 SELECT coalesce(max(number),0)+1 INTO n FROM app.chat_turn WHERE chat_id=target;
 RETURN app.chat_terms(c,n,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
END $$;
REVOKE ALL ON FUNCTION app.chat_quote(uuid) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.chat_quote(uuid) TO cf_app;

-- A fresh proof is required even between two reads of one answer.
CREATE FUNCTION jobs.chat_check(v jsonb,receipt boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.chat; t app.chat_turn; terms jsonb; questions text[]; label text; i integer;
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM app.chat_turn WHERE id=(v->>'turnId')::uuid;
 SELECT * INTO c FROM app.chat WHERE id=t.chat_id AND user_id=v->>'subject'
   AND organization_id=(v->>'organizationId')::uuid AND workspace_id=(v->>'workspaceId')::uuid;
 IF NOT FOUND THEN RETURN '{"reason":"forbidden"}'; END IF;
 IF receipt THEN
   -- Stop invalidates the writer. Only a receipt already bound to this proof may be read.
   IF ((t.state='running' AND t.generation=(v->>'generation')::integer)
     OR (t.state='stopped' AND t.generation=(v->>'generation')::integer+1)
     OR (t.state='failed' AND t.reason='interrupted' AND t.generation=(v->>'generation')::integer+1)) IS NOT TRUE
     OR NOT EXISTS(SELECT FROM app.provider_usage WHERE chat_binding->>'turn'=t.id::text
     AND chat_binding->>'proof'=encode(sha256(convert_to(v->>'proof','UTF8')),'hex')
     AND chat_binding->>'generation'=v->>'generation' AND cost_cents IS NULL)
   THEN RETURN '{"reason":"forbidden"}'; END IF;
   t.state:='running';
   t.deadline:=t.deadline+15000;
 ELSIF (t.state='running' AND t.generation=(v->>'generation')::integer
   AND t.proof_hash=encode(sha256(convert_to(v->>'proof','UTF8')),'hex')) IS NOT TRUE
 THEN RETURN '{"reason":"forbidden"}'; END IF;
 IF app.chat_live(c,t) IS NOT TRUE THEN RETURN '{"reason":"forbidden"}'; END IF;
 terms:=app.chat_terms(c,t.number,t.created_at);
 IF terms ? 'reason' OR receipt OR v->>'check'='only' THEN RETURN terms; END IF;
 SELECT array_agg(CASE WHEN number=t.number THEN question ELSE left(question,2000) END ORDER BY number)
 INTO questions FROM app.chat_turn WHERE chat_id=c.id AND number BETWEEN t.number-4 AND t.number
   AND (state='done' OR id=t.id);
 -- Mask known names in explicit questions without returning a directory to the worker.
 FOR label IN SELECT value FROM (
   SELECT u.name FROM auth."user" u JOIN app.membership m ON m.user_id=u.id
     WHERE m.organization_id=c.organization_id AND m.active
   UNION SELECT o.name FROM app.organization o WHERE o.id=c.organization_id
   UNION SELECT customer.name FROM app.customer customer JOIN app.workspace w ON w.customer_id=customer.id
     WHERE w.id=c.workspace_id AND customer.organization_id=c.organization_id
 ) names(value) WHERE length(trim(value))>0 ORDER BY length(value) DESC LOOP
   FOR i IN 1..cardinality(questions) LOOP
     questions[i]:=regexp_replace(questions[i],'***='||label,'[name]','gi');
   END LOOP;
 END LOOP;
 RETURN terms||jsonb_build_object('prompt',questions[cardinality(questions)],
   'previous',to_jsonb(questions[1:cardinality(questions)-1]),
   'path',(SELECT jsonb_build_object('org',o.slug,'site',w.slug) FROM app.workspace w
     JOIN app.organization o ON o.id=w.organization_id WHERE w.id=c.workspace_id));
END $$;

CREATE FUNCTION jobs.chat_reserve(v jsonb,ref uuid,n integer,cap integer,stamp text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE terms jsonb; t app.chat_turn; result text;
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker') OR current_setting('transaction_isolation')<>'read committed'
   OR n IS NULL OR n NOT BETWEEN 1 AND 8
   OR cap IS NULL OR cap NOT BETWEEN 1 AND 100 THEN RAISE insufficient_privilege; END IF;
 -- Agent admission also locks the workspace before the provider.
 PERFORM FROM app.organization WHERE id=(v->>'organizationId')::uuid FOR SHARE;
 PERFORM FROM app.workspace WHERE id=(v->>'workspaceId')::uuid
   AND organization_id::text=v->>'organizationId' AND id::text=v->>'workspaceId' FOR UPDATE;
 IF NOT FOUND THEN RETURN 'stopped'; END IF;
 PERFORM FROM app.agent_site_cap WHERE workspace_id=(v->>'workspaceId')::uuid FOR SHARE;
 PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR UPDATE;
 SELECT * INTO t FROM app.chat_turn WHERE id=(v->>'turnId')::uuid FOR UPDATE;
 terms:=jobs.chat_check(v||'{"check":"only"}'::jsonb,false);
 IF terms->>'payer' IS DISTINCT FROM 'direct' OR terms->>'stamp' IS DISTINCT FROM stamp
   OR stamp IS NULL OR t.price_receipt IS NULL
   OR t.model=ANY(ARRAY(SELECT jsonb_array_elements_text(terms#>'{rules,blocked}')))
   OR (terms->'desk'<>'null'::jsonb AND NOT app.agent_model_open((v->>'organizationId')::uuid,t.model))
   OR EXISTS(SELECT FROM app.provider_usage WHERE id=ref)
   OR (SELECT count(*) FROM app.provider_usage WHERE chat_binding->>'turn'=t.id::text)<>n-1
   OR EXISTS(SELECT FROM app.provider_usage WHERE chat_binding->>'turn'=t.id::text AND cost_cents IS NULL)
 THEN RETURN 'stopped'; END IF;
 IF cap>(terms->>'available')::integer OR cap+coalesce((SELECT sum(cost_cents) FROM app.provider_usage
   WHERE chat_binding->>'turn'=t.id::text),0)>(terms#>>'{rules,maximumRunCents}')::integer
 THEN RETURN 'limit'; END IF;
 result:=app.reserve_provider_usage('openrouter',ref,cap);
 IF result='ok' THEN
   UPDATE app.provider_usage SET chat_binding=jsonb_build_object(
     'turn',t.id,'generation',t.generation,'proof',t.proof_hash,'chat',t.chat_id,'round',n,
     'site',v->>'workspaceId','org',v->>'organizationId','grant',terms->>'grantId',
     'model',t.model,'authorization',t.price_receipt,'eurPerUsd',terms->>'eurPerUsd')
   WHERE id=ref AND kind='openrouter' AND cost_cents IS NULL AND chat_binding IS NULL;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN result;
END $$;

-- Reconciliation after Stop can only close the matching hold. It never authorizes another call.
CREATE FUNCTION jobs.chat_account(v jsonb,ref uuid,envelope jsonb,cost integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE app.provider_usage u SET receipt=coalesce(envelope,u.receipt),cost_cents=cost,
   settled_at=CASE WHEN cost IS NOT NULL THEN floor(extract(epoch FROM clock_timestamp())*1000) END
 WHERE u.id=ref AND u.kind='openrouter' AND u.cost_cents IS NULL
   AND u.chat_binding->>'turn'=v->>'turnId' AND u.chat_binding->>'generation'=v->>'generation'
   AND u.chat_binding->>'site'=v->>'workspaceId' AND u.chat_binding->>'org'=v->>'organizationId'
   AND u.chat_binding->>'proof'=encode(sha256(convert_to(v->>'proof','UTF8')),'hex')
   AND ((cost IS NULL AND envelope IS NOT NULL AND u.receipt IS NULL)
     OR (envelope IS NULL AND cost BETWEEN 0 AND u.maximum_cents
       AND (cost=0 OR (u.receipt->>'hash' IS NOT NULL AND u.receipt->>'usd' IS NOT NULL))));
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.chat_check(jsonb,boolean),jobs.chat_reserve(jsonb,uuid,integer,integer,text),
 jobs.chat_account(jsonb,uuid,jsonb,integer) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.chat_check(jsonb,boolean),jobs.chat_reserve(jsonb,uuid,integer,integer,text),
 jobs.chat_account(jsonb,uuid,jsonb,integer) TO cf_worker;
DO $$
BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION jobs.chat_check(jsonb,boolean),jobs.chat_reserve(jsonb,uuid,integer,integer,text),
     jobs.chat_account(jsonb,uuid,jsonb,integer) TO cf_agent;
 END IF;
END $$;
DO $$
DECLARE source text:=pg_get_functiondef('app.settle_provider_usage(uuid,integer)'::regprocedure);
 marker text:='WHERE u.id=$1 AND u.cost_cents IS NULL';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected settlement definition'; END IF;
 EXECUTE replace(source,marker,marker||' AND u.chat_binding IS NULL');
END $$;

-- An invalidated lease can no longer finish itself, even with a failure.
CREATE OR REPLACE FUNCTION jobs.interrupt_chats() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE total integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker','cf_migrate') OR app.ready() IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 WITH due AS (
   SELECT t.id,t.generation FROM app.chat_turn t JOIN app.chat c ON c.id=t.chat_id
   WHERE t.state IN ('queued','running') AND (t.deadline<=at_ms OR app.chat_live(c,t) IS NOT TRUE)
   ORDER BY t.deadline LIMIT 500 FOR UPDATE OF t SKIP LOCKED
 )
 UPDATE app.chat_turn t SET state='failed',generation=t.generation+1,finished_at=at_ms,proof_hash=NULL,
   reason=CASE WHEN t.deadline<=at_ms THEN 'interrupted' ELSE 'forbidden' END
 FROM due WHERE t.id=due.id AND t.generation=due.generation AND t.state IN ('queued','running');
 GET DIAGNOSTICS total=ROW_COUNT;
 RETURN total;
END $$;
