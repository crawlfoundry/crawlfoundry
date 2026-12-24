-- What a check bought stays readable and paid on the website that takes it over
-- (docs/domain-checks.md). Until now the copy knew nothing of its purchase.

-- The receipt of one copied page. It names the order that paid for it and holds no amount,
-- the book stays with the order. It outlives the check and leaves with the document.
CREATE TABLE jobs.check_adoption (
 workspace_id uuid NOT NULL,
 document_id uuid NOT NULL,
 -- For whom it was taken over. A website that moves on loses the right to read it, as it
 -- does with its own orders.
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 -- The page belongs to one of both: bought by a check, or by a website of the organization
 -- whose list the check opened with.
 check_order uuid REFERENCES jobs.check_order(id),
 market_order uuid REFERENCES jobs.market_order(id),
 -- The check it came from. All pages of one module with the same value are one list.
 delivery uuid NOT NULL,
 module text NOT NULL,
 page integer NOT NULL,
 CONSTRAINT check_adoption_pk PRIMARY KEY (workspace_id,document_id),
 -- Written before the document, because the guard of the document asks for it.
 CONSTRAINT check_adoption_document FOREIGN KEY (workspace_id,document_id)
   REFERENCES data.document(workspace_id,id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
 CONSTRAINT check_adoption_bound CHECK (num_nonnulls(check_order,market_order)=1
   AND page BETWEEN 1 AND 1000 AND module ~ '^[a-zA-Z]{1,40}$')
);
ALTER TABLE jobs.check_adoption ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.check_adoption FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.check_adoption TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.check_adoption FROM PUBLIC,cf_app,cf_worker;

-- Pages of one list. Null for everything a website bought itself.
ALTER TABLE data.domain_observation ADD COLUMN delivery uuid;
ALTER TABLE data.domain_observation ADD COLUMN page integer;
CREATE INDEX domain_observation_delivery ON data.domain_observation(workspace_id,delivery,module) WHERE delivery IS NOT NULL;

-- Whether a settled order of a website allows this use of its values. Moved out of
-- billing.market_permitted without a change, so both proofs ask the same.
CREATE FUNCTION billing.market_receipt(j jobs.market_order,w uuid,channel text,target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(j.state='complete' AND j.plan->>'scope'=j.scope_key AND j.plan#>>'{selection,kind}'=j.kind
   AND j.receipt->>'id'=j.id::text AND j.settled_at IS NOT NULL
   AND ((j.plan->'simulated'='true'::jsonb AND NOT (j.plan ? 'pricing'))
     OR (j.plan->'simulated'='false'::jsonb AND j.plan ? 'pricing' AND j.receipt ?& ARRAY['taskId','externalUsd']
       AND (j.receipt->>'chargedCents'=j.charged::text OR (j.plan ? 'wallet' AND j.charged=0))
       AND billing.supplier_permitted(j.organization_id,w,j.epoch,j.scope_key,j.kind,channel,target))),false)
$$;

-- The same question for a page taken over from a check: this organization, this customer,
-- this website, and the agreement for the account that bought it. The use and the recipient
-- are $3 and $4: jobs.check_order has a column channel, which would win over the parameter.
CREATE FUNCTION billing.adoption_permitted(w uuid,doc uuid,channel text,target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM jobs.check_adoption r
   JOIN app.workspace s ON s.id=r.workspace_id AND s.organization_id=r.organization_id AND s.customer_id=r.customer_id
   LEFT JOIN jobs.check_order o ON o.id=r.check_order AND o.organization_id=r.organization_id
   LEFT JOIN jobs.market_order j ON j.id=r.market_order AND j.organization_id=r.organization_id
   WHERE r.workspace_id=w AND r.document_id=doc AND CASE
     WHEN o.id IS NOT NULL THEN o.kind='links' AND o.state='settled'
       AND EXISTS(SELECT FROM jobs.check_call k WHERE k.order_id=o.id AND k.module=r.module AND k.step=r.page AND k.state='stored')
       AND (o.simulated OR billing.supplier_permitted(r.organization_id,w,o.epoch,o.scope_key,billing.check_product(o.kind),$3,$4))
     -- Values of another website also need the agreement to be used again here.
     WHEN j.id IS NOT NULL THEN billing.market_receipt(j,w,$3,$4)
       AND (j.workspace_id=w OR billing.market_receipt(j,j.workspace_id,'reuse',w))
     ELSE false END)
$$;

-- As in purchase_wallet_market.sql, with the second proof at the end.
CREATE OR REPLACE FUNCTION billing.market_permitted(w uuid,doc uuid,channel text,recipient uuid DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; customer uuid; target uuid:=recipient; mode text; purchased boolean; j jobs.market_order;
BEGIN
 SELECT s.organization_id,s.customer_id,app.service_mode() INTO team,customer,mode
 FROM app.workspace s WHERE s.id=w AND app.ready();
 IF NOT FOUND OR mode IS NULL THEN RETURN false; END IF;
 -- A compacted local observation is still the owner's own analysis. The
 -- authorized session and workspace are checked before this exception.
 IF channel='app' AND mode IN ('selfhost','connect-local') THEN
   RETURN coalesce(session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.permits(w,false),false);
 END IF;
 IF doc IS NULL THEN RETURN false; END IF;
 SELECT d.body->>'delivery'='purchase' INTO purchased FROM data.document d WHERE d.workspace_id=w AND d.id=doc;
 IF NOT FOUND THEN RETURN false; END IF;
 IF purchased IS NOT TRUE THEN
   RETURN NOT EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.document_id=doc);
 END IF;
 IF channel='app' THEN
   IF (session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
       AND app.permits(w,false)) IS NOT TRUE THEN RETURN false; END IF;
   target:=w;
 ELSIF channel IN ('api','mcp') THEN
   SELECT g.id INTO target FROM app.identity() a JOIN app.access_grant g ON a.binding='grant:'||g.id::text
    JOIN app.market_reader r ON r.grant_id=g.id
   WHERE a.granted_site=w AND a.granted_org=team AND g.kind=channel;
   IF NOT FOUND OR (recipient IS NOT NULL AND recipient<>target) THEN RETURN false; END IF;
 ELSIF channel NOT IN ('report','export','reuse') OR channel IS NULL THEN RETURN false;
 END IF;
 FOR j IN SELECT * FROM jobs.market_order o WHERE o.workspace_id=w AND o.document_id=doc LOOP
   IF (j.organization_id=team AND j.customer_id=customer AND billing.market_receipt(j,w,channel,target)) IS NOT TRUE
   THEN RETURN false; END IF;
 END LOOP;
 IF FOUND THEN RETURN true; END IF;
 RETURN billing.adoption_permitted(w,doc,channel,target);
END $$;

-- As in domain_profile.sql. A page taken over keeps its place in the list and whether it was
-- played. Its amount stays with the check, otherwise it would count twice.
CREATE OR REPLACE FUNCTION data.domain_costs(oid uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.domain_observation o SET order_id=x.first_order,orders=x.n,charged_cents=x.charged,
   external_usd=x.usd,row_limit=x.row_limit,simulated=x.simulated
 FROM (
   SELECT (array_agg(j.id ORDER BY j.accepted_at,j.id))[1] AS first_order,count(*)::integer AS n,
     coalesce(sum(j.charged),0)::integer AS charged,
     sum(CASE WHEN j.receipt->>'externalUsd' ~ '^\d{1,9}(\.\d{1,12})?$' THEN (j.receipt->>'externalUsd')::numeric END) AS usd,
     max(CASE WHEN j.plan->>'rows' ~ '^\d{1,6}$' THEN (j.plan->>'rows')::integer END) AS row_limit,
     bool_or(j.plan->'simulated'='true'::jsonb) AS simulated
   FROM data.domain_observation y
   JOIN jobs.market_order j ON j.workspace_id=y.workspace_id AND j.document_id=y.document_id AND j.state='complete'
   WHERE y.id=oid
 ) x WHERE o.id=oid AND x.n>0;
 UPDATE data.domain_observation o SET delivery=r.delivery,page=r.page,
   simulated=coalesce(c.simulated,j.plan->'simulated'='true'::jsonb)
 FROM jobs.check_adoption r LEFT JOIN jobs.check_order c ON c.id=r.check_order LEFT JOIN jobs.market_order j ON j.id=r.market_order
 WHERE o.id=oid AND r.workspace_id=o.workspace_id AND r.document_id=o.document_id;
$$;

-- As in domain_states.sql and market_channels.sql. A list taken over counts with all its
-- pages and answers with the first one. Its receipt stands for the order of the website.
CREATE OR REPLACE FUNCTION jobs.reusable_market(w uuid,terms jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH q AS (
   SELECT terms->'report' AS report,(terms->>'rows')::integer AS wanted,lower(terms#>>'{selection,domain}') AS target,
     CASE WHEN terms ? 'report' THEN terms#>>'{report,type}'
       WHEN terms#>>'{selection,kind}'='marketLinks' THEN 'links' ELSE 'ranked' END AS module,
     data.domain_market('domainSnapshot',jsonb_build_object('market',terms#>'{selection,market}')) AS market,
     CASE WHEN jsonb_typeof(terms#>'{report,domains}')='array'
       THEN ARRAY(SELECT jsonb_array_elements_text(terms#>'{report,domains}')) END AS domains,
     coalesce(terms->'sameDay'='true'::jsonb,false) AS same_day,terms ? 'pricing' AS direct,
     -- The reference day is today, or the end of an earlier requested period.
     least(to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD'),
       coalesce(terms#>>'{selection,to}','9999-12-31')) AS today
 ), k AS (
   SELECT q.*,a.organization_id,a.customer_id,
     data.rank_is_own(data.rank_host('https://'||q.target),data.rank_host('https://'||a.domain))
       OR data.rank_is_own(data.rank_host('https://'||a.domain),data.rank_host('https://'||q.target)) AS own
   FROM q JOIN app.workspace a ON a.id=w
 )
 SELECT o.document_id FROM k
 JOIN data.domain_profile p ON p.organization_id=k.organization_id AND p.customer_id=k.customer_id AND p.domain=k.target
 JOIN data.domain_observation o ON o.profile_id=p.id AND o.module=k.module
 JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=k.organization_id AND s.customer_id=k.customer_id
 JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
 CROSS JOIN LATERAL (
   SELECT CASE WHEN o.delivery IS NULL THEN o.rows ELSE (SELECT sum(x.rows) FROM data.domain_observation x
     WHERE x.workspace_id=o.workspace_id AND x.delivery=o.delivery AND x.module=o.module
       AND x.erased_at IS NULL AND x.compacted_at IS NULL) END AS rows) held
 WHERE o.erased_at IS NULL AND ((o.workspace_id=w AND session_user IN ('cf_worker','cf_migrate')) OR data.market_source(w,o))
   AND o.compacted_at IS NULL AND coalesce(o.page,1)=1
   AND CASE WHEN k.module='links' THEN (k.direct AND o.market_key='global') OR (NOT k.direct AND o.market_key IN (k.market,'global'))
     WHEN data.domain_feature(k.module)='backlinks' THEN o.market_key='global'
     ELSE o.market_key=k.market END
   AND o.rival IS NOT DISTINCT FROM k.report->>'rival'
   AND o.domains IS NOT DISTINCT FROM k.domains
   AND o.observed_day<=k.today
   AND CASE WHEN k.same_day THEN o.observed_day=k.today ELSE data.domain_fresh(o.module,k.own,o.observed_day,k.today) END
   -- Enough rows: delivered, complete, or bought with at least the wanted quantity.
   -- A copy of the same day always counts, whatever its rows or partial flag.
   AND (k.same_day OR held.rows>=k.wanted OR (NOT o.partial AND coalesce(o.total,o.rows)<=o.rows)
     OR (o.delivery IS NOT NULL AND held.rows>=o.total)
     OR (o.row_limit>=k.wanted AND (k.report IS NULL OR NOT o.partial))
     OR (k.report IS NULL AND o.source='library'))
   AND CASE WHEN k.report IS NOT NULL OR (k.module='links' AND k.direct) THEN o.source='purchase' AND CASE
       -- A played list never stands in for a bought one, nor the other way round.
       WHEN o.delivery IS NOT NULL THEN o.simulated IS NOT DISTINCT FROM (NOT k.direct)
         AND coalesce(terms->'simulated'='true'::jsonb,false)=(NOT k.direct) AND coalesce(k.report-'type','{}')='{}'
       ELSE EXISTS(SELECT FROM jobs.market_order j WHERE j.workspace_id=o.workspace_id AND j.document_id=o.document_id
         AND j.organization_id=k.organization_id AND j.customer_id=k.customer_id
         AND (j.plan ? 'pricing')=k.direct
         AND (k.report IS NULL OR (j.plan->'report' IS NOT DISTINCT FROM k.report AND j.plan->'simulated'=terms->'simulated'))) END
     ELSE true END
 ORDER BY o.observed_day DESC,(o.workspace_id=w) DESC,o.fetched_at DESC,o.document_id LIMIT 1
$$;

-- As in domain_checks.sql, but the guard of a document asks for the receipt of the page too.
CREATE OR REPLACE FUNCTION data.adopted_page(w uuid,h text,payload jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace s JOIN data.domain_check c ON c.organization_id=s.organization_id AND c.kind='links'
   JOIN data.domain_check_page p ON p.check_id=c.id AND p.module<>'lostLinks'
   JOIN jobs.check_adoption r ON r.workspace_id=w AND r.delivery=c.id AND r.module=p.module AND r.page=p.page
     AND r.organization_id=s.organization_id AND r.customer_id=s.customer_id
   WHERE s.id=w AND h=encode(sha256(convert_to('check:'||c.id||':'||p.module||':'||p.page||':'||w,'UTF8')),'hex') AND p.body=payload)
$$;

-- As in domain_checks.sql. A check opens with the first page of a longer list only, the
-- purchase continues behind it.
CREATE OR REPLACE FUNCTION data.website_delivery(team uuid,target text,wanted text,sim boolean)
RETURNS TABLE(body jsonb,day text,rows integer,total integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.body,o.observed_day,o.rows,o.total
 FROM data.check_member(team,'links',false) m
 JOIN app.sites() a ON m.user_id IS NOT NULL AND a.org=team
 JOIN data.domain_observation o ON o.workspace_id=a.site AND o.module=wanted
 JOIN data.domain_profile p ON p.id=o.profile_id AND p.organization_id=team AND p.domain=target
 JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
 WHERE data.domain_feature(wanted)='backlinks' AND o.market_key='global' AND o.rival IS NULL AND o.domains IS NULL
   AND o.source='purchase' AND o.simulated=sim AND o.erased_at IS NULL AND o.compacted_at IS NULL AND o.rows<=1000
   AND coalesce(o.page,1)=1 AND data.check_fresh('links',wanted,o.observed_day)
 ORDER BY o.rows DESC,o.observed_day DESC,o.document_id LIMIT 1
$$;

-- The order that paid for a page of a check. A page that came from a website was paid
-- there. That order is found by the identical content, the check never names the website.
CREATE FUNCTION jobs.page_order(c data.domain_check,p data.domain_check_page) RETURNS TABLE(check_order uuid,market_order uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT * FROM (
   (SELECT o.id AS check_order,NULL::uuid AS market_order FROM jobs.check_order o JOIN jobs.check_call k ON k.order_id=o.id
    WHERE p.origin='purchase' AND o.check_id=c.id AND o.organization_id=c.organization_id AND o.kind='links' AND o.state='settled'
      AND k.module=p.module AND k.step=p.page AND k.state='stored' ORDER BY o.settled_at,o.id LIMIT 1)
   UNION ALL
   (SELECT r.check_order,coalesce(r.market_order,j.id)
    FROM data.domain_profile f JOIN data.domain_observation x ON x.profile_id=f.id AND x.module=p.module
      AND x.observed_day=p.observed_day AND x.rows=p.rows AND x.source='purchase' AND coalesce(x.page,1)=p.page
    JOIN app.workspace s ON s.id=x.workspace_id AND s.organization_id=c.organization_id
    JOIN data.document d ON d.workspace_id=x.workspace_id AND d.id=x.document_id AND d.body=p.body
    LEFT JOIN jobs.check_adoption r ON r.workspace_id=x.workspace_id AND r.document_id=x.document_id AND r.organization_id=c.organization_id
    LEFT JOIN jobs.market_order j ON j.workspace_id=x.workspace_id AND j.document_id=x.document_id AND j.organization_id=c.organization_id
      AND j.state='complete' AND j.settled_at IS NOT NULL
    WHERE p.origin='website' AND f.organization_id=c.organization_id AND f.domain=c.domain
      AND (r.document_id IS NOT NULL OR j.id IS NOT NULL)
    ORDER BY j.settled_at NULLS LAST,j.id,r.document_id LIMIT 1)) found
$$;

-- As in domain_checks.sql, with a receipt for every page and an answer that names what stayed
-- behind: erased by a person there, without a receipt, no longer stored, or lost links, which a
-- website keeps only as a state of its own links. Null when the person cannot see the check,
-- false while it runs.
DROP FUNCTION data.adopt_check(uuid,integer,uuid);
CREATE FUNCTION data.adopt_check(team uuid,n integer,w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check; p data.domain_check_page; paid record; doc uuid; h text; client uuid; why text;
 copied integer:=0; present integer:=0; missing jsonb:='[]'; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'backlinks');
 SELECT * INTO c FROM data.domain_check WHERE organization_id=team AND number=n FOR SHARE;
 IF NOT FOUND OR data.check_visible(c) IS NOT TRUE THEN RETURN NULL; END IF;
 IF c.kind<>'links' OR (data.check_member(team,'links',true)).user_id IS NULL OR NOT EXISTS(SELECT FROM app.sites() a
     WHERE a.site=w AND a.org=team AND a.binding='user:'||a.actor AND a.writable) THEN RAISE insufficient_privilege; END IF;
 IF c.state='running' THEN RETURN 'false'::jsonb; END IF;
 SELECT s.customer_id INTO STRICT client FROM app.workspace s WHERE s.id=w AND s.organization_id=team;
 FOR p IN SELECT * FROM data.domain_check_page x WHERE x.check_id=c.id ORDER BY x.module,x.page LOOP
   h:=encode(sha256(convert_to('check:'||c.id||':'||p.module||':'||p.page||':'||w,'UTF8')),'hex');
   doc:=overlay(overlay(left(encode(sha256(convert_to('market-library/v1/'||h,'UTF8')),'hex'),32) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid;
   why:=CASE WHEN p.module='lostLinks' THEN 'lost' WHEN p.body IS NULL THEN 'expired'
     -- What a person erased there does not come back.
     WHEN EXISTS(SELECT FROM app.erasure WHERE digest=encode(sha256(convert_to('document:'||w||':'||doc,'UTF8')),'hex')) THEN 'erased' END;
   IF why IS NULL THEN
     SELECT * INTO paid FROM jobs.page_order(c,p);
     IF NOT FOUND THEN why:='unproven'; END IF;
   END IF;
   IF why IS NOT NULL THEN
     missing:=missing||jsonb_build_object('module',p.module,'reason',why,'rows',p.rows);
     CONTINUE;
   END IF;
   -- A website that changed its customer since takes the list over once more, for the new one.
   INSERT INTO jobs.check_adoption AS r(workspace_id,document_id,organization_id,customer_id,check_order,market_order,delivery,module,page)
   VALUES(w,doc,team,client,paid.check_order,paid.market_order,c.id,p.module,p.page)
   ON CONFLICT ON CONSTRAINT check_adoption_pk DO UPDATE SET customer_id=excluded.customer_id
     WHERE r.customer_id<>excluded.customer_id;
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(w,doc,p.body->>'kind',(p.body->>'source')||' · '||(p.body->>'date'),p.body,at_ms,at_ms,h) ON CONFLICT (workspace_id,id) DO NOTHING;
   IF FOUND THEN copied:=copied+1; ELSE present:=present+1; END IF;
 END LOOP;
 IF copied>0 THEN PERFORM app.changed(w); END IF;
 RETURN jsonb_build_object('copied',copied,'present',present,'missing',(
   SELECT coalesce(jsonb_agg(jsonb_build_object('module',m.module,'reason',m.reason,'rows',m.rows) ORDER BY m.module,m.reason),'[]'::jsonb)
   FROM (SELECT x->>'module' AS module,x->>'reason' AS reason,sum((x->>'rows')::integer) AS rows FROM jsonb_array_elements(missing) x GROUP BY 1,2) m));
END $$;

REVOKE ALL ON FUNCTION billing.market_receipt(jobs.market_order,uuid,text,uuid),billing.adoption_permitted(uuid,uuid,text,uuid),
 jobs.page_order(data.domain_check,data.domain_check_page),data.adopt_check(uuid,integer,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.adopt_check(uuid,integer,uuid) TO cf_app;
