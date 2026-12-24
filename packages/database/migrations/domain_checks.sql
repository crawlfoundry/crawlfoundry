-- Checks of any domain without a website (docs/domain-checks.md). A check belongs to
-- the paying organization and to nothing else. Each delivered supplier page is stored
-- once and never changes. Money stays with the purchase: this file holds no price rule.
-- domain_checks_purchase.sql adds the order that owns a check.

CREATE TABLE data.domain_check (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 -- Set for a question asked inside the area of a customer. It then belongs to that
 -- website: whoever may open its AI visibility sees it, and it leaves with the website.
 workspace_id uuid REFERENCES app.workspace(id) ON DELETE CASCADE,
 -- Readable number inside the organization: /o/<org>/checks/17.
 number integer NOT NULL,
 kind text NOT NULL,
 -- Null only for a question or a brand without a website.
 domain text,
 -- 'global' for links, 'DE|de' for every AI tool.
 market_key text NOT NULL,
 -- links: {"modules":[{"module":"links","rows":10000}, ...]}
 -- mentions, brand, prompt: {"modules":[...]} plus the topic, brand, questions and engines
 -- that were bought. Beside the modules they decide whether a later check asks the same.
 scope jsonb NOT NULL,
 actor text NOT NULL,
 purchase_id uuid,
 state text NOT NULL DEFAULT 'running',
 -- Why it stopped early: a reason of the family of the purchase, never a supplier text.
 reason text,
 simulated boolean NOT NULL,
 created_at bigint NOT NULL,
 finished_at bigint,
 -- Raw pages were removed by retention, the figures remain.
 compacted_at bigint,
 CONSTRAINT domain_check_number UNIQUE (organization_id,number),
 CONSTRAINT domain_check_bound CHECK (number>0 AND kind IN ('links','mentions','brand','prompt')
   AND (domain IS NOT NULL OR kind IN ('brand','prompt'))
   AND (workspace_id IS NULL OR (kind='prompt' AND domain IS NOT NULL))
   AND length(domain) BETWEEN 3 AND 253 AND domain=lower(domain) AND length(market_key) BETWEEN 2 AND 120
   AND jsonb_typeof(scope)='object' AND octet_length(scope::text)<=65536
   AND state IN ('running','complete','partial','failed','cancelled') AND length(reason)<=40
   AND (finished_at IS NULL)=(state='running') AND finished_at>=created_at
   AND (compacted_at IS NULL OR finished_at IS NOT NULL))
);
CREATE INDEX domain_check_history ON data.domain_check(organization_id,created_at DESC,id);
CREATE INDEX domain_check_domain ON data.domain_check(organization_id,kind,domain,created_at DESC);
CREATE INDEX domain_check_person ON data.domain_check(actor);

-- One delivered page of one module. total is the size of the whole list as the
-- supplier states it, so a reader always knows whether it sees an excerpt.
CREATE TABLE data.domain_check_page (
 check_id uuid NOT NULL REFERENCES data.domain_check(id) ON DELETE CASCADE,
 module text NOT NULL,
 page integer NOT NULL,
 observed_day text NOT NULL,
 rows integer NOT NULL,
 total integer,
 -- Null after retention.
 body jsonb,
 -- Rank, reach and counts worked out from the body. They outlive it.
 figures jsonb,
 -- 'purchase' was bought by this check, 'website' was already there and cost nothing.
 -- Which website it came from is never stored, it could name another customer.
 origin text NOT NULL DEFAULT 'purchase',
 -- Continues the same list. Internal, never projected to a reader.
 cursor text,
 CONSTRAINT domain_check_page_pk PRIMARY KEY (check_id,module,page),
 CONSTRAINT domain_check_page_bound CHECK (page BETWEEN 1 AND 1000 AND rows BETWEEN 0 AND 1000
   AND module ~ '^[a-zA-Z]{1,40}$'
   AND origin IN ('purchase','website')
   AND observed_day ~ '^\d{4}-\d{2}-\d{2}$' AND total>=0 AND length(cursor)<=4096
   AND (body IS NULL OR (jsonb_typeof(body)='object' AND octet_length(body::text)<=3145728))
   AND (figures IS NULL OR (jsonb_typeof(figures)='object' AND octet_length(figures::text)<=16384)))
);

ALTER TABLE data.domain_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.domain_check FORCE ROW LEVEL SECURITY;
ALTER TABLE data.domain_check_page ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.domain_check_page FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.domain_check TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.domain_check_page TO cf_migrate USING (true) WITH CHECK (true);

-- The signed-in person as a member of the organization. Only a session counts, never
-- a token of an agent. Customer accounts never see checks: a check may be about a
-- prospect. writing needs the right to edit.
CREATE FUNCTION data.check_member(team uuid,kind text,writing boolean) RETURNS app.membership
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m FROM app.identity() p JOIN app.membership m ON m.user_id=p.actor AND m.active AND m.organization_id=team
 JOIN app.organization o ON o.id=team CROSS JOIN app.installation i
 WHERE p.granted_site IS NULL AND p.binding='user:'||p.actor AND i.enabled
   AND m.level<>'customer' AND (NOT writing OR m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   AND NOT CASE kind WHEN 'links' THEN 'backlinks' ELSE 'visibility' END=ANY(i.disabled_modules||o.disabled_modules)
$$;
-- A website of this organization the person can open, with the module switched on.
CREATE FUNCTION data.check_site(team uuid,w uuid,writing boolean) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.domain FROM app.sites() a JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
 WHERE a.site=w AND a.org=team AND a.binding='user:'||a.actor AND i.enabled AND (NOT writing OR a.writable)
   AND NOT 'visibility'=ANY(i.disabled_modules||o.disabled_modules)
$$;
-- Members with access to every website see all checks, others only their own. A check
-- inside a website follows the access to that website. Customers see none.
CREATE FUNCTION data.check_visible(c data.domain_check) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN c.workspace_id IS NOT NULL THEN data.check_site(c.organization_id,c.workspace_id,false) IS NOT NULL
     ELSE m.role IN ('owner','admin') OR m.scope='all' OR m.user_id=c.actor END
   FROM data.check_member(c.organization_id,c.kind,false) m WHERE m.user_id IS NOT NULL),false)
$$;

-- Creates the check inside the transaction that admits its purchase.
CREATE FUNCTION data.start_check(team uuid,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; home text; n integer; cid uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 m:=data.check_member(team,input->>'kind',true);
 IF m.user_id IS NULL THEN RAISE insufficient_privilege; END IF;
 IF input->>'site' IS NOT NULL THEN
   home:=data.check_site(team,(input->>'site')::uuid,true);
   IF home IS NULL THEN RAISE insufficient_privilege; END IF;
   -- The question belongs to the website, so the domain is never a free choice.
   IF input->>'domain' IS NULL OR input->>'domain' NOT IN (home,regexp_replace(home,'^www\.','')) THEN RAISE check_violation; END IF;
 END IF;
 -- The organization row orders the numbers and shuts out a concurrent deletion.
 -- Rows that only refer to it stay possible meanwhile.
 PERFORM FROM app.organization WHERE id=team FOR NO KEY UPDATE;
 SELECT coalesce(max(number),0)+1 INTO n FROM data.domain_check WHERE organization_id=team;
 INSERT INTO data.domain_check(organization_id,workspace_id,number,kind,domain,market_key,scope,actor,purchase_id,simulated,created_at)
 VALUES(team,(input->>'site')::uuid,n,input->>'kind',input->>'domain',input->>'market',input->'scope',m.user_id,
   (input->>'purchase')::uuid,(input->>'simulated')::boolean,at_ms)
 RETURNING id INTO cid;
 RETURN jsonb_build_object('id',cid,'number',n);
END $$;

-- How long a delivery counts as current. Links follow the domain profile. Stored AI
-- answers change slowly, live answers do not.
CREATE FUNCTION data.check_fresh(kind text,module text,day text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind='links' THEN data.domain_fresh(CASE module WHEN 'lostLinks' THEN 'links' ELSE module END,false,day,to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD'))
   ELSE day::date>(clock_timestamp() AT TIME ZONE 'UTC')::date-CASE WHEN kind='mentions' OR module='webMood' THEN 30 ELSE 7 END END
$$;

-- The newest current check of the same subject the person may see, with what it holds
-- of each module. The caller opens it, extends it or buys a new one.
CREATE FUNCTION data.current_check(team uuid,input jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('number',c.number,'state',c.state,'modules',x.modules)
 FROM data.domain_check c CROSS JOIN LATERAL (
   SELECT jsonb_object_agg(m.module,jsonb_build_object('day',m.day,'rows',m.rows,'total',m.total)) AS modules,max(m.day) AS day
   FROM (SELECT p.module,min(p.observed_day) AS day,sum(p.rows)::integer AS rows,max(p.total) AS total
     FROM data.domain_check_page p WHERE p.check_id=c.id GROUP BY p.module HAVING bool_and(p.body IS NOT NULL)) m
   WHERE data.check_fresh(c.kind,m.module,m.day)) x
 WHERE c.organization_id=team AND c.workspace_id IS NOT DISTINCT FROM (input->>'site')::uuid AND c.kind=input->>'kind' AND c.domain IS NOT DISTINCT FROM input->>'domain'
   AND c.market_key=input->>'market' AND c.scope-'modules'=(input->'scope')-'modules'
   AND c.simulated=(input->>'simulated')::boolean AND c.state IN ('complete','partial')
   AND data.check_visible(c) AND x.modules IS NOT NULL
 ORDER BY x.day DESC,c.created_at DESC LIMIT 1
$$;

-- The best current delivery of a link module among the websites this person can open.
-- app.sites already answers per person, so a preview never reveals that another
-- customer holds data about a domain.
CREATE FUNCTION data.website_delivery(team uuid,target text,wanted text,sim boolean)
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
   AND data.check_fresh('links',wanted,o.observed_day)
 ORDER BY o.rows DESC,o.observed_day DESC,o.document_id LIMIT 1
$$;
CREATE FUNCTION data.reusable_delivery(team uuid,target text,wanted text,sim boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('day',day,'rows',rows,'total',total) FROM data.website_delivery(team,lower(target),wanted,sim)
$$;

-- Puts such a delivery in front of the list, in the transaction that starts the check.
-- The purchase then continues behind it.
CREATE FUNCTION data.reuse_delivery(team uuid,n integer,wanted text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check; hit record;
BEGIN
 SELECT * INTO c FROM data.domain_check WHERE organization_id=team AND number=n FOR UPDATE;
 IF NOT FOUND OR c.kind<>'links' OR c.state<>'running' OR data.check_visible(c) IS NOT TRUE
   OR (data.check_member(team,c.kind,true)).user_id IS DISTINCT FROM c.actor
   OR NOT coalesce(c.scope->'modules' @> jsonb_build_array(jsonb_build_object('module',wanted)),false)
   OR EXISTS(SELECT FROM data.domain_check_page p WHERE p.check_id=c.id AND p.module=wanted) THEN RETURN NULL; END IF;
 SELECT * INTO hit FROM data.website_delivery(team,c.domain,wanted,c.simulated);
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body,origin)
 VALUES(c.id,wanted,1,hit.day,hit.rows,hit.total,hit.body,'website');
 RETURN jsonb_build_object('day',hit.day,'rows',hit.rows,'total',hit.total);
END $$;

-- Loads more of a current check. Pages stay, the scope only grows.
CREATE FUNCTION data.extend_check(team uuid,n integer,modules jsonb,purchase uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check;
BEGIN
 IF (data.check_member(team,'links',true)).user_id IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM data.domain_check WHERE organization_id=team AND number=n FOR UPDATE;
 IF NOT FOUND OR c.kind<>'links' OR data.check_visible(c) IS NOT TRUE OR c.state NOT IN ('complete','partial')
   OR c.compacted_at IS NOT NULL
   -- An old list has moved on. Appending to it would mix two states.
   OR EXISTS(SELECT FROM data.domain_check_page p WHERE p.check_id=c.id AND p.module IN (SELECT m->>'module' FROM jsonb_array_elements(modules) m)
     AND NOT data.check_fresh(c.kind,p.module,p.observed_day))
   OR EXISTS(SELECT FROM jsonb_array_elements(c.scope->'modules') old WHERE NOT EXISTS(
     SELECT FROM jsonb_array_elements(modules) m WHERE m->>'module'=old->>'module' AND (m->>'rows')::integer>=(old->>'rows')::integer))
   THEN RETURN NULL; END IF;
 UPDATE data.domain_check SET scope=jsonb_set(scope,'{modules}',modules),purchase_id=purchase,state='running',reason=NULL,finished_at=NULL
 WHERE id=c.id;
 RETURN c.id;
END $$;

-- Written by the worker, once per page. A repeated delivery keeps the first copy.
CREATE FUNCTION data.store_check_page(cid uuid,wanted text,n integer,payload jsonb,quantity integer,whole integer,next text,numbers jsonb DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM data.domain_check WHERE id=cid FOR UPDATE;
 IF NOT FOUND OR c.state<>'running' OR payload->>'domain' IS DISTINCT FROM c.domain
   -- Only what was bought.
   OR NOT coalesce(c.scope->'modules' @> jsonb_build_array(jsonb_build_object('module',wanted)),false)
   -- Pages arrive in order, so a gap can never look like a complete list.
   OR n<>1+(SELECT count(*) FROM data.domain_check_page p WHERE p.check_id=cid AND p.module=wanted)
   THEN RETURN false; END IF;
 INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body,cursor,figures)
 VALUES(cid,wanted,n,payload->>'date',quantity,whole,payload,next,numbers);
 RETURN true;
END $$;
CREATE FUNCTION data.finish_check(cid uuid,outcome text,why text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE delivered boolean;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 delivered:=EXISTS(SELECT FROM data.domain_check_page WHERE check_id=cid);
 UPDATE data.domain_check SET state=CASE WHEN outcome='failed' AND delivered THEN 'partial' ELSE outcome END,reason=why,
   finished_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=cid AND state='running';
 RETURN FOUND;
END $$;

-- Newest first. The tools list the checks of the organization, the area of a customer
-- only those of its website.
-- Null for whoever may not use the tools of this organization at all.
CREATE FUNCTION data.list_checks(team uuid,size integer,skip integer,home uuid DEFAULT NULL,wanted text DEFAULT NULL,single integer DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH seen AS (SELECT c.* FROM data.domain_check c WHERE c.organization_id=team
   AND c.workspace_id IS NOT DISTINCT FROM home AND (wanted IS NULL OR c.kind=wanted)
   AND (single IS NULL OR c.number=single) AND data.check_visible(c))
 SELECT CASE WHEN (data.check_member(team,'links',false)).user_id IS NOT NULL OR (data.check_member(team,'prompt',false)).user_id IS NOT NULL
  THEN jsonb_build_object('total',(SELECT count(*) FROM seen),'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'number',x.number,'kind',x.kind,'domain',x.domain,'market',x.market_key,'state',x.state,'reason',x.reason,
     'asked',x.scope-'modules','wanted',x.scope->'modules','simulated',x.simulated,'createdAt',x.created_at,'own',x.actor=(SELECT p.actor FROM app.identity() p),
     'manages',coalesce((SELECT m.role IN ('owner','admin') OR m.level='manage' FROM data.check_member(team,x.kind,true) m WHERE m.user_id IS NOT NULL),false),
     'figures',coalesce((SELECT jsonb_agg(p.figures ORDER BY p.module,p.page) FROM data.domain_check_page p WHERE p.check_id=x.id AND p.figures IS NOT NULL),'[]'::jsonb),
     'modules',(SELECT jsonb_object_agg(p.module,jsonb_build_object('day',p.day,'rows',p.rows,'total',p.total,'pages',p.pages,'next',p.next)) FROM (
        SELECT module,min(observed_day) AS day,sum(rows) AS rows,max(total) AS total,max(page) AS pages,
          (array_agg(cursor ORDER BY page DESC))[1] IS NOT NULL AS next FROM data.domain_check_page
        WHERE check_id=x.id GROUP BY module) p))
     ORDER BY x.created_at DESC,x.id)
   FROM (SELECT * FROM seen ORDER BY created_at DESC,id LIMIT least(size,100) OFFSET greatest(skip,0)) x),'[]'::jsonb)) END
$$;
-- One stored page. The cursor stays inside.
CREATE FUNCTION data.read_check_page(team uuid,n integer,wanted text,at integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('module',p.module,'page',p.page,'day',p.observed_day,'rows',p.rows,'total',p.total,'free',p.origin='website','body',p.body,'figures',p.figures)
 FROM data.domain_check c JOIN data.domain_check_page p ON p.check_id=c.id AND p.module=wanted AND p.page=at
 WHERE c.organization_id=team AND c.number=n AND data.check_visible(c)
$$;
-- Deleting for good needs the right to manage. The receipt of the purchase stays in billing.
-- Null when the person cannot see the check, false while it runs.
CREATE FUNCTION data.remove_check(team uuid,n integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check; m app.membership;
BEGIN
 SELECT * INTO c FROM data.domain_check WHERE organization_id=team AND number=n FOR UPDATE;
 IF NOT FOUND OR data.check_visible(c) IS NOT TRUE THEN RETURN NULL; END IF;
 m:=data.check_member(team,c.kind,true);
 IF m.user_id IS NULL OR NOT (m.role IN ('owner','admin') OR m.level='manage') THEN RAISE insufficient_privilege; END IF;
 IF c.state='running' THEN RETURN false; END IF;
 DELETE FROM data.domain_check WHERE id=c.id;
 RETURN true;
END $$;

-- Purchased lists reach a website only with a proof. Until now that was the worker with a
-- confirmed order. A page the same organization bought for a check is the second one.
CREATE FUNCTION data.adopted_page(w uuid,h text,payload jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace s JOIN data.domain_check c ON c.organization_id=s.organization_id AND c.kind='links'
   JOIN data.domain_check_page p ON p.check_id=c.id AND p.module<>'lostLinks'
   WHERE s.id=w AND h=encode(sha256(convert_to('check:'||c.id||':'||p.module||':'||p.page||':'||w,'UTF8')),'hex') AND p.body=payload)
$$;
REVOKE ALL ON FUNCTION data.adopted_page(uuid,text,jsonb) FROM PUBLIC;
DO $$
DECLARE
 source text; target regprocedure; step jsonb;
 -- Asked in a statement of its own, so other roles never need the function.
 proof constant text:=$a$BEGIN
 IF TG_OP='INSERT' AND session_user='cf_app' AND current_user='cf_migrate' THEN
   adopted:=data.adopted_page(NEW.workspace_id,NEW.fingerprint,NEW.body); END IF;$a$;
 steps constant jsonb:=jsonb_build_array(
  jsonb_build_array('data.report_guard()',2,$a$session_user<>'cf_worker'$a$,$a$(session_user<>'cf_worker' AND NOT adopted)$a$),
  jsonb_build_array('data.library_guard()',3,$a$session_user='cf_worker'$a$,$a$(session_user='cf_worker' OR adopted)$a$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
  target:=(step->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,step->>2))<>(step->>1)::integer OR cardinality(string_to_array(source,'BEGIN'))<>2
    OR cardinality(string_to_array(source,'DECLARE '))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(replace(replace(source,step->>2,step->>3),'BEGIN',proof),'DECLARE ','DECLARE adopted boolean:=false; ');
 END LOOP;
END $$;

-- Copies the link lists of a check to a website of the same organization. The documents
-- take the usual way from there, so the website never buys them again. Lost links stay
-- behind: a website keeps them only as a state of its own links. Repeating changes nothing.
CREATE FUNCTION data.adopt_check(team uuid,n integer,w uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check; p data.domain_check_page; doc uuid; h text; copied integer:=0;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'backlinks');
 SELECT * INTO c FROM data.domain_check WHERE organization_id=team AND number=n FOR SHARE;
 IF NOT FOUND OR data.check_visible(c) IS NOT TRUE THEN RETURN NULL; END IF;
 IF c.kind<>'links' OR (data.check_member(team,'links',true)).user_id IS NULL OR NOT EXISTS(SELECT FROM app.sites() a
     WHERE a.site=w AND a.org=team AND a.binding='user:'||a.actor AND a.writable) THEN RAISE insufficient_privilege; END IF;
 FOR p IN SELECT * FROM data.domain_check_page x WHERE x.check_id=c.id AND x.module<>'lostLinks' AND x.body IS NOT NULL ORDER BY x.module,x.page LOOP
   h:=encode(sha256(convert_to('check:'||c.id||':'||p.module||':'||p.page||':'||w,'UTF8')),'hex');
   doc:=overlay(overlay(left(encode(sha256(convert_to('market-library/v1/'||h,'UTF8')),'hex'),32) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid;
   -- What a person erased there does not come back.
   CONTINUE WHEN EXISTS(SELECT FROM app.erasure WHERE digest=encode(sha256(convert_to('document:'||w||':'||doc,'UTF8')),'hex'));
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(w,doc,p.body->>'kind',(p.body->>'source')||' · '||(p.body->>'date'),p.body,at_ms,at_ms,h) ON CONFLICT (workspace_id,id) DO NOTHING;
   IF FOUND THEN copied:=copied+1; END IF;
 END LOOP;
 IF copied>0 THEN PERFORM app.changed(w); END IF;
 RETURN copied;
END $$;

-- Same periods as the domain profile: raw pages 183 days, figures 36 months.
CREATE FUNCTION data.maintain_checks() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); n integer;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 DELETE FROM data.domain_check WHERE finished_at<at_ms-1096::bigint*86400000;
 WITH old AS (SELECT id FROM data.domain_check WHERE compacted_at IS NULL AND finished_at<at_ms-183::bigint*86400000
     ORDER BY finished_at LIMIT 200 FOR UPDATE SKIP LOCKED),
   pages AS (UPDATE data.domain_check_page p SET body=NULL,cursor=NULL FROM old WHERE p.check_id=old.id AND p.module NOT IN ('linkTotals','linkHistory'))
 UPDATE data.domain_check c SET compacted_at=at_ms FROM old WHERE c.id=old.id;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $$;

REVOKE ALL ON FUNCTION data.check_member(uuid,text,boolean),data.check_visible(data.domain_check),data.check_site(uuid,uuid,boolean),data.check_fresh(text,text,text),
 data.website_delivery(uuid,text,text,boolean),data.start_check(uuid,jsonb),data.current_check(uuid,jsonb),
 data.reusable_delivery(uuid,text,text,boolean),data.reuse_delivery(uuid,integer,text),data.extend_check(uuid,integer,jsonb,uuid),
 data.store_check_page(uuid,text,integer,jsonb,integer,integer,text,jsonb),data.finish_check(uuid,text,text),
 data.list_checks(uuid,integer,integer,uuid,text,integer),data.read_check_page(uuid,integer,text,integer),
 data.remove_check(uuid,integer),data.adopt_check(uuid,integer,uuid),data.maintain_checks() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.start_check(uuid,jsonb),data.current_check(uuid,jsonb),
 data.reusable_delivery(uuid,text,text,boolean),data.reuse_delivery(uuid,integer,text),data.extend_check(uuid,integer,jsonb,uuid),
 data.list_checks(uuid,integer,integer,uuid,text,integer),data.read_check_page(uuid,integer,text,integer),data.remove_check(uuid,integer),
 data.adopt_check(uuid,integer,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION data.store_check_page(uuid,text,integer,jsonb,integer,integer,text,jsonb),data.finish_check(uuid,text,text),
 data.maintain_checks() TO cf_worker;
