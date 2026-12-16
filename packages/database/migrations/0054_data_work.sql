CREATE TABLE "data"."data_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"source" text NOT NULL,
	"baseline" boolean NOT NULL,
	"checked_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"outcome" text NOT NULL,
	"keyword_id" uuid,
	"document_id" uuid,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "data_measurement" UNIQUE("workspace_id","package_id","checked_at"),
	CONSTRAINT "data_proof_bound" CHECK ("data"."data_evidence"."source" in ('ranking','gap','link') and ("data"."data_evidence"."source"='ranking')=("data"."data_evidence"."keyword_id" is not null) and ("data"."data_evidence"."source"='ranking')=("data"."data_evidence"."document_id" is null) and "data"."data_evidence"."baseline"=("data"."data_evidence"."outcome"='baseline') and "data"."data_evidence"."outcome" in ('baseline','improved','unchanged','worse') and "data"."data_evidence"."checked_at" < "data"."data_evidence"."expires_at" and jsonb_typeof("data"."data_evidence"."snapshot")='object' and "data"."data_evidence"."snapshot"->>'source'="data"."data_evidence"."source" and octet_length("data"."data_evidence"."snapshot"::text)<=4096)
);
--> statement-breakpoint
ALTER TABLE "data"."data_evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."data_evidence" ADD CONSTRAINT "data_evidence_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."data_evidence" ADD CONSTRAINT "data_proof_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."data_evidence" ADD CONSTRAINT "data_proof_keyword" FOREIGN KEY ("workspace_id","keyword_id") REFERENCES "data"."keyword"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."data_evidence" ADD CONSTRAINT "data_proof_document" FOREIGN KEY ("workspace_id","document_id") REFERENCES "data"."document"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_data_original" ON "data"."data_evidence" USING btree ("workspace_id","package_id") WHERE "data"."data_evidence"."baseline";--> statement-breakpoint
CREATE INDEX "data_evidence_keyword" ON "data"."data_evidence" USING btree ("workspace_id","keyword_id");--> statement-breakpoint
CREATE INDEX "data_evidence_document" ON "data"."data_evidence" USING btree ("workspace_id","document_id");--> statement-breakpoint
-- Work from stored rankings, keyword gaps and linked pages. Only the definer
-- functions below read or write the frozen observations. Nothing is purchased.
ALTER TABLE data.data_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.data_evidence TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION data.data_feature(source text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE source WHEN 'link' THEN 'backlinks' WHEN 'ranking' THEN 'keywords' WHEN 'gap' THEN 'keywords' END
$$;
CREATE FUNCTION data.data_day(body jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM (body->>'date')::date)*1000)::bigint WHERE body->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
$$;
CREATE FUNCTION data.data_page(url text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT url WHERE length(url)<=1024 AND url ~ '^https?://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(/[^?#[:space:][:cntrl:]\\]*)?$'
   AND url !~* '%(00|0a|0d)'
$$;
CREATE FUNCTION data.data_fingerprint(parts jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(parts::text,'UTF8')),'hex')
$$;

-- The latest own ranking of a tracked keyword, a rival's top-ten keyword
-- from the latest gap comparison and an own page that answers linked visits
-- with an error. Each source contributes at most ten candidates per run.
CREATE FUNCTION data.data_candidates(w uuid, domain text, moment bigint)
RETURNS TABLE(source text, fingerprint text, keyword_id uuid, document_id uuid, checked_at bigint, snapshot jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 (SELECT 'ranking',data.data_fingerprint(jsonb_build_array('data','ranking',k.id)),k.id,NULL::uuid,r.observed_at,
    jsonb_build_object('source','ranking','keyword',k.phrase,'url',r.landing,'position',r.position)
  FROM data.keyword k
  CROSS JOIN LATERAL (SELECT x.observed_at,x.position,x.landing FROM data.keyword_reading x
    WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp' AND x.profile=''
    ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) r
  WHERE k.workspace_id=w AND k.tracked AND r.position BETWEEN 4 AND 20
    AND data.data_page(r.landing) IS NOT NULL AND data.expiry(r.observed_at)>moment
  ORDER BY r.position,k.normalized,k.id LIMIT 10)
 UNION ALL
 (SELECT 'gap',data.data_fingerprint(jsonb_build_array('data','gap',d.body#>>'{report,rival}',d.body->'market',lower(g->>'phrase'))),
    NULL::uuid,d.id,data.data_day(d.body),
    jsonb_build_object('source','gap','keyword',g->>'phrase','rival',d.body#>>'{report,rival}','url',g->>'url',
      'position',(g->>'position')::int,'volume',CASE WHEN jsonb_typeof(g#>'{stats,volume}')='number' THEN (g#>>'{stats,volume}')::bigint END)
  FROM (SELECT DISTINCT ON (x.body#>>'{report,rival}',x.body->'market') x.id,x.body FROM data.document x
    WHERE x.workspace_id=w AND x.kind='domainReport' AND x.body#>>'{report,type}'='gap'
      AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
    ORDER BY x.body#>>'{report,rival}',x.body->'market',x.body->>'date' DESC,x.updated_at DESC,x.id) d
  CROSS JOIN LATERAL jsonb_array_elements(d.body#>'{report,rows}') g
  WHERE jsonb_typeof(g->'position')='number' AND (g->>'position')::int<=10 AND data.data_page(g->>'url') IS NOT NULL
    AND data.expiry(data.data_day(d.body))>moment
  ORDER BY CASE WHEN jsonb_typeof(g#>'{stats,volume}')='number' THEN (g#>>'{stats,volume}')::numeric END DESC NULLS LAST,
    (g->>'position')::int,g->>'phrase' LIMIT 10)
 UNION ALL
 (SELECT 'link',data.data_fingerprint(jsonb_build_array('data','link',l->>'url')),NULL::uuid,d.id,data.data_day(d.body),
    jsonb_build_object('source','link','url',l->>'url','status',(l->>'status')::int,'links',(l->>'links')::bigint)
  FROM (SELECT x.id,x.body FROM data.document x
    WHERE x.workspace_id=w AND x.kind='linkReport' AND x.body#>>'{report,type}'='linkPages'
      AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
    ORDER BY x.body->>'date' DESC,x.updated_at DESC,x.id LIMIT 1) d
  CROSS JOIN LATERAL jsonb_array_elements(d.body#>'{report,rows}') l
  WHERE jsonb_typeof(l->'status')='number' AND (l->>'status')::int BETWEEN 400 AND 599
    AND jsonb_typeof(l->'links')='number' AND (l->>'links')::bigint>0
    AND data.data_page(l->>'url') IS NOT NULL AND data.expiry(data.data_day(d.body))>moment
  ORDER BY (l->>'links')::bigint DESC,l->>'url' LIMIT 10)
$$;

-- A repeated run finds the same fingerprints and adds nothing.
CREATE FUNCTION data.derive_data_work(w uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site app.workspace; moment bigint; made integer:=0; room integer; c record; task uuid;
 words boolean; links boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   THEN RAISE insufficient_privilege; END IF;
 PERFORM data.lock_site(w);
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 words:=app.module_site('keywords',true) IS NOT DISTINCT FROM w;
 links:=app.module_site('backlinks',true) IS NOT DISTINCT FROM w;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 room:=100-(SELECT count(*) FROM data.work_package WHERE workspace_id=w);
 FOR c IN SELECT * FROM data.data_candidates(w,site.domain,moment) LOOP
   EXIT WHEN room<=0;
   CONTINUE WHEN (c.source='link' AND NOT links) OR (c.source<>'link' AND NOT words)
     OR EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=c.fingerprint);
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
   VALUES(w,app.config('actor'),c.fingerprint,moment) RETURNING id INTO STRICT task;
   INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,keyword_id,document_id,snapshot)
   VALUES(w,task,c.source,true,c.checked_at,data.expiry(c.checked_at),'baseline',c.keyword_id,c.document_id,c.snapshot);
   made:=made+1; room:=room-1;
 END LOOP;
 IF made>0 THEN PERFORM app.changed(w); END IF;
 RETURN made;
END $$;

CREATE FUNCTION data.data_proof(e data.data_evidence) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN e.id IS NULL THEN NULL
   WHEN e.expires_at<=extract(epoch FROM statement_timestamp())*1000
     THEN jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at,'state','expired')
   ELSE jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at,'state','retained',
     'checkedAt',e.checked_at,'outcome',e.outcome,'snapshot',e.snapshot) END
$$;
CREATE FUNCTION data.read_data_work(w uuid, task uuid)
RETURNS TABLE(package_id uuid, source text, item jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id,b.source,jsonb_build_object('createdAt',p.created_at,'decision',p.decision,'decidedAt',p.decided_at,
   'before',data.data_proof(b),'after',data.data_proof(f.e))
 FROM data.work_package p
 JOIN data.data_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
 LEFT JOIN LATERAL (SELECT e FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=p.id
   AND NOT e.baseline ORDER BY e.checked_at DESC LIMIT 1) f ON true
 WHERE p.workspace_id=w AND (task IS NULL OR p.id=task)
   AND app.module_site(data.data_feature(b.source),false)=w
   AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
 ORDER BY p.created_at DESC,p.id LIMIT 100
$$;

-- A follow-up reads the newest stored observation after the decision and
-- after every earlier observation. Missing or ambiguous data records nothing.
CREATE FUNCTION data.data_followup(w uuid, b data.data_evidence, since bigint, domain text)
RETURNS TABLE(checked_at bigint, document_id uuid, outcome text, snapshot jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.observed_at,NULL::uuid,
   CASE WHEN r.position IS NULL OR r.position>(b.snapshot->>'position')::int THEN 'worse'
     WHEN r.position<(b.snapshot->>'position')::int THEN 'improved' ELSE 'unchanged' END,
   jsonb_build_object('source','ranking','keyword',k.phrase,'url',CASE WHEN r.position IS NOT NULL THEN data.data_page(r.landing) END,'position',r.position)
 FROM data.keyword k
 CROSS JOIN LATERAL (SELECT x.observed_at,x.position,x.landing,x.depth FROM data.keyword_reading x
   WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp' AND x.profile=''
   ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) r
 WHERE b.source='ranking' AND k.workspace_id=w AND k.id=b.keyword_id AND r.observed_at>since
   AND (r.position IS NOT NULL OR r.depth>=(b.snapshot->>'position')::int)
 UNION ALL
 SELECT data.data_day(d.body),d.id,CASE WHEN g.row IS NULL THEN 'improved' ELSE 'unchanged' END,
   jsonb_build_object('source','gap','keyword',b.snapshot->>'keyword','rival',b.snapshot->>'rival',
     'url',CASE WHEN g.row IS NOT NULL THEN data.data_page(g.row->>'url') END,
     'position',CASE WHEN g.row IS NOT NULL THEN (g.row->>'position')::int END,'volume',b.snapshot->'volume')
 FROM data.document o
 CROSS JOIN LATERAL (SELECT x.id,x.body FROM data.document x
   WHERE x.workspace_id=w AND x.kind='domainReport' AND x.body#>>'{report,type}'='gap'
     AND x.body#>>'{report,rival}'=b.snapshot->>'rival' AND x.body->'market'=o.body->'market'
     AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
   ORDER BY x.body->>'date' DESC,x.updated_at DESC,x.id LIMIT 1) d
 LEFT JOIN LATERAL (SELECT y AS row FROM jsonb_array_elements(d.body#>'{report,rows}') y
   WHERE lower(y->>'phrase')=lower(b.snapshot->>'keyword') AND jsonb_typeof(y->'position')='number' LIMIT 1) g ON true
 WHERE b.source='gap' AND o.workspace_id=w AND o.id=b.document_id AND data.data_day(d.body)>since
   AND (g.row IS NOT NULL OR d.body->'partial'='false'::jsonb)
 UNION ALL
 SELECT data.data_day(d.body),d.id,CASE WHEN (l.row->>'status')::int<400 THEN 'improved' ELSE 'unchanged' END,
   jsonb_build_object('source','link','url',b.snapshot->>'url','status',(l.row->>'status')::int,'links',(l.row->>'links')::bigint)
 FROM (SELECT x.id,x.body FROM data.document x
   WHERE x.workspace_id=w AND x.kind='linkReport' AND x.body#>>'{report,type}'='linkPages'
     AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
   ORDER BY x.body->>'date' DESC,x.updated_at DESC,x.id LIMIT 1) d
 CROSS JOIN LATERAL (SELECT y AS row FROM jsonb_array_elements(d.body#>'{report,rows}') y
   WHERE y->>'url'=b.snapshot->>'url' AND jsonb_typeof(y->'status')='number' AND jsonb_typeof(y->'links')='number'
     AND (y->>'status')::int BETWEEN 100 AND 599 LIMIT 1) l
 WHERE b.source='link' AND data.data_day(d.body)>since
$$;

CREATE FUNCTION data.change_data_work(w uuid, task uuid, action_name text, expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; b data.data_evidence; site app.workspace; moment bigint; since bigint; n record;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.permits(w,true) IS NOT TRUE OR task IS NULL OR action_name IS NULL
    OR action_name NOT IN ('applied','declined','measure') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO b FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 PERFORM app.lock_module(w,data.data_feature(b.source));
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF b.expires_at<=moment THEN RETURN 'detail_expired'; END IF;
 IF action_name<>'measure' THEN
   IF p.decision=action_name THEN RETURN task::text; END IF;
   IF p.decision IS NOT NULL OR site.revision IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
   UPDATE data.work_package SET decision=action_name,decided_at=moment,decided_by=app.config('actor')
   WHERE workspace_id=w AND id=task;
 ELSE
   IF p.decision IS DISTINCT FROM 'applied' OR site.revision IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
   IF (SELECT count(*) FROM data.data_evidence WHERE workspace_id=w AND package_id=task)>=33
     THEN RETURN 'limit_reached'; END IF;
   SELECT greatest(max(e.checked_at),p.decided_at) INTO since FROM data.data_evidence e
   WHERE e.workspace_id=w AND e.package_id=task;
   SELECT * INTO n FROM data.data_followup(w,b,since,site.domain) f WHERE f.checked_at<moment LIMIT 1;
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
   INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,keyword_id,document_id,snapshot)
   VALUES(w,task,b.source,false,n.checked_at,data.expiry(n.checked_at),n.outcome,b.keyword_id,n.document_id,n.snapshot);
 END IF;
 PERFORM app.changed(w);
 RETURN task::text;
EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range
  THEN RETURN 'conflict';
END $$;

-- Erasing the keyword or document removes its observations. Without the
-- original observation the package has no evidence and goes as well.
CREATE FUNCTION data.drop_data_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.baseline THEN DELETE FROM data.work_package WHERE workspace_id=OLD.workspace_id AND id=OLD.package_id; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER drop_data_work AFTER DELETE ON data.data_evidence FOR EACH ROW EXECUTE FUNCTION data.drop_data_work();

REVOKE ALL ON FUNCTION data.data_feature(text),data.data_day(jsonb),data.data_page(text),data.data_fingerprint(jsonb),
 data.data_candidates(uuid,text,bigint),data.derive_data_work(uuid),data.data_proof(data.data_evidence),
 data.read_data_work(uuid,uuid),data.data_followup(uuid,data.data_evidence,bigint,text),
 data.change_data_work(uuid,uuid,text,integer),data.drop_data_work() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.derive_data_work(uuid),data.read_data_work(uuid,uuid),
 data.change_data_work(uuid,uuid,text,integer) TO cf_app;
