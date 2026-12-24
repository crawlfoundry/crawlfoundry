-- Invoices for purchased balance when the operator is the seller.
-- Template. Not entered in history.ts. The payment event calls
-- billing.invoice_sync in the transaction that posts the balance.

-- What the invoice font can print. Refused here, because after the payment
-- it would be too late to ask for another spelling.
CREATE FUNCTION billing.printable(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT value ~ '^[\u0020-\u007E\u00A0-\u00AC\u00AE-\u0113\u0116-\u012B\u012E-\u0137\u0139-\u013E\u0141-\u0148\u014A-\u014D\u0150-\u017E\u0218-\u021B\u1E9E\u2013\u2014\u2018-\u201A\u201C-\u201E\u2022\u2026\u20AC]+$'
$$;

-- Every change is a new version, so an issued document keeps its seller.
CREATE TABLE billing.seller_profile (
 id uuid PRIMARY KEY,
 version integer NOT NULL UNIQUE,
 active boolean NOT NULL,
 name text NOT NULL,
 street text NOT NULL,
 postal text NOT NULL,
 city text NOT NULL,
 country text NOT NULL,
 email text NOT NULL,
 register text,
 tax_number text,
 vat_id text,
 taxation text NOT NULL,
 rate integer NOT NULL,
 prefix text NOT NULL,
 created_at bigint NOT NULL,
 created_by text NOT NULL REFERENCES auth."user"(id),
 CONSTRAINT seller_profile_shape CHECK (version>0 AND length(name) BETWEEN 1 AND 200 AND length(street) BETWEEN 1 AND 200
   AND length(postal) BETWEEN 1 AND 20 AND length(city) BETWEEN 1 AND 120 AND length(email) BETWEEN 3 AND 254
   AND length(register) BETWEEN 1 AND 200 AND length(tax_number) BETWEEN 5 AND 40 AND vat_id ~ '^DE[0-9]{9}$'
   AND prefix ~ '^[A-Z][A-Z0-9]{0,7}$' AND prefix<>'TEST' AND num_nonnulls(tax_number,vat_id)>0
   AND billing.printable(concat(name,street,postal,city,email,register,tax_number))),
 -- The tax cases below only describe a seller in Germany.
 CONSTRAINT seller_profile_tax CHECK (country='DE' AND ((taxation='regular' AND rate BETWEEN 1 AND 30) OR (taxation='small' AND rate=0)))
);

-- The organization's current details. Issued documents never read them.
CREATE TABLE billing.invoice_profile (
 organization_id uuid PRIMARY KEY REFERENCES app.organization(id),
 version integer NOT NULL,
 kind text NOT NULL,
 country text NOT NULL,
 name text NOT NULL,
 street text NOT NULL,
 postal text NOT NULL,
 city text NOT NULL,
 vat_id text,
 vat_valid boolean,
 vat_checked_at bigint,
 vat_proof jsonb,
 email text,
 reference text,
 locale text NOT NULL,
 updated_at bigint NOT NULL,
 updated_by text NOT NULL REFERENCES auth."user"(id),
 CONSTRAINT invoice_profile_shape CHECK (version>0 AND kind IN ('business','private') AND country ~ '^[A-Z]{2}$'
   AND length(name) BETWEEN 1 AND 200 AND length(street) BETWEEN 1 AND 200 AND length(postal) BETWEEN 1 AND 20
   AND length(city) BETWEEN 1 AND 120 AND length(email) BETWEEN 3 AND 254 AND length(reference) BETWEEN 1 AND 100
   AND locale IN ('de','en')
   AND billing.printable('.'||concat(name,street,postal,city,reference))),
 CONSTRAINT invoice_profile_vat CHECK (vat_id ~ '^[A-Z]{2}[0-9A-Z+*.]{2,14}$' AND (vat_id IS NULL OR kind='business')
   AND num_nulls(vat_valid,vat_checked_at,vat_proof) IN (0,3) AND (vat_id IS NOT NULL OR vat_valid IS NULL)
   AND octet_length(vat_proof::text)<=8192)
);

-- What was agreed before the customer left for the payment page.
CREATE TABLE billing.invoice_request (
 checkout_id uuid PRIMARY KEY REFERENCES billing.checkout(id),
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 seller_id uuid NOT NULL REFERENCES billing.seller_profile(id),
 buyer jsonb NOT NULL,
 tax_case text NOT NULL,
 rate integer NOT NULL,
 created_at bigint NOT NULL
);
CREATE INDEX invoice_request_team ON billing.invoice_request(organization_id);

-- A restored backup starts a new round. Numbers sent after the backup was
-- taken are unknown to it and must never be used for another document.
CREATE TABLE billing.invoice_series (
 prefix text NOT NULL,
 year integer NOT NULL,
 round integer NOT NULL,
 epoch uuid NOT NULL,
 last integer NOT NULL,
 PRIMARY KEY(prefix,year,round),
 CONSTRAINT invoice_series_shape CHECK (round>0 AND last>=0)
);

CREATE TABLE billing.invoice (
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 checkout_id uuid NOT NULL REFERENCES billing.checkout(id),
 event_id uuid NOT NULL,
 parent_id uuid REFERENCES billing.invoice(id),
 kind text NOT NULL,
 reason text,
 mode text NOT NULL,
 number text NOT NULL UNIQUE,
 issued_at bigint NOT NULL,
 paid_at bigint NOT NULL,
 seller_id uuid NOT NULL REFERENCES billing.seller_profile(id),
 buyer jsonb NOT NULL,
 method text NOT NULL,
 currency text NOT NULL,
 tax_case text NOT NULL,
 rate integer NOT NULL,
 net integer NOT NULL,
 tax integer NOT NULL,
 gross integer NOT NULL,
 UNIQUE(checkout_id,event_id),
 CONSTRAINT invoice_kind CHECK ((kind='invoice' AND parent_id IS NULL AND reason IS NULL AND net>0 AND tax>=0)
   OR (kind='correction' AND parent_id IS NOT NULL AND reason IN ('refund','refund_failed','dispute_lost','dispute_won') AND gross<>0)
   OR (kind='amendment' AND parent_id IS NOT NULL AND reason='details' AND net>0 AND tax>=0)),
 CONSTRAINT invoice_money CHECK (gross=net+tax AND currency='EUR' AND mode IN ('test','live') AND method IN ('online','bank','sample')),
 CONSTRAINT invoice_tax CHECK ((tax_case='domestic' AND rate>0)
   OR (tax_case IN ('eu_business','small_business') AND rate=0 AND tax=0))
);
CREATE UNIQUE INDEX invoice_once ON billing.invoice(checkout_id) WHERE kind='invoice';
CREATE INDEX invoice_team ON billing.invoice(organization_id,issued_at DESC,id);
CREATE INDEX invoice_parent ON billing.invoice(parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE billing.invoice_file (
 invoice_id uuid PRIMARY KEY REFERENCES billing.invoice(id),
 sha256 text NOT NULL,
 content bytea NOT NULL,
 created_at bigint NOT NULL,
 CONSTRAINT invoice_file_shape CHECK (octet_length(content) BETWEEN 1 AND 2097152 AND sha256=encode(sha256(content),'hex'))
);
-- Delivery state only. It carries the recipient and leaves with the organization.
CREATE TABLE billing.invoice_job (
 invoice_id uuid PRIMARY KEY REFERENCES billing.invoice(id),
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 recipient text,
 attempts integer NOT NULL DEFAULT 0,
 due_at bigint NOT NULL,
 mailed_at bigint
);
CREATE INDEX invoice_job_due ON billing.invoice_job(due_at) WHERE mailed_at IS NULL;
CREATE INDEX invoice_job_team ON billing.invoice_job(organization_id);
-- The operator can pause deletion while a tax assessment is still open.
CREATE TABLE billing.invoice_retention (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 paused boolean NOT NULL DEFAULT false,
 changed_at bigint,
 changed_by text REFERENCES auth."user"(id)
);
INSERT INTO billing.invoice_retention DEFAULT VALUES;

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['seller_profile','invoice_profile','invoice_request','invoice_series','invoice','invoice_file',
   'invoice_job','invoice_retention'] LOOP
   EXECUTE format('ALTER TABLE billing.%I ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('ALTER TABLE billing.%I FORCE ROW LEVEL SECURITY',t);
   EXECUTE format('CREATE POLICY maintenance ON billing.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
   EXECUTE format('REVOKE ALL ON billing.%I FROM PUBLIC,cf_app,cf_worker',t);
 END LOOP;
END $$;

-- Eight full calendar years after the year of the newest document of a purchase.
CREATE FUNCTION billing.invoice_expired(checkout uuid,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT (SELECT paused FROM billing.invoice_retention) AND to_timestamp(at_ms/1000.0)>=
   (date_trunc('year',to_timestamp(max(i.issued_at)/1000.0) AT TIME ZONE 'Europe/Berlin')+interval '9 years') AT TIME ZONE 'Europe/Berlin'
 FROM billing.invoice i WHERE i.checkout_id=$1
$$;
CREATE FUNCTION billing.immutable_invoice() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' AND TG_TABLE_NAME IN ('invoice','invoice_file') AND billing.invoice_expired(
   CASE TG_TABLE_NAME WHEN 'invoice' THEN (to_jsonb(OLD)->>'checkout_id')::uuid
     ELSE (SELECT i.checkout_id FROM billing.invoice i WHERE i.id=(to_jsonb(OLD)->>'invoice_id')::uuid) END,
   floor(extract(epoch FROM clock_timestamp())*1000)::bigint) THEN RETURN OLD; END IF;
 RAISE EXCEPTION 'Immutable invoice' USING ERRCODE='55000';
END $$;
CREATE TRIGGER immutable_seller BEFORE UPDATE OR DELETE ON billing.seller_profile
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_invoice();
CREATE TRIGGER immutable_invoice BEFORE UPDATE OR DELETE ON billing.invoice
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_invoice();
CREATE TRIGGER immutable_file BEFORE UPDATE OR DELETE ON billing.invoice_file
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_invoice();

CREATE FUNCTION billing.invoice_seller() RETURNS billing.seller_profile
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.* FROM (SELECT * FROM billing.seller_profile ORDER BY version DESC LIMIT 1) s WHERE s.active
$$;

-- The one place that decides the tax of our own sales. A block is a reason
-- the shop can explain, never an exception.
CREATE FUNCTION billing.invoice_tax(s billing.seller_profile,p billing.invoice_profile,net_cents integer,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 eu text[]:=ARRAY['AT','BE','BG','CY','CZ','DE','DK','EE','ES','FI','FR','GR','HR','HU','IE','IT','LT','LU','LV','MT','NL','PL','PT','RO','SE','SI','SK'];
 kind text; percent integer; duty integer;
BEGIN
 IF s.id IS NULL THEN RETURN jsonb_build_object('blocked','seller'); END IF;
 IF p.organization_id IS NULL THEN RETURN jsonb_build_object('blocked','profile','missing',jsonb_build_array('country','name','street','postal','city')); END IF;
 -- Only companies can buy. Consumers need more than an invoice, so they are refused as a whole.
 IF p.kind<>'business' THEN RETURN jsonb_build_object('blocked','business'); END IF;
 IF NOT p.country=ANY(eu) THEN RETURN jsonb_build_object('blocked','outside'); END IF;
 IF p.country<>'DE' AND (s.taxation='small' OR s.vat_id IS NULL) THEN RETURN jsonb_build_object('blocked','abroad'); END IF;
 IF s.taxation='small' THEN kind:='small_business'; percent:=0;
 ELSIF p.country='DE' THEN kind:='domestic'; percent:=s.rate;
 -- Abroad the confirmed number is the proof of a company. An old confirmation does not prove today's status.
 ELSIF p.vat_valid AND p.vat_checked_at>at_ms-2592000000 AND left(p.vat_id,2)=replace(p.country,'GR','EL')
   THEN kind:='eu_business'; percent:=0;
 ELSE RETURN jsonb_build_object('blocked','vat');
 END IF;
 duty:=(net_cents::bigint*percent+50)/100;
 RETURN jsonb_build_object('case',kind,'rate',percent,'netCents',net_cents,'taxCents',duty,'grossCents',net_cents+duty,
   'taxVersion',CASE kind WHEN 'domestic' THEN 'de-'||percent
     WHEN 'eu_business' THEN 'reverse-charge' ELSE 'de-p19' END);
END $$;

CREATE FUNCTION billing.invoice_buyer(p billing.invoice_profile) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('kind',p.kind,'country',p.country,'name',p.name,'street',p.street,'postal',p.postal,
   'city',p.city,'vatId',p.vat_id,'vatCheckedAt',p.vat_checked_at,'vatProof',p.vat_proof,'reference',p.reference,'locale',p.locale))
$$;

-- Called inside the order, before the customer leaves for the payment page.
-- The amounts on the order must be exactly the ones decided here.
CREATE FUNCTION billing.invoice_prepare(checkout uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c billing.checkout; s billing.seller_profile:=billing.invoice_seller(); p billing.invoice_profile; q jsonb;
BEGIN
 SELECT * INTO STRICT c FROM billing.checkout x WHERE x.id=$1;
 SELECT * INTO p FROM billing.invoice_profile x WHERE x.organization_id=c.organization_id FOR SHARE;
 q:=billing.invoice_tax(s,p,c.net,at_ms);
 IF q ? 'blocked' OR ((q->>'taxCents')::int,(q->>'grossCents')::int) IS DISTINCT FROM (c.tax,c.gross) THEN RAISE check_violation; END IF;
 INSERT INTO billing.invoice_request(checkout_id,organization_id,seller_id,buyer,tax_case,rate,created_at)
 VALUES(c.id,c.organization_id,s.id,billing.invoice_buyer(p),q->>'case',(q->>'rate')::int,at_ms);
END $$;

-- Taken last in the transaction and held until commit. A rollback returns
-- the number, so the sequence has no gaps.
CREATE FUNCTION billing.invoice_number(start text,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r billing.invoice_series; y integer:=extract(year FROM to_timestamp(at_ms/1000.0) AT TIME ZONE 'Europe/Berlin');
 era uuid:=(SELECT i.epoch FROM app.installation i);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.invoice.number'),hashtext(start||y));
 SELECT * INTO r FROM billing.invoice_series n WHERE n.prefix=start AND n.year=y ORDER BY n.round DESC LIMIT 1;
 IF NOT FOUND OR r.epoch<>era THEN
   INSERT INTO billing.invoice_series(prefix,year,round,epoch,last) VALUES(start,y,coalesce(r.round,0)+1,era,0) RETURNING * INTO r;
 END IF;
 UPDATE billing.invoice_series n SET last=n.last+1 WHERE (n.prefix,n.year,n.round)=(r.prefix,r.year,r.round) RETURNING * INTO r;
 RETURN start||'-'||y||'-'||CASE WHEN r.round>1 THEN r.round||'-' ELSE '' END||lpad(r.last::text,greatest(6,length(r.last::text)),'0');
END $$;

CREATE FUNCTION billing.invoice_put(i billing.invoice,recipient text,start text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 i.id:=gen_random_uuid();
 i.number:=billing.invoice_number(CASE i.mode WHEN 'test' THEN 'TEST' ELSE start END,i.issued_at);
 INSERT INTO billing.invoice SELECT (i).*;
 INSERT INTO billing.invoice_job(invoice_id,organization_id,recipient,due_at) VALUES(i.id,i.organization_id,recipient,i.issued_at);
 PERFORM pg_notify('cf_invoices','');
 RETURN i.id;
END $$;

-- Brings the documents of one purchase in line with its posted state. The
-- caller holds the checkout lock and has already stored the new state.
-- Calling it again changes nothing. Another seller's purchase gets none.
CREATE FUNCTION billing.invoice_sync(checkout uuid,event uuid,at_ms bigint) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c billing.checkout; r billing.invoice_request; i billing.invoice; s billing.seller_profile; address text; how text;
 net_left integer; gross_left integer; net_due integer; gross_due integer; done uuid;
BEGIN
 SELECT * INTO STRICT c FROM billing.checkout x WHERE x.id=$1 FOR UPDATE;
 IF coalesce(to_jsonb(c)->>'seller','operator')<>'operator' OR c.paid_at IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO i FROM billing.invoice x WHERE x.checkout_id=c.id AND x.kind='invoice';
 SELECT p.email INTO address FROM billing.invoice_profile p WHERE p.organization_id=c.organization_id;
 IF NOT FOUND AND i.id IS NOT NULL AND NOT EXISTS(SELECT FROM app.membership m WHERE m.organization_id=c.organization_id AND m.active)
   THEN address:=(SELECT x.email FROM billing.seller_profile x ORDER BY x.version DESC LIMIT 1);
 ELSE address:=coalesce(address,(SELECT u.email FROM auth."user" u WHERE u.id=c.beneficiary)); END IF;
 IF i.id IS NULL THEN
   SELECT * INTO r FROM billing.invoice_request x WHERE x.checkout_id=c.id FOR UPDATE;
   IF NOT FOUND THEN
     -- The simulator has no seller. Real money without a document never posts.
     IF c.mode='test' THEN RETURN NULL; END IF;
     RAISE EXCEPTION 'Purchase without invoice details' USING ERRCODE='check_violation';
   END IF;
   SELECT * INTO STRICT s FROM billing.seller_profile x WHERE x.id=r.seller_id;
   how:=CASE WHEN c.provider IN ('bank','sample') THEN c.provider ELSE 'online' END;
   i:=NULL;
   i.organization_id:=c.organization_id; i.checkout_id:=c.id; i.event_id:=event; i.kind:='invoice'; i.mode:=c.mode;
   i.issued_at:=at_ms; i.paid_at:=c.paid_at; i.seller_id:=s.id; i.buyer:=r.buyer; i.method:=how; i.currency:=c.currency;
   i.tax_case:=r.tax_case; i.rate:=r.rate; i.net:=c.net; i.tax:=c.tax; i.gross:=c.gross;
   done:=billing.invoice_put(i,address,s.prefix);
   DELETE FROM billing.invoice_request x WHERE x.checkout_id=c.id;
   SELECT * INTO STRICT i FROM billing.invoice x WHERE x.id=done;
 END IF;
 SELECT sum(x.net),sum(x.gross) INTO net_left,gross_left FROM billing.invoice x WHERE x.checkout_id=c.id AND x.kind<>'amendment';
 net_due:=c.net-billing.refunded_net(c);
 gross_due:=CASE WHEN c.dispute='lost' THEN 0 ELSE c.gross-c.refunded_gross END;
 IF (net_due,gross_due)=(net_left,gross_left) OR EXISTS(SELECT FROM billing.invoice x WHERE x.checkout_id=c.id AND x.event_id=event AND x.kind<>'invoice')
   THEN RETURN done; END IF;
 SELECT * INTO STRICT s FROM billing.seller_profile x WHERE x.id=i.seller_id;
 i.parent_id:=i.id; i.event_id:=event; i.kind:='correction'; i.issued_at:=at_ms;
 i.reason:=CASE WHEN gross_due>gross_left THEN CASE WHEN EXISTS(SELECT FROM billing.checkout_event v WHERE v.id=event
     AND v.receipt->>'action'='cancelRefund') THEN 'refund_failed' ELSE 'dispute_won' END WHEN c.dispute='lost' THEN 'dispute_lost' ELSE 'refund' END;
 -- A corrected address also belongs on later corrections.
 SELECT x.buyer INTO i.buyer FROM billing.invoice x WHERE x.checkout_id=c.id ORDER BY x.issued_at DESC,(x.kind='amendment') DESC LIMIT 1;
 i.net:=net_due-net_left; i.gross:=gross_due-gross_left; i.tax:=i.gross-i.net;
 RETURN billing.invoice_put(i,address,s.prefix);
END $$;

-- Same rule as the balance page: current session, billing right, no customers.
CREATE FUNCTION billing.invoice_reader(team uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); cred jsonb:=app.config('credential')::jsonb;
BEGIN
 IF session_user<>'cf_app' OR cred->>'kind' IS DISTINCT FROM 'session' OR cred->>'expectedAccess' IS NULL
   OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess' OR info->>'billing' IS DISTINCT FROM 'true'
   OR info->>'level'='customer' THEN RAISE insufficient_privilege; END IF;
END $$;
CREATE FUNCTION billing.invoice_writer(team uuid) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); m app.membership;
BEGIN
 PERFORM billing.invoice_reader(team);
 m:=app.lock_org(team,app.config('credential')::jsonb->>'expectedAccess',(info->>'revision')::int);
 IF m.user_id IS NULL OR NOT m.active OR m.level='customer' OR (m.role='member' AND NOT m.billing) THEN RAISE insufficient_privilege; END IF;
 RETURN m.user_id;
END $$;

CREATE FUNCTION billing.invoice_row(i billing.invoice) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',i.id,'number',i.number,'kind',i.kind,'reason',i.reason,'issuedAt',i.issued_at,'method',i.method,
   'netCents',i.net,'taxCents',i.tax,'grossCents',i.gross,'test',i.mode='test',
   'parentNumber',(SELECT p.number FROM billing.invoice p WHERE p.id=i.parent_id),
   'ready',EXISTS(SELECT FROM billing.invoice_file f WHERE f.invoice_id=i.id))
$$;
-- Purchases another merchant sold. That merchant keeps the document, the
-- list only names the purchase, and its id opens the link there.
CREATE FUNCTION billing.merchant_sales(team uuid) RETURNS SETOF billing.checkout
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.* FROM billing.checkout c WHERE c.organization_id=team AND c.paid_at IS NOT NULL AND coalesce(to_jsonb(c)->>'seller','operator')<>'operator'
$$;
CREATE FUNCTION billing.invoice_page(team uuid,page_no integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p billing.invoice_profile; at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 PERFORM billing.invoice_reader(team);
 IF page_no IS NULL OR page_no NOT BETWEEN 1 AND 10000 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM billing.invoice_profile x WHERE x.organization_id=team;
 RETURN jsonb_build_object('organizationId',team,'asOf',at_ms,'selling',(billing.invoice_seller()).id IS NOT NULL,
   'profile',CASE WHEN p.organization_id IS NOT NULL THEN jsonb_build_object('version',p.version,'kind',p.kind,'country',p.country,'name',p.name,
     'street',p.street,'postal',p.postal,'city',p.city,'vatId',p.vat_id,'vatValid',p.vat_valid,'vatCheckedAt',p.vat_checked_at,
     'email',p.email,'reference',p.reference,'locale',p.locale) END,
   'total',(SELECT count(*) FROM billing.invoice i WHERE i.organization_id=team)+(SELECT count(*) FROM billing.merchant_sales(team)),
   'years',(SELECT coalesce(jsonb_agg(y ORDER BY y DESC),'[]'::jsonb) FROM (SELECT DISTINCT
      extract(year FROM to_timestamp(i.issued_at/1000.0) AT TIME ZONE 'Europe/Berlin')::int AS y
      FROM billing.invoice i WHERE i.organization_id=team) v),
   'items',(SELECT coalesce(jsonb_agg(coalesce((SELECT billing.invoice_row(i) FROM billing.invoice i WHERE i.id=r.id),r.sale) ORDER BY r.at DESC,r.id DESC),'[]'::jsonb)
     FROM (SELECT i.id,i.issued_at AS at,NULL::jsonb AS sale FROM billing.invoice i WHERE i.organization_id=team
       UNION ALL SELECT c.id,c.paid_at,jsonb_build_object('id',c.id,'kind','merchant','merchant',to_jsonb(c)->>'seller','issuedAt',c.paid_at,
         'netCents',c.net,'taxCents',c.tax,'grossCents',c.gross,'refundedGrossCents',c.refunded_gross,'test',c.mode='test') FROM billing.merchant_sales(team) c
       ORDER BY at DESC,id DESC LIMIT 8 OFFSET (page_no-1)*8) r));
END $$;
CREATE FUNCTION billing.invoice_quote(team uuid,net_cents integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p billing.invoice_profile;
BEGIN
 PERFORM billing.invoice_reader(team);
 IF net_cents IS NULL OR net_cents NOT BETWEEN 1 AND 10000000 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM billing.invoice_profile x WHERE x.organization_id=team;
 RETURN billing.invoice_tax(billing.invoice_seller(),p,net_cents,floor(extract(epoch FROM statement_timestamp())*1000)::bigint);
END $$;
CREATE FUNCTION billing.read_invoice(team uuid,document uuid) RETURNS TABLE(number text,content bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.invoice_reader(team);
 RETURN QUERY SELECT i.number,f.content FROM billing.invoice i JOIN billing.invoice_file f ON f.invoice_id=i.id
  WHERE i.id=document AND i.organization_id=team;
END $$;
-- The archive streams one file after another, so a year never sits in memory.
CREATE FUNCTION billing.invoice_year(team uuid,y integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.invoice_reader(team);
 RETURN (SELECT coalesce(jsonb_agg(billing.invoice_row(i) ORDER BY i.issued_at,i.number),'[]'::jsonb) FROM billing.invoice i WHERE i.organization_id=team
   AND (y IS NULL OR extract(year FROM to_timestamp(i.issued_at/1000.0) AT TIME ZONE 'Europe/Berlin')=y));
END $$;

CREATE FUNCTION billing.save_invoice_profile(team uuid,expected integer,v jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=billing.invoice_writer(team); p billing.invoice_profile; n billing.invoice_profile;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF v->>'kind' IS DISTINCT FROM 'business' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM billing.invoice_profile x WHERE x.organization_id=team FOR UPDATE;
 IF coalesce(p.version,0) IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 n.organization_id:=team; n.version:=expected+1; n.kind:=v->>'kind'; n.country:=v->>'country'; n.name:=v->>'name';
 n.street:=v->>'street'; n.postal:=v->>'postal'; n.city:=v->>'city'; n.vat_id:=v->>'vatId'; n.email:=v->>'email';
 n.reference:=v->>'reference'; n.locale:=v->>'locale'; n.updated_at:=at_ms; n.updated_by:=who;
 -- The confirmation names a company at an address. It ends with either.
 IF (n.vat_id,n.name,n.street,n.postal,n.city,n.country) IS NOT DISTINCT FROM (p.vat_id,p.name,p.street,p.postal,p.city,p.country) THEN
   n.vat_valid:=p.vat_valid; n.vat_checked_at:=p.vat_checked_at; n.vat_proof:=p.vat_proof;
 END IF;
 DELETE FROM billing.invoice_profile x WHERE x.organization_id=team;
 INSERT INTO billing.invoice_profile SELECT (n).*;
 RETURN 'ok';
END $$;
-- The server asked the tax office. The browser never supplies this answer.
CREATE FUNCTION billing.record_vat_check(team uuid,expected integer,vat text,valid boolean,proof jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.invoice_writer(team);
 IF valid IS NULL OR proof IS NULL OR vat IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.invoice_profile x SET vat_valid=valid,vat_proof=proof,version=x.version+1,
   vat_checked_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE x.organization_id=team AND x.version=expected AND x.vat_id=vat;
 RETURN CASE WHEN FOUND THEN 'ok' ELSE 'conflict' END;
END $$;
-- Corrects name, address or reference. Anything that would change the tax
-- needs a refund and a new purchase instead.
CREATE FUNCTION billing.amend_invoice(team uuid,document uuid,request uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i billing.invoice; p billing.invoice_profile; latest jsonb; next_buyer jsonb;
BEGIN
 PERFORM billing.invoice_writer(team);
 SELECT * INTO i FROM billing.invoice x WHERE x.id=document AND x.organization_id=team AND x.kind='invoice';
 IF NOT FOUND OR request IS NULL THEN RETURN 'not_found'; END IF;
 PERFORM FROM billing.checkout c WHERE c.id=i.checkout_id FOR UPDATE;
 IF EXISTS(SELECT FROM billing.invoice x WHERE x.checkout_id=i.checkout_id AND x.event_id=request) THEN RETURN 'ok'; END IF;
 SELECT * INTO p FROM billing.invoice_profile x WHERE x.organization_id=team;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 next_buyer:=billing.invoice_buyer(p);
 SELECT x.buyer INTO latest FROM billing.invoice x WHERE x.checkout_id=i.checkout_id ORDER BY x.issued_at DESC,(x.kind='amendment') DESC LIMIT 1;
 IF (p.kind,p.country) IS DISTINCT FROM (i.buyer->>'kind',i.buyer->>'country')
   OR (i.tax_case='eu_business' AND p.vat_id IS DISTINCT FROM i.buyer->>'vatId') OR latest=next_buyer THEN RETURN 'unavailable'; END IF;
 i.parent_id:=i.id; i.event_id:=request; i.kind:='amendment'; i.reason:='details'; i.buyer:=next_buyer;
 i.issued_at:=floor(extract(epoch FROM clock_timestamp())*1000);
 PERFORM billing.invoice_put(i,p.email,(SELECT s.prefix FROM billing.seller_profile s WHERE s.id=i.seller_id));
 RETURN 'ok';
END $$;
CREATE FUNCTION billing.resend_invoice(team uuid,document uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=billing.invoice_writer(team); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE billing.invoice_job j SET mailed_at=NULL,attempts=0,due_at=at_ms,recipient=coalesce(
   (SELECT p.email FROM billing.invoice_profile p WHERE p.organization_id=team),(SELECT u.email FROM auth."user" u WHERE u.id=who))
  WHERE j.invoice_id=document AND j.organization_id=team AND j.mailed_at<at_ms-60000;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 PERFORM pg_notify('cf_invoices','');
 RETURN 'ok';
END $$;

-- Operator: seller details and retention.
CREATE FUNCTION billing.seller_settings() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_actor();
 RETURN jsonb_build_object('seller',(SELECT to_jsonb(s)-'created_by' FROM billing.seller_profile s ORDER BY s.version DESC LIMIT 1),
   'retentionPaused',(SELECT paused FROM billing.invoice_retention));
END $$;
CREATE FUNCTION billing.save_seller(expected integer,v jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); current_version integer;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.invoice.seller'));
 SELECT coalesce(max(s.version),0) INTO current_version FROM billing.seller_profile s;
 IF current_version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 INSERT INTO billing.seller_profile(id,version,active,name,street,postal,city,country,email,register,tax_number,vat_id,taxation,rate,prefix,created_at,created_by)
 VALUES(gen_random_uuid(),expected+1,(v->>'active')::boolean,v->>'name',v->>'street',v->>'postal',v->>'city',v->>'country',v->>'email',
   v->>'register',v->>'taxNumber',v->>'vatId',v->>'taxation',(v->>'rate')::int,v->>'prefix',floor(extract(epoch FROM clock_timestamp())*1000),who);
 RETURN 'ok';
END $$;
CREATE FUNCTION billing.pause_invoice_retention(value boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor();
BEGIN
 UPDATE billing.invoice_retention SET paused=value,changed_at=floor(extract(epoch FROM clock_timestamp())*1000),changed_by=who;
END $$;

-- Worker: render once, then hand the file to the mail queue.
CREATE FUNCTION billing.claim_invoice() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j billing.invoice_job; i billing.invoice; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM billing.invoice_job w WHERE w.mailed_at IS NULL AND w.due_at<=at_ms ORDER BY w.due_at,w.invoice_id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- The next attempt is set before the work, so a crash only delays it.
 UPDATE billing.invoice_job w SET attempts=w.attempts+1,due_at=at_ms+least(3600000,30000*power(2,least(j.attempts,7)))::bigint
  WHERE w.invoice_id=j.invoice_id;
 SELECT * INTO STRICT i FROM billing.invoice x WHERE x.id=j.invoice_id;
 RETURN billing.invoice_row(i)||jsonb_build_object('attempts',j.attempts+1,'recipient',j.recipient,'paidAt',i.paid_at,'currency',i.currency,
   'taxCase',i.tax_case,'rate',i.rate,'buyer',i.buyer-'vatProof','parentIssuedAt',(SELECT p.issued_at FROM billing.invoice p WHERE p.id=i.parent_id),
   'seller',(SELECT jsonb_strip_nulls(jsonb_build_object('name',s.name,'street',s.street,'postal',s.postal,'city',s.city,'country',s.country,
     'email',s.email,'register',s.register,'taxNumber',s.tax_number,'vatId',s.vat_id)) FROM billing.seller_profile s WHERE s.id=i.seller_id));
END $$;
CREATE FUNCTION billing.store_invoice_file(document uuid,body bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.invoice_file(invoice_id,sha256,content,created_at)
 VALUES(document,encode(sha256(body),'hex'),body,floor(extract(epoch FROM clock_timestamp())*1000)) ON CONFLICT(invoice_id) DO NOTHING;
 RETURN FOUND;
END $$;
CREATE FUNCTION billing.finish_invoice(document uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.invoice_job j SET mailed_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE j.invoice_id=document AND j.mailed_at IS NULL
   AND EXISTS(SELECT FROM billing.invoice_file f WHERE f.invoice_id=document);
END $$;

-- Closing an organization. Both run inside the owner's closing functions.
CREATE FUNCTION billing.invoice_open(team uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT array_remove(ARRAY[
   CASE WHEN EXISTS(SELECT FROM billing.invoice_request r WHERE r.organization_id=team) THEN 'payment' END,
   CASE WHEN EXISTS(SELECT FROM billing.checkout c WHERE c.organization_id=team AND c.refund_hold IS NOT NULL) THEN 'refund' END,
   CASE WHEN EXISTS(SELECT FROM billing.checkout c WHERE c.organization_id=team AND c.dispute='open') THEN 'dispute' END,
   CASE WHEN EXISTS(SELECT FROM billing.invoice i WHERE i.organization_id=team
     AND NOT EXISTS(SELECT FROM billing.invoice_file f WHERE f.invoice_id=i.id)) THEN 'file' END],NULL)
$$;
CREATE FUNCTION billing.invoice_close(team uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF cardinality(billing.invoice_open(team))>0 THEN RAISE check_violation; END IF;
 DELETE FROM billing.invoice_profile x WHERE x.organization_id=team;
 DELETE FROM billing.invoice_job x WHERE x.organization_id=team;
END $$;
-- The payment side calls this once no payment can arrive for the order.
CREATE FUNCTION billing.invoice_release(checkout uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM billing.invoice_request r WHERE r.checkout_id=$1 AND EXISTS(SELECT FROM billing.checkout c WHERE c.id=$1 AND c.paid_at IS NULL)
$$;
CREATE FUNCTION billing.purge_invoices(size integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); gone uuid[];
BEGIN
 IF session_user<>'cf_worker' OR size IS NULL OR size NOT BETWEEN 1 AND 1000 THEN RAISE insufficient_privilege; END IF;
 gone:=ARRAY(SELECT i.checkout_id FROM billing.invoice i WHERE i.kind='invoice' AND billing.invoice_expired(i.checkout_id,at_ms)
   ORDER BY i.issued_at LIMIT size);
 DELETE FROM billing.invoice_file f USING billing.invoice i WHERE f.invoice_id=i.id AND i.checkout_id=ANY(gone);
 DELETE FROM billing.invoice_job j USING billing.invoice i WHERE j.invoice_id=i.id AND i.checkout_id=ANY(gone);
 DELETE FROM billing.invoice i WHERE i.checkout_id=ANY(gone);
 RETURN cardinality(gone);
END $$;

DO $$
DECLARE f record;
BEGIN
 FOR f IN SELECT p.oid::regprocedure AS name,p.proname FROM pg_proc p WHERE p.pronamespace='billing'::regnamespace AND p.proname IN (
   'printable','invoice_expired','immutable_invoice','invoice_seller','invoice_tax','invoice_buyer','invoice_prepare','invoice_number','invoice_put','invoice_sync',
   'invoice_reader','invoice_writer','invoice_row','merchant_sales','invoice_page','invoice_quote','read_invoice','invoice_year','save_invoice_profile','record_vat_check',
   'amend_invoice','resend_invoice','seller_settings','save_seller','pause_invoice_retention','claim_invoice','store_invoice_file','finish_invoice',
   'invoice_open','invoice_close','invoice_release','purge_invoices') LOOP
   EXECUTE 'REVOKE ALL ON FUNCTION '||f.name||' FROM PUBLIC,cf_app,cf_worker';
   IF f.proname IN ('invoice_page','invoice_quote','read_invoice','invoice_year','save_invoice_profile','record_vat_check','amend_invoice',
     'resend_invoice','seller_settings','save_seller','pause_invoice_retention') THEN EXECUTE 'GRANT EXECUTE ON FUNCTION '||f.name||' TO cf_app'; END IF;
   IF f.proname IN ('claim_invoice','store_invoice_file','finish_invoice','purge_invoices') THEN
     EXECUTE 'GRANT EXECUTE ON FUNCTION '||f.name||' TO cf_worker'; END IF;
 END LOOP;
END $$;
