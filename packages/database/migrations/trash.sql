-- Trash for things inside a website or an organization. The row of a deleted thing stays where it is,
-- its area leaves it out with app.in_trash. After 30 days the worker calls the deletion the area has
-- for it. Whole websites, customers, organizations and accounts have app.closure instead (ADR 0019).

-- One row per kind. An area adds its row in its own migration and nothing else here. All functions
-- are named without arguments and take the website or organization and the item: (uuid,text).
CREATE TABLE app.trash_kind(
 kind text PRIMARY KEY CHECK(kind ~ '^[a-z_]{2,30}[.][a-z_]{2,30}$'),
 level text NOT NULL CHECK(level IN ('site','organization')),
 -- Module that must be open, NULL when the area has none.
 feature text,
 -- Name of the thing, or NULL when it does not exist or this person may not delete it.
 find text NOT NULL,
 -- The final deletion. The worker calls it without a session.
 erase text NOT NULL,
 -- What else happens on deleting and on restoring, for example pausing. NULL or 'conflict',
 -- 'duplicate' or 'limit_reached', which refuses the whole request.
 park text, restore text
);
CREATE TABLE app.trash_entry(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 -- Either a website or an organization. A website takes its trash along when it is transferred.
 workspace_id uuid REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid REFERENCES app.organization(id) ON DELETE CASCADE,
 owner uuid NOT NULL GENERATED ALWAYS AS (coalesce(workspace_id,organization_id)) STORED,
 kind text NOT NULL REFERENCES app.trash_kind(kind),
 item text NOT NULL CHECK(length(item) BETWEEN 1 AND 200),
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 200),
 actor text NOT NULL,
 -- The connection that deleted it in the name of the person.
 grant_id uuid,
 at bigint NOT NULL,
 expires_at bigint NOT NULL,
 epoch uuid NOT NULL,
 CHECK((workspace_id IS NULL)<>(organization_id IS NULL)),
 UNIQUE(owner,kind,item)
);
CREATE INDEX trash_entry_due ON app.trash_entry(expires_at);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['trash_kind','trash_entry'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON app.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,v.organization,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'app.trash_entry','erase','workspace_id=$1','organization_id=$1',''),
 (2,'app.trash_kind','shared',NULL,NULL,'installation')) v(n,relation,mode,site,organization,note);

-- For every query of an area, reading and writing. p_workspace is the organization for its own things.
CREATE FUNCTION app.in_trash(p_workspace uuid,p_kind text,p_item text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.trash_entry t WHERE t.owner=p_workspace AND t.kind=p_kind AND t.item=p_item)
$$;
-- The same for long lists: WHERE NOT id::text=ANY(app.trashed(w,'keywords.list')) asks once per query.
CREATE FUNCTION app.trashed(p_workspace uuid,p_kind text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(array_agg(t.item),'{}') FROM app.trash_entry t WHERE t.owner=p_workspace AND t.kind=p_kind
$$;

CREATE FUNCTION app.trash_call(fn text,owner uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text;
BEGIN
 IF fn IS NOT NULL THEN EXECUTE format('SELECT %s($1,$2)::text',app.relation_name(fn)) INTO result USING owner,item; END IF;
 RETURN nullif(result,'');
END $$;

-- The website is the bound one of the request. In an organization owners, administrators and managers decide.
CREATE FUNCTION app.trash_allows(w uuid,team uuid,k app.trash_kind,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND CASE
  WHEN w IS NOT NULL THEN team IS NULL AND k.level='site' AND app.permits(w,writing)
   AND (k.feature IS NULL OR app.module_site(k.feature,writing) IS NOT DISTINCT FROM w)
  ELSE k.level='organization' AND app.organization_closure(team) IS NULL AND EXISTS(
   SELECT FROM app.identity() p JOIN app.membership m ON m.user_id=p.actor AND m.active
   JOIN app.organization o ON o.id=m.organization_id CROSS JOIN app.installation i
   WHERE p.granted_site IS NULL AND m.organization_id=team AND (m.role IN ('owner','admin') OR (m.level='manage' AND m.scope='all'))
    AND i.enabled AND (k.feature IS NULL OR NOT k.feature=ANY(i.disabled_modules||o.disabled_modules))) END
$$;
CREATE FUNCTION app.trash_view(e app.trash_entry) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',e.id,'kind',e.kind,'item',e.item,'label',e.label,'at',e.at,'expiresAt',e.expires_at,
  'by',(SELECT u.name FROM auth."user" u WHERE u.id=e.actor),
  'connection',(SELECT g.client FROM app.access_grant g WHERE g.id=e.grant_id))
$$;

-- {"error":code} or the entry. Deleting twice answers the same entry.
CREATE FUNCTION app.trash_put(w uuid,team uuid,kind_name text,item_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k app.trash_kind; e app.trash_entry; name text; refusal text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO k FROM app.trash_kind x WHERE x.kind=kind_name;
 IF app.trash_allows(w,team,k,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.organization o WHERE o.id=team FOR SHARE;
 name:=app.trash_call(k.find,coalesce(w,team),item_id);
 IF name IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 INSERT INTO app.trash_entry(workspace_id,organization_id,kind,item,label,actor,grant_id,at,expires_at,epoch)
  SELECT w,team,k.kind,item_id,left(name,200),p.actor,CASE WHEN p.binding LIKE 'grant:%' THEN substr(p.binding,7)::uuid END,
   at_ms,at_ms+2592000000,i.epoch FROM app.identity() p CROSS JOIN app.installation i
  ON CONFLICT DO NOTHING RETURNING * INTO e;
 IF e.id IS NULL THEN
  SELECT * INTO e FROM app.trash_entry x WHERE x.owner=coalesce(w,team) AND x.kind=k.kind AND x.item=item_id;
  RETURN app.trash_view(e);
 END IF;
 refusal:=app.trash_call(k.park,coalesce(w,team),item_id);
 IF refusal IS NOT NULL THEN RETURN jsonb_build_object('error',refusal); END IF;
 IF w IS NOT NULL THEN PERFORM app.changed(w); END IF;
 RETURN app.trash_view(e);
END $$;
CREATE FUNCTION app.trash_restore(w uuid,team uuid,entry uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k app.trash_kind; e app.trash_entry; refusal text;
BEGIN
 SELECT * INTO e FROM app.trash_entry x WHERE x.id=entry AND x.owner=coalesce(w,team) FOR UPDATE;
 IF NOT FOUND THEN
  IF NOT (CASE WHEN w IS NULL THEN app.org_info(team) IS NOT NULL ELSE app.permits(w,true) END) THEN RAISE insufficient_privilege; END IF;
  RETURN '{"error":"not_found"}';
 END IF;
 SELECT * INTO k FROM app.trash_kind x WHERE x.kind=e.kind;
 IF app.trash_allows(w,team,k,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- Gone meanwhile, for example with the thing it belonged to. The worker removes the entry.
 IF app.trash_call(k.find,coalesce(w,team),e.item) IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 DELETE FROM app.trash_entry x WHERE x.id=e.id;
 refusal:=app.trash_call(k.restore,coalesce(w,team),e.item);
 IF refusal IS NOT NULL THEN RETURN jsonb_build_object('error',refusal); END IF;
 IF w IS NOT NULL THEN PERFORM app.changed(w); END IF;
 RETURN app.trash_view(e);
END $$;
-- Newest first. Only kinds this person may see now.
CREATE FUNCTION app.trash_list(w uuid,team uuid,kinds text[],before_at bigint,before_id uuid,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(app.trash_view(x) ORDER BY x.at DESC,x.id DESC),'[]') FROM (
  SELECT e.* FROM app.trash_entry e WHERE e.owner=coalesce(w,team) AND (kinds IS NULL OR e.kind=ANY(kinds))
   AND e.kind=ANY(ARRAY(SELECT k.kind FROM app.trash_kind k WHERE app.trash_allows(w,team,k,false)))
   AND (before_at IS NULL OR (e.at,e.id)<(before_at,before_id))
  ORDER BY e.at DESC,e.id DESC LIMIT least(size,201)) x
$$;

-- Runs once a minute. A thing that cannot go yet waits another day and holds up nothing else. After a
-- restored backup the period starts again, as for app.closure.
CREATE FUNCTION app.empty_trash(size integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.trash_entry; k app.trash_kind; n integer:=0; failed jsonb:='[]';
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE
  OR size NOT BETWEEN 1 AND 1000 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.trash_entry x SET epoch=i.epoch,expires_at=at_ms+2592000000 FROM app.installation i WHERE x.epoch<>i.epoch;
 FOR e IN SELECT * FROM app.trash_entry x WHERE x.expires_at<=at_ms ORDER BY x.expires_at,x.id LIMIT size FOR UPDATE SKIP LOCKED LOOP
  SELECT * INTO k FROM app.trash_kind x WHERE x.kind=e.kind;
  BEGIN
   PERFORM app.trash_call(k.erase,e.owner,e.item);
   DELETE FROM app.trash_entry x WHERE x.id=e.id;
   n:=n+1;
  EXCEPTION WHEN OTHERS THEN
   UPDATE app.trash_entry x SET expires_at=at_ms+86400000 WHERE x.id=e.id;
   failed:=failed||jsonb_build_object('kind',e.kind,'code',SQLSTATE);
  END;
 END LOOP;
 RETURN jsonb_build_object('erased',n,'failed',failed);
END $$;

GRANT EXECUTE ON FUNCTION app.in_trash(uuid,text,text),app.trashed(uuid,text) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.trash_put(uuid,uuid,text,text),app.trash_restore(uuid,uuid,uuid),
 app.trash_list(uuid,uuid,text[],bigint,uuid,integer) TO cf_app;
GRANT EXECUTE ON FUNCTION app.empty_trash(integer) TO cf_worker;
