-- User imports use the existing document permissions and erasure receipts.
-- Neither kind can publish keyword readings or replace an own-site link file.
CREATE OR REPLACE FUNCTION data.document_module(label text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE label WHEN 'traffic' THEN 'monitoring' WHEN 'search' THEN 'googleSearch'
 WHEN 'competitor' THEN 'competition' WHEN 'links' THEN 'backlinks'
 WHEN 'prompt' THEN 'visibility' WHEN 'answer' THEN 'visibility'
 WHEN 'profile' THEN 'knowledge' WHEN 'note' THEN 'knowledge'
 WHEN 'report' THEN 'reports' WHEN 'review' THEN 'content'
 WHEN 'domainSnapshot' THEN 'keywords' WHEN 'marketLinks' THEN 'backlinks' END
$$;

CREATE FUNCTION data.guard_market_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 value jsonb:=NEW.body;
 target text:=value->>'domain';
 stamp text:=value->>'date';
 items jsonb:=CASE NEW.kind WHEN 'marketLinks' THEN value->'links' ELSE value->'rows' END;
BEGIN
 IF TG_OP='UPDATE' OR app.module_site(data.document_module(NEW.kind),true) IS DISTINCT FROM NEW.workspace_id
    OR (value->>'kind'=NEW.kind AND value->>'origin' IN ('history','snapshot')
        AND jsonb_typeof(value->'source')='string' AND length(btrim(value->>'source')) BETWEEN 1 AND 64
        AND jsonb_typeof(value->'partial')='boolean' AND jsonb_typeof(value->'market')='object'
        AND value#>>'{market,engine}'='google' AND value#>>'{market,device}' IN ('desktop','mobile')
        AND value#>>'{market,market}' ~ '^[A-Z]{2}$' AND value#>>'{market,language}' ~ '^[a-z]{2}$'
        AND value->'market' ? 'location'
        AND length(target)<=253 AND target ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$'
        AND target !~ '\.(local|localhost|internal|onion)$'
        AND stamp ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(stamp,'date')
        AND stamp BETWEEN '1990-01-01' AND to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')
        AND jsonb_typeof(items)='array') IS DISTINCT FROM true
 THEN RAISE insufficient_privilege; END IF;
 IF jsonb_array_length(items)>2000 OR (jsonb_array_length(items)=0 AND value->'total' IS DISTINCT FROM '0'::jsonb)
 THEN RAISE insufficient_privilege; END IF;
 IF NEW.kind='marketLinks' THEN
   IF EXISTS (
     SELECT FROM jsonb_array_elements(items) AS item(r)
     WHERE (r->>'to' ~ '^https?://[a-z0-9.-]+/[^?#]*$' AND
       (split_part(r->>'to','/',3)=target OR right(split_part(r->>'to','/',3),length(target)+1)='.'||target)
     ) IS DISTINCT FROM true OR r->>'lost'>stamp OR r->>'first'>stamp OR r->>'first'>r->>'lost'
   ) THEN RAISE insufficient_privilege; END IF;
 ELSIF (jsonb_typeof(value->'depth')='number' AND (value->>'depth')::numeric BETWEEN 1 AND 100) IS DISTINCT FROM true
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER market_snapshot BEFORE INSERT OR UPDATE ON data.document
 FOR EACH ROW WHEN (NEW.kind IN ('domainSnapshot','marketLinks') AND session_user='cf_app')
 EXECUTE FUNCTION data.guard_market_snapshot();
