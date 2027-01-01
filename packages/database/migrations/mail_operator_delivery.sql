-- Count Connect deliveries only. Link mail also spends the installation allowance.
CREATE FUNCTION app.account_mail_usage() RETURNS TABLE(used integer, cap integer, full_day boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH limits AS (
   SELECT (l.status->'mailKinds'->'limits'->>'accounts')::integer AS maximum,
     billing.now_ms()/86400000*86400000 AS midnight
   FROM billing.connect_local l JOIN billing.connect_grant g ON g.id=l.grant_id
   WHERE g.side='local' AND billing.connect_link_live(g) AND g.peer_epoch=app.config('epoch')::uuid
     AND l.status->>'state'='active' AND l.status_at>billing.now_ms()-900000 LIMIT 1
 )
 SELECT n,maximum,n>=maximum OR (maximum=20 AND ordinary>=12)
 FROM limits CROSS JOIN LATERAL (
   SELECT count(*)::integer n,count(*) FILTER (
     WHERE person_template NOT IN ('reset','address','taken','invite','handover')) ordinary
   FROM app.mail_outbox WHERE connect_link IS NOT NULL AND person_template IS NOT NULL
     AND state='sent' AND finished_at>=midnight AND finished_at<midnight+86400000
 ) totals
$$;
REVOKE ALL ON FUNCTION app.account_mail_usage() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The recipient belongs to the current operator, also at dispatch.
CREATE FUNCTION app.operator_test_address() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id
 WHERE i.enabled AND u."emailVerified" AND app.account_open(u.id)
$$;
REVOKE ALL ON FUNCTION app.operator_test_address() FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE target text; prior text; replacement text; source text; current text;
BEGIN
 -- Apply every edit of a function before it is checked again.
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('app.queue_mail_test(text,text)',
   $a$IF NOT FOUND THEN RETURN NULL; END IF;$a$,
   $b$IF NOT FOUND THEN
   IF app.mail_route('test') IS DISTINCT FROM 'connect' THEN RETURN NULL; END IF;
   address:=app.operator_test_address();
   IF address IS NULL THEN RETURN NULL; END IF;
   SELECT id INTO waiting FROM app.mail_outbox WHERE purpose='test' AND state='pending'
     AND recipient=address AND person_template='test' AND connect_link IN (SELECT link FROM app.person_mail_link('test'))
     LIMIT 1;
   IF FOUND THEN RETURN jsonb_build_object('id',waiting,'created',false); END IF;
   PERFORM app.sweep_mail(billing.now_ms());
   IF EXISTS(SELECT FROM app.mail_outbox WHERE purpose='test' AND created_at>billing.now_ms()-60000)
     OR (SELECT full_day FROM app.account_mail_usage())
     OR (SELECT count(*) FROM app.mail_outbox WHERE state='pending')>=1000
   THEN RETURN jsonb_build_object('issue','limit_reached'); END IF;
   INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at,
     connect_link,connect_team,connect_language,person_template)
   SELECT 'connect-test:'||gen_random_uuid(),'test',address,'Crawl Foundry','',billing.now_ms(),
     link,team,coalesce((SELECT locale FROM app.appearance WHERE user_id=who),'en'),'test' FROM app.person_mail_link('test') LIMIT 1 RETURNING id INTO waiting;
   IF NOT FOUND THEN RETURN NULL; END IF;
   RETURN jsonb_build_object('id',waiting,'created',true);
 END IF;$b$),
  ('app.code_live(app.mail_outbox,bigint)',
   $a$SELECT CASE WHEN m.purpose='automation'$a$,
   $b$SELECT CASE WHEN m.person_template='test' THEN m.recipient IS NOT DISTINCT FROM app.operator_test_address()
   WHEN m.purpose='automation'$b$),
  ('app.mail_settings()',
   $a$jsonb_build_object('kinds',app.mail_kinds()$a$,
   $b$(CASE WHEN app.mail_route('test')='connect' AND app.operator_test_address() IS NOT NULL
     THEN '{"connectTest":true}'::jsonb ELSE '{}'::jsonb END)
   || jsonb_build_object('kinds',app.mail_kinds()$b$),
  ('app.mail_settings()',
   $a$WHERE m.purpose='test' AND m.created_at>=s.updated_at AND
      (s.checked_at IS NULL OR m.idempotency LIKE 'operator-test:'||s.version||':'||s.checked_at||':%') ORDER BY$a$,
   $b$WHERE m.purpose='test' AND ((s.singleton IS NULL AND m.person_template='test'
       AND m.recipient=app.operator_test_address() AND m.connect_link IN (SELECT link FROM app.person_mail_link('test')))
     OR (m.connect_link IS NULL AND m.created_at>=s.updated_at AND
      (s.checked_at IS NULL OR m.idempotency LIKE 'operator-test:'||s.version||':'||s.checked_at||':%'))) ORDER BY$b$),
  ('app.mail_kinds()',
   $a$'resetAsked','changed') THEN 'codes'$a$,
   $b$'resetAsked','changed','test') THEN 'codes'$b$),
  ('app.mail_kinds()',
   $a$END AS kind$a$,
   $b$END AS kind,connect_link IS NOT NULL AS connected$b$),
  ('app.mail_kinds()',
   $a$UNION ALL SELECT 'reports' FROM app.report_delivery_recipient$a$,
   $b$UNION ALL SELECT 'reports',true FROM app.report_delivery_recipient$b$),
  ('app.mail_kinds()',
   $a$THEN '{"shared":true}'::jsonb ELSE '{}'::jsonb END ORDER BY ord$a$,
   $b$THEN jsonb_build_object('shared',true,'sharedWith',(
       SELECT jsonb_agg(other.kind ORDER BY other.ord) FROM routes other
       WHERE other.kind<>r.kind AND other.way='connect' AND other.pool=r.pool))
     ELSE '{}'::jsonb END
   -- Without a current answer of the relay nobody knows the shared use, so it is left out.
   || CASE WHEN way='connect' AND caps ? pool THEN jsonb_strip_nulls(jsonb_build_object(
     'poolUsed',CASE WHEN pool='accounts' THEN (SELECT used FROM app.account_mail_usage())
       ELSE (SELECT count(*) FROM deliveries d JOIN routes o USING(kind)
         WHERE o.way='connect' AND o.pool=r.pool AND d.connected) END,
     'ownUsed',(SELECT count(*) FROM deliveries d WHERE d.kind=r.kind AND d.connected)))
     ELSE '{}'::jsonb END
   || CASE WHEN way='connect' AND r.kind='codes' AND (SELECT full_day FROM app.account_mail_usage())
       THEN '{"codesFull":true}'::jsonb ELSE '{}'::jsonb END ORDER BY ord$b$),
  -- Only ordinary signups, after the puzzle, IP and address limits. Never change
  -- registration() itself: existing tickets and invited accounts still need proof.
  ('app.request_signup(text,text,text,text)',
   $a$known:=EXISTS(SELECT FROM auth."user" WHERE lower(email)=mail);$a$,
   $b$IF way='code' AND app.mail_route('code')='connect' AND (SELECT full_day FROM app.account_mail_usage()) THEN
   PERFORM pg_advisory_xact_lock(hashtext('app.signup_request.approval'));
   IF EXISTS(SELECT FROM app.signup_request WHERE step='approval' AND epoch::text=app.config('epoch')
      AND expires_at>at_ms HAVING count(*)>=200 OR bool_or(email=mail))
   THEN RETURN '{"error":"limit_reached"}'::jsonb; END IF;
   way:='approval';
 END IF;
 known:=EXISTS(SELECT FROM auth."user" WHERE lower(email)=mail);$b$)
 ) changes(target,prior,replacement) LOOP
   IF target IS DISTINCT FROM current THEN
     IF current IS NOT NULL THEN EXECUTE source; END IF;
     current:=target; source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   END IF;
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,prior,replacement);
 END LOOP;
 EXECUTE source;
END $change$;
