-- Ending one session still withdraws its unsent orders. It does not end device access.
ALTER TABLE app.account_state ADD COLUMN session_ended_at bigint CHECK (session_ended_at>0);

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.end_session(text)','PERFORM app.withdraw_orders(subject);',
    $body$INSERT INTO app.account_state(user_id,session_ended_at) VALUES(subject,billing.now_ms())
     ON CONFLICT (user_id) DO UPDATE SET session_ended_at=excluded.session_ended_at;$body$),
   ('jobs.buyer_signed_off(text,text,bigint)','a.access_ended_at>=accepted_ms',
    'greatest(a.access_ended_at,a.session_ended_at)>=accepted_ms'),
   ('app.computer_auth(text,bigint)','OR NOT app.account_open(c.owner_id)',
    $body$OR NOT app.account_open(c.owner_id) OR EXISTS(SELECT FROM app.account_state a
      WHERE a.user_id=c.owner_id AND a.access_ended_at>=c.paired_at)$body$),
   ('app.computer_view(uuid)','c.epoch=app.config(''epoch'')',
    $body$c.epoch=app.config('epoch') AND NOT EXISTS(SELECT FROM app.account_state a
      WHERE a.user_id=c.owner_id AND a.access_ended_at>=c.paired_at)$body$),
   ('app.computer_pair(text,text,text,text,bigint)','k.expires_at<=at_ms',
    $body$k.expires_at<=at_ms OR EXISTS(SELECT FROM app.account_state a
      WHERE a.user_id=k.issued_by AND a.access_ended_at>=k.created_at)$body$)
 ) AS edits(fn,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.fn::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.fn;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

CREATE OR REPLACE FUNCTION app.withdraw_orders(person text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.account_state(user_id,access_ended_at) VALUES(person,billing.now_ms())
 ON CONFLICT (user_id) DO UPDATE SET access_ended_at=excluded.access_ended_at;
 DELETE FROM app.person_device WHERE owner=person;
 DELETE FROM app.agent_computer_code WHERE issued_by=person;
 DELETE FROM app.agent_computer WHERE owner_id=person
$$;

-- The installation operator need not belong to an organization.
CREATE OR REPLACE FUNCTION app.chatgpt_person() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.operator_id FROM app.installation i
 WHERE session_user='cf_app' AND app.channel()='app' AND i.enabled AND i.operator_id=app.mail_operator()
   AND app.config('credential')::jsonb->>'kind'='session'
   AND app.config('credential')::jsonb-ARRAY['kind','sessionId','subject','name','expectedAccess']='{}'::jsonb
   AND app.service_mode()='selfhost' AND app.account_open(i.operator_id)
   AND app.person_closure(i.operator_id) IS NULL
$$;
