-- Receipts for lists that websites took over before receipts existed (docs/domain-checks.md).
-- The copy carries a fingerprint of its check, page and website that only data.adopt_check
-- writes. Whoever paid is found from there. Repeating this file changes nothing.

-- Every order that could have paid for a page of a check. jobs.page_order takes the oldest
-- settled one, as in domain_adoptions.sql. A receipt written afterwards needs a single one.
CREATE OR REPLACE FUNCTION jobs.page_orders(c data.domain_check,p data.domain_check_page)
RETURNS TABLE(check_order uuid,market_order uuid,settled boolean,paid_at bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.id,NULL::uuid,o.state='settled',o.settled_at FROM jobs.check_order o JOIN jobs.check_call k ON k.order_id=o.id
 WHERE p.origin='purchase' AND o.check_id=c.id AND o.organization_id=c.organization_id AND o.kind='links'
   AND o.state IN ('accepted','settled') AND k.module=p.module AND k.step=p.page AND k.state='stored'
 UNION ALL
 SELECT r.check_order,coalesce(r.market_order,j.id),true,j.settled_at
 FROM data.domain_profile f JOIN data.domain_observation x ON x.profile_id=f.id AND x.module=p.module
   AND x.observed_day=p.observed_day AND x.rows=p.rows AND x.source='purchase' AND coalesce(x.page,1)=p.page
 JOIN app.workspace s ON s.id=x.workspace_id AND s.organization_id=c.organization_id
 JOIN data.document d ON d.workspace_id=x.workspace_id AND d.id=x.document_id AND d.body=p.body
 LEFT JOIN jobs.check_adoption r ON r.workspace_id=x.workspace_id AND r.document_id=x.document_id AND r.organization_id=c.organization_id
 LEFT JOIN jobs.market_order j ON j.workspace_id=x.workspace_id AND j.document_id=x.document_id AND j.organization_id=c.organization_id
   AND j.state='complete' AND j.settled_at IS NOT NULL
 WHERE p.origin='website' AND f.organization_id=c.organization_id AND f.domain=c.domain
   AND (r.document_id IS NOT NULL OR j.id IS NOT NULL)
$$;
CREATE OR REPLACE FUNCTION jobs.page_order(c data.domain_check,p data.domain_check_page) RETURNS TABLE(check_order uuid,market_order uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT f.check_order,f.market_order FROM jobs.page_orders(c,p) f WHERE f.settled
 ORDER BY f.paid_at NULLS LAST,coalesce(f.check_order,f.market_order) LIMIT 1
$$;

-- A receipt normally comes before its document. For a copy that is already there the saved
-- observation learns its place in the list now. The merged lists of the domain follow with
-- the next maintenance, once for all pages.
CREATE OR REPLACE FUNCTION jobs.adoption_added() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE o record;
BEGIN
 SELECT x.id,x.profile_id INTO o FROM data.domain_observation x
 WHERE x.workspace_id=NEW.workspace_id AND x.document_id=NEW.document_id;
 IF FOUND THEN
   PERFORM data.domain_costs(o.id);
   UPDATE data.domain_profile SET stale=true WHERE id=o.profile_id;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.page_orders(data.domain_check,data.domain_check_page),jobs.adoption_added() FROM PUBLIC,cf_app,cf_worker;
CREATE OR REPLACE TRIGGER adoption_added AFTER INSERT ON jobs.check_adoption
 FOR EACH ROW EXECUTE FUNCTION jobs.adoption_added();

-- No receipt without a single order: a deleted check, a page nobody can be shown to have
-- paid, two orders for the same page, or a website that changed its customer or organization
-- since. Those copies stay as they are. Taking the check over again proves them, if it exists.
-- An order that is still open gets its receipt too, billing.adoption_permitted waits until
-- it is settled. The oldest copies come first, a later check may have opened with one of them.
DO $receipts$
DECLARE r record; c data.domain_check; p data.domain_check_page; n integer; bought uuid; market uuid;
BEGIN
 FOR r IN
   SELECT d.workspace_id,d.id,d.body,s.organization_id,s.customer_id,k.id AS check_id,x.module,x.page
   FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id
   JOIN data.domain_check k ON k.organization_id=s.organization_id AND k.kind='links' AND k.domain=d.body->>'domain'
   JOIN data.domain_check_page x ON x.check_id=k.id AND x.module<>'lostLinks' AND (x.body IS NULL OR x.body=d.body)
   WHERE d.kind IN ('linkReport','marketLinks') AND d.body->>'delivery'='purchase'
     AND d.fingerprint=encode(sha256(convert_to('check:'||k.id||':'||x.module||':'||x.page||':'||d.workspace_id,'UTF8')),'hex')
     AND NOT EXISTS(SELECT FROM jobs.check_adoption a WHERE a.workspace_id=d.workspace_id AND a.document_id=d.id)
     AND NOT EXISTS(SELECT FROM app.organization_event e WHERE e.action IN ('assign','transferSite')
       AND e.subject=d.workspace_id::text AND e.at>=d.created_at)
   ORDER BY d.created_at,d.workspace_id,d.id
 LOOP
   SELECT * INTO STRICT c FROM data.domain_check WHERE id=r.check_id;
   SELECT * INTO STRICT p FROM data.domain_check_page WHERE check_id=r.check_id AND module=r.module AND page=r.page;
   -- The check drops its rows after six months, the copy still has them.
   p.body:=r.body;
   SELECT count(DISTINCT coalesce(f.check_order,f.market_order)),(array_agg(f.check_order))[1],(array_agg(f.market_order))[1]
   INTO n,bought,market FROM jobs.page_orders(c,p) f;
   IF n=1 THEN
     INSERT INTO jobs.check_adoption(workspace_id,document_id,organization_id,customer_id,check_order,market_order,delivery,module,page)
     VALUES(r.workspace_id,r.id,r.organization_id,r.customer_id,bought,market,r.check_id,r.module,r.page)
     ON CONFLICT ON CONSTRAINT check_adoption_pk DO NOTHING;
   END IF;
 END LOOP;
END $receipts$;
