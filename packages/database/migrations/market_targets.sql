-- Lists of one folder, one page or the bare host name of a domain (docs/domain-profile.md).
-- They are bought and paid like every other market report and kept beside the lists of the
-- whole domain: other documents, other modules, no merged entries, no figures and no losses.

-- One spelling of what a report asked for. Null for a whole domain.
CREATE FUNCTION data.target_key(report jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (report#>>'{target,scope}')||':'||(report#>>'{target,path}')
$$;
-- Not named target: functions of this table have a parameter of that name, and in SQL a
-- column wins over it.
ALTER TABLE data.domain_observation ADD COLUMN target_key text;
ALTER TABLE data.domain_observation DROP CONSTRAINT domain_observation_bound;
ALTER TABLE data.domain_observation ADD CONSTRAINT domain_observation_bound CHECK (
   kind IN ('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport')
   AND module IN ('ranked','paid','totals','history','pages','rivals','gap','linkTotals','anchors','referrers',
     'linkPages','linkHistory','linkDays','linkChanges','linkGap','links',
     'targetKeywords','targetPages','targetReferrers','targetLinks')
   AND length(market_key) BETWEEN 1 AND 120 AND observed_day ~ '^\d{4}-\d{2}-\d{2}$'
   AND source IN ('purchase','library') AND length(label)<=64 AND rows>=0 AND (total IS NULL OR total>=0)
   AND (row_limit IS NULL OR row_limit>=0) AND orders>=0 AND charged_cents>=0
   AND (domains IS NULL OR cardinality(domains) BETWEEN 1 AND 10));
-- The kind decides which right opens a document, the module which right opens its list. Both
-- have to say the same.
ALTER TABLE data.domain_observation ADD CONSTRAINT domain_observation_target CHECK (
   (kind='targetReport')=(module IN ('targetKeywords','targetPages'))
   AND (kind='targetLinkReport')=(module IN ('targetReferrers','targetLinks'))
   AND (target_key IS NOT NULL)=(kind IN ('targetReport','targetLinkReport'))
   AND (target_key IS NULL OR (length(target_key)<=610 AND target_key ~ '^(host:|folder:/.+|page:/.*)$')));

DROP TRIGGER market_report_guard ON data.document;
CREATE TRIGGER market_report_guard BEFORE INSERT OR UPDATE ON data.document
 FOR EACH ROW WHEN (NEW.kind IN ('domainReport','linkReport','targetReport','targetLinkReport'))
 EXECUTE FUNCTION data.report_guard();
DROP TRIGGER domain_document_added ON data.document;
CREATE TRIGGER domain_document_added AFTER INSERT ON data.document FOR EACH ROW
 WHEN (NEW.kind IN ('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport'))
 EXECUTE FUNCTION data.domain_document();
DROP TRIGGER domain_document_changed ON data.document;
CREATE TRIGGER domain_document_changed AFTER DELETE OR UPDATE OF body,kind ON data.document FOR EACH ROW
 WHEN (OLD.kind IN ('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport'))
 EXECUTE FUNCTION data.domain_document();
-- Without both kinds here the agreement of the supplier would not be asked for them.
DROP POLICY market_channel ON data.document;
CREATE POLICY market_channel ON data.document AS RESTRICTIVE FOR SELECT TO cf_app
 USING (kind NOT IN ('domainSnapshot','domainReport','marketLinks','linkReport','targetReport','targetLinkReport')
   OR body->>'delivery' IS DISTINCT FROM 'purchase' OR data.market_local(workspace_id,id));

-- As in market_reports.sql. The document of a part of a domain has its own kind.
CREATE OR REPLACE FUNCTION jobs.market_label(plan jsonb,label text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN NOT (plan ? 'report') OR plan#>>'{report,type}'='paid' THEN label
   WHEN plan#>>'{report,type}' IN ('targetKeywords','targetPages') THEN 'targetReport'
   WHEN plan#>>'{report,type}' IN ('targetReferrers','targetLinks') THEN 'targetLinkReport'
   WHEN label='marketLinks' THEN 'linkReport' ELSE 'domainReport' END
$$;

-- Whether an order still blocks a second purchase of the same module. An unclear one of a
-- part of a domain does so while its receipt can still be found (jobs.market_reviews), every
-- other unclear order for good, as before.
CREATE FUNCTION jobs.market_blocks(o jobs.market_order,at_ms bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.state IN ('queued','checking') OR (o.state='unresolved' AND NOT coalesce(
   o.plan->'report' ? 'target' AND coalesce(o.sent_at,o.accepted_at)<=at_ms-30::bigint*86400000,false))
$$;
-- The index cannot know the time. It leaves unclear orders of a part to the function above,
-- which both the offer and the consent ask.
DROP INDEX jobs.market_active;
CREATE UNIQUE INDEX market_active ON jobs.market_order(workspace_id,customer_id,purchase_key)
 WHERE state IN ('queued','checking') OR (state='unresolved' AND NOT coalesce(plan->'report' ? 'target',false));

-- The newest saved list of one kind and module for one part of a domain, from every website
-- of the customer. data.domain_lists asks for the right to the module and the agreement.
CREATE FUNCTION data.target_documents(w uuid,targets text[],label text,part_key text,upto text)
RETURNS TABLE(id uuid,kind text,body jsonb,module text,market_key text,day text,fetched_at bigint,own boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.id,d.kind,d.body,l.module,l.market_key,l.list_day,o.fetched_at,l.workspace_id=w
 FROM data.domain_lists(w,targets,ARRAY[$3],upto) l
 JOIN data.domain_observation o ON o.workspace_id=l.workspace_id AND o.document_id=l.document_id AND o.target_key=part_key
 JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 WHERE $3 IN ('targetReport','targetLinkReport') AND l.place=1
 ORDER BY l.module,l.market_key,l.list_day DESC,(l.workspace_id=w) DESC,d.id
$$;

-- The figures of a list say which part it covers. An order does too, otherwise the newest
-- folder would stand for the whole domain.
DO $change$
DECLARE r record; definition text; opened text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   (1,'data.document_module(text)',1,
    $old$WHEN 'domainReport' THEN 'keywords'$old$,
    $new$WHEN 'domainReport' THEN 'keywords' WHEN 'targetReport' THEN 'keywords' WHEN 'targetLinkReport' THEN 'backlinks'$new$),
   (2,'data.domain_module(text,jsonb)',1,
    $old$WHEN 'domainReport' THEN body#>>'{report,type}'$old$,
    $new$WHEN 'domainReport' THEN body#>>'{report,type}'
   WHEN 'targetReport' THEN body#>>'{report,type}'
   WHEN 'targetLinkReport' THEN body#>>'{report,type}'$new$),
   (3,'data.domain_market(text,jsonb)',1,
    $old$CASE WHEN label='linkReport' OR$old$,
    $new$CASE WHEN label IN ('linkReport','targetLinkReport') OR$new$),
   (4,'data.domain_feature(text)',1,
    $old$'linkGap','links')$old$,
    $new$'linkGap','links','targetReferrers','targetLinks')$new$),
   (5,'data.domain_observe(uuid,uuid)',1,
    $old$('domainSnapshot','domainReport','linkReport','marketLinks')$old$,
    $new$('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport')$new$),
   (6,'data.domain_observe(uuid,uuid)',1,
    $old$total,partial,list_order)$old$,
    $new$total,partial,list_order,target_key)$new$),
   (7,'data.domain_observe(uuid,uuid)',1,
    $old$THEN d.body->>'order' END)$old$,
    $new$THEN d.body->>'order' END,data.target_key(d.body->'report'))$new$),
   (8,'data.domain_moved()',1,
    $old$('domainSnapshot','domainReport','linkReport','marketLinks')$old$,
    $new$('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport')$new$),
   (9,'data.domain_backfill()',1,
    $old$('domainSnapshot','domainReport','linkReport','marketLinks')$old$,
    $new$('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport')$new$),
   -- Two parts never push each other out, neither when reading nor when keeping.
   (10,'data.domain_lists(uuid,text[],text[],text)',1,
    $old$z.rival,z.domains,z.market_key$old$,
    $new$z.rival,z.domains,z.market_key,z.target_key$new$),
   (11,'data.domain_maintain()',1,
    $old$o.rival,o.domains,$old$,
    $new$o.rival,o.domains,o.target_key,$new$),
   (12,'data.domain_maintain()',1,$old$GROUP BY 1,2,3,4,5,6,7$old$,$new$GROUP BY 1,2,3,4,5,6,7,8$new$),
   (13,'data.domain_maintain()',1,
    $old$l.market_key,l.rival,l.domains$old$,
    $new$l.market_key,l.rival,l.domains,l.target_key$new$),
   -- A list of a part is an excerpt by nature. What counts is how many rows were ordered.
   (14,'jobs.reusable_market(uuid,jsonb)',1,
    $old$OR (k.report IS NULL AND o.source='library'))$old$,
    $new$OR (o.target_key IS NOT NULL AND o.row_limit>=k.wanted)
     OR (k.report IS NULL AND o.source='library'))$new$),
   (15,'jobs.offer_market(uuid,jsonb)',1,
    $old$o.state IN ('queued','checking','unresolved')$old$,$new$jobs.market_blocks(o,at_ms)$new$),
   (16,'jobs.offer_market(uuid,jsonb)',1,
    $old$o.kind IN ('marketLinks','linkReport')$old$,
    $new$o.kind IN ('marketLinks','linkReport','targetLinkReport')$new$),
   (17,'jobs.accept_market(uuid,jsonb)',1,
    $old$o.state IN ('queued','checking','unresolved')$old$,$new$jobs.market_blocks(o,at_ms)$new$),
   (18,'jobs.publish_market(jobs.market_order,uuid,text,jsonb,bigint)',1,
    $old$module:=label IN ('domainReport','linkReport');$old$,
    $new$module:=label IN ('domainReport','linkReport','targetReport','targetLinkReport');$new$),
   (19,'jobs.publish_market(jobs.market_order,uuid,text,jsonb,bigint)',1,
    $old$OR payload#>'{report,domains}' IS DISTINCT FROM report->'domains'$old$,
    $new$OR payload#>'{report,domains}' IS DISTINCT FROM report->'domains'
      OR payload#>'{report,target}' IS DISTINCT FROM report->'target'$new$),
   -- The links view names failed parts of the whole domain only.
   (20,'jobs.market_link_failures(uuid,text)',1,
    $old$AND o.kind='marketLinks'$old$,
    $new$AND o.kind='marketLinks' AND data.target_key(o.plan->'report') IS NULL$new$),
   -- An export names the documents it lists, each with the right to its module.
   (21,'data.market_export(uuid,jsonb)',1,
    $old$WHEN 'domainKeywords' THEN 'keywords'$old$,
    $new$WHEN 'domainKeywords' THEN 'keywords'
   WHEN 'targetList' THEN CASE q->>'group' WHEN 'keywords' THEN 'keywords' WHEN 'backlinks' THEN 'backlinks' END$new$),
   (22,'data.market_export(uuid,jsonb)',1,
    $old$ ELSIF label='area' THEN$old$,
    $new$ ELSIF label='targetList' THEN
   ids:=ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(q->'documents'));
   IF cardinality(ids) NOT BETWEEN 1 AND 20 THEN RETURN false; END IF;
   RETURN (SELECT count(DISTINCT o.document_id)=cardinality(ids) AND bool_and(selfhost_session
       OR billing.market_permitted(o.workspace_id,o.document_id,'export',recipient) IS TRUE)
     FROM data.domain_profile p JOIN data.domain_observation o ON o.profile_id=p.id AND o.document_id=ANY(ids)
     JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
     WHERE p.organization_id=app.config('org')::uuid AND p.customer_id=recipient
       AND o.target_key IS NOT NULL AND data.domain_feature(o.module)=feature
       AND o.erased_at IS NULL AND o.compacted_at IS NULL AND data.market_source(w,o)) IS TRUE;
 ELSIF label='area' THEN$new$)
 ) changes(n,signature,times,prior,replacement) ORDER BY n LOOP
   -- All changes of one function are collected before it is replaced.
   IF opened IS DISTINCT FROM r.signature THEN
     IF opened IS NOT NULL THEN EXECUTE definition; END IF;
     opened:=r.signature; definition:=pg_get_functiondef(r.signature::regprocedure);
   END IF;
   IF cardinality(string_to_array(definition,r.prior))<>r.times+1 THEN
     RAISE EXCEPTION 'Unexpected definition of %',r.signature; END IF;
   definition:=replace(definition,r.prior,r.replacement);
 END LOOP;
 EXECUTE definition;
END $change$;

-- The same for three readers whose answer or call grows by the part. Their grants follow.
DO $grow$
DECLARE r record; definition text; step text[];
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.domain_observations(uuid,text,integer)',ARRAY[
     ['state_day text)','state_day text, target_key text)'],
     ['s.rival,max(s.observed_day) AS day','s.rival,s.target_key AS part,max(s.observed_day) AS day'],
     ['s.rival,s.domains,s.source,s.kind','s.rival,s.domains,s.target_key,s.source,s.kind'],
     ['(PARTITION BY l.workspace_id,l.lid),l.day)','(PARTITION BY l.workspace_id,l.lid),l.day),l.part']]),
   ('data.domain_orders(uuid,text)',ARRAY[
     ['cancellable boolean)','cancellable boolean, target_key text)'],
     [$q$o.plan#>'{report,domains}' AS pool$q$,$q$o.plan#>'{report,domains}' AS pool,data.target_key(o.plan->'report') AS part$q$],
     ['DISTINCT ON (x.module,x.market_key,x.rival)','DISTINCT ON (x.module,x.market_key,x.rival,x.part)'],
     ['x.workspace_id=w AND x.cancellable','x.workspace_id=w AND x.cancellable,x.part'],
     ['ORDER BY x.module,x.market_key,x.rival,x.created_at DESC','ORDER BY x.module,x.market_key,x.rival,x.part,x.created_at DESC']]),
   -- One day of a domain takes its parts along. A named part goes alone.
   ('data.erase_link_state(uuid,text[],text)',ARRAY[
     ['day text)','day text, part_key text DEFAULT NULL::text)'],
     [$q$o.kind IN ('linkReport','marketLinks')$q$,
      $q$CASE WHEN part_key IS NULL THEN o.kind IN ('linkReport','marketLinks','targetLinkReport')
       ELSE o.kind='targetLinkReport' AND o.target_key=part_key END$q$]])
 ) changes(signature,steps) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   FOREACH step SLICE 1 IN ARRAY r.steps LOOP
     IF cardinality(string_to_array(definition,step[1]))<>2 THEN
       RAISE EXCEPTION 'Unexpected definition of %',r.signature; END IF;
     definition:=replace(definition,step[1],step[2]);
   END LOOP;
   EXECUTE 'DROP FUNCTION '||r.signature;
   EXECUTE definition;
 END LOOP;
END $grow$;

REVOKE ALL ON FUNCTION data.target_key(jsonb),jobs.market_blocks(jobs.market_order,bigint),
 data.target_documents(uuid,text[],text,text,text),data.domain_observations(uuid,text,integer),
 data.domain_orders(uuid,text),data.erase_link_state(uuid,text[],text,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.target_documents(uuid,text[],text,text,text),data.domain_observations(uuid,text,integer),
 data.domain_orders(uuid,text),data.erase_link_state(uuid,text[],text,text) TO cf_app;
