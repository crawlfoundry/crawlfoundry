-- Only the success branch knows both that the account is new and that it
-- belongs to an independent signup. Never give the visitor the operator address.
DO $$
DECLARE
 source text:=pg_get_functiondef('app.confirm_signup(text,text)'::regprocedure);
 done constant text:=$a$RETURN jsonb_build_object('result','done','email',r.email);$a$;
BEGIN
 IF cardinality(string_to_array(source,done))<>2 THEN RAISE EXCEPTION 'Unexpected signup confirmation'; END IF;
 EXECUTE replace(source,done,$b$IF r.invitation IS NULL AND app.service_mode()='cloud' THEN
   DECLARE notice jsonb;
   BEGIN
     SELECT app.put_mail('message','operator:signup:'||r.id,u.email,
       CASE WHEN app.mail_language(u.email)='de' THEN 'Crawl Foundry · Neues Cloud-Konto'
            ELSE 'Crawl Foundry · New cloud account' END,
       CASE WHEN app.mail_language(u.email)='de' THEN 'Ein neues Konto wurde per E-Mail-Code bestätigt.'
            ELSE 'A new account was confirmed by email code.' END,NULL)
     INTO notice FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id;
     RETURN jsonb_build_object('result','done','email',r.email,'notice',notice);
   END;
 END IF;
 $b$||done);
END $$;
