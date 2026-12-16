-- Only a newly confirmed, interactive public run can add sitemap discovery.
-- This capability never attaches to a schedule, a recheck, or a previous approval.
CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.input ?| ARRAY['render','sitemap'] AND (
     session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL AND app.config('scheduled_lease') IS NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0
     AND NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap']='{}'::jsonb
     AND NEW.input->>'mode'='http' AND jsonb_typeof(NEW.input->'pageLimit')='number'
     AND NEW.input->>'pageLimit' ~ '^([1-9]|1[0-9]|2[0-5])$'
     AND (NOT NEW.input ? 'render' OR (NEW.input->'render'='true'::jsonb
          AND NEW.input->'pageLimit' IN ('1'::jsonb,'2'::jsonb,'3'::jsonb)))
     AND (NOT NEW.input ? 'sitemap' OR (NEW.input->'sitemap'='true'::jsonb
          AND NOT NEW.input ? 'packageId' AND NEW.input->'pageLimit'<>'1'::jsonb))
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER interactive_render AFTER INSERT ON jobs.operation
 FOR EACH ROW WHEN (NEW.input ?| ARRAY['render','sitemap'] OR
   (NEW.public_https_approval_id IS NOT NULL AND NEW.input ? 'packageId'))
 EXECUTE FUNCTION jobs.check_interactive_render();

-- Project only the measured sitemap state and source marker in the URL inventory.
CREATE OR REPLACE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE is_static boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR kind IS NULL OR kind NOT IN ('all','issues','errors','clean')
   OR ordering IS NULL OR ordering NOT IN ('path','status','incoming','outgoing','findings') OR reverse_order IS NULL
   OR structure_filter IS NULL OR structure_filter NOT IN ('all','with','attention','fields','without','unmeasured')
   OR criterion NOT IN ('canonical_problem','missing_return','same_title','same_description','same_h1','noindex','no_canonical','different_canonical','no_title','no_description','no_h1',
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
     p.facts#>>'{relations,canonical}' IN ('noindex','redirect','broken') AS canonical_problem,
     (p.facts#>>'{relations,hreflang,missing}')::int>0 AS missing_return,
     (p.facts#>>'{relations,title}')::int>0 AS same_title,
     (p.facts#>>'{relations,description}')::int>0 AS same_description,
     (p.facts#>>'{relations,h1}')::int>0 AS same_h1,
     p.facts->'technical' IS NOT NULL AS technical,
     (p.facts#>>'{technical,canonical}') IN ('internal','external') AS different_canonical,
     NOT (p.facts#>>'{technical,viewport}')::boolean AS viewport_missing,
     (p.facts#>>'{technical,images}')::int AS images,(p.facts#>>'{technical,unsizedImages}')::int AS unsized_images,
     (p.facts#>>'{technical,lazyImages}')::int AS lazy_images,
     (p.facts#>>'{content,words}')::int AS words,(p.facts#>>'{content,paragraphs}')::int AS paragraphs,
     (p.facts#>>'{structured,blocks}')::int AS blocks,
     (p.facts#>>'{structured,malformed}')::int+(p.facts#>>'{structured,untyped}')::int+
       (p.facts#>>'{structured,skipped}')::int>0 OR (p.facts#>>'{structured,profiles,version}'='1' AND (
        (p.facts#>>'{structured,profiles,affected}')::int>0 OR (p.facts#>>'{structured,profiles,limited}')::int>0)) AS markup_attention,
     p.facts#>>'{structured,profiles,version}'='1' AND (p.facts#>>'{structured,profiles,affected}')::int>0 AS field_notices
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND (focus IS NULL OR focus=p.url_id)
     AND (needle IS NULL OR strpos(lower(u.path),lower(needle))>0)
     AND CASE kind WHEN 'errors' THEN NOT is_static AND p.status>=400 WHEN 'issues' THEN cardinality(p.issues)>0
       WHEN 'clean' THEN cardinality(p.issues)=0 ELSE true END
 ), filtered AS MATERIALIZED (
   SELECT m.* FROM measured m WHERE (directory IS NULL OR m.folder=directory)
     AND CASE structure_filter WHEN 'with' THEN m.blocks>0 WHEN 'without' THEN m.blocks=0
       WHEN 'unmeasured' THEN m.blocks IS NULL WHEN 'attention' THEN m.markup_attention
       WHEN 'fields' THEN m.field_notices ELSE true END
     AND CASE criterion
       WHEN 'canonical_problem' THEN m.canonical_problem WHEN 'missing_return' THEN m.missing_return
       WHEN 'same_title' THEN m.same_title WHEN 'same_description' THEN m.same_description WHEN 'same_h1' THEN m.same_h1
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
     ) || CASE WHEN p.facts->>'renderFailure' IN ('unavailable','timeout','unsupported','oversize','script')
          THEN jsonb_build_object('renderFailure',p.facts->>'renderFailure') ELSE '{}'::jsonb END
       || CASE WHEN p.facts->>'sitemap' IN ('added','unchanged','limited','unavailable')
          THEN jsonb_build_object('sitemap',p.facts->>'sitemap') ELSE '{}'::jsonb END
       || CASE WHEN p.facts->'fromSitemap'='true'::jsonb
          THEN jsonb_build_object('fromSitemap',true) ELSE '{}'::jsonb END
       || CASE WHEN p.facts ? 'relations' THEN jsonb_build_object('relations',jsonb_strip_nulls(jsonb_build_object(
         'title',(p.facts#>>'{relations,title}')::int, 'description',(p.facts#>>'{relations,description}')::int,
         'h1',(p.facts#>>'{relations,h1}')::int,'canonical',p.facts#>>'{relations,canonical}',
         'hreflang',CASE WHEN p.facts#>'{relations,hreflang}' IS NOT NULL THEN jsonb_build_object(
           'checked',(p.facts#>>'{relations,hreflang,checked}')::int,'missing',(p.facts#>>'{relations,hreflang,missing}')::int
         ) END
       ))) ELSE '{}'::jsonb END
       || CASE WHEN p.facts->'structured' IS NOT NULL THEN jsonb_build_object('structured',jsonb_build_object(
       'blocks',p.facts#>'{structured,blocks}','malformed',p.facts#>'{structured,malformed}',
       'untyped',p.facts#>'{structured,untyped}','skipped',p.facts#>'{structured,skipped}',
       'entities',p.facts#>'{structured,entities}','unknown',p.facts#>'{structured,unknown}','types',p.facts#>'{structured,types}'
     ) || CASE WHEN p.facts#>>'{structured,profiles,version}'='1' THEN jsonb_build_object('profiles',jsonb_build_object(
       'version',1,'checked',(p.facts#>>'{structured,profiles,checked}')::int,
       'limited',(p.facts#>>'{structured,profiles,limited}')::int,
       'affected',(p.facts#>>'{structured,profiles,affected}')::int,
       'hints',coalesce((SELECT jsonb_object_agg(k,v::int)
        FROM jsonb_each_text(p.facts#>'{structured,profiles,hints}') AS notices(k,v)
        WHERE k IN (
         'Product.name','Product.offers','Product.offers.price',
         'Product.offers.priceCurrency','BreadcrumbList.itemListElement','BreadcrumbList.position',
         'BreadcrumbList.name','BreadcrumbList.item','Event.name',
         'Event.location','Event.startDate','Event.previousStartDate',
         'Recipe.name','Recipe.image','VideoObject.name',
         'VideoObject.thumbnailUrl','VideoObject.uploadDate','LocalBusiness.name',
         'LocalBusiness.address'
        )),'{}'::jsonb)
     )) ELSE '{}'::jsonb END) ELSE '{}'::jsonb END || CASE WHEN p.facts->'content' IS NOT NULL THEN jsonb_build_object('content',jsonb_build_object(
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
