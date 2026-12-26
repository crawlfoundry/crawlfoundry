-- A suggested answer to a review on Google Maps. It is one more text of a cheap model, so it uses
-- the order, the limits, the balance and the settlement of the text about a company
-- (company_brief_money.sql). In reports, limits by day and invoices it has a name of its own.
ALTER TABLE jobs.company_brief ADD review_id uuid,DROP CONSTRAINT company_brief_bound,
 ADD CONSTRAINT company_brief_bound CHECK (
   source IN ('stored','address','document','review') AND (NOT automatic OR source='stored')
   AND (source='review')=(review_id IS NOT NULL)
   AND (result IS NULL OR result IN ('ready','little','failed')));
-- One at a time for a review, whoever asks. The receipt outlives the review, so there is no foreign key.
CREATE UNIQUE INDEX company_brief_answer ON jobs.company_brief(review_id) WHERE settled_at IS NULL AND review_id IS NOT NULL;
CREATE INDEX company_brief_review ON jobs.company_brief(review_id,created_at) WHERE review_id IS NOT NULL;
-- The last suggestion. It goes with its review, and a changed review drops it.
ALTER TABLE data.business_review ADD suggestion text CHECK(length(suggestion) BETWEEN 1 AND 4096);
CREATE FUNCTION data.drop_review_suggestion() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.suggestion:=NULL;
 RETURN NEW;
END $$;
CREATE TRIGGER drop_suggestion BEFORE UPDATE ON data.business_review FOR EACH ROW
 WHEN ((OLD.body,OLD.rating) IS DISTINCT FROM (NEW.body,NEW.rating) AND OLD.suggestion IS NOT NULL)
 EXECUTE FUNCTION data.drop_review_suggestion();

-- Which module a text belongs to and what it is called in lists of work.
CREATE FUNCTION jobs.brief_module(origin text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE origin WHEN 'review' THEN 'keywords' ELSE 'knowledge' END
$$;
CREATE FUNCTION jobs.brief_tool(origin text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE origin WHEN 'review' THEN 'reviewAnswer' ELSE 'companyBrief' END
$$;

-- Each change only at its marker, so whatever other migrations added stays.
DO $$
DECLARE step jsonb; edit jsonb; source text; steps constant jsonb:=jsonb_build_array(
 jsonb_build_array('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb)',
  jsonb_build_array('binding jsonb)','binding jsonb, review uuid)'),
  jsonb_build_array($a$PERFORM app.lock_module(w,'knowledge');$a$,$b$PERFORM app.lock_module(w,jobs.brief_module(origin));$b$),
  jsonb_build_array($a$THEN RETURN 'known'; END IF;$a$,$b$THEN RETURN 'known'; END IF;
 IF origin='review' THEN
   IF EXISTS(SELECT FROM data.business_review r JOIN data.local_business l ON l.id=r.business_id AND l.removed_at IS NULL
     WHERE r.id=review AND r.workspace_id=w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   IF EXISTS(SELECT FROM jobs.company_brief x WHERE x.review_id=review AND x.settled_at IS NULL) THEN RETURN 'open'; END IF;
 END IF;$b$),
  jsonb_build_array('maximum_cents,price_version,holds) VALUES(','maximum_cents,price_version,holds,review_id) VALUES('),
  jsonb_build_array('cents,version,held);','cents,version,held,review);')),
 jsonb_build_array('jobs.company_brief_room(uuid,integer)',
  jsonb_build_array('cents integer)','cents integer, origin text)'),
  jsonb_build_array($a$app.module_site('knowledge',false)$a$,'app.module_site(jobs.brief_module(origin),false)')),
 jsonb_build_array('jobs.company_brief_paid(uuid)',
  jsonb_build_array('WHERE app.module_site(',$b$WHERE b.source<>'review' AND app.module_site($b$)),
 jsonb_build_array('jobs.purchase_entries(uuid,uuid,boolean)',
  jsonb_build_array($a$SELECT b.id,'companyBrief',$a$,'SELECT b.id,jobs.brief_tool(b.source),'),
  jsonb_build_array($a$concat_ws(' ','Zusammenfassung der Website Website summary',$a$,
   $b$concat_ws(' ',CASE b.source WHEN 'review' THEN 'Antwort auf eine Rezension Vorschlag Answer to a review Suggestion'
     ELSE 'Zusammenfassung der Website Website summary' END,$b$),
  jsonb_build_array($a$WHERE app.module_site('knowledge',false)=s.id AND (selected$a$,
   $b$WHERE app.module_site(jobs.brief_module(b.source),false)=s.id
   AND (b.source<>'review' OR jobs.run_shown(w,'local')) AND (selected$b$)),
 jsonb_build_array('app.activity_entries(uuid,uuid,bigint)',
  jsonb_build_array($a$SELECT 'jobs','companyBrief',b.id$a$,$b$SELECT 'jobs',jobs.brief_tool(b.source),b.id$b$),
  jsonb_build_array($a$WHERE 'knowledge'=ANY(s.modules)$a$,'WHERE jobs.brief_module(b.source)=ANY(s.modules)')),
 jsonb_build_array('app.activity_first(uuid)',
  jsonb_build_array($a$FROM jobs.company_brief b WHERE b.workspace_id=s.site AND b.organization_id=team)
   FROM sites s WHERE 'knowledge'=ANY(s.modules)$a$,
   $b$FROM jobs.company_brief b WHERE b.workspace_id=s.site AND b.organization_id=team
     AND jobs.brief_module(b.source)=ANY(s.modules)) FROM sites s$b$)),
 jsonb_build_array('billing.spending_usage(uuid,bigint,bigint)',
  jsonb_build_array($a$SELECT b.id,'companyBrief',b.workspace_id$a$,'SELECT b.id,jobs.brief_tool(b.source),b.workspace_id')),
 -- The charge of a website that is gone keeps its name.
 jsonb_build_array('billing.spending_between(uuid,text,bigint,date)',
  jsonb_build_array($a$WHEN m.source='brief' THEN 'companyBrief'$a$,
   $b$WHEN m.source='brief' THEN jobs.brief_tool((SELECT b.source FROM jobs.company_brief b WHERE b.id=m.id))$b$)),
 jsonb_build_array('billing.booking_job(uuid,text,uuid)',
  jsonb_build_array($a$b.customer_id,'brief' FROM jobs.company_brief b$a$,
   $b$b.customer_id,CASE b.source WHEN 'review' THEN 'review_answer' ELSE 'brief' END FROM jobs.company_brief b$b$)),
 jsonb_build_array('billing.monthly_usage(uuid,uuid,text)',
  jsonb_build_array($a$SELECT min(e.at),e.price_version,e.source,'platform',sum(e.cents)*0.01$a$,
   $b$SELECT min(e.at),e.price_version,CASE j.purpose WHEN 'review_answer' THEN j.purpose ELSE e.source END,'platform',sum(e.cents)*0.01$b$),
  jsonb_build_array('GROUP BY j.id,e.source,','GROUP BY j.id,j.purpose,e.source,')),
 jsonb_build_array('jobs.run_area(text,text)',
  jsonb_build_array($a$WHEN 'companyBrief' THEN 'knowledge'$a$,$b$WHEN 'companyBrief' THEN 'knowledge' WHEN 'reviewAnswer' THEN 'local'$b$)));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
   source:=pg_get_functiondef((step->>0)::regprocedure);
   FOR edit IN SELECT value FROM jsonb_array_elements(step-0) LOOP
     IF cardinality(string_to_array(source,edit->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',step->>0; END IF;
     source:=replace(source,edit->>0,edit->>1);
   END LOOP;
   EXECUTE source;
 END LOOP;
END $$;
-- Both have one more argument now.
DROP FUNCTION jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb),jobs.company_brief_room(uuid,integer);

-- What became of the call of one review: whether one is written right now, and how the order named
-- by the caller ended.
CREATE FUNCTION jobs.review_answer_order(w uuid,review uuid,ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.module_site('keywords',false)=w AND app.preferences(w)->>'canBuy'='true' THEN (
  SELECT jsonb_build_object('open',bool_or(b.settled_at IS NULL) IS TRUE,
   'result',max(b.result) FILTER(WHERE b.id=ref AND b.settled_at IS NOT NULL),
   'free',bool_or(b.charged_cents=0) FILTER(WHERE b.id=ref AND b.settled_at IS NOT NULL) IS TRUE)
  FROM jobs.company_brief b
  WHERE b.workspace_id=w AND b.organization_id=app.config('org')::uuid AND b.review_id=review) END
$$;
-- Stores the text and settles the call in one step, so nobody pays for a text that was lost. The
-- review comes before the limits and the balance, as when the worker stores a new measurement.
CREATE FUNCTION jobs.settle_review_answer(ref uuid,outcome text,supplier_cents integer,cents integer,supplier_usd numeric,written text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR ((outcome='ready')=(written IS NOT NULL)) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 UPDATE data.business_review r SET suggestion=written FROM jobs.company_brief b
 WHERE written IS NOT NULL AND b.id=ref AND b.source='review' AND b.settled_at IS NULL
   AND r.id=b.review_id AND r.workspace_id=b.workspace_id;
 PERFORM jobs.settle_company_brief(ref,outcome,supplier_cents,cents,supplier_usd);
END $$;
REVOKE ALL ON FUNCTION data.drop_review_suggestion(),jobs.brief_module(text),jobs.brief_tool(text),
 jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid),jobs.company_brief_room(uuid,integer,text),
 jobs.review_answer_order(uuid,uuid,uuid),jobs.settle_review_answer(uuid,text,integer,integer,numeric,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid),
 jobs.company_brief_room(uuid,integer,text),jobs.review_answer_order(uuid,uuid,uuid),
 jobs.settle_review_answer(uuid,text,integer,integer,numeric,text) TO cf_app;
