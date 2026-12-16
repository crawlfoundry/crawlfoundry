-- Rule set 4. Findings between measured pages of one run. Historical snapshots
-- stay immutable. Versions 2, 3 and 4 remain comparable for unchanged rules.
CREATE OR REPLACE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3,4) AND later IN (2,3,4) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error'))
   OR (earlier IN (3,4) AND later IN (3,4) AND k IN ('noindex','jsonld_malformed')),false)
$$;
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,4,value->>'rule'),false)
$$;

-- These findings depend on peers and targets chosen by the crawl selection.
CREATE FUNCTION data.relational_rule(k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(k IN ('canonical_target','hreflang_target','hreflang_return','title_duplicate',
   'description_duplicate','heading_duplicate','content_duplicate'),false)
$$;
-- Only the path and sitemap selection. Never project it to a reader.
CREATE FUNCTION data.capture_selection(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('scope',j.input->'scope','sitemap',coalesce(j.input->'sitemap','false'::jsonb))
 FROM data.audit r JOIN jobs.operation j ON j.id=r.operation_id
 WHERE r.workspace_id=w AND r.id=a
$$;
REVOKE ALL ON FUNCTION data.relational_rule(text),data.capture_selection(uuid,uuid) FROM PUBLIC;

-- Proof fields per rule: "from" names the compared peer or the language
-- version without a return link, "requested" the canonical, language or
-- redirect target. Counts are bounded numbers from the stored observation.
CREATE OR REPLACE FUNCTION data.page_observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('urlId',u,'path',url.path,'rule',rule,'status',p.status,
   'severity',CASE WHEN rule IN ('title_missing','canonical_multiple','http_error','canonical_target') THEN 'error' ELSE 'warning' END,
   'pageLimit',r.page_limit,'source',r.source,'domain',r.domain,'coverage',r.coverage,
   'ruleVersion',r.rule_version,'normalization',r.normalization,
   'criterion',CASE WHEN rule='http_error' THEN 'valid_response' ELSE 'rule_passes' END,
   'from',coalesce(ref.path,peer.path),'fromUrlId',coalesce(ref.id,peer.id),'placement',ref.placement,
   'requested',CASE WHEN rule='http_error' THEN CASE WHEN p.ordinal=0 THEN '/' ELSE ref.requested END
     WHEN rule='canonical_target' THEN p.facts#>>'{technical,canonicalPath}'
     WHEN rule IN ('hreflang_target','redirect_chain') THEN proof.path END,
   'excerpt',CASE WHEN rule IN ('title_missing','title_multiple','title_duplicate') THEN p.facts->>'title'
     WHEN rule IN ('description_missing','description_multiple','description_duplicate') THEN p.facts->>'description'
     WHEN rule='hreflang_target' THEN proof.lang WHEN rule='hreflang_return' THEN peer.lang END,
   'count',coalesce(CASE WHEN rule IN ('title_missing','title_multiple') THEN (p.facts->>'titles')::integer
     WHEN rule IN ('description_missing','description_multiple') THEN (p.facts->>'descriptions')::integer
     WHEN rule IN ('heading_missing','heading_multiple') THEN (p.facts->>'headings')::integer
     WHEN rule='alt_missing' THEN (p.facts->>'missingAlt')::integer
     WHEN rule='language_missing' THEN (p.facts->>'language')::boolean::integer
     WHEN rule='canonical_multiple' THEN (p.facts->>'canonicals')::integer
     WHEN rule='jsonld_malformed' THEN (p.facts#>>'{structured,malformed}')::integer
     WHEN rule='noindex' THEN (p.facts->>'noindex')::boolean::integer
     WHEN rule='http_error' THEN p.status
     WHEN rule='title_duplicate' THEN (p.facts#>>'{relations,title}')::integer
     WHEN rule='description_duplicate' THEN (p.facts#>>'{relations,description}')::integer
     WHEN rule='heading_duplicate' THEN (p.facts#>>'{relations,h1}')::integer
     WHEN rule='content_duplicate' THEN (p.facts#>>'{relations,content}')::integer
     WHEN rule='canonical_target' THEN (p.facts#>>'{relations,canonical}' IN ('broken','redirect','noindex'))::integer
     WHEN rule='hreflang_target' THEN (p.facts#>>'{relations,invalidTargets}')::integer
     WHEN rule='hreflang_return' THEN (p.facts#>>'{relations,hreflang,missing}')::integer
     WHEN rule='redirect_chain' THEN proof.hops
     WHEN rule='meta_refresh' THEN (p.facts#>'{technical,refresh}'='true'::jsonb)::integer
     WHEN rule='content_thin' THEN (p.facts#>>'{content,words}')::integer END,0))
 FROM data.audit_page p
 JOIN data.url_ref url ON url.workspace_id=p.workspace_id AND url.id=p.url_id
 JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
 LEFT JOIN LATERAL (
   SELECT src.path,src.id,e.placement,choice.requested FROM data.graph e
   JOIN data.audit_page sp ON sp.workspace_id=e.workspace_id AND sp.audit_id=e.audit_id AND sp.ordinal=e.src
   JOIN data.url_ref src ON src.workspace_id=sp.workspace_id AND src.id=sp.url_id
   CROSS JOIN LATERAL (
     SELECT coalesce(e.requested,url.path) AS requested
     UNION ALL SELECT coalesce(x->>'requested',url.path) FROM jsonb_array_elements(e.extra) x
   ) choice
   WHERE rule='http_error' AND p.ordinal<>0 AND (prior->>'requested' IS NULL OR choice.requested=prior->>'requested')
     AND e.workspace_id=p.workspace_id AND e.audit_id=p.audit_id AND e.dst=p.ordinal
   ORDER BY (src.path=prior->>'from' AND e.placement=prior->>'placement') DESC NULLS LAST,src.path,e.placement,choice.requested LIMIT 1
 ) ref ON true
 -- A compared page of the same run. Keep the earlier example while it still matches.
 LEFT JOIN LATERAL (
   SELECT src.path,src.id,x.item->>'lang' AS lang
   FROM jsonb_array_elements(CASE
     WHEN rule IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate')
       THEN p.facts#>'{relations,peers}'
     WHEN rule='hreflang_return' THEN p.facts#>'{relations,alternates}' END) WITH ORDINALITY x(item,n)
   JOIN data.url_ref src ON src.workspace_id=p.workspace_id AND src.normalization=r.normalization AND src.path=x.item->>'path'
   JOIN data.audit_page sp ON sp.workspace_id=p.workspace_id AND sp.audit_id=p.audit_id AND sp.url_id=src.id
   WHERE CASE WHEN rule='hreflang_return' THEN x.item->>'state'='missing' OR x.item->'missingReturn'='true'::jsonb
     ELSE x.item->'fields' ? CASE rule WHEN 'title_duplicate' THEN 'title' WHEN 'description_duplicate' THEN 'description'
       WHEN 'heading_duplicate' THEN 'h1' ELSE 'content' END END
   ORDER BY (src.path=prior->>'from') DESC NULLS LAST,x.n LIMIT 1
 ) peer ON true
 -- A failing language target or the requested start of a redirect.
 LEFT JOIN LATERAL (
   SELECT x.item->>'path' AS path,x.item->>'lang' AS lang,(x.item->>'hops')::integer AS hops
   FROM jsonb_array_elements(CASE WHEN rule='hreflang_target' THEN p.facts#>'{relations,alternates}'
     WHEN rule='redirect_chain' THEN p.facts#>'{relations,redirects}' END) WITH ORDINALITY x(item,n)
   WHERE CASE WHEN rule='hreflang_target' THEN x.item->>'state' IN ('broken','redirect','noindex')
     ELSE (x.item->>'hops')::integer>1 OR x.item->>'path'=prior->>'requested' END
   ORDER BY (x.item->>'path'=prior->>'requested') DESC NULLS LAST,x.n LIMIT 1
 ) proof ON true
 WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u
   -- A skipped block cannot clear the original finding. A confirmed
   -- failure in any parsed block is still conclusive.
   AND (rule<>'jsonld_malformed' OR (p.status=200 AND p.facts ? 'structured' AND (
     (p.facts#>>'{structured,malformed}')::integer>0 OR (p.facts#>>'{structured,skipped}')::integer=0)))
   AND NOT (rule='http_error' AND prior IS NOT NULL AND prior->>'from' IS NULL AND p.ordinal<>0)
$$;

-- The absence of a relational finding is conclusive only if every compared
-- peer or target was measured again. Otherwise the result is "not checked".
CREATE FUNCTION data.rule_settled(w uuid,a data.audit,p data.audit_page,prior jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE
   WHEN prior->>'rule' IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate') THEN
     -- A canonical link to another URL or noindex resolves an intended duplicate.
     (p.facts->>'noindex')::boolean OR p.facts#>>'{technical,canonical}' IN ('internal','external')
     OR (CASE prior->>'rule' WHEN 'title_duplicate' THEN (p.facts->>'titles')::integer=1
          WHEN 'description_duplicate' THEN (p.facts->>'descriptions')::integer=1
          WHEN 'heading_duplicate' THEN (p.facts->>'headings')::integer=1
          ELSE (p.facts#>>'{content,words}')::integer>=100 END
       AND ((prior->>'count')::integer=1 OR a.coverage='complete')
       AND EXISTS(SELECT FROM data.audit_page q WHERE q.workspace_id=w AND q.audit_id=a.id
         AND q.url_id=(prior->>'fromUrlId')::uuid AND q.status=200 AND q.facts IS NOT NULL))
   WHEN prior->>'rule'='canonical_target' THEN
     p.facts#>>'{technical,canonical}' IN ('none','self') OR p.facts#>>'{relations,canonical}'='ok'
   WHEN prior->>'rule' IN ('hreflang_target','hreflang_return') THEN
     p.facts ? 'technical' AND p.facts#>'{relations,unverified}' IS NULL
   WHEN prior->>'rule'='redirect_chain' THEN
     EXISTS(SELECT FROM jsonb_array_elements(p.facts#>'{relations,redirects}') x
       WHERE x->>'path'=prior->>'requested' AND (x->>'hops')::integer<2)
     OR EXISTS(SELECT FROM data.audit_page q JOIN data.url_ref t ON t.workspace_id=q.workspace_id AND t.id=q.url_id
       WHERE q.workspace_id=w AND q.audit_id=a.id AND t.normalization=a.normalization AND t.path=prior->>'requested')
   WHEN prior->>'rule'='content_thin' THEN (p.facts#>>'{content,words}')::integer>=50
   ELSE true END,false)
$$;
REVOKE ALL ON FUNCTION data.rule_settled(uuid,data.audit,data.audit_page,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION data.assess(w uuid,prior jsonb,a data.audit)
RETURNS TABLE(verdict text,observed jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.audit_page; k text:=prior->>'rule'; actual text; alternative record;
 pairs constant text[]:=ARRAY['title_missing','title_multiple','heading_missing','heading_multiple',
   'description_missing','description_multiple'];
BEGIN
 SELECT * INTO p FROM data.audit_page WHERE workspace_id=w AND audit_id=a.id AND url_id=(prior->>'urlId')::uuid;
 IF FOUND THEN
   actual:=k;
   -- A duplicate title is a different rule, not a remaining missing title.
   IF k=ANY(pairs) AND p.status=200 THEN
     actual:=coalesce((SELECT r FROM unnest(p.issues) r WHERE r=ANY(pairs) AND split_part(r,'_',1)=split_part(k,'_',1)),k);
   END IF;
   observed:=data.observation(w,a.id,p.url_id,actual,prior);
 END IF;
 IF NOT data.rule_matches((prior->>'ruleVersion')::int,a.rule_version,k) OR a.coverage<>prior->>'coverage'
     OR a.normalization IS DISTINCT FROM (prior->>'normalization')::integer OR a.domain<>prior->>'domain'
     OR a.source<>prior->>'source' OR a.page_limit<>(prior->>'pageLimit')::integer THEN
   verdict:='not_comparable';
   RETURN NEXT;
   RETURN;
 END IF;
 verdict:=CASE
   WHEN observed IS NULL OR (p.status<>200 AND k<>'http_error') THEN 'not_checked'
   WHEN k='http_error' AND (
     observed->>'from' IS DISTINCT FROM prior->>'from' OR observed->>'placement' IS DISTINCT FROM prior->>'placement'
     OR observed->>'requested' IS DISTINCT FROM prior->>'requested'
     OR observed->>'fromUrlId' IS DISTINCT FROM prior->>'fromUrlId') THEN 'not_comparable'
   WHEN actual=ANY(p.issues) THEN 'still_present'
   WHEN k=ANY(pairs) AND (observed->>'count')::int<>1 THEN 'still_present'
   WHEN NOT data.rule_settled(w,a,p,prior) THEN 'not_checked'
   ELSE 'fixed' END;
 IF k='http_error' AND prior->>'excerpt' IS NOT NULL AND prior->>'fromUrlId' IS NOT NULL
    AND a.coverage='complete'
    AND verdict IN ('not_checked','not_comparable') THEN
   WITH links AS MATERIALIZED (
     SELECT * FROM data.source_links(w,a.id,(prior->>'fromUrlId')::uuid,prior->>'placement')
   )
   SELECT l.destination,l.requested INTO alternative FROM links l
   JOIN data.audit_page d ON d.workspace_id=w AND d.audit_id=a.id AND d.url_id=l.destination
   WHERE d.status=200 AND l.label=prior->>'excerpt'
     AND (SELECT count(*) FROM links WHERE label=l.label)=1
     AND (SELECT count(*) FROM links WHERE requested=l.requested)=1
     AND NOT EXISTS(SELECT FROM links WHERE requested=prior->>'requested' AND destination<>l.destination);
   IF FOUND THEN
     observed:=data.page_observation(w,a.id,alternative.destination,k)||jsonb_build_object(
       'requested',alternative.requested,'from',prior->>'from','fromUrlId',prior->>'fromUrlId',
       'placement',prior->>'placement','excerpt',prior->>'excerpt');
     verdict:='fixed';
   END IF;
 END IF;
 RETURN NEXT;
END $$;

-- A changed path or sitemap selection can add or remove the compared peers.
CREATE OR REPLACE FUNCTION data.follow_up(w uuid,task uuid,a data.audit) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE original data.evidence; value jsonb; result text; inspected text;
BEGIN
 SELECT e.* INTO original FROM data.evidence e JOIN data.work_package p ON p.workspace_id=e.workspace_id AND p.id=e.package_id
 WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND p.decision='applied'
   AND e.snapshot IS NOT NULL AND e.expires_at>extract(epoch FROM statement_timestamp())*1000;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM data.evidence WHERE workspace_id=w AND package_id=task)>=33 THEN RAISE insufficient_privilege; END IF;
 SELECT verdict,observed INTO STRICT result,value FROM data.assess(w,original.snapshot,a);
 IF a.source='export' AND a.coverage='partial' THEN inspected:=data.export_selection(w,a.id); END IF;
 IF a.checked_at<=original.checked_at OR
     (a.source='export' AND a.coverage='partial' AND
       (original.selection_digest IS NULL OR original.selection_digest IS DISTINCT FROM inspected))
     OR (data.relational_rule(original.snapshot->>'rule') AND
       data.capture_selection(w,original.audit_id) IS DISTINCT FROM data.capture_selection(w,a.id))
   THEN result:='not_comparable'; END IF;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position,selection_digest)
 VALUES(w,task,a.id,a.checked_at,data.expiry(a.checked_at),false,result,value,a.revision,inspected);
END $$;

CREATE OR REPLACE FUNCTION data.read_slice(w uuid,current_id uuid,previous_id uuid,wanted text,skip_rows int,take_rows int)
RETURNS TABLE(total int,affected int,verdict text,earlier jsonb,later jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE first_run data.audit; last_run data.audit; item record; different_selection boolean:=false;
 different_scope boolean:=false;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE OR skip_rows IS NULL OR take_rows IS NULL
    OR skip_rows NOT BETWEEN 0 AND 2200 OR take_rows NOT BETWEEN 1 AND 20 THEN RAISE insufficient_privilege; END IF;
 SELECT a.* INTO last_run FROM data.audit a
    WHERE a.workspace_id=w AND a.id=current_id AND data.accessible_audit(w,current_id);
 IF NOT FOUND OR data.expiry(last_run.checked_at)<=extract(epoch FROM transaction_timestamp())*1000
   OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=current_id) THEN RETURN; END IF;
 IF previous_id IS NOT NULL THEN
   SELECT a.* INTO first_run FROM data.audit a
    WHERE a.workspace_id=w AND a.id=previous_id AND data.accessible_audit(w,previous_id);
   IF NOT FOUND OR first_run.checked_at>=last_run.checked_at
     OR data.expiry(first_run.checked_at)<=extract(epoch FROM transaction_timestamp())*1000
     OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=previous_id) THEN RETURN; END IF;
   IF last_run.source='export' AND last_run.coverage='partial' THEN
     different_selection:=(data.export_selection(w,current_id)=data.export_selection(w,previous_id)) IS NOT TRUE;
   END IF;
   different_scope:=data.capture_selection(w,current_id) IS DISTINCT FROM data.capture_selection(w,previous_id);
 END IF;
 FOR item IN
   -- A missing and a duplicate element both violate "exactly one".
   -- Pair by that criterion while keeping the observed rule on each side.
   WITH pairs AS (
    SELECT p.url_id,
      max(k.rule) FILTER(WHERE p.audit_id=previous_id) AS old_rule,
      max(k.rule) FILTER(WHERE p.audit_id=current_id) AS new_rule
    FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) k(rule)
    WHERE p.workspace_id=w AND p.audit_id IN(current_id,previous_id)
    GROUP BY p.url_id,CASE WHEN k.rule IN ('title_missing','title_multiple','heading_missing','heading_multiple',
      'description_missing','description_multiple') THEN split_part(k.rule,'_',1) ELSE k.rule END
   )
   SELECT url_id,old_rule,new_rule,count(*) OVER() AS all_rows,
     count(*) OVER(PARTITION BY new_rule) AS rule_rows
   FROM pairs WHERE wanted IS NULL OR wanted IN (old_rule,new_rule)
   ORDER BY url_id,coalesce(old_rule,new_rule) LIMIT take_rows OFFSET skip_rows
 LOOP
   total:=item.all_rows;
   affected:=item.rule_rows;
   IF previous_id IS NULL THEN
     later:=data.observation(w,current_id,item.url_id,item.new_rule);
   ELSIF item.old_rule IS NOT NULL THEN
     earlier:=data.observation(w,previous_id,item.url_id,item.old_rule);
     SELECT x.verdict,x.observed INTO STRICT verdict,later FROM data.assess(w,earlier,last_run) x;
     IF item.new_rule IS NOT NULL AND item.new_rule<>item.old_rule THEN
       later:=data.observation(w,current_id,item.url_id,item.new_rule);
       IF verdict='still_present' THEN verdict:='changed'; END IF;
     END IF;
   ELSE
     later:=data.observation(w,current_id,item.url_id,item.new_rule);
     SELECT x.verdict,x.observed INTO STRICT verdict,earlier FROM data.assess(w,later,first_run) x;
     IF verdict='fixed' THEN verdict:='new'; END IF;
   END IF;
   IF different_selection OR (different_scope AND data.relational_rule(coalesce(item.old_rule,item.new_rule)))
   THEN verdict:='not_comparable'; END IF;
   RETURN NEXT;
 END LOOP;
END $$;

-- The newer proof fields of a stored relation object. Every list item is rebuilt
-- from its allowed fields and bounded to four. Only absent top-level counters are
-- omitted: an image without a declared size keeps its explicit null width and height.
CREATE FUNCTION data.relation_proofs(stored jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object(
     'content',(stored->>'content')::int,'invalidTargets',(stored->>'invalidTargets')::int,
     'openTargets',(stored->>'openTargets')::int,'chains',(stored->>'chains')::int,
     'unverified',CASE WHEN stored->'unverified'='true'::jsonb THEN true END))
   || coalesce((SELECT jsonb_build_object('peers',jsonb_agg(jsonb_build_object('path',x->'path','fields',x->'fields') ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'peers')='array' THEN stored->'peers' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('alternates',jsonb_agg(jsonb_build_object('path',x->'path','lang',x->'lang','state',x->'state')
       || CASE WHEN x->'missingReturn'='true'::jsonb THEN '{"missingReturn":true}'::jsonb ELSE '{}'::jsonb END ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'alternates')='array' THEN stored->'alternates' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('assets',jsonb_agg(CASE WHEN x->>'kind'='image'
       THEN jsonb_build_object('kind','image','path',x->'path','alt',x->'alt','width',x->'width','height',x->'height','lazy',x->'lazy')
       ELSE jsonb_build_object('kind',x->'kind','path',x->'path') END ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'assets')='array' THEN stored->'assets' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' AND x->>'kind' IN ('image','script','style') HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('redirects',jsonb_agg(jsonb_build_object('path',x->'path','hops',x->'hops') ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'redirects')='array' THEN stored->'redirects' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION data.relation_proofs(jsonb) FROM PUBLIC;

-- Add the bounded local proofs to a URL row. Filters, totals and access checks
-- stay in the existing window. Paths were validated at capture and are parsed again.
-- A page whose stored relations hold only the newer proofs still receives them.
ALTER FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean)
 RENAME TO inventory_window;
REVOKE ALL ON FUNCTION data.inventory_window(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean)
 FROM PUBLIC,cf_app;
CREATE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN by_folder OR v IS NULL OR coalesce(jsonb_typeof(v->'rows'),'')<>'array' THEN v ELSE jsonb_set(v,'{rows}',(
   SELECT coalesce(jsonb_agg(CASE WHEN p.facts IS NULL OR coalesce(jsonb_typeof(r.item->'facts'),'')<>'object' THEN r.item
     ELSE jsonb_set(r.item,'{facts}',r.item->'facts'
       || CASE WHEN jsonb_typeof(p.facts->'relations')='object' THEN jsonb_build_object('relations',
         CASE WHEN jsonb_typeof(r.item#>'{facts,relations}')='object' THEN r.item#>'{facts,relations}' ELSE '{}'::jsonb END
         || data.relation_proofs(p.facts->'relations')) ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'content' AND p.facts#>'{content,main}'='true'::jsonb
          THEN jsonb_build_object('content',r.item#>'{facts,content}'||'{"main":true}'::jsonb) ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'technical' AND p.facts#>'{technical,refresh}'='true'::jsonb
          THEN jsonb_build_object('technical',r.item#>'{facts,technical}'||'{"refresh":true}'::jsonb) ELSE '{}'::jsonb END)
     END ORDER BY r.n),'[]'::jsonb)
   FROM jsonb_array_elements(v->'rows') WITH ORDINALITY r(item,n)
   LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=(r.item->>'ordinal')::int
     AND p.url_id=(r.item->>'urlId')::uuid)) END
 FROM data.inventory_window(w,a,focus,kind,ordering,reverse_order,page_number,structure_filter,needle,criterion,directory,by_folder) v
$$;
REVOKE ALL ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean) TO cf_app;
