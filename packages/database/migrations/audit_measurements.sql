-- Count only distinct, identified partners. A truncated example list leaves the change open.
CREATE FUNCTION data.duplicate_measured(w uuid,src uuid,dst uuid,u uuid,k text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((
   SELECT (p.facts->'relations'->>field)::int=(
     SELECT count(DISTINCT r.id)
     FROM jsonb_array_elements(p.facts#>'{relations,peers}') x(item)
     JOIN data.url_ref r ON r.workspace_id=w AND r.normalization=a.normalization
       AND r.host=0 AND r.path=x.item->>'path' AND r.id<>u
     JOIN data.audit_page partner ON partner.workspace_id=w AND partner.audit_id=src
       AND partner.url_id=r.id AND k=ANY(partner.issues)
     JOIN data.audit_page q ON q.workspace_id=w AND q.audit_id=dst AND q.url_id=r.id
     WHERE x.item->'fields' ? field AND q.status=200 AND data.rule_measured(k,q.facts)
   )
   FROM data.audit_page p JOIN data.audit a ON a.workspace_id=w AND a.id=src
   CROSS JOIN (SELECT CASE k WHEN 'title_duplicate' THEN 'title' WHEN 'description_duplicate' THEN 'description'
     WHEN 'heading_duplicate' THEN 'h1' WHEN 'content_duplicate' THEN 'content' END AS field) f
   WHERE p.workspace_id=w AND p.audit_id=src AND p.url_id=u AND k=ANY(p.issues)
     AND (p.facts->'relations'->>field)::int>0
 ),false)
$$;
REVOKE ALL ON FUNCTION data.duplicate_measured(uuid,uuid,uuid,uuid,text) FROM PUBLIC;

-- Older runs only have the log total. A known refusal is not an unvisited target.
CREATE FUNCTION data.sitemap_facts(w uuid,a uuid,f jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF f IS NULL OR NOT f ? 'sitemap' OR f ? 'sitemapTargetsChecked' THEN RETURN f; END IF;
 RETURN f||jsonb_build_object('sitemapTargetsChecked',coalesce((
   SELECT r.crawl_sitemap_unchecked=coalesce((f#>>'{listing,blocked}')::int,0)
     +coalesce((f#>>'{listing,transport}')::int,0)+coalesce((f#>>'{listing,unknownPolicy}')::int,0)
   FROM data.audit r WHERE r.workspace_id=w AND r.id=a
 ),false));
END $$;
REVOKE ALL ON FUNCTION data.sitemap_facts(uuid,uuid,jsonb) FROM PUBLIC;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.rule_incomplete(text,jsonb)',$a$WHEN k='sitemap_error' THEN$a$,
    $b$WHEN k IN ('sitemap_error','sitemap_blocked') AND f->>'sitemapTargetsChecked' IS DISTINCT FROM 'true' THEN true
   WHEN k='sitemap_error' THEN$b$),
   ('data.rule_measured(text,jsonb)',$a$WHEN k='canonical_multiple' THEN f->>'canonicals'='1'$a$,
    $b$WHEN k='canonical_multiple' THEN f->>'canonicals'='1' AND f#>>'{technical,canonical}' IN ('self','internal','external')$b$),
   ('data.page_evidence(jsonb,jsonb,boolean)',$a$'external','listing','depth'$a$,
    $b$'external','listing','sitemap','sitemapTargetsChecked','depth'$b$),
   ('data.insight_inventory(uuid,uuid,uuid,text,text,boolean,integer,text,text,text,text,boolean,text)',
    $a$data.page_evidence(r.item->'facts',p.facts,focus IS NOT NULL)$a$,
    $b$data.page_evidence(r.item->'facts',data.sitemap_facts(w,a,p.facts),focus IS NOT NULL)$b$),
   ('data.measured_pages(uuid,uuid,uuid,text)',$a$ELSE data.rule_comparable(k,e.facts,l.facts)$a$,
    $b$WHEN k IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate') THEN
         data.rule_comparable(k,e.facts,l.facts) AND data.duplicate_measured(w,earlier,later,e.url_id,k)
       WHEN k IN ('sitemap_error','sitemap_blocked') THEN data.rule_comparable(k,e.facts,data.sitemap_facts(w,later,l.facts))
       ELSE data.rule_comparable(k,e.facts,l.facts)$b$),
   ('data.measured_pages(uuid,uuid,uuid,text)',$a$ELSE data.rule_comparable(k,l.facts,e.facts)$a$,
    $b$WHEN k IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate') THEN
         data.rule_comparable(k,l.facts,e.facts) AND data.duplicate_measured(w,later,earlier,e.url_id,k)
       WHEN k IN ('sitemap_error','sitemap_blocked') THEN data.rule_comparable(k,l.facts,data.sitemap_facts(w,earlier,e.facts))
       ELSE data.rule_comparable(k,l.facts,e.facts)$b$),
   ('data.rule_settled(uuid,data.audit,data.audit_page,jsonb)',
    $a$WHEN data.rule_incomplete(prior->>'rule',p.facts) THEN false$a$,
    $b$WHEN prior->>'rule' IN ('canonical_multiple','sitemap_error','sitemap_blocked') AND NOT
      data.rule_measured(prior->>'rule',data.sitemap_facts(w,a.id,p.facts)) THEN false
   WHEN prior->>'rule' IN ('title_duplicate','description_duplicate','heading_duplicate','content_duplicate')
     AND p.facts->>'noindex'='false' AND p.facts#>>'{technical,canonical}' IN ('none','self')
     AND NOT data.duplicate_measured(w,(prior->>'assetRun')::uuid,a.id,p.url_id,prior->>'rule') THEN false
   WHEN data.rule_incomplete(prior->>'rule',data.sitemap_facts(w,a.id,p.facts)) THEN false$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
