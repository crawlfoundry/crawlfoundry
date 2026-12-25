-- Archive and delete websites, customers, organizations and accounts. A row exists while
-- something is closed. Restoring removes it, after the deletion it stays.
CREATE TABLE app.closure(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('site','customer','organization','person')),
 target text NOT NULL,
 -- Empty for an account. No foreign key to the target, the row outlives it.
 organization_id uuid REFERENCES app.organization(id),
 -- Customer or organization this website was closed with.
 parent uuid REFERENCES app.closure(id),
 state text NOT NULL CHECK(state IN ('archived','scheduled','erasing','erased')),
 actor text NOT NULL,
 epoch uuid NOT NULL,
 at bigint NOT NULL,
 due_at bigint,
 -- What was stopped on closing, counted by kind. It never starts again by itself.
 paused jsonb NOT NULL DEFAULT '{}' CHECK(octet_length(paused::text)<=65536),
 step integer NOT NULL DEFAULT 0,
 removed bigint NOT NULL DEFAULT 0,
 pass_removed bigint NOT NULL DEFAULT 0,
 blocked text,
 erased_at bigint,
 -- Purchased balance the operator released the deletion with. A changed balance voids it.
 released_cents integer CHECK(released_cents>0),
 released_by text,
 -- The repository of an erased website also leaves the store of the GitHub service, outside the database.
 disconnected_at bigint,
 CHECK((released_cents IS NULL)=(released_by IS NULL)),
 CHECK((state IN ('scheduled','erasing'))=(due_at IS NOT NULL)),
 CHECK((state='erased')=(erased_at IS NOT NULL))
);
CREATE UNIQUE INDEX closure_target ON app.closure(kind,target);
CREATE INDEX closure_due ON app.closure(due_at) WHERE state IN ('scheduled','erasing');
CREATE INDEX closure_team ON app.closure(organization_id,state);
ALTER TABLE app.closure ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.closure FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.closure TO cf_migrate USING (true) WITH CHECK(true);

-- One row per table. The deletion runs this list and a test compares it with the
-- catalog. There is no second list.
CREATE TABLE app.erasure_rule(
 position integer PRIMARY KEY,
 relation text NOT NULL UNIQUE,
 mode text NOT NULL CHECK(mode IN ('erase','cascade','keep','shared')),
 site text, organization text, person text,
 redact jsonb NOT NULL DEFAULT '{}',
 note text NOT NULL DEFAULT ''
);
ALTER TABLE app.erasure_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.erasure_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.erasure_rule TO cf_migrate USING (true) WITH CHECK(true);

-- Keeps only prices, quantities and seller data. New fields drop out by themselves.
CREATE FUNCTION app.redacted(plan jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN plan IS NULL THEN NULL ELSE coalesce((SELECT jsonb_object_agg(e.key,e.value) FROM jsonb_each(
   CASE WHEN jsonb_typeof(plan)='object' THEN plan ELSE '{}' END) e
   WHERE e.key IN ('rates','simulated','currency','channel','kind','profile','units','quantity','cadence','pricing')),'{}')
   || CASE WHEN plan->'quote' IS NULL THEN '{}' ELSE jsonb_build_object('quote',jsonb_strip_nulls(
     jsonb_build_object('channel',plan#>'{quote,channel}','kind',plan#>'{quote,kind}'))) END END
$$;

-- The final deletion is switched off. Trash, archive and restoring work, nothing in the trash is ever
-- removed, neither after the period nor by hand. Switching it on is a decision of its own and a new
-- migration: it replaces this function and gives everything already waiting a full new period
-- (UPDATE app.closure SET due_at=now+30 days WHERE state='scheduled'), because nobody was told a date.
CREATE FUNCTION app.erasure_open() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$;

-- NULL is open. The strictest row counts. A deleted website stays as a shell for its receipts and
-- must never return to a list, so erased counts too. erasing comes first, because the deletion of
-- the organization may also empty receipts of websites deleted before.
CREATE FUNCTION app.closure_state(w uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.state FROM app.workspace s JOIN app.closure c
   ON (c.kind,c.target) IN (('site',s.id::text),('customer',s.customer_id::text),('organization',s.organization_id::text))
 WHERE s.id=w ORDER BY array_position(ARRAY['erasing','erased','scheduled','archived'],c.state) LIMIT 1
$$;

-- What a supplier already has is paid. The worker may still fetch and store it after the website was
-- closed. It cannot begin anything new: open work is cancelled, schedules rest.
CREATE FUNCTION app.closure_delivers(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_worker' AND (
   EXISTS(SELECT FROM jobs.keyword_order o WHERE o.workspace_id=w AND o.sent_at IS NOT NULL AND o.settled_at IS NULL)
   OR EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.sent_at IS NOT NULL AND o.settled_at IS NULL)
   OR EXISTS(SELECT FROM data.visibility_run v WHERE v.workspace_id=w AND v.finished_at IS NULL)
   OR EXISTS(SELECT FROM data.visibility_exploration v WHERE v.workspace_id=w AND v.finished_at IS NULL)
   OR EXISTS(SELECT FROM jobs.visibility_batch b JOIN jobs.visibility_ask a ON a.run_id=b.id
     WHERE b.workspace_id=w AND b.state='running' AND a.state IN ('sending','ordered'))
   OR EXISTS(SELECT FROM jobs.local_volume_order o WHERE o.workspace_id=w AND o.sent_at IS NOT NULL AND o.settled_at IS NULL)
   OR EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND r.state='running'))
$$;

-- For data without a website. NULL is open, archived read only, anything else closed. A writer first
-- locks the row of the organization in the same transaction (FOR SHARE or app.lock_org).
CREATE FUNCTION app.organization_closure(team uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.state FROM app.closure c WHERE c.kind='organization' AND c.target=team::text
$$;

-- End of the period or NULL. app.account_open stays true meanwhile, so signing in still works.
CREATE FUNCTION app.person_closure(person text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.due_at FROM app.closure c WHERE c.kind='person' AND c.target=person AND c.state='scheduled'
$$;

-- Whoever starts something asks here. app.authority stays open for what a supplier already has, so
-- it alone would let a closed website or a scheduled account begin something new meanwhile.
CREATE FUNCTION app.closed_to(w uuid, person text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.closure_state(w) IS NOT NULL OR app.person_closure(person) IS NOT NULL
$$;

-- Open purchases and jobs are settled before anything disappears.
CREATE FUNCTION app.closure_blocks(kind text, target text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH sites AS (SELECT w.id FROM app.workspace w WHERE ($1,$2) IN
   (('site',w.id::text),('customer',w.customer_id::text),('organization',w.organization_id::text)))
 SELECT array_remove(ARRAY[
  CASE WHEN EXISTS(SELECT FROM app.site_transfer t WHERE (t.workspace_id IN (SELECT id FROM sites)
      OR ($1='organization' AND $2 IN (t.source::text,t.target::text)))
      AND t.expires_at>extract(epoch FROM statement_timestamp())*1000) THEN 'transfer' END,
  CASE WHEN EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id IN (SELECT id FROM sites)
        AND j.status IN ('queued','running','acceptance_unknown'))
    OR EXISTS(SELECT FROM jobs.agent_run r WHERE r.workspace_id IN (SELECT id FROM sites)
        AND (r.finished_at IS NULL OR r.settled_at IS NULL)) THEN 'jobs' END,
  CASE WHEN EXISTS(SELECT FROM jobs.keyword_order o WHERE o.workspace_id IN (SELECT id FROM sites)
        AND o.accepted_at IS NOT NULL AND o.settled_at IS NULL)
    OR EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id IN (SELECT id FROM sites)
        AND o.accepted_at IS NOT NULL AND o.settled_at IS NULL)
    OR EXISTS(SELECT FROM jobs.local_volume_order o WHERE o.workspace_id IN (SELECT id FROM sites)
        AND o.accepted_at IS NOT NULL AND o.settled_at IS NULL)
    -- An unresolved run through an own supplier account never gets an amount, so only a running one holds.
    OR EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id IN (SELECT id FROM sites) AND r.state='running')
    OR EXISTS(SELECT FROM jobs.company_brief b WHERE b.workspace_id IN (SELECT id FROM sites) AND b.settled_at IS NULL)
    OR EXISTS(SELECT FROM data.discovery_task d WHERE d.workspace_id IN (SELECT id FROM sites)
        AND (d.held_cents>0 OR d.state IN ('queued','running')))
    OR EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.workspace_id IN (SELECT id FROM sites)
        AND (b.state='running' OR b.rest_cents IS NOT NULL))
    OR EXISTS(SELECT FROM data.visibility_run v WHERE v.workspace_id IN (SELECT id FROM sites) AND v.finished_at IS NULL)
    OR EXISTS(SELECT FROM data.visibility_exploration v WHERE v.workspace_id IN (SELECT id FROM sites) AND v.finished_at IS NULL)
    OR EXISTS(SELECT FROM billing.hold h WHERE h.workspace_id IN (SELECT id FROM sites) AND NOT h.settled)
    OR EXISTS(SELECT FROM data.domain_check d WHERE d.state='running'
        AND (d.workspace_id IN (SELECT id FROM sites) OR ($1='organization' AND d.organization_id::text=$2)))
    OR EXISTS(SELECT FROM jobs.check_order o LEFT JOIN billing.check_hold h ON h.order_id=o.id AND NOT h.settled
        WHERE (o.state='accepted' OR h.order_id IS NOT NULL)
        AND (o.workspace_id IN (SELECT id FROM sites) OR ($1='organization' AND o.organization_id::text=$2)))
    OR ($1='organization' AND (billing.connect_undelivered($2::uuid)
        OR EXISTS(SELECT FROM billing.connect_order o WHERE o.organization_id::text=$2 AND o.state='open'))) THEN 'purchases' END,
  -- A payment under way or an open dispute.
  CASE WHEN $1='organization' AND EXISTS(SELECT FROM billing.checkout k WHERE k.organization_id::text=$2 AND (k.dispute='open'
      OR (k.paid_at IS NULL AND CASE WHEN k.provider='sample' THEN k.expires_at>extract(epoch FROM statement_timestamp())*1000
        ELSE NOT billing.payment_over(k,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) END)
      OR k.refund_hold IS NOT NULL
      OR (k.provider<>'sample' AND EXISTS(SELECT FROM billing.checkout_event v WHERE v.checkout_id=k.id AND v.status IN ('waiting','quarantined')))))
    THEN 'payment' END,
  CASE WHEN $1='organization' AND cardinality(billing.invoice_open($2::uuid))>0 THEN 'invoice' END,
  -- Purchased balance waits for a refund or for the decision of the operator about exactly this amount.
  -- Reservations, debts and differences in the book always hold. Gifts expire as announced.
  CASE WHEN $1='organization' AND EXISTS(SELECT FROM billing.wallet v CROSS JOIN LATERAL billing.reconciliation(v.organization_id,
        floor(extract(epoch FROM statement_timestamp())*1000)::bigint) r WHERE v.organization_id::text=$2
        AND ((r->>'reservedCents')::int<>0 OR (r->>'debtCents')::int<>0 OR r->>'matched' IS DISTINCT FROM 'true'
          OR ((r->>'paidCents')::int+(r->>'openingCents')::int<>0 AND NOT EXISTS(SELECT FROM app.closure c
            WHERE (c.kind,c.target)=($1,$2) AND c.released_cents=(r->>'paidCents')::int+(r->>'openingCents')::int)))) THEN 'balance' END,
  -- Own account: the operator stays, and every own organization is handed over or already deleted.
  CASE WHEN $1='person' AND EXISTS(SELECT FROM app.installation i WHERE i.operator_id=$2) THEN 'operator' END,
  CASE WHEN $1='person' AND EXISTS(SELECT FROM app.membership m WHERE m.user_id=$2 AND m.active AND m.role='owner') THEN 'owner' END
 ],NULL)
$$;

-- One call removes at most size rows of one table and stores the progress in the same
-- transaction. After an interruption the next call continues there.
CREATE FUNCTION app.erase_step(closure uuid, size integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.closure; r app.erasure_rule; match text; changes text; diff text; n bigint; stops text[];
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF size NOT BETWEEN 1 AND 20000 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM app.closure x WHERE x.id=closure FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN '{"state":"busy"}'; END IF;
 IF c.state='scheduled' THEN
   IF c.due_at>at_ms OR NOT app.erasure_open() THEN RETURN '{"state":"scheduled"}'; END IF;
   -- From a backup. It may have been restored later, so the period starts again.
   IF c.epoch IS DISTINCT FROM (SELECT i.epoch FROM app.installation i) THEN
     UPDATE app.closure x SET epoch=(SELECT i.epoch FROM app.installation i),due_at=at_ms+2592000000 WHERE x.id=c.id;
     RETURN '{"state":"scheduled"}';
   END IF;
   stops:=app.closure_blocks(c.kind,c.target);
   IF cardinality(stops)>0 THEN
     UPDATE app.closure x SET blocked=stops[1] WHERE x.id=c.id;
     RETURN jsonb_build_object('state','blocked','blocks',to_jsonb(stops));
   END IF;
   UPDATE app.closure x SET state='erasing',blocked=NULL WHERE x.id=c.id;
   IF c.kind='organization' THEN
     UPDATE billing.connect_grant g SET revoked_at=at_ms,ended='payer',held=NULL,held_at=NULL
       WHERE g.organization_id=c.target::uuid AND g.side='cloud' AND g.term=2 AND g.revoked_at IS NULL;
   END IF;
   -- Websites are entered only now, so none is missing that was closed separately meanwhile.
   INSERT INTO app.closure AS x(kind,target,organization_id,parent,state,actor,epoch,at,due_at)
     SELECT 'site',w.id::text,w.organization_id,c.id,'erasing',c.actor,c.epoch,at_ms,c.due_at FROM app.workspace w
     WHERE (c.kind,c.target) IN (('customer',w.customer_id::text),('organization',w.organization_id::text))
   ON CONFLICT(kind,target) DO UPDATE SET state='erasing',parent=excluded.parent,due_at=excluded.due_at,blocked=NULL
     WHERE x.state<>'erased';
 ELSIF c.state<>'erasing' THEN RETURN jsonb_build_object('state',c.state);
 END IF;
 -- Websites of a customer or an organization go first, each with its own row.
 IF EXISTS(SELECT FROM app.closure x WHERE x.parent=c.id AND x.state<>'erased') THEN RETURN '{"state":"children"}'; END IF;
 -- An account has no list of tables. It follows the deletion by the operator.
 IF c.kind='person' THEN
   PERFORM app.forget_person(c.target,c.target);
   PERFORM app.erase_finish(c);
   RETURN '{"state":"erased"}';
 END IF;
 LOOP
   SELECT * INTO r FROM app.erasure_rule u WHERE u.position>c.step AND (u.mode='erase' OR (u.mode='keep' AND u.redact<>'{}'))
     AND CASE c.kind WHEN 'site' THEN u.site WHEN 'organization' THEN u.organization END IS NOT NULL
     ORDER BY u.position LIMIT 1;
   IF NOT FOUND THEN
     -- Triggers can write new rows behind the cursor. Only a pass without a find is the end.
     IF c.pass_removed>0 THEN
       UPDATE app.closure x SET step=0,pass_removed=0 WHERE x.id=c.id;
       RETURN jsonb_build_object('state','erasing','removed',0);
     END IF;
     IF c.kind='organization' THEN
       stops:=billing.invoice_open(c.target::uuid);
       IF cardinality(stops)>0 THEN
         UPDATE app.closure x SET blocked='invoice' WHERE x.id=c.id;
         RETURN jsonb_build_object('state','blocked','blocks',jsonb_build_array('invoice'));
       END IF;
       PERFORM billing.invoice_close(c.target::uuid,at_ms);
     END IF;
     PERFORM app.erase_finish(c);
     RETURN jsonb_build_object('state','erased','removed',c.removed);
   END IF;
   match:=replace(CASE c.kind WHEN 'site' THEN r.site ELSE r.organization END,'$1','$1::uuid');
   IF r.mode='erase' THEN
     EXECUTE format('DELETE FROM %s d WHERE d.ctid=ANY(ARRAY(SELECT t.ctid FROM %s t WHERE %s LIMIT $2))',
       app.relation_name(r.relation),app.relation_name(r.relation),match) USING c.target,size;
   ELSE
     SELECT string_agg(format('%I=%s',e.key,e.value),','),string_agg(format('t.%I IS DISTINCT FROM (%s)',e.key,e.value),' OR ')
       INTO changes,diff FROM jsonb_each_text(r.redact) e;
     EXECUTE format('UPDATE %s t SET %s WHERE t.ctid=ANY(ARRAY(SELECT t.ctid FROM %s t WHERE (%s) AND (%s) LIMIT $2))',
       app.relation_name(r.relation),changes,app.relation_name(r.relation),match,diff) USING c.target,size;
   END IF;
   GET DIAGNOSTICS n=ROW_COUNT;
   IF n>0 THEN
     UPDATE app.closure x SET step=CASE WHEN n<size THEN r.position ELSE x.step END,removed=x.removed+n,pass_removed=x.pass_removed+n WHERE x.id=c.id;
     RETURN jsonb_build_object('state','erasing','relation',r.relation,'removed',n);
   END IF;
   c.step:=r.position;
   UPDATE app.closure x SET step=c.step WHERE x.id=c.id;
 END LOOP;
END $$;

CREATE FUNCTION app.relation_name(name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT format('%I.%I',split_part(name,'.',1),split_part(name,'.',2))
$$;

CREATE FUNCTION app.erase_finish(c app.closure) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF c.kind='site' THEN
   UPDATE app.workspace SET domain='deleted-'||id||'.invalid',origin=NULL,sample_title=NULL,sample_description=NULL,
     display_name=NULL,crawl=DEFAULT,offline=true,slug='deleted-'||id,overview_hidden='{}',revision=revision+1 WHERE id=c.target::uuid;
   DELETE FROM app.slug_history WHERE kind='workspace' AND workspace_id=c.target::uuid;
   -- An unnamed customer row belongs to this website only.
   DELETE FROM data.domain_profile p USING app.workspace w WHERE w.id=c.target::uuid AND p.customer_id=w.customer_id
     AND NOT EXISTS(SELECT FROM app.workspace o WHERE o.customer_id=w.customer_id AND o.id<>w.id AND o.domain NOT LIKE 'deleted-%');
 ELSIF c.kind='customer' THEN
   DELETE FROM app.assignment WHERE target=c.target::uuid;
   UPDATE app.customer SET name=NULL WHERE id=c.target::uuid;
 ELSIF c.kind='organization' THEN
   UPDATE app.customer SET name=NULL WHERE organization_id=c.target::uuid;
   UPDATE app.organization SET name='Gelöschte Organisation',slug='deleted-'||replace(left(id::text,23),'-',''),revision=revision+1 WHERE id=c.target::uuid;
   DELETE FROM app.slug_history WHERE organization_id=c.target::uuid;
   UPDATE app.closure SET state='erased',due_at=NULL,erased_at=at_ms,paused='{}' WHERE kind='customer' AND organization_id=c.target::uuid;
 END IF;
 INSERT INTO app.erasure(digest,erased_at)
   VALUES(encode(sha256(convert_to(c.kind||':'||c.target,'UTF8')),'hex'),at_ms) ON CONFLICT DO NOTHING;
 INSERT INTO app.system_event(at,event,actor,target)
   VALUES(at_ms,c.kind||'_erased',c.actor,CASE WHEN c.kind<>'person' THEN c.target::uuid END);
 UPDATE app.closure x SET state='erased',due_at=NULL,erased_at=at_ms,paused='{}',blocked=NULL WHERE x.id=c.id;
 PERFORM pg_notify('cf_changes','');
END $$;
-- The final deletion takes the content of a finished job. For every other change
-- the check of the HTTPS approval still applies.
CREATE OR REPLACE FUNCTION jobs.check_https_completion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.status='completed' AND app.closure_state(NEW.workspace_id)='erasing' AND NEW.input<@OLD.input
   AND (NEW.price,NEW.owner_verified_at,NEW.https_approval_id,NEW.public_https_approval_id)
     IS NOT DISTINCT FROM (OLD.price,OLD.owner_verified_at,OLD.https_approval_id,OLD.public_https_approval_id)
 THEN RETURN NULL; END IF;
 IF NOT jobs.target_allowed(NEW.id) THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;

-- Three more guards refuse every change of a proof. The final deletion may remove
-- exactly the address or the fingerprint of the questions, nothing else.
DO $$
DECLARE g record; before text; after text;
BEGIN
 FOR g IN SELECT * FROM (VALUES
   ('app.protect_https_approval()','origin','https://deleted.example'),
   ('app.protect_public_https()','origin','https://deleted.example'),
   ('data.capture_visibility_query()','query_hash',NULL)) v(name,field,value)
 LOOP
   before:=pg_get_functiondef(g.name::regprocedure);
   after:=regexp_replace(before,E'\nBEGIN\n',format(E'\nBEGIN\n IF TG_OP=''UPDATE'' AND NEW.%I IS NOT DISTINCT FROM %L AND to_jsonb(OLD)-%L=to_jsonb(NEW)-%L\n   AND app.closure_state(OLD.workspace_id)=''erasing'' THEN RETURN NEW; END IF;\n',g.field,g.value,g.field,g.field));
   IF after=before THEN RAISE EXCEPTION '% changed',g.name; END IF;
   EXECUTE after;
 END LOOP;
END $$;

-- Changes existing functions. Stops if one of them looks different by now.
DO $$
DECLARE step jsonb; target regprocedure; source text; part text; first integer; last integer;
 steps constant jsonb:=jsonb_build_array(
  -- One place closes everything. Archived websites stay readable, scheduled ones leave every list and every access.
  jsonb_build_array('app.authority(text,uuid)',$a$AND NOT app.transfer_pending(w.id)$a$,
   $b$AND NOT app.transfer_pending(w.id) AND (app.closure_state(w.id) IS NULL OR app.closure_delivers(w.id))$b$),
  jsonb_build_array('app.authority(text,uuid)',$a$AND app.account_open(subject)$a$,
   $b$AND app.account_open(subject) AND (app.person_closure(subject) IS NULL OR app.closure_delivers(w.id))
   AND (coalesce(app.closure_state(w.id),'archived')='archived' OR app.closure_delivers(w.id))$b$),
  -- During the period of an account no session and no key is valid. Only app.closure_actor() still sees it.
  jsonb_build_array('app.identity()',$a$AND app.account_open(s."userId")$a$,$b$AND app.account_open(s."userId") AND app.person_closure(s."userId") IS NULL$b$),
  jsonb_build_array('app.identity()',$a$AND app.account_open(g.user_id)$a$,$b$AND app.account_open(g.user_id) AND app.person_closure(g.user_id) IS NULL$b$),
  jsonb_build_array('app.identity()',$a$AND app.account_open(m.user_id)$a$,$b$AND app.account_open(m.user_id) AND app.person_closure(m.user_id) IS NULL$b$),
  -- A scheduled organization leaves the switcher and all pages, an archived one stays readable.
  jsonb_build_array('app.org_info(uuid)',$a$AND o.id=team$a$,$b$AND o.id=team AND coalesce(app.organization_closure(o.id),'archived')='archived'$b$),
  jsonb_build_array('app.directory()',$a$WHERE m.user_id=p.actor AND m.active AND i.enabled$a$,
   $b$WHERE m.user_id=p.actor AND m.active AND i.enabled AND coalesce(app.organization_closure(o.id),'archived')='archived'$b$),
  jsonb_build_array('app.org_view(uuid)',$a$FROM app.customer c WHERE c.organization_id=team AND c.name IS NOT NULL$a$,
   $b$FROM app.customer c WHERE c.organization_id=team AND c.name IS NOT NULL
    AND NOT EXISTS(SELECT FROM app.closure x WHERE x.kind='customer' AND x.target=c.id::text)$b$),
  -- Public links are closed as long as the website is, and work again afterwards.
  jsonb_build_array('app.public_report_lookup(text)',$a$AND l.revoked_at IS NULL$a$,$b$AND l.revoked_at IS NULL AND app.closure_state(l.workspace_id) IS NULL$b$),
  -- Closed websites do not count for the limit. The same domain is offered for restoring.
  jsonb_build_array('app.organization_command(uuid,text,integer,jsonb)',$a$IF FOUND THEN RETURN result||$a$,
   $b$IF EXISTS(SELECT FROM app.workspace WHERE organization_id=team AND domain=host AND app.closure_state(id) IS NOT NULL)
    THEN RETURN jsonb_build_object('error','closed','workspaceId',(SELECT id FROM app.workspace
      WHERE organization_id=team AND domain=host AND app.closure_state(id) IS NOT NULL LIMIT 1)); END IF;
  IF entity IS NOT NULL THEN RETURN result||$b$),
  jsonb_build_array('app.organization_command(uuid,text,integer,jsonb)',$a$(SELECT count(*) FROM app.workspace WHERE organization_id=team)$a$,
   $b$(SELECT count(*) FROM app.workspace WHERE organization_id=team AND app.closure_state(id) IS NULL)$b$),
  jsonb_build_array('app.transfer_blocks(app.workspace,uuid,text)',$a$(SELECT count(*) FROM app.workspace WHERE organization_id=destination)$a$,
   $b$(SELECT count(*) FROM app.workspace WHERE organization_id=destination AND app.closure_state(id) IS NULL)$b$),
  -- A closed website is restored first, then transferred.
  jsonb_build_array('app.site_transfer_change(uuid,text,integer,jsonb,text)',$a$WHERE id=w AND organization_id=team)$a$,
   $b$WHERE id=w AND organization_id=team AND app.closure_state(id) IS NULL)$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
  target:=(step->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,step->>1; END IF;
  EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
 -- The deletion by the operator and by the person remove the same.
 source:=pg_get_functiondef('app.operator_delete(text,integer,text,text)'::regprocedure);
 first:=strpos(source,' PERFORM app.end_access(person);');
 last:=strpos(source,' PERFORM app.operator_note(gen_random_uuid(),''delete''');
 IF first=0 OR last<first THEN RAISE EXCEPTION 'Unexpected definition of app.operator_delete'; END IF;
 part:=substr(source,first,last-first);
 IF md5(part)<>'5a9c0ffb236398053ebabcdbdfde2db3' THEN RAISE EXCEPTION 'app.operator_delete changed'; END IF;
 EXECUTE 'CREATE FUNCTION app.forget_person(person text,who text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
DECLARE s app.account_state; mail text; teams uuid[]; team uuid;
 gone constant text:=''Gelöschtes Konto''; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 teams:=ARRAY(SELECT organization_id FROM app.membership WHERE user_id=person AND active ORDER BY organization_id);
 PERFORM FROM app.organization WHERE id=ANY(teams) ORDER BY id FOR UPDATE;
 s:=app.operator_target(person);
 IF s.user_id IS NULL THEN RETURN false; END IF;
 SELECT lower(u.email) INTO STRICT mail FROM auth."user" u WHERE u.id=person;
'||part||' DELETE FROM billing.connect_ticket t WHERE t.approver=person;
 DELETE FROM app.repository_invite v WHERE v.issuer=person;
 DELETE FROM app.repository_confirmation v WHERE v.person=forget_person.person;
 RETURN true;
END $body$';
 EXECUTE replace(source,part,E' PERFORM app.forget_person(person,who);\n');
END $$;

-- Everything that begins something for a website or in the name of a person. Unsent orders end like
-- after any other loss of access, their reservation is free again.
DO $$
DECLARE step jsonb; target regprocedure; source text;
 steps constant jsonb:=jsonb_build_array(
  jsonb_build_array('jobs.buyer_may_spend(uuid,uuid,uuid,text,integer)',$a$ SELECT NOT EXISTS($a$,
   $b$ SELECT NOT app.closed_to(w,buyer) AND NOT EXISTS($b$),
  jsonb_build_array('jobs.market_allowed(jobs.market_order)',$a$IF j.session_hash='schedule' THEN$a$,
   $b$IF j.sent_at IS NULL AND app.closed_to(j.workspace_id,j.actor) THEN RETURN false; END IF;
 IF j.session_hash='schedule' THEN$b$),
  jsonb_build_array('jobs.claim_automation_slot(uuid,bigint,jsonb)',$a$IF NOT FOUND OR NOT auth_rec.writable OR$a$,
   $b$IF NOT FOUND OR app.closed_to(s.workspace_id,s.created_by) OR NOT auth_rec.writable OR$b$),
  jsonb_build_array('jobs.spawn_recheck(uuid,uuid,uuid,integer,jsonb)',$a$IF NOT FOUND OR (q->>'workspaceId'=w::text$a$,
   $b$IF NOT FOUND OR app.closed_to(w,o.actor) OR (q->>'workspaceId'=w::text$b$),
  jsonb_build_array('jobs.area_denial(jobs.area_schedule,jsonb,bigint)',$a$OR c.approval_hash IS NULL OR$a$,
   $b$OR c.approval_hash IS NULL OR app.closed_to(c.workspace_id,c.actor) OR$b$),
  jsonb_build_array('data.discovery_record_intent(uuid,uuid,integer,integer,numeric)',$a$IF EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i WHERE o.id=t.organization_id$a$,
   $b$IF app.closed_to(t.workspace_id,t.actor) OR EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i WHERE o.id=t.organization_id$b$),
  -- Questions already asked are still answered. No further one is sent.
  jsonb_build_array('jobs.visibility_batch_stop(jobs.visibility_batch)',$a$WHEN NOT jobs.visibility_site_open(b.workspace_id) THEN 'closed'$a$,
   $b$WHEN NOT jobs.visibility_site_open(b.workspace_id) OR app.closure_state(b.workspace_id) IS NOT NULL THEN 'closed'
   WHEN app.person_closure(b.actor) IS NOT NULL THEN 'permission'$b$),
  jsonb_build_array('jobs.schedule_block(app.agent,uuid)',$a$ IF NOT EXISTS(SELECT FROM app.membership m JOIN LATERAL$a$,
   $b$ IF app.closed_to(w,s.approved_by) OR NOT EXISTS(SELECT FROM app.membership m JOIN LATERAL$b$),
  jsonb_build_array('data.change_local_business(uuid,jsonb)',$a$PERFORM app.lock_module(w,'keywords');$a$,
   $b$PERFORM app.lock_module(w,'keywords');
 IF app.closure_state(w) IS NOT NULL THEN RAISE insufficient_privilege; END IF;$b$),
  -- The link for a customer has no session. It rests as long as the website is closed.
  jsonb_build_array('app.open_github_invite(text)',$a$AND app.org_stamp(m)=v.issuer_stamp$a$,
   $b$AND app.org_stamp(m)=v.issuer_stamp AND app.closure_state(s.id) IS NULL$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
  target:=(step->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,step->>1; END IF;
  EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
END $$;

-- Every command of an organization goes through app.lock_org. Nothing changes in a closed one.
-- Archiving and restoring themselves take app.lock_team.
ALTER FUNCTION app.lock_org(uuid,text,integer) RENAME TO lock_team;
CREATE FUNCTION app.lock_org(team uuid,expected text,version integer) RETURNS app.membership
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=app.lock_team(team,expected,version);
BEGIN
 IF app.organization_closure(team) IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 RETURN m;
END $$;

-- Nothing new begins in a closed customer or organization.
CREATE FUNCTION app.open_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM app.closure c WHERE (c.kind,c.target) IN
   (('customer',NEW.customer_id::text),('organization',NEW.organization_id::text))) THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER open_parent BEFORE INSERT OR UPDATE OF customer_id,organization_id ON app.workspace
 FOR EACH ROW EXECUTE FUNCTION app.open_parent();

REVOKE ALL ON FUNCTION app.closure_state(uuid),app.closure_delivers(uuid),app.organization_closure(uuid),app.person_closure(text),
 app.erasure_open(),app.closed_to(uuid,text),
 app.closure_blocks(text,text),app.erase_step(uuid,integer),app.erase_finish(app.closure),app.relation_name(text),app.redacted(jsonb),
 app.forget_person(text,text),app.lock_team(uuid,text,integer),app.lock_org(uuid,text,integer),app.open_parent() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.erase_step(uuid,integer) TO cf_worker;
