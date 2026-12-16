-- A directory groups URLs by the first literal path segment ending in '/'.
-- Aggregate the filtered set once. Only the selected twenty rows may include
-- excerpts, language and schema labels. Old captures have no technical data.
-- Single URL lookups and 10,000-URL filters share this statement. Replanning
-- per invocation avoids reusing a one-page nested loop for a large listing.
CREATE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE is_static boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR kind IS NULL OR kind NOT IN ('all','issues','errors','clean')
   OR ordering IS NULL OR ordering NOT IN ('path','status','incoming','outgoing','findings') OR reverse_order IS NULL
   OR structure_filter IS NULL OR structure_filter NOT IN ('all','with','attention','without','unmeasured')
   OR criterion NOT IN ('noindex','no_canonical','different_canonical','no_title','no_description','no_h1',
     'missing_alt','no_lang','no_viewport','no_sources','no_targets','no_markup','bad_markup','http_4xx','http_5xx')
   OR length(directory)>600 OR directory !~ '^/([^/]+/)?$' OR by_folder IS NULL
   OR (by_folder AND (focus IS NOT NULL OR directory IS NOT NULL))
 THEN RAISE insufficient_privilege; END IF;
 SELECT source='export' INTO is_static FROM data.audit WHERE workspace_id=w AND id=a;
 RETURN (WITH connected AS MATERIALIZED (
   SELECT DISTINCT CASE WHEN criterion='no_sources' THEN e.dst ELSE e.src END AS ordinal
   FROM data.graph e WHERE criterion IN ('no_sources','no_targets')
     AND e.workspace_id=w AND e.audit_id=a AND e.src<>e.dst
 ), measured AS (
   SELECT p.ordinal,u.path,coalesce(substring(u.path FROM '^/[^/]+/'),'/') AS folder,
     CASE ordering WHEN 'status' THEN p.status WHEN 'incoming' THEN p.incoming
       WHEN 'outgoing' THEN p.outgoing WHEN 'findings' THEN cardinality(p.issues) END AS metric,
     p.status,p.facts IS NOT NULL AS analyzed,cardinality(p.issues)>0 AS affected,
     (p.facts->>'noindex')::boolean AS noindex,(p.facts->>'canonicals')::int=0 AS canonical_missing,
     (p.facts->>'titles')::int=0 AS title_missing,(p.facts->>'descriptions')::int=0 AS description_missing,
     (p.facts->>'headings')::int=0 AS h1_missing,NOT (p.facts->>'language')::boolean AS lang_missing,
     (p.facts->>'missingAlt')::int AS missing_alt,
     p.facts->'technical' IS NOT NULL AS technical,
     (p.facts#>>'{technical,canonical}') IN ('internal','external') AS different_canonical,
     NOT (p.facts#>>'{technical,viewport}')::boolean AS viewport_missing,
     (p.facts#>>'{technical,images}')::int AS images,(p.facts#>>'{technical,unsizedImages}')::int AS unsized_images,
     (p.facts#>>'{technical,lazyImages}')::int AS lazy_images,
     (p.facts#>>'{content,words}')::int AS words,(p.facts#>>'{content,paragraphs}')::int AS paragraphs,
     (p.facts#>>'{structured,blocks}')::int AS blocks,
     (p.facts#>>'{structured,malformed}')::int+(p.facts#>>'{structured,untyped}')::int+
       (p.facts#>>'{structured,skipped}')::int>0 AS markup_attention
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND (focus IS NULL OR focus=p.url_id)
     AND (needle IS NULL OR strpos(lower(u.path),lower(needle))>0)
     AND CASE kind WHEN 'errors' THEN NOT is_static AND p.status>=400 WHEN 'issues' THEN cardinality(p.issues)>0
       WHEN 'clean' THEN cardinality(p.issues)=0 ELSE true END
 ), filtered AS MATERIALIZED (
   SELECT m.* FROM measured m WHERE (directory IS NULL OR m.folder=directory)
     AND CASE structure_filter WHEN 'with' THEN m.blocks>0 WHEN 'without' THEN m.blocks=0
       WHEN 'unmeasured' THEN m.blocks IS NULL WHEN 'attention' THEN m.markup_attention ELSE true END
     AND CASE criterion
       WHEN 'noindex' THEN m.noindex WHEN 'no_canonical' THEN m.canonical_missing
       WHEN 'different_canonical' THEN m.different_canonical WHEN 'no_title' THEN m.title_missing
       WHEN 'no_description' THEN m.description_missing WHEN 'no_h1' THEN m.h1_missing
       WHEN 'missing_alt' THEN m.missing_alt>0 WHEN 'no_lang' THEN m.lang_missing WHEN 'no_viewport' THEN m.viewport_missing
       WHEN 'no_sources' THEN m.ordinal NOT IN (SELECT ordinal FROM connected)
       WHEN 'no_targets' THEN m.analyzed AND m.ordinal NOT IN (SELECT ordinal FROM connected)
       WHEN 'no_markup' THEN m.blocks=0 WHEN 'bad_markup' THEN m.markup_attention
       WHEN 'http_4xx' THEN NOT is_static AND m.status BETWEEN 400 AND 499
       WHEN 'http_5xx' THEN NOT is_static AND m.status BETWEEN 500 AND 599
       ELSE true END
 ), groups AS MATERIALIZED (
   SELECT CASE WHEN by_folder THEN f.folder END AS folder,count(*) AS amount,
     jsonb_build_object(
       'checked',count(*),'affected',count(*) FILTER(WHERE affected),
       'httpErrors',CASE WHEN NOT is_static THEN count(*) FILTER(WHERE status>=400) END,
       'analyzed',count(*) FILTER(WHERE analyzed),'noindex',count(*) FILTER(WHERE noindex),
       'noCanonical',count(*) FILTER(WHERE canonical_missing),'differentCanonical',count(*) FILTER(WHERE different_canonical),
       'noTitle',count(*) FILTER(WHERE title_missing),'noDescription',count(*) FILTER(WHERE description_missing),
       'noHeading',count(*) FILTER(WHERE h1_missing),'noLanguage',count(*) FILTER(WHERE lang_missing),
       'noViewport',count(*) FILTER(WHERE viewport_missing),'technical',count(*) FILTER(WHERE technical),
       'images',coalesce(sum(images),0),'missingAlt',coalesce(sum(missing_alt),0),
       'lazyImages',coalesce(sum(lazy_images),0),'unsizedImages',coalesce(sum(unsized_images),0),
       'content',count(words),'words',coalesce(sum(words),0),'paragraphs',coalesce(sum(paragraphs),0),
       'markup',count(blocks),'withMarkup',count(*) FILTER(WHERE blocks>0),'badMarkup',count(*) FILTER(WHERE markup_attention)
     ) AS stats
   FROM filtered f GROUP BY ROLLUP(CASE WHEN by_folder THEN f.folder END)
   HAVING by_folder OR GROUPING(CASE WHEN by_folder THEN f.folder END)=1
 ), candidates AS (
   SELECT f.ordinal,f.path,f.metric,NULL::jsonb AS segment FROM filtered f WHERE NOT by_folder
   UNION ALL
   SELECT NULL,g.folder,g.amount,jsonb_build_object('folder',g.folder,'stats',g.stats)
   FROM groups g WHERE by_folder AND g.folder IS NOT NULL
 ), selected AS (
   SELECT c.*,count(*) OVER() AS total,row_number() OVER sorting AS pos
   FROM candidates c WINDOW sorting AS (ORDER BY
     CASE WHEN NOT reverse_order THEN c.metric END ASC,
     CASE WHEN reverse_order THEN c.metric END DESC,
     CASE WHEN reverse_order AND ordering='path' AND NOT by_folder THEN c.path END COLLATE "C" DESC,
     c.path COLLATE "C",c.ordinal)
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',coalesce(max(s.total),0),'stats',(SELECT stats FROM groups WHERE folder IS NULL),
   'rows',coalesce(jsonb_agg(CASE WHEN by_folder THEN s.segment ELSE jsonb_build_object(
     'ordinal',s.ordinal,'urlId',p.url_id,'path',s.path,'status',CASE WHEN NOT is_static THEN p.status END,
     'issues',p.issues,'incoming',p.incoming,'outgoing',p.outgoing,
     'facts',CASE WHEN p.facts IS NOT NULL THEN jsonb_build_object(
       'titles',p.facts->'titles','title',p.facts->'title','headings',p.facts->'headings',
       'descriptions',p.facts->'descriptions','description',p.facts->'description',
       'language',p.facts->'language','missingAlt',p.facts->'missingAlt',
       'noindex',p.facts->'noindex','canonicals',p.facts->'canonicals'
     ) || CASE WHEN p.facts->'structured' IS NOT NULL THEN jsonb_build_object('structured',jsonb_build_object(
       'blocks',p.facts#>'{structured,blocks}','malformed',p.facts#>'{structured,malformed}',
       'untyped',p.facts#>'{structured,untyped}','skipped',p.facts#>'{structured,skipped}',
       'entities',p.facts#>'{structured,entities}','unknown',p.facts#>'{structured,unknown}','types',p.facts#>'{structured,types}'
     )) ELSE '{}'::jsonb END || CASE WHEN p.facts->'content' IS NOT NULL THEN jsonb_build_object('content',jsonb_build_object(
       'words',p.facts#>'{content,words}','sentences',p.facts#>'{content,sentences}',
       'paragraphs',p.facts#>'{content,paragraphs}','longestParagraph',p.facts#>'{content,longestParagraph}',
       'subheadings',p.facts#>'{content,subheadings}','lists',p.facts#>'{content,lists}'
     ) || CASE WHEN p.facts#>'{content,paragraphWords}' IS NOT NULL THEN jsonb_build_object(
       'paragraphWords',p.facts#>'{content,paragraphWords}'
     ) ELSE '{}'::jsonb END) ELSE '{}'::jsonb END || CASE WHEN p.facts->'technical' IS NOT NULL THEN jsonb_build_object('technical',jsonb_build_object(
       'canonical',p.facts#>'{technical,canonical}','canonicalPath',p.facts#>'{technical,canonicalPath}',
       'lang',p.facts#>'{technical,lang}','alternates',p.facts#>'{technical,alternates}',
       'invalidAlternates',p.facts#>'{technical,invalidAlternates}','defaultAlternate',p.facts#>'{technical,defaultAlternate}',
       'nofollow',p.facts#>'{technical,nofollow}','viewport',p.facts#>'{technical,viewport}',
       'images',p.facts#>'{technical,images}','emptyAlt',p.facts#>'{technical,emptyAlt}',
       'unsizedImages',p.facts#>'{technical,unsizedImages}','lazyImages',p.facts#>'{technical,lazyImages}',
       'scripts',p.facts#>'{technical,scripts}','stylesheets',p.facts#>'{technical,stylesheets}',
       'titleChars',p.facts#>'{technical,titleChars}','descriptionChars',p.facts#>'{technical,descriptionChars}'
     )) ELSE '{}'::jsonb END END
   ) END ORDER BY s.pos),'[]'::jsonb))
 FROM selected s LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=s.ordinal);
END $$;

-- Resolve only the bounded click path selected by the server's shortest-path
-- analysis. Run-local ordinals never leave the service.
CREATE FUNCTION data.insight_route(w uuid,a uuid,ordinals int[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF ordinals IS NULL OR cardinality(ordinals) NOT BETWEEN 1 AND 24 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_agg(jsonb_build_object('urlId',p.url_id,'path',u.path) ORDER BY q.pos)
   FROM unnest(ordinals) WITH ORDINALITY AS q(ordinal,pos)
   JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=q.ordinal
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id);
END $$;

-- Compare destinations by stable URL identity, never by crawl sequence.
-- Equal templates expand from data.graph. The stored occurrence order is
-- canonical. Missing edges in a partial run do not prove a removal or addition.
CREATE FUNCTION data.insight_link_changes(w uuid,a uuid,prior uuid,change_filter text,page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE compatible boolean; complete boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE OR data.insight_visible(w,prior) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR change_filter NOT IN ('added','removed','changed','uncertain')
 THEN RAISE insufficient_privilege; END IF;
 SELECT x.domain=y.domain AND x.source=y.source AND x.page_limit=y.page_limit
      AND x.rule_version=y.rule_version AND x.normalization=y.normalization,
      x.coverage='complete' AND y.coverage='complete'
 INTO compatible,complete
 FROM data.audit x JOIN data.audit y ON y.workspace_id=w AND y.id=a
 WHERE x.workspace_id=w AND x.id=prior AND x.checked_at<y.checked_at;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN (WITH edges AS MATERIALIZED (
   SELECT e.audit_id,sp.url_id AS source_id,tp.url_id AS target_id,e.placement,e.extra,
     jsonb_build_object('count',e.amount,'anchor',e.anchor,'flags',e.flags,'requested',e.requested,
       'status',CASE WHEN r.source<>'export' THEN tp.status END) AS summary
   FROM data.graph e
   JOIN data.audit r ON r.workspace_id=w AND r.id=e.audit_id
   JOIN data.audit_page sp ON sp.workspace_id=w AND sp.audit_id=e.audit_id AND sp.ordinal=e.src
   JOIN data.audit_page tp ON tp.workspace_id=w AND tp.audit_id=e.audit_id AND tp.ordinal=e.dst
   WHERE e.workspace_id=w AND e.audit_id IN (prior,a)
 ), paired AS (
   SELECT source_id,target_id,placement,x.summary AS earlier,y.summary AS later FROM
     (SELECT * FROM edges WHERE audit_id=prior) x FULL JOIN (SELECT * FROM edges WHERE audit_id=a) y
     USING (source_id,target_id,placement)
   WHERE x.summary IS DISTINCT FROM y.summary OR x.extra IS DISTINCT FROM y.extra
 ), differences AS MATERIALIZED (
   SELECT p.*,s.path AS source_path,t.path AS target_path,
     CASE WHEN compatible IS NOT TRUE THEN 'uncertain'
       WHEN p.earlier IS NOT NULL AND p.later IS NOT NULL THEN 'changed'
       WHEN complete IS NOT TRUE OR NOT EXISTS (
         SELECT FROM data.audit_page other WHERE other.workspace_id=w AND other.status=200 AND other.url_id=p.source_id
           AND other.audit_id=CASE WHEN p.earlier IS NULL THEN prior ELSE a END
       ) THEN 'uncertain'
       WHEN p.earlier IS NULL THEN 'added' ELSE 'removed' END AS state
   FROM paired p JOIN data.url_ref s ON s.workspace_id=w AND s.id=p.source_id
   JOIN data.url_ref t ON t.workspace_id=w AND t.id=p.target_id
   WHERE needle IS NULL OR strpos(lower(s.path),lower(needle))>0 OR strpos(lower(t.path),lower(needle))>0
 ), selected AS (
   SELECT d.*,row_number() OVER (ORDER BY source_path COLLATE "C",target_path COLLATE "C",placement) AS pos
   FROM differences d WHERE change_filter IS NULL OR d.state=change_filter
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',count(*) FILTER(WHERE change_filter IS NULL OR state=change_filter),
   'counts',jsonb_build_object('added',count(*) FILTER(WHERE state='added'),'removed',count(*) FILTER(WHERE state='removed'),
     'changed',count(*) FILTER(WHERE state='changed'),'uncertain',count(*) FILTER(WHERE state='uncertain')),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',p.source_id,'path',p.source_path),
     'target',jsonb_build_object('urlId',p.target_id,'path',p.target_path),
     'placement',p.placement,'state',p.state,'before',p.earlier,'after',p.later
   ) ORDER BY p.pos) FROM selected p),'[]'::jsonb)
 ) FROM differences);
END $$;

REVOKE ALL ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean),
 data.insight_route(uuid,uuid,int[]),data.insight_link_changes(uuid,uuid,uuid,text,int,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean),
 data.insight_route(uuid,uuid,int[]),data.insight_link_changes(uuid,uuid,uuid,text,int,text) TO cf_app;
