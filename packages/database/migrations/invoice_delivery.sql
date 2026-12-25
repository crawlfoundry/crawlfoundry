-- Own sales need complete seller details, a refused sale names its reason, and
-- the finished invoice leaves as an attachment.

-- 'seller_missing' concerns the operator alone. A customer only learns that
-- nothing can be bought right now.
CREATE OR REPLACE FUNCTION billing.sale_block(team uuid,live boolean,merchant text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE buyer text;
BEGIN
 IF live AND (SELECT i.sale_approval FROM app.installation i) IS NULL THEN RETURN 'unavailable'; END IF;
 IF merchant='operator' AND (billing.invoice_seller()).id IS NULL THEN RETURN 'seller_missing'; END IF;
 SELECT x.kind INTO buyer FROM billing.invoice_profile x WHERE x.organization_id=team;
 IF buyer='private' THEN RETURN 'business_only'; END IF;
 -- Polar collects name and address in its own checkout. For our own invoices the
 -- profile is needed, and a stored one always has both.
 IF merchant='operator' AND buyer IS NULL THEN RETURN 'details_missing'; END IF;
 RETURN NULL;
END $$;

-- The queue only names the invoice. Its file is read when the mail leaves.
ALTER TABLE app.mail_outbox ADD COLUMN invoice_id uuid REFERENCES billing.invoice(id) ON DELETE SET NULL;

DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('billing.begin_checkout(uuid,uuid,integer,uuid,integer,boolean)',
   $old$ IF block IS NOT NULL THEN RETURN jsonb_build_object('error',block); END IF;$old$,
   $new$ IF block IS NOT NULL THEN RETURN jsonb_build_object('error',CASE block WHEN 'seller_missing' THEN 'unavailable' ELSE block END); END IF;$new$),
  ('billing.payment_view(uuid,integer)',
   $old$   AND billing.sale_block(team,false,'operator') IS NULL THEN$old$,
   $new$   AND (billing.invoice_seller()).id IS NOT NULL THEN$new$),
  ('billing.payment_view(uuid,integer)',
   $old$'quotes',quotes,'asOf',stamp,$old$,
   $new$'quotes',quotes,'quoteBlock',CASE WHEN q ? 'blocked' THEN q END,'asOf',stamp,$new$),
  ('billing.payment_view(uuid,integer)',
   $old$       AND billing.sale_block(team,a.mode='live',a.seller) IS DISTINCT FROM 'unavailable'),'[]'::jsonb),$old$,
   $new$       AND coalesce(billing.sale_block(team,a.mode='live',a.seller),'') NOT IN ('unavailable','seller_missing')),'[]'::jsonb),$new$),
  ('billing.transfer_quote(uuid,integer)',
   $old$ IF q ? 'blocked' THEN RETURN jsonb_build_object('error','blocked'); END IF;$old$,
   $new$ IF q ? 'blocked' THEN RETURN jsonb_build_object('error','blocked','reason',q->>'blocked'); END IF;$new$),
  ('billing.change_payment_account(uuid,integer,text,text)',
   $old$   a.enabled:=true;$old$,
   $new$   -- Our own sales need an invoice, and an invoice needs its seller.
   IF a.seller='operator' AND (billing.invoice_seller()).id IS NULL THEN RETURN 'seller_missing'; END IF;
   a.enabled:=true;$new$),
  ('app.claim_mail(uuid)',
   $old$'senderName',m.sender_name,$old$,
   $new$'attachment',(SELECT jsonb_build_object('name',i.number||'.pdf','type','application/pdf','content',encode(f.content,'base64'))
     FROM billing.invoice i JOIN billing.invoice_file f ON f.invoice_id=i.id WHERE i.id=m.invoice_id),'senderName',m.sender_name,$new$)
 ) steps(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;

CREATE OR REPLACE FUNCTION billing.seller_settings() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('seller',(SELECT jsonb_build_object('version',s.version,'active',s.active,'name',s.name,'street',s.street,
     'postal',s.postal,'city',s.city,'country',s.country,'email',s.email,'register',s.register,'taxNumber',s.tax_number,'vatId',s.vat_id,
     'taxation',s.taxation,'rate',s.rate,'prefix',s.prefix) FROM billing.seller_profile s ORDER BY s.version DESC LIMIT 1),
   'retentionPaused',(SELECT paused FROM billing.invoice_retention));
END $$;

-- Without an active seller nothing of our own may stay on sale.
CREATE OR REPLACE FUNCTION billing.save_seller(expected integer,v jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); current_version integer; made uuid:=gen_random_uuid(); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.invoice.seller'));
 SELECT coalesce(max(s.version),0) INTO current_version FROM billing.seller_profile s;
 IF current_version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 INSERT INTO billing.seller_profile(id,version,active,name,street,postal,city,country,email,register,tax_number,vat_id,taxation,rate,prefix,created_at,created_by)
 VALUES(made,expected+1,(v->>'active')::boolean,v->>'name',v->>'street',v->>'postal',v->>'city',v->>'country',v->>'email',
   v->>'register',v->>'taxNumber',v->>'vatId',v->>'taxation',(v->>'rate')::int,v->>'prefix',at_ms,who);
 IF NOT (v->>'active')::boolean THEN
   UPDATE billing.payment_account SET enabled=false,version=version+1,updated_at=at_ms WHERE seller='operator' AND enabled;
 END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'invoice_seller_saved',who,made);
 RETURN 'ok';
END $$;

-- Queues the mail and ends the job in one transaction, so a crash neither
-- loses nor repeats it. Without a mail server or an address the customer
-- finds the file in the app.
CREATE FUNCTION billing.mail_invoice(document uuid,subject_line text,body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j billing.invoice_job; queued jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT EXISTS(SELECT FROM billing.invoice_file f WHERE f.invoice_id=document)
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM billing.invoice_job x WHERE x.invoice_id=document AND x.mailed_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF j.recipient IS NOT NULL THEN
   queued:=app.put_mail('message','invoice:'||document||':'||at_ms,j.recipient,subject_line,body,NULL);
   IF queued ? 'issue' THEN RETURN queued; END IF;
   UPDATE app.mail_outbox m SET invoice_id=document WHERE m.id=(queued->>'id')::uuid;
 END IF;
 PERFORM billing.finish_invoice(document);
 RETURN queued;
END $$;
REVOKE ALL ON FUNCTION billing.mail_invoice(uuid,text,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.mail_invoice(uuid,text,text) TO cf_worker;
