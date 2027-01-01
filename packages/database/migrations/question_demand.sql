-- One current measure per question and platform. The answer stays in its check.
CREATE TABLE data.question_demand (
 workspace_id uuid NOT NULL CONSTRAINT question_demand_workspace_id_workspace_id_fk REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL CONSTRAINT question_demand_organization_id_organization_id_fk REFERENCES app.organization(id) ON DELETE CASCADE,
 market text NOT NULL,
 language text NOT NULL,
 key text NOT NULL,
 engine text NOT NULL,
 check_id uuid NOT NULL REFERENCES data.domain_check(id) ON DELETE CASCADE,
 estimate bigint,
 place integer,
 observed_at bigint NOT NULL,
 CONSTRAINT question_demand_workspace_id_market_language_key_engine_pk PRIMARY KEY (workspace_id,market,language,key,engine),
 CONSTRAINT question_demand_bound CHECK ("market" ~ '^[A-Z]{2}$' and "language" ~ '^[a-z]{2}$' and length("key") between 2 and 512 and "engine" in ('google','chatgpt') and "estimate" between 0 and 10000000000 and "place" between 1 and 2000 and "observed_at">0)
);
CREATE INDEX question_demand_check ON data.question_demand(check_id);
ALTER TABLE data.question_demand ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.question_demand FORCE ROW LEVEL SECURITY;
REVOKE ALL ON data.question_demand FROM PUBLIC,cf_auth,cf_worker,cf_app;
CREATE POLICY maintenance ON data.question_demand TO cf_migrate USING (true) WITH CHECK (true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.question_demand','erase','workspace_id=$1','organization_id=$1',NULL,'{}'::jsonb,'' FROM app.erasure_rule;

-- Keep normalized keys with their original page for reuse after a newer measurement.
ALTER TABLE data.domain_check_page ADD COLUMN question_keys jsonb
 CHECK (module='storedAnswers' AND jsonb_typeof(question_keys)='array'
   AND jsonb_array_length(question_keys)<=250 OR question_keys IS NULL);

ALTER TABLE data.keyword DROP CONSTRAINT keyword_values;
ALTER TABLE data.keyword ADD CONSTRAINT keyword_values CHECK (length("phrase") between 1 and 180 and length("normalized") between 1 and 512 and "source" in ('csv','manual','autocomplete','search_console','audit','domains','ideas','ai_answers') and ("adopted_at" is not null or "source" in ('csv','manual')) and "market" ~ '^[A-Z]{2}$' and "language" in ('de','en') and "device" in ('mobile','desktop') and "engine"='google' and length("location")<=64 and cardinality("lists")<=20) NOT VALID;
-- @online
ALTER TABLE data.keyword VALIDATE CONSTRAINT keyword_values;
ALTER TABLE data.discovery_candidate DROP CONSTRAINT discovery_candidate_bound;
ALTER TABLE data.discovery_candidate ADD CONSTRAINT discovery_candidate_bound CHECK (
  length(key) BETWEEN 1 AND 512 AND length(phrase) BETWEEN 1 AND 180 AND phrase !~ '[[:cntrl:]]'
  AND words BETWEEN 1 AND 40 AND (question IS NULL OR length(question) BETWEEN 1 AND 20)
  AND cardinality(sources) BETWEEN 1 AND 13
  AND sources <@ ARRAY['seed','autocomplete','questions','search_console','saved','audit','serp_related','related','competitor','fanout','fanout_stated','supplier_related','ai_answers']::text[]
  AND jsonb_typeof(provenance)='array' AND octet_length(provenance::text)<=8192 AND created_at>0
) NOT VALID;
-- @online
ALTER TABLE data.discovery_candidate VALIDATE CONSTRAINT discovery_candidate_bound;

-- Gate projection and export independently. A deleted or moved check supplies no data.
CREATE FUNCTION data.question_open(w uuid,cid uuid,exporting boolean,from_check boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM data.domain_check c JOIN app.workspace a ON a.id=c.workspace_id AND a.organization_id=c.organization_id
   JOIN jobs.check_order o ON o.id=c.purchase_id AND o.check_id=c.id AND o.organization_id=a.organization_id
     AND o.workspace_id=a.id AND o.customer_id=a.customer_id AND o.state='settled'
   WHERE c.id=cid AND c.workspace_id=w AND w=app.module_site('keywords',false)
     AND c.kind='mentions' AND c.state='complete' AND (c.scope ? 'research' OR c.scope ? 'engine')
     AND (NOT from_check OR (data.check_site(c.organization_id,w,false,'visibility') IS NOT NULL
       AND (app.channel()='app' OR app.grant_allows(w,'ai_visibility','read'))))
     AND NOT app.in_trash(c.organization_id,'ai_visibility.check',c.number::text)
     AND (NOT EXISTS(SELECT FROM billing.connect_order l WHERE l.id=o.id AND l.source='check')
       OR billing.connect_kept(o.id,CASE WHEN exporting THEN 'export' ELSE 'show' END) IS TRUE)
     AND (app.channel()='app' OR o.simulated OR (
       (NOT EXISTS(SELECT FROM billing.connect_order l WHERE l.id=o.id AND l.source='check')
        OR billing.connect_covers(o.scope_key,billing.check_product(o.kind),app.sharing_channel()))
       AND billing.supplier_permitted(c.organization_id,w,o.epoch,o.scope_key,billing.check_product(o.kind),
          app.sharing_channel(),(SELECT substr(i.binding,7)::uuid FROM app.identity() i WHERE i.granted_site=app.grant_marker()))))
     AND (NOT exporting OR o.simulated OR
       (app.channel()='app' AND o.channel='selfhost' AND NOT EXISTS(
         SELECT FROM billing.connect_order l WHERE l.id=o.id AND l.source='check'))
       OR ((NOT EXISTS(SELECT FROM billing.connect_order l WHERE l.id=o.id AND l.source='check')
           OR billing.connect_covers(o.scope_key,billing.check_product(o.kind),'export'))
         AND billing.supplier_permitted(c.organization_id,w,o.epoch,o.scope_key,billing.check_product(o.kind),
           'export',c.organization_id))))
$$;
REVOKE ALL ON FUNCTION data.question_open(uuid,uuid,boolean,boolean) FROM PUBLIC,cf_auth,cf_worker;
GRANT EXECUTE ON FUNCTION data.question_open(uuid,uuid,boolean,boolean) TO cf_app;
CREATE POLICY demand_read ON data.question_demand FOR SELECT TO cf_app USING (
 workspace_id=(SELECT app.module_site('keywords',false)) AND organization_id=app.config('org')::uuid
 AND data.question_open(workspace_id,check_id,current_setting('cf.question_export',true) IS NOT DISTINCT FROM 'yes'));
GRANT SELECT (workspace_id,market,language,key,engine,estimate,place,observed_at) ON data.question_demand TO cf_app;

-- Admission uses the actor, never the organization or domain supplied by a client.
CREATE FUNCTION data.question_target(team uuid,w uuid,host text,market_key text,n integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM (SELECT data.check_site(team,w,true,'keywords') AS home) s
   WHERE session_user='cf_app' AND s.home IS NOT NULL AND host IN (s.home,regexp_replace(s.home,'^www\.',''))
    AND data.check_site(team,w,true,'visibility')=s.home
    AND (data.check_member(team,'mentions',true)).user_id IS NOT NULL
    AND (app.channel()='app' OR (app.grant_allows(w,'research','buy') AND app.grant_allows(w,'ai_visibility','buy')))
    AND (n IS NULL OR EXISTS(SELECT FROM data.discovery_run r WHERE r.workspace_id=w AND r.organization_id=team
       AND r.number=n AND NOT r.removed AND r.market||'|'||r.language=market_key)))
$$;
REVOKE ALL ON FUNCTION data.question_target(uuid,uuid,text,text,integer) FROM PUBLIC,cf_auth,cf_worker;
GRANT EXECUTE ON FUNCTION data.question_target(uuid,uuid,text,text,integer) TO cf_app;

CREATE FUNCTION jobs.question_live(o jobs.check_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace a JOIN app.organization g ON g.id=a.organization_id
   CROSS JOIN app.installation i CROSS JOIN LATERAL app.authority(o.actor,a.id) who
   WHERE a.id=o.workspace_id AND a.organization_id=o.organization_id AND a.customer_id=o.customer_id
     AND o.input->>'domain' IN (a.domain,regexp_replace(a.domain,'^www\.',''))
     AND who.org=o.organization_id AND who.writable AND i.enabled AND NOT i.paused AND i.epoch=o.epoch
     AND NOT ARRAY['visibility','keywords'] && (i.disabled_modules||g.disabled_modules||app.setup_hidden(a.id))
     AND NOT EXISTS(SELECT FROM jobs.agent_order link JOIN jobs.agent_offer p ON p.id=link.offer_id
       WHERE link.order_id=o.id AND link.source=billing.check_source(o.kind) AND NOT EXISTS(
         SELECT FROM app.grant_right h WHERE h.grant_id=p.grant_id AND h.area='research' AND h.need='buy'))
     AND (NOT (o.input->'scope' ? 'research') OR EXISTS(SELECT FROM data.discovery_run r
       WHERE r.workspace_id=a.id AND r.organization_id=g.id AND NOT r.removed
         AND r.number=(o.input#>>'{scope,research}')::integer AND r.market||'|'||r.language=o.input->>'market')))
$$;

-- The verified page is the only source of numbers. Equal keys keep one row per platform.
CREATE FUNCTION jobs.capture_questions(o jobs.check_order,p data.domain_check_page) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p.check_id IS DISTINCT FROM o.check_id OR NOT EXISTS(SELECT FROM data.domain_check c WHERE c.id=o.check_id
    AND c.organization_id=o.organization_id AND c.workspace_id=o.workspace_id AND c.purchase_id=o.id
    AND c.state='complete' AND c.kind='mentions') THEN RETURN; END IF;
 WITH rows AS (
  SELECT x.*,p.body#>'{stored,rows}'->x.idx AS answer
  FROM jsonb_to_recordset(p.question_keys) AS x(idx integer,key text,place integer)
 )
 INSERT INTO data.question_demand AS d(workspace_id,organization_id,market,language,key,engine,check_id,estimate,place,observed_at)
 SELECT DISTINCT ON (key,answer->>'engine') o.workspace_id,o.organization_id,split_part(o.input->>'market','|',1),
  split_part(o.input->>'market','|',2),key,answer->>'engine',o.check_id,CASE answer->>'engine'
   WHEN 'google' THEN (answer->>'volume')::bigint ELSE (answer#>>'{aiRequests,estimate}')::bigint END,
  place,coalesce((answer->>'seen')::bigint,(answer#>>'{aiRequests,observedAt}')::bigint,o.accepted_at)
 FROM rows ORDER BY key,answer->>'engine',idx
 ON CONFLICT (workspace_id,market,language,key,engine) DO UPDATE SET
   (check_id,estimate,place,observed_at)=(excluded.check_id,
     excluded.estimate,excluded.place,excluded.observed_at)
 WHERE d.organization_id=excluded.organization_id AND d.observed_at<=excluded.observed_at
   AND d.check_id<>excluded.check_id;
END $$;

CREATE FUNCTION data.publish_questions(c data.domain_check,n integer) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.discovery_run; p data.domain_check_page; at_ms bigint:=billing.now_ms(); found_count integer;
  progress jsonb; omitted_count integer;
BEGIN
 SELECT * INTO r FROM data.discovery_run WHERE workspace_id=c.workspace_id AND organization_id=c.organization_id
   AND number=n AND NOT removed AND market||'|'||language=c.market_key FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO p FROM data.domain_check_page WHERE check_id=c.id AND module='storedAnswers' AND page=1;
 IF p.body IS NULL OR p.question_keys IS NULL THEN RETURN false; END IF;
 IF r.sources#>>'{ai_answers,last}'=c.id::text THEN RETURN true; END IF;
 WITH input AS (
   SELECT DISTINCT ON (d.key) d.key,d.word,d.idx AS row_index,p.body->'stored'->'rows'->d.idx->>'question' AS phrase
   FROM jsonb_to_recordset(p.question_keys) AS d(idx integer,key text,word text) ORDER BY d.key,d.idx
 ), room AS (
   SELECT greatest(0,5000-count(*)) AS left_count FROM data.discovery_candidate WHERE run_id=r.id AND workspace_id=r.workspace_id
 ), chosen AS (
   SELECT i.*,row_number() OVER (PARTITION BY k.key IS NULL ORDER BY i.row_index) AS pos,k.key IS NOT NULL AS known
   FROM input i LEFT JOIN data.discovery_candidate k ON k.run_id=r.id AND k.workspace_id=r.workspace_id AND k.key=i.key
 )
 INSERT INTO data.discovery_candidate AS old(run_id,workspace_id,key,phrase,words,question,sources,provenance,created_at)
 SELECT r.id,r.workspace_id,key,phrase,cardinality(string_to_array(key,' ')),word,
   ARRAY['ai_answers'],jsonb_build_array(jsonb_build_object('source','ai_answers','checkId',c.id)),at_ms
 FROM chosen WHERE known OR pos<=(SELECT left_count FROM room)
 ON CONFLICT (run_id,key) DO UPDATE SET
   sources=ARRAY(SELECT DISTINCT v FROM unnest(old.sources||excluded.sources) v ORDER BY v),
   provenance=data.discovery_origins(old.provenance||excluded.provenance),
   question=coalesce(old.question,excluded.question)
 WHERE old.workspace_id=excluded.workspace_id AND NOT old.provenance @> excluded.provenance;

 SELECT count(*) INTO found_count FROM data.discovery_candidate
   WHERE workspace_id=r.workspace_id AND run_id=r.id AND 'ai_answers'=ANY(sources);
 SELECT count(DISTINCT q.key) INTO omitted_count
 FROM jsonb_to_recordset(p.question_keys) AS q(key text)
 WHERE NOT EXISTS(SELECT FROM data.discovery_candidate k
   WHERE k.workspace_id=r.workspace_id AND k.run_id=r.id AND k.key=q.key);
 progress:=jsonb_build_object('state','done','found',found_count,'done',1,'total',1,'last',c.id,
   'omitted',omitted_count);
 UPDATE data.discovery_run SET updated_at=greatest(updated_at+1,at_ms),
   sources=sources||jsonb_build_object('ai_answers',progress||jsonb_build_object('rejected',coalesce(p.figures->'rejected','{}')))
   WHERE workspace_id=c.workspace_id AND organization_id=c.organization_id AND id=r.id AND NOT removed;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.question_live(jobs.check_order),jobs.capture_questions(jobs.check_order,data.domain_check_page),
 data.publish_questions(data.domain_check,integer) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION data.attach_questions(team uuid,w uuid,num integer,n integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.domain_check;
BEGIN
 SELECT * INTO c FROM data.domain_check WHERE organization_id=team AND workspace_id=w AND number=num
   AND kind='mentions' AND (scope ? 'research' OR scope ? 'engine') AND state IN ('complete','running')
   AND created_at>billing.now_ms()-30::bigint*86400000 FOR SHARE;
 IF NOT FOUND OR NOT data.check_visible(c) OR NOT data.question_target(team,w,c.domain,c.market_key,n)
    OR NOT EXISTS(SELECT FROM jobs.check_order o JOIN app.workspace a ON a.id=w AND a.customer_id=o.customer_id
      WHERE o.id=c.purchase_id AND o.organization_id=team AND o.workspace_id=w AND o.check_id=c.id
       AND (NOT EXISTS(SELECT FROM billing.connect_order l WHERE l.id=o.id AND l.source='check')
         OR billing.connect_kept(o.id,'show') IS TRUE))
   THEN RETURN false; END IF;
 IF c.state='running' THEN RETURN (c.scope->>'research')::integer IS NOT DISTINCT FROM n; END IF;
 IF NOT data.ai_check_shared(team,num) THEN RETURN false; END IF;
 PERFORM jobs.capture_questions(o,p) FROM jobs.check_order o
 JOIN data.domain_check_page p ON p.check_id=o.check_id AND p.module='storedAnswers' AND p.page=1
 WHERE o.id=c.purchase_id AND o.organization_id=team AND o.workspace_id=w AND o.check_id=c.id
   AND o.state='settled' AND p.body IS NOT NULL AND p.question_keys IS NOT NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN data.publish_questions(c,n);
END $$;
REVOKE ALL ON FUNCTION data.attach_questions(uuid,uuid,integer,integer) FROM PUBLIC,cf_auth,cf_worker;
GRANT EXECUTE ON FUNCTION data.attach_questions(uuid,uuid,integer,integer) TO cf_app;

-- The destination run is not part of a paid query. Older, unfiltered requests stay distinct.
CREATE FUNCTION data.question_scope(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN s ? 'research' OR s ? 'engine'
    THEN (s-'modules'-'research')||'{"filtered":true}' ELSE s-'modules' END
$$;
REVOKE ALL ON FUNCTION data.question_scope(jsonb) FROM PUBLIC,cf_auth,cf_app,cf_worker;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.empty_domain_data(app.workspace)',
    $a$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)$a$,
    $b$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.question_demand WHERE workspace_id=s.id)$b$),
  ('data.current_check(uuid,jsonb)',
    $a$c.scope-'modules'=(input->'scope')-'modules'$a$,
    $b$data.question_scope(c.scope)=data.question_scope(input->'scope')
    AND (NOT (c.scope ? 'research' OR c.scope ? 'engine') OR EXISTS(
      SELECT FROM jobs.check_order paid JOIN app.workspace a ON a.id=c.workspace_id
      WHERE paid.id=c.purchase_id AND paid.customer_id=a.customer_id AND paid.workspace_id=a.id
        AND paid.organization_id=team AND paid.scope_key=input->>'account'
        AND c.created_at>billing.now_ms()-30::bigint*86400000))$b$),
  ('data.current_check(uuid,jsonb)',
    $a$WHERE data.check_fresh(c.kind,m.module,m.day)$a$,
    $b$WHERE data.check_fresh(c.kind,m.module,m.day) OR (c.kind='mentions'
      AND (c.scope ? 'research' OR c.scope ? 'engine') AND c.created_at>billing.now_ms()-30::bigint*86400000)$b$),
  ('data.running_checks(uuid,jsonb)',
    $a$c.scope-'modules'=(input->'scope')-'modules'$a$,
    $b$data.question_scope(c.scope)=data.question_scope(input->'scope')
     AND (NOT (c.scope ? 'research' OR c.scope ? 'engine') OR EXISTS(
       SELECT FROM jobs.check_order paid WHERE paid.id=c.purchase_id AND paid.scope_key=input->>'account'
        AND paid.organization_id=team AND paid.workspace_id=c.workspace_id))$b$),
  ('data.running_questions(uuid,jsonb)',
    $a$c.scope-'modules'=(asked->'scope')-'modules'$a$,
    $b$data.question_scope(c.scope)=data.question_scope(asked->'scope')$b$),
  ('jobs.quote_check(uuid,jsonb,jsonb)',
    $a$IF who IS NULL OR$a$,
    $b$IF input->>'kind'='mentions' AND (input->'scope' ? 'research' OR input->'scope' ? 'engine')
        AND (NOT data.question_target(team,w,input->>'domain',input->>'market',(input#>>'{scope,research}')::integer)
         OR coalesce((input->>'fresh')::boolean,false)
         OR coalesce((input#>>'{scope,rows}')::integer,0) NOT BETWEEN 1 AND 250
         OR input#>>'{scope,engine}' NOT IN ('google','chatgpt')
         OR input->>'account' IS DISTINCT FROM offer->>'scope')
      THEN RAISE insufficient_privilege; END IF;
 IF who IS NULL OR$b$),
  ('jobs.accept_check(uuid,uuid,integer,integer,text)',
    $a$IF (data.check_member(team,o.kind,true)).user_id IS NULL$a$,
    $b$IF o.kind='mentions' AND (o.input->'scope' ? 'research' OR o.input->'scope' ? 'engine')
    AND (coalesce((o.input#>>'{scope,rows}')::integer,0) NOT BETWEEN 1 AND 250
     OR NOT data.question_target(team,o.workspace_id,o.input->>'domain',o.input->>'market',
        (o.input#>>'{scope,research}')::integer)
     OR EXISTS(SELECT FROM jobs.agent_purchase() p WHERE p.id IS NOT NULL AND NOT EXISTS(
       SELECT FROM app.grant_right h WHERE h.grant_id=p.grant_id AND h.area='research' AND h.need='buy')))
    THEN RAISE insufficient_privilege; END IF;
 IF (data.check_member(team,o.kind,true)).user_id IS NULL$b$),
  ('jobs.accept_check(uuid,uuid,integer,integer,text)',
    $a$IF cid IS NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;$a$,
    $b$IF cid IS NULL OR (o.kind='mentions' AND o.input->'scope' ? 'research' AND
      NOT data.attach_questions(team,o.workspace_id,n,(o.input#>>'{scope,research}')::integer))
     THEN RETURN jsonb_build_object('state','conflict'); END IF;$b$),
  ('jobs.send_check(uuid,text,integer,numeric,uuid)',
    $a$-- Never twice, not even when the answer got lost.$a$,
    $b$IF o.kind='mentions' AND (o.input->'scope' ? 'research' OR o.input->'scope' ? 'engine')
       AND (coalesce((o.input#>>'{scope,rows}')::integer,0) NOT BETWEEN 1 AND 250
         OR NOT jobs.question_live(o)) THEN RETURN jsonb_build_object('state','access'); END IF;
 -- Never twice, not even when the answer got lost.$b$),
  ('jobs.receive_check(uuid,numeric,text,jsonb)',
    $a$UPDATE jobs.check_call SET state=CASE WHEN page IS NULL$a$,
    $b$IF page IS NOT NULL AND k.module='storedAnswers' AND (o.input->'scope' ? 'research' OR o.input->'scope' ? 'engine')
      THEN UPDATE data.domain_check_page AS stored SET question_keys=receive_check.page->'questions'
        WHERE stored.check_id=o.check_id AND stored.module=k.module AND stored.page=1;
      END IF;
 UPDATE jobs.check_call SET state=CASE WHEN page IS NULL$b$),
  ('data.maintain_checks()',
    $a$SET body=NULL,cursor=NULL$a$, $b$SET body=NULL,cursor=NULL,question_keys=NULL$b$),
  ('jobs.settle_check(uuid,text,text)',
    $a$PERFORM data.finish_check(o.check_id,outcome,why);$a$,
    $b$PERFORM data.finish_check(o.check_id,outcome,why);
 IF o.kind='mentions' AND (o.input->'scope' ? 'research' OR o.input->'scope' ? 'engine')
    AND outcome='complete' AND jobs.question_live(o) THEN
   PERFORM jobs.capture_questions(o,p) FROM data.domain_check_page p
     WHERE p.check_id=o.check_id AND p.module='storedAnswers' AND p.page=1;
   PERFORM data.publish_questions(c,(o.input#>>'{scope,research}')::integer)
     FROM data.domain_check c WHERE o.input->'scope' ? 'research' AND c.id=o.check_id AND c.workspace_id=o.workspace_id
      AND c.organization_id=o.organization_id AND c.purchase_id=o.id AND c.state='complete';
 END IF;$b$),
  ('data.discovery_question_rights()',
   $a$UNION ALL SELECT 't:'||t.id$a$,
   $b$UNION ALL SELECT 'q:'||c.id FROM data.domain_check c,scope s
     WHERE c.workspace_id=s.w AND c.organization_id=app.config('org')::uuid AND c.kind='mentions'
       AND data.question_open(s.w,c.id,current_setting('cf.question_export',true) IS NOT DISTINCT FROM 'yes',true)
   UNION ALL SELECT 't:'||t.id$b$),
  ('data.discovery_readable_origin(jsonb,jsonb)',
   $a$WHEN e ? 'answer' THEN$a$,
   $b$WHEN e->>'source'='ai_answers' THEN rights ? ('q:'||(e->>'checkId'))
   WHEN e ? 'answer' THEN$b$),
  ('data.discovery_held_sources(jsonb,text[],jsonb)',
   $a$ARRAY['fanout','fanout_stated','serp_related']$a$,
   $b$ARRAY['fanout','fanout_stated','serp_related','ai_answers']$b$),
  ('billing.discovery_question_export(data.discovery_candidate,boolean)',
   $a$WHEN e ? 'answer' THEN$a$,
   $b$WHEN e->>'source'='ai_answers' THEN data.question_open(c.workspace_id,(e->>'checkId')::uuid,true,true)
   WHEN e ? 'answer' THEN$b$)
 ) changes(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.routine;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

CREATE OR REPLACE VIEW data.discovery_item WITH (security_invoker=true) AS
 SELECT c.run_id,c.workspace_id,c.key,c.phrase,c.words,c.question,
  ARRAY(SELECT CASE s WHEN 'supplier_related' THEN 'related' ELSE s END AS name
    FROM unnest(c.sources) WITH ORDINALITY x(s,n)
    WHERE s<>ALL(data.discovery_held_sources(c.provenance,(SELECT data.discovery_withheld()),
      (SELECT data.discovery_question_rights()))) GROUP BY name ORDER BY min(n)) AS sources,
  (SELECT coalesce(jsonb_agg(CASE e->>'source' WHEN 'supplier_related' THEN e||'{"source":"related"}'
      ELSE e-'answer'-'checkId' END ORDER BY n),'[]'::jsonb)
   FROM jsonb_array_elements(c.provenance) WITH ORDINALITY x(e,n)
   WHERE e->>'source'<>ALL((SELECT data.discovery_withheld())::text[])
    AND data.discovery_readable_origin(e,(SELECT data.discovery_question_rights()))) AS provenance,
  c.created_at,c.saved,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c."position" END AS "position",
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_url END AS position_url,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_source END AS position_source,
  CASE WHEN c.own_topic IS NULL THEN c.topic ELSE coalesce((SELECT t.id FROM data.discovery_own_topic t
    WHERE t.run_id=c.run_id AND t.id=c.own_topic AND NOT t.removed),c.topic) END AS topic,c.terms,c.hidden
 FROM data.discovery_candidate c;
