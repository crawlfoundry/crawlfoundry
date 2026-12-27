-- An older link has no customer. Never infer one from today's assignment.
ALTER TABLE app.public_report_link ADD COLUMN issued_to uuid, ADD COLUMN issued_revision integer;
ALTER TABLE app.report_send ADD COLUMN issued_to uuid, ADD COLUMN issued_revision integer;

-- A permitted mail address alone does not establish a customer relationship.
-- NULL means a link issued to the customer without named recipients.
CREATE FUNCTION app.report_addressee(w uuid,client uuid,issued_version integer,addresses jsonb)
RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.customer_id FROM app.workspace s
 WHERE s.id=w AND s.customer_id=client AND s.access_revision=issued_version
   AND (addresses IS NULL OR (jsonb_array_length(addresses)>0 AND NOT EXISTS(
     SELECT FROM jsonb_array_elements_text(addresses) v(address)
     WHERE NOT app.report_recipient_allowed(w,s.organization_id,v.address)
       OR NOT EXISTS(SELECT FROM app.report_recipients(w) p JOIN auth."user" u ON u.id=p.person
         JOIN app.membership m ON m.user_id=p.person AND m.organization_id=s.organization_id
         WHERE m.scope IN ('customer','site') AND lower(u.email)=lower(v.address) AND u."emailVerified"))))
$$;
REVOKE ALL ON FUNCTION app.report_addressee(uuid,uuid,integer,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Preserve the assignment for both timed mail and the next edition of a schedule.
CREATE FUNCTION app.report_send_customer() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 SELECT s.customer_id,s.access_revision INTO NEW.issued_to,NEW.issued_revision
 FROM app.workspace s WHERE s.id=NEW.workspace_id AND s.organization_id=NEW.organization_id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.report_send_customer() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER report_send_customer BEFORE INSERT ON app.report_send
 FOR EACH ROW EXECUTE FUNCTION app.report_send_customer();

-- Legacy documents freeze rendered measurements, not today's source or its settings.
CREATE FUNCTION data.report_day(day_value date,en boolean) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN en THEN
   (ARRAY['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'])[m]||' '||d||', '||y
 ELSE d||'. '||(ARRAY['Jan.','Feb.','März','Apr.','Mai','Juni','Juli','Aug.','Sept.','Okt.','Nov.','Dez.'])[m]||' '||y END
 FROM (SELECT extract(day FROM day_value) d,extract(month FROM day_value)::int m,extract(year FROM day_value) y) parts
$$;
CREATE FUNCTION data.report_range(lo date,hi date,en boolean) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.report_day(lo,en)||CASE WHEN lo=hi THEN ''
   ELSE CASE WHEN en THEN ' to ' ELSE ' bis ' END||data.report_day(hi,en) END
$$;

-- Validate the frozen table and chart before accepting any generated prose.
CREATE FUNCTION data.report_search_figures(s jsonb,lo date,hi date,en boolean,pages boolean,changes boolean)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer; labels jsonb;
BEGIN
 IF s ? 'table' THEN
   n:=jsonb_array_length(s#>'{table,rows}');
   IF changes OR n NOT BETWEEN 1 AND 10 OR (s#>>'{table,total}')::bigint<=n
     OR s#>'{table,numeric}'<>'[1,2,3,4]'::jsonb OR s#>'{table,columns}'<>jsonb_build_array(
     CASE WHEN pages THEN CASE WHEN en THEN 'Page' ELSE 'Seite' END
       ELSE CASE WHEN en THEN 'Search query' ELSE 'Suchanfrage' END END,
     CASE WHEN en THEN 'Clicks' ELSE 'Klicks' END,CASE WHEN en THEN 'Impressions' ELSE 'Einblendungen' END,
     'Position',CASE WHEN en THEN 'Change' ELSE 'Veränderung' END)
     OR EXISTS(SELECT FROM jsonb_array_elements(s#>'{table,rows}') r
       WHERE jsonb_array_length(r)<>5 OR (pages AND r->>0 NOT LIKE '/%')
         OR r->>1 !~ '^[0-9.,]+$' OR r->>2 !~ '^[0-9.,]+$'
         OR r->>3 !~ '^([0-9.,]+|–)$' OR r->>4 !~ '^([-+]?[0-9.,]+ ?%|–)$')
   THEN RETURN false; END IF;
 END IF;
 IF s ? 'chart' THEN
   SELECT jsonb_agg((lo+i)::text ORDER BY i) INTO labels
   FROM generate_series(0,hi-lo,(hi-lo+24)/24) i;
   IF s#>>'{chart,kind}'<>'area' OR s#>'{chart,labels}'<>labels OR jsonb_array_length(s#>'{chart,series}')<>1
     OR s#>>'{chart,series,0,name}'<>(CASE WHEN hi-lo>=24 THEN CASE WHEN en THEN 'Clicks per day' ELSE 'Klicks pro Tag' END
       ELSE CASE WHEN en THEN 'Clicks' ELSE 'Klicks' END END) THEN RETURN false; END IF;
 END IF;
 RETURN true;
END $$;

-- Only the search chapters retain enough information to reconstruct their standard wording.
CREATE FUNCTION data.report_search_text(s jsonb,lo date,hi date,prior text,en boolean,changes boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE pages boolean:=coalesce(s->>'chapter',s->>'part')='searchPages';
 n bigint; expected text; metrics jsonb:=s->'metrics'; prefix text:='';
 names text[]:=CASE WHEN en THEN ARRAY['Clicks','Impressions','CTR','Avg. position']
   ELSE ARRAY['Klicks','Impressionen','Klickrate','Ø Position'] END;
 daily text:=CASE WHEN en THEN 'Figures come from the saved daily readings.'
   ELSE 'Die Zahlen beruhen auf den gespeicherten Tageswerten.' END;
BEGIN
 IF s ? 'next' OR s->>'source' IS DISTINCT FROM 'Google Search Console · '||data.report_range(lo,hi,en)
   OR coalesce(s->>'chapter',s->>'part','') NOT IN ('search','searchPages') THEN RETURN false; END IF;
 IF NOT data.report_search_figures(s,lo,hi,en,pages,changes) THEN RETURN false; END IF;
 IF pages THEN
   n:=coalesce((s#>>'{table,total}')::bigint,jsonb_array_length(s#>'{table,rows}'));
   RETURN n>0 AND NOT s ?| ARRAY['metrics','chart']
    AND s->>'heading'=CASE WHEN en THEN 'Top pages by clicks' ELSE 'Top-Seiten nach Klicks' END
    AND s->>'text'=CASE WHEN en THEN
      CASE WHEN n=1 THEN 'One page received' ELSE n||' pages received' END||
      ' clicks from Google Search. The table shows the strongest.'
     ELSE CASE WHEN n=1 THEN 'Eine Seite erhielt' ELSE n||' Seiten erhielten' END||
      ' Klicks aus der Google-Suche. Die Tabelle zeigt die stärksten.' END;
 END IF;
 IF metrics IS NULL OR jsonb_array_length(metrics) NOT BETWEEN 1 AND 4
   OR (NOT changes AND jsonb_array_length(metrics)<2) OR EXISTS(
   SELECT FROM jsonb_array_elements(metrics) WITH ORDINALITY t(m,i)
   WHERE (NOT changes AND m->>'label' IS DISTINCT FROM names[i::int])
    OR (changes AND (NOT m->>'label'=ANY(names) OR NOT m ? 'previous' OR m->>'previous'=m->>'value'))
    OR (m ? 'previous')<>(m ? 'change')
    OR m->>'value' !~ '^[0-9.,]+( ?%)?$' OR m->>'previous' !~ '^[0-9.,]+( ?%)?$'
    OR m->>'change' !~ '^([-+]?[0-9.,]+( ?%| pp| Pkt\.)?|Previously 0|Vorher 0)$')
 THEN RETURN false; END IF;
 expected:=CASE WHEN en THEN 'Queries that appear often and are rarely clicked have potential.'
   ELSE 'Potenzial haben Suchanfragen, die oft eingeblendet und selten angeklickt werden.' END;
 IF EXISTS(SELECT FROM jsonb_array_elements(metrics) m WHERE m ? 'previous') THEN
   prefix:=CASE WHEN en THEN 'Compared with ' ELSE 'Vergleich mit ' END||prior||E'\n\n';
 END IF;
 RETURN s->>'heading'=CASE WHEN en THEN 'Google Search' ELSE 'Google-Suche' END
   AND s->>'text' IN (prefix||expected,prefix||daily||E'\n\n'||expected);
END $$;

CREATE FUNCTION data.report_legacy(title text,body jsonb,host text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE en boolean:=coalesce(body->>'language','de')='en';
 lo date:=(body#>>'{period,from}')::date; hi date:=(body#>>'{period,to}')::date;
 prior date; s jsonb;
BEGIN
 IF hi<lo OR title IS DISTINCT FROM (CASE WHEN en THEN 'Website report' ELSE 'Website-Bericht' END||' · '||data.report_range(lo,hi,en))
   OR body->>'intro' IS DISTINCT FROM (CASE WHEN en THEN 'This report summarises the results for '||host||
     '. Each section shows the date of its measurements.'
     ELSE 'Dieser Bericht fasst die Ergebnisse für '||host||' zusammen. Jeder Abschnitt nennt den Stand der Daten.' END)
   OR body->>'theme'='work' THEN RETURN false; END IF;
 prior:=CASE body->>'compare' WHEN 'none' THEN NULL WHEN 'year' THEN (lo-interval '1 year')::date
   ELSE lo-(hi-lo+1) END;
 FOR s IN SELECT * FROM jsonb_array_elements(body->'sections') LOOP
   IF s->>'chapter'='summary' THEN
     IF data.report_summary_covered(body,s,'{}') IS NOT TRUE THEN RETURN false; END IF;
   ELSIF data.report_search_text(s,lo,hi,data.report_range(prior,prior+(hi-lo),en),en,
     coalesce(body->>'depth'='changes',false)) IS NOT TRUE
     THEN RETURN false;
   END IF;
 END LOOP;
 RETURN true;
END $$;

-- Cache both outcomes without changing the report's revision or its frozen projection.
CREATE FUNCTION data.checked_report(d data.document,save boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE checked jsonb;
BEGIN
 IF d.body ? 'generatedText' THEN RETURN d.body; END IF;
 SELECT d.body||jsonb_build_object('generatedText',data.report_legacy(d.title,d.body,s.domain) IS TRUE)
 INTO checked FROM app.workspace s WHERE s.id=d.workspace_id;
 IF save AND current_setting('transaction_read_only')='off' THEN
   UPDATE data.document q SET body=checked WHERE q.workspace_id=d.workspace_id AND q.id=d.id
    AND q.kind='report' AND q.version=d.version AND NOT q.body ? 'generatedText';
 END IF;
 RETURN checked;
END $$;

-- A mail note belongs to this delivery only.
CREATE FUNCTION data.report_mail(body jsonb,note_text text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN coalesce(note_text,'')='' THEN body ELSE body||'{"generatedText":false}'::jsonb END
$$;
REVOKE ALL ON FUNCTION data.report_day(date,boolean),data.report_range(date,date,boolean),
 data.report_search_figures(jsonb,date,date,boolean,boolean,boolean),
 data.report_search_text(jsonb,date,date,text,boolean,boolean),data.report_legacy(text,jsonb,text),
 data.checked_report(data.document,boolean),data.report_mail(jsonb,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Match the original edition where possible. The frozen projection lacks internal origins.
CREATE FUNCTION app.report_link_allowed(l app.public_report_link,addresses jsonb,note_text text) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 WITH edition AS (
   SELECT data.report_mail(coalesce((SELECT data.checked_report(d) FROM data.document d
     WHERE d.workspace_id=l.workspace_id AND d.id=l.document_id AND d.kind='report'
       AND data.report_without_totals(app.report_projection(d.title,d.body))
         =data.report_without_totals(l.content-'domain')),l.content),note_text) AS body,
     app.report_addressee(l.workspace_id,l.issued_to,l.issued_revision,addresses) AS recipient
 )
 SELECT CASE WHEN l.issued_to IS NULL THEN app.report_channel(l.workspace_id,body,'report',NULL)
   -- Losing the assignment or the source evidence never makes a client link public.
   ELSE recipient IS NOT NULL AND NOT app.report_channel(l.workspace_id,body,'report',NULL)
     AND app.report_channel(l.workspace_id,body,'report',recipient) END FROM edition
$$;
REVOKE ALL ON FUNCTION app.report_link_allowed(app.public_report_link,jsonb,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE OR REPLACE FUNCTION app.link_channel(l app.public_report_link) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.report_link_allowed(l,jsonb_agg(p.address),max(d.note)) FROM app.report_delivery d
   LEFT JOIN app.report_delivery_recipient p ON p.delivery_id=d.id
   WHERE d.link_id=l.id AND d.workspace_id=l.workspace_id AND d.organization_id=l.organization_id
     AND d.document_id=l.document_id
$$;
ALTER FUNCTION app.public_report_lookup(text) VOLATILE;
ALTER FUNCTION app.report_source(uuid,uuid) VOLATILE;

DO $edit$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('app.report_source(uuid,uuid)',
   $old$'body',d.body$old$,
   $new$'body',data.checked_report(d)$new$),
  ('app.report_channel(uuid,jsonb,text,uuid)',
   $old$lo:=(extract(epoch FROM (body#>>'{period,from}')$old$,
   $new$-- Signed-in clients keep the existing chapter checks. Only links and mail need
 -- coverage of every possible source of unverified prose in the reporting period.
 IF channel='customer' THEN
   channel:='report';
 ELSIF channel='report' THEN
   uncertain:=uncertain OR (body->'generatedText' IS DISTINCT FROM 'true'::jsonb AND
     (body ?| ARRAY['kind','title'] OR coalesce(body->>'intro','')<>'' OR EXISTS(
       SELECT FROM jsonb_array_elements(body->'sections') s
       WHERE s->>'chapter' IS DISTINCT FROM 'summary' AND coalesce(s->>'text','')<>'')));
   -- Free prose cannot vouch for detached figures or a missing original edition.
   IF (uncertain AND (body->>'kind' IS DISTINCT FROM 'report' OR EXISTS(
     SELECT FROM jsonb_array_elements(body->'sections') s
     WHERE (s->>'chapter'='summary' AND data.report_summary_covered(body,s-'text'-'next','{}') IS NOT TRUE)
       OR (NOT s ?| ARRAY['chapter','part'] AND data.report_group(s) IS NULL))))
     OR NOT EXISTS(
     SELECT FROM app.workspace s WHERE s.id=w AND s.customer_id=recipient) THEN recipient:=NULL; END IF;
 END IF;
 lo:=(extract(epoch FROM (body#>>'{period,from}')$new$),
  ('app.customer_reports(uuid,integer,text)',
   $old$app.report_channel(s.id,d.body,'report',s.customer_id)$old$,
   $new$app.report_channel(s.id,d.body,'customer',s.customer_id)$new$),
  ('app.report_state(uuid,uuid)',
   $old$AND app.report_channel(s.id,d.body,'report',s.customer_id)$old$,
   $new$AND app.report_channel(s.id,d.body,'customer',s.customer_id)$new$),
  ('app.report_state(uuid,uuid)',
   $old$NOT app.report_channel(s.id,d.body,'report',NULL)$old$,
   $new$NOT app.report_channel(s.id,data.checked_report(d,false),'report',s.customer_id)$new$),
  ('app.create_report_link(uuid,uuid,text,text,text,bigint)',
   $old$PERFORM app.lock_module(w,'reports');$old$,
   $new$PERFORM app.lock_module(w,'reports');
 PERFORM data.checked_report(d) FROM data.document d WHERE d.workspace_id=w AND d.id=doc
   AND d.kind='report' AND NOT d.body ? 'generatedText' AND NOT app.in_trash(w,'reports.report',doc::text);$new$),
  ('app.create_report_link(uuid,uuid,text,text,text,bigint)',
   $old$DECLARE permitted boolean;$old$,
   $new$DECLARE client uuid; access_no integer; permitted boolean;$new$),
  ('app.create_report_link(uuid,uuid,text,text,text,bigint)',
   $old$app.report_channel(w,d.body,'report',NULL) INTO projected,host,team,permitted$old$,
   $new$app.report_channel(w,d.body,'report',s.customer_id),
     CASE WHEN NOT app.report_channel(w,d.body,'report',NULL) THEN s.customer_id END,s.access_revision
     INTO projected,host,team,permitted,client,access_no$new$),
  ('app.create_report_link(uuid,uuid,text,text,text,bigint)',
   $old$content,created_by,created_at,expires_at,epoch)$old$,
   $new$content,created_by,created_at,expires_at,epoch,issued_to,issued_revision)$new$),
  ('app.create_report_link(uuid,uuid,text,text,text,bigint)',
   $old$now_ms,expires,app.config('epoch')::uuid)$old$,
   $new$now_ms,expires,app.config('epoch')::uuid,client,access_no)$new$),
  ('app.record_report_delivery(uuid,uuid,uuid,text,text,jsonb)',
   $old$IF EXISTS(SELECT FROM app.report_send s WHERE s.id=delivery)$old$,
   $new$IF coalesce(note_text,'')<>'' THEN
   UPDATE app.public_report_link l SET issued_to=s.customer_id,issued_revision=s.access_revision
    FROM app.workspace s JOIN data.document d ON d.workspace_id=s.id
    WHERE l.id=link AND l.workspace_id=w AND l.organization_id=team AND l.document_id=doc
      AND l.xmin=pg_current_xact_id()::xid AND l.issued_to IS NULL AND l.revoked_at IS NULL
      AND s.id=w AND s.organization_id=team
      AND d.id=doc AND d.kind='report' AND NOT app.report_channel(w,data.report_mail(d.body,note_text),'report',NULL);
 END IF;
 IF NOT EXISTS(SELECT FROM app.public_report_link l WHERE l.id=link AND l.workspace_id=w
    AND l.organization_id=team AND l.document_id=doc AND l.revoked_at IS NULL
    AND app.report_link_allowed(l,(SELECT jsonb_agg(v->>'address') FROM jsonb_array_elements(recipients) v),note_text))
 THEN RETURN 'not_shared'; END IF;
 IF EXISTS(SELECT FROM app.report_send s WHERE s.id=delivery)$new$),
  ('app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint)',
   $old$IF due IS NULL OR due<=at_ms OR due>at_ms+31622400000$old$,
   $new$IF due<=at_ms OR due>at_ms+31622400000$new$),
  ('app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint)',
   $old$IF (SELECT count(*) FROM app.report_send x$old$,
   $new$IF due IS NULL THEN RETURN 'ok'; END IF;
 IF (SELECT count(*) FROM app.report_send x$new$),
  ('app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint)',
   $old$app.report_channel(w,d.body,'report',NULL) FROM data.document d WHERE d.workspace_id=w AND d.id=doc$old$,
   $new$app.report_channel(w,data.report_mail(data.checked_report(d),note_text),'report',
     app.report_addressee(w,s.customer_id,s.access_revision,list))
   FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id AND s.organization_id=team
   WHERE d.workspace_id=w AND d.id=doc$new$),
  ('app.claim_report_send(uuid)',
   $old$app.report_channel(x.workspace_id,d.body,'report',NULL)$old$,
   $new$app.report_channel(x.workspace_id,data.report_mail(data.checked_report(d),x.note),'report',
    app.report_addressee(x.workspace_id,x.issued_to,x.issued_revision,x.recipients))$new$),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
   $old$app.report_channel(x.workspace_id,d.body,'report',NULL)$old$,
   $new$app.report_channel(x.workspace_id,data.report_mail(d.body,x.note),'report',
    app.report_addressee(x.workspace_id,x.issued_to,x.issued_revision,x.recipients))$new$),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
   $old$app.report_channel(s.id,d.body,'report',NULL)$old$,
   $new$app.report_channel(s.id,data.report_mail(d.body,x.note),'report',
    app.report_addressee(s.id,x.issued_to,x.issued_revision,x.recipients))$new$),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
   $old$content,created_by,created_at,expires_at,epoch)$old$,
   $new$content,created_by,created_at,expires_at,epoch,issued_to,issued_revision)$new$),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
   $old$DECLARE x app.report_send;$old$,
   $new$DECLARE client uuid; x app.report_send;$new$),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
   $old$s.domain INTO projected,host$old$,
   $new$s.domain,CASE WHEN NOT app.report_channel(s.id,data.report_mail(d.body,x.note),'report',NULL) THEN x.issued_to END
    INTO projected,host,client$new$),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)',
   $old$x.created_by,at_ms,expires,x.epoch);$old$,
   $new$x.created_by,at_ms,expires,x.epoch,client,x.issued_revision);$new$)
 ) v(signature,marker,replacement) LOOP
  source:=pg_get_functiondef(change.signature::regprocedure);
  IF cardinality(string_to_array(source,change.marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected definition of %',change.signature;
  END IF;
  EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $edit$;
