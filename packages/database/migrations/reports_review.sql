-- Use one delivery record per edition, including refusals and the wait for mail setup.
ALTER TABLE app.report_send DROP CONSTRAINT report_send_failure,
 ADD CONSTRAINT report_send_failure CHECK(failure IS NULL OR failure IN
 ('access','report','recipients','unavailable','not_shared','limit_reached'));

-- A summary may outlive its chapters. Match each figure and its comparison
-- against a chapter that is still visible on the requested channel.
CREATE FUNCTION data.report_summary_covered(body jsonb,summary jsonb,withheld text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH visible(c,chapter) AS (
  SELECT c,c->>'chapter' FROM jsonb_array_elements(body->'sections') c
  WHERE c->>'chapter'<>'summary' AND NOT data.report_group(c)=ANY(withheld)
 ), sizes AS (
  SELECT count(*) AS chapters,count(DISTINCT CASE
   WHEN chapter IN ('search','searchPages') THEN 'search'
   WHEN chapter IN ('visitors','vitals') THEN 'visitors'
   WHEN chapter IN ('links','rivals') THEN 'domains'
   WHEN data.report_group(c)='rankings' THEN 'rankings'
   ELSE chapter END) AS sources FROM visible
 )
 -- Reproduce summaryChapter from visible chapters only. Reject any extra fields.
 SELECT summary-ARRAY['chapter','heading','source','date','metrics','text','links']='{}'::jsonb
  AND (NOT summary ? 'links' OR (summary->>'links'='bought' AND EXISTS(
   SELECT FROM visible WHERE chapter='links' AND c->>'links'='bought')))
  AND summary->>'heading'=CASE WHEN en THEN 'Summary' ELSE 'Zusammenfassung' END
  AND summary->>'source'=CASE WHEN en THEN 'All sources' ELSE 'Alle Quellen' END
  AND (coalesce(summary->>'text','')='' OR (chapters>=2 AND summary->>'text'=CASE WHEN en THEN
    chapters||' chapters from '||CASE WHEN sources=1 THEN 'one source' ELSE sources||' sources' END||', all from stored measurements.'
   ELSE
    chapters||' Kapitel aus '||CASE WHEN sources=1 THEN 'einer Quelle' ELSE sources||' Quellen' END||', alle aus gespeicherten Messungen.'
   END))
  AND jsonb_array_length(summary->'metrics')>0
  AND NOT EXISTS(
   SELECT FROM jsonb_array_elements(summary->'metrics') m WHERE NOT EXISTS(
    SELECT FROM visible, jsonb_array_elements(c->'metrics') v
    WHERE v-'label'=m-'label' AND (m->>'label'=v->>'label'
       OR m->>'label'=(c->>'heading')||' · '||(v->>'label')
       -- These chapter names differ from the headings of their source sections.
       OR m->>'label'=CASE chapter
         WHEN 'health' THEN CASE WHEN en THEN 'Website health' ELSE 'Website-Zustand' END
         WHEN 'vitals' THEN CASE WHEN en THEN 'Loading and responsiveness' ELSE 'Ladezeit und Bedienbarkeit' END
         WHEN 'work' THEN CASE WHEN en THEN 'Completed work and next steps' ELSE 'Erledigte Arbeit und nächste Schritte' END
         WHEN 'rankShare' THEN CASE WHEN en THEN 'Visibility and rankings' ELSE 'Sichtbarkeit und Rankings' END
         WHEN 'rivals' THEN CASE WHEN en THEN 'Competitor comparison' ELSE 'Vergleich mit Wettbewerbern' END
       END||' · '||(v->>'label'))))
 FROM sizes, (SELECT body->>'language'='en' AS en) lang
$$;
REVOKE ALL ON FUNCTION data.report_summary_covered(jsonb,jsonb,text[]) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $review$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('app.report_channel(uuid,jsonb,text,uuid)',
  $a$uncertain:=parts && ARRAY['unknown','summary'];$a$,
  $b$uncertain:='unknown'=ANY(parts) OR EXISTS(
   SELECT FROM jsonb_array_elements(body->'sections') s WHERE s->>'chapter'='summary'
    AND data.report_summary_covered(body,s,'{}') IS NOT TRUE);$b$),
 ('data.report_shown(uuid,jsonb,boolean)',
  $a$h.shut='{}') END AS free$a$,
  $b$h.shut='{}' OR (e.s->>'chapter'='summary' AND data.report_summary_covered(body,e.s,h.shut))) END AS free$b$),
 ('data.report_shown(uuid,jsonb,boolean)',
  $a$'heading',x.s->'heading'$a$,
  $b$'heading',CASE WHEN x.s->>'chapter'='summary' THEN
      CASE WHEN body->>'language'='en' THEN 'Summary' ELSE 'Zusammenfassung' END
     ELSE x.s->>'heading' END$b$),
 ('app.create_report_link(uuid,uuid,text,text,text,bigint)',
  $a$AND app.report_channel(w,d.body,'report',NULL)$a$,''),
 ('app.create_report_link(uuid,uuid,text,text,text,bigint)','DECLARE projected jsonb;', 'DECLARE permitted boolean; projected jsonb;'),
 ('app.create_report_link(uuid,uuid,text,text,text,bigint)','s.organization_id INTO projected,host,team',
  $b$s.organization_id,app.report_channel(w,d.body,'report',NULL) INTO projected,host,team,permitted$b$),
 ('app.create_report_link(uuid,uuid,text,text,text,bigint)',
  $a$IF projected IS NULL$a$,
  $b$IF permitted IS NOT TRUE THEN RETURN jsonb_build_object('error','not_shared'); END IF;
 IF projected IS NULL$b$),
 ('app.report_state(uuid,uuid)',
  $a$'eligible',$a$,
  $b$'restricted',NOT app.report_channel(s.id,d.body,'report',NULL),'eligible',$b$),
 ('app.report_plan_view(uuid,uuid)',
  $a$'canManage',manage,$a$,
  $b$'canManage',manage,'mailReady',EXISTS(SELECT FROM app.mail_setting),$b$),
 ('app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint)',
  $a$AND app.report_channel(w,d.body,'report',NULL)$a$,''),
 ('app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint)',
  $a$IF due IS NULL OR due<=at_ms OR due>at_ms+31622400000$a$,
  $b$IF EXISTS(SELECT FROM app.report_delivery r WHERE r.id=send) OR EXISTS(SELECT FROM app.report_send s WHERE s.id=send)
 THEN RETURN 'conflict'; END IF;
 IF NOT (SELECT app.report_channel(w,d.body,'report',NULL) FROM data.document d WHERE d.workspace_id=w AND d.id=doc) THEN
  INSERT INTO app.report_send(id,workspace_id,document_id,organization_id,recipients,note,expiry,origin,due_at,
    created_by,created_at,epoch,state,failure,finished_at)
  VALUES(send,w,doc,team,list,note_text,lifetime,address,at_ms,app.config('actor'),at_ms,app.config('epoch')::uuid,
    'failed','not_shared',at_ms) ON CONFLICT(id) DO NOTHING;
  PERFORM app.changed(w);
  RETURN 'not_shared';
 END IF;
 IF due IS NULL OR due<=at_ms OR due>at_ms+31622400000$b$),
 ('app.record_report_delivery(uuid,uuid,uuid,text,text,jsonb)',
  $a$INSERT INTO app.report_delivery($a$,
  $b$IF EXISTS(SELECT FROM app.report_send s WHERE s.id=delivery) THEN RETURN 'conflict'; END IF;
 INSERT INTO app.report_delivery($b$),
 ('app.report_schedule_view(uuid,uuid)',
  $a$'documentId',e.document_id$a$,
  $b$'documentId',e.document_id,'mail',CASE WHEN app.report_manager(w) THEN (
        SELECT jsonb_build_object('state',CASE
          WHEN s.state='failed' THEN s.failure
          WHEN s.state IN ('planned','cancelled') THEN s.state
          WHEN bool_or(m.state='failed') THEN 'failed'
          WHEN bool_or(m.state='pending') THEN 'pending'
          ELSE 'sent' END)
        FROM (SELECT e.delivery AS id) v
        LEFT JOIN app.report_send s ON s.id=v.id AND s.workspace_id=w AND s.document_id=e.document_id
        LEFT JOIN app.report_delivery r ON r.id=v.id AND r.workspace_id=w AND r.document_id=e.document_id
        LEFT JOIN app.report_delivery_recipient p ON p.delivery_id=r.id
        LEFT JOIN app.mail_outbox m ON m.id=p.mail_id
        WHERE s.id IS NOT NULL OR r.id IS NOT NULL GROUP BY s.state,s.failure) END$b$),
 ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
  $a$IF projected IS NULL OR expires<=at_ms THEN RETURN 'invalid_request'; END IF;$a$,
  $b$IF projected IS NULL THEN
  IF EXISTS(SELECT FROM data.document d WHERE d.workspace_id=x.workspace_id AND d.id=x.document_id
    AND d.kind='report' AND NOT app.report_channel(x.workspace_id,d.body,'report',NULL))
  THEN RETURN 'not_shared'; END IF;
  RETURN 'report';
 END IF;
 IF expires<=at_ms THEN RETURN 'report'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(mails) m WHERE NOT x.recipients ? (m->>'address')
   OR NOT app.report_recipient_allowed(x.workspace_id,x.organization_id,m->>'address'))
 THEN RETURN 'recipients'; END IF;$b$),
 ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
  $a$link,x.note,x.created_by,at_ms$a$,
  $b$link,x.note,CASE WHEN EXISTS(SELECT FROM app.report_edition e WHERE e.delivery=x.id
    AND e.workspace_id=x.workspace_id AND e.document_id=x.document_id) THEN 'schedule' ELSE x.created_by END,at_ms$b$)
 ) v(name,marker,replacement) LOOP
  source:=pg_get_functiondef(edit.name::regprocedure);
  IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
  EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $review$;

-- Claim just the new edition in its own transaction, or the next due mail on the timer.
DO $review$
DECLARE edit record; source text:=pg_get_functiondef('app.claim_report_send()'::regprocedure);
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.claim_report_send()','app.claim_report_send(target uuid)'),
  ('DECLARE x app.report_send;', 'DECLARE edition_ok boolean; x app.report_send;'),
  ($a$AND (EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$AND (target IS NULL OR s.id=target)
   AND (target IS NOT NULL OR EXISTS(SELECT FROM app.mail_setting)$b$),
  ($a$AND app.report_channel(q.workspace_id,q.body,'report',NULL)$a$,''),
  ($a$IF x.epoch::text IS DISTINCT FROM app.config('epoch')$a$,
   $b$SELECT r.organization_id=x.organization_id AND r.actor=x.created_by AND app.report_schedule_valid(r) IS TRUE
    INTO edition_ok FROM app.report_edition e JOIN app.report_schedule r ON r.id=e.schedule_id AND r.workspace_id=e.workspace_id
    WHERE e.delivery=x.id AND e.workspace_id=x.workspace_id AND e.document_id=x.document_id;
   IF edition_ok IS FALSE OR x.epoch::text IS DISTINCT FROM app.config('epoch')$b$),
  -- The manager chose the recipients. The schedule author only needs edit access.
  ($a$OR m.level='manage'$a$,$b$OR m.level='manage' OR edition_ok IS TRUE$b$),
  ($a$ELSIF allowed IS NULL$a$,
   $b$ELSIF app.report_channel(x.workspace_id,d.body,'report',NULL) IS NOT TRUE THEN why:='not_shared';
  ELSIF allowed IS NULL$b$),
  ($a$THEN why:='unavailable';$a$,
   $b$THEN
    IF x.due_at>at_ms-86400000 THEN RETURN NULL; END IF;
    why:='unavailable';$b$)
 ) v(marker,replacement) LOOP
  IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected mail claim'; END IF;
  source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $review$;
REVOKE ALL ON FUNCTION app.claim_report_send(uuid) FROM PUBLIC,cf_worker,cf_app,cf_auth;
CREATE OR REPLACE FUNCTION app.claim_report_send() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.claim_report_send(NULL::uuid)
$$;

CREATE OR REPLACE FUNCTION app.report_edition_plan(message uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=app.slug_now();
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.report_send(id,workspace_id,document_id,organization_id,recipients,note,expiry,origin,
   due_at,created_by,created_at,epoch)
 SELECT e.delivery,e.workspace_id,e.document_id,r.organization_id,p.recipients,p.note,'90d',p.origin,
   at_ms,r.actor,at_ms,r.epoch
 FROM app.report_edition e JOIN app.report_schedule r ON r.id=e.schedule_id AND r.workspace_id=e.workspace_id
 JOIN app.report_plan p ON p.workspace_id=r.workspace_id AND p.document_id=r.document_id AND p.organization_id=r.organization_id
 WHERE e.delivery=message AND e.state='ready'
   AND jsonb_array_length(p.recipients)>0 AND NOT EXISTS(SELECT FROM app.report_delivery x WHERE x.id=message)
 ON CONFLICT(id) DO NOTHING;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN app.claim_report_send(message);
END $$;
REVOKE EXECUTE ON FUNCTION app.deliver_report_edition(uuid,text,text,bigint,jsonb) FROM cf_worker;

-- Called after rolling back the link, all recipients and all their queue jobs.
CREATE FUNCTION app.fail_report_send(message uuid,why text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE app.report_send SET state='failed',failure=why,finished_at=app.slug_now()
 WHERE id=message AND state='planned' RETURNING workspace_id INTO site;
 IF FOUND THEN
  UPDATE app.workspace SET revision=revision+1 WHERE id=site;
  PERFORM pg_notify('cf_changes','');
 END IF;
END $$;
REVOKE ALL ON FUNCTION app.fail_report_send(uuid,text) FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION app.fail_report_send(uuid,text) TO cf_worker;

-- Select completed work and rechecks before applying the safety limit.
CREATE FUNCTION data.report_tasks(w uuid,enabled text[],at_ms bigint,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(u.item ORDER BY u.created_at DESC,u.id),'[]'::jsonb) FROM (SELECT * FROM (
   SELECT p.id,p.created_at,jsonb_build_object('packageId',p.id,'kind','audit','decision',p.decision,'decidedAt',p.decided_at,
     'before',app.report_audit_proof(b,b,at_ms),'after',app.report_audit_proof(f,b,at_ms)) AS item
   FROM data.work_package p
   CROSS JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND x.baseline
     ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) bx(b)
   LEFT JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND NOT x.baseline
     ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) fx(f) ON true
   WHERE p.workspace_id=w AND p.decision='applied'
     AND ((p.decided_at>=lo AND p.decided_at<hi) OR ((f).checked_at>=lo AND (f).checked_at<hi))
     AND NOT data.withheld_work(w,p.id)
     AND NOT EXISTS(SELECT FROM data.transferred_audit t WHERE t.workspace_id=w AND t.audit_id=(b).audit_id)
   UNION ALL
   SELECT p.id,p.created_at,jsonb_build_object('packageId',p.id,'kind','search','decision',p.decision,'decidedAt',p.decided_at,
     'before',data.search_proof(b,b),'after',data.search_proof(f.observation,b))
   FROM data.work_package p JOIN data.search_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
   LEFT JOIN LATERAL (SELECT x AS observation FROM data.search_evidence x WHERE x.workspace_id=w
     AND x.package_id=p.id AND NOT x.baseline ORDER BY x.checked_at DESC LIMIT 1) f ON true
   WHERE p.workspace_id=w AND p.decision='applied'
     AND ((p.decided_at>=lo AND p.decided_at<hi) OR ((f.observation).checked_at>=lo AND (f.observation).checked_at<hi))
     AND p.assignee IS NOT NULL AND 'googleSearch'=ANY(enabled)
     AND b.binding=(SELECT data.search_binding(m) FROM data.measurement_source m JOIN app.workspace s ON s.id=m.workspace_id
       AND s.organization_id=m.organization_id AND s.customer_id=m.customer_id
       WHERE m.workspace_id=w AND m.feature='googleSearch')
  ) t ORDER BY created_at DESC,id LIMIT 5000) u
$$;
REVOKE ALL ON FUNCTION data.report_tasks(uuid,text[],bigint,bigint,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Only the table is bounded. Count checked points across every latest area.
CREATE OR REPLACE FUNCTION data.report_areas(w uuid,home text,lo bigint,hi bigint,channel text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH measured AS (
   SELECT x.id,x.body,(x.body->>'observedAt')::bigint AS observed,
    row_number() OVER (PARTITION BY data.area_scope(x.body)
     ORDER BY (x.body->>'observedAt')::bigint DESC,x.updated_at DESC,x.id)=1 AS newest
   FROM data.document x WHERE x.workspace_id=w AND x.kind='areaMeasurement' AND x.body->>'domain'=home
    AND (x.body->>'observedAt')::bigint>=lo AND (x.body->>'observedAt')::bigint<hi
    AND (channel='app' OR NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND x.id=ANY(r.documents)))
 ), counted AS (
   SELECT d.id,d.observed,d.body->>'phrase' AS phrase,d.body#>>'{market,location}' AS place,d.newest,
     p.ranks,p.top,p.points
   FROM measured d CROSS JOIN LATERAL (
     SELECT jsonb_agg(r.rank) AS ranks,count(*) AS points,count(*) FILTER(WHERE r.rank<=3) AS top
     FROM data.local_readings('areaMeasurement',d.body,home) r WHERE r.checked>=3
   ) p WHERE p.points>0
 )
 SELECT jsonb_build_object('total',count(*),'points',coalesce(sum(points) FILTER(WHERE newest),0),
   'top',coalesce(sum(top) FILTER(WHERE newest),0),
   'rows',(SELECT coalesce(jsonb_agg(jsonb_build_object('phrase',c.phrase,'place',c.place,
     'observedAt',c.observed,'newest',c.newest,'ranks',c.ranks) ORDER BY c.observed DESC,c.id),'[]'::jsonb)
     FROM (SELECT * FROM counted ORDER BY observed DESC,id LIMIT 10) c))
 FROM counted
$$;

DO $review$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('data.report_readings(uuid,date,date,uuid,text,text[])','data.report_tasks(w,enabled,at_ms)','data.report_tasks(w,enabled,at_ms,lo,hi)'),
 ('app.report_links(uuid,uuid)','ORDER BY l.created_at DESC,l.id LIMIT 50',
  'ORDER BY (l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at>app.slug_now())) DESC,l.created_at DESC,l.id LIMIT 50'),
 ('app.report_links(uuid,uuid)','app.report_link_view(l) ORDER BY l.created_at',
  'app.report_link_view(l) ORDER BY (l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at>app.slug_now())) DESC,l.created_at'),
 ('data.report_rival(uuid,text,text,uuid,uuid,bigint,bigint,text)',
  'WITH rival AS (SELECT x.body','WITH rival AS (SELECT x.id,x.body'),
 ('data.report_rival(uuid,text,text,uuid,uuid,bigint,bigint,text)',
  $a$AND (chosen IS NULL OR x.id=chosen)
   ORDER BY x.updated_at$a$,
  $b$AND (chosen IS NULL OR x.id=chosen OR channel='report')
   ORDER BY (x.id=chosen) DESC,x.updated_at$b$),
 ('data.report_rival(uuid,text,text,uuid,uuid,bigint,bigint,text)',
  $a$jsonb_build_object('domain',r.domain$a$,$b$jsonb_build_object('id',r.id,'domain',r.domain$b$),
 ('app.report_edition_read(uuid)',$a$d.body-ARRAY['period','brand']$a$,$b$d.body-'brand'$b$),
 ('app.report_edition_read(uuid)',$a$e.period_to,NULL,'report',enabled$a$,
  $b$e.period_to,(d.body->>'rival')::uuid,'report',enabled$b$),
 ('app.report_projection(text,jsonb)',$a$'rows',s#>'{table,rows}'$a$,
  $b$'rows',s#>'{table,rows}','total',s#>'{table,total}'$b$)
 ) v(name,marker,replacement) LOOP
  source:=pg_get_functiondef(edit.name::regprocedure);
  IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
  EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $review$;

-- Frozen links created before this migration have no table totals.
CREATE FUNCTION data.report_without_totals(body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_set(body,'{sections}',jsonb_agg(s#-'{table,total}' ORDER BY ord))
 FROM jsonb_array_elements(body->'sections') WITH ORDINALITY AS sections(s,ord)
$$;
REVOKE ALL ON FUNCTION data.report_without_totals(jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE OR REPLACE FUNCTION app.link_channel(l app.public_report_link) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.report_channel(l.workspace_id,coalesce((
   SELECT d.body FROM data.document d WHERE d.workspace_id=l.workspace_id AND d.id=l.document_id
     AND d.kind='report' AND data.report_without_totals(app.report_projection(d.title,d.body))
       =data.report_without_totals(l.content-'domain')),l.content),'report',NULL)
$$;
