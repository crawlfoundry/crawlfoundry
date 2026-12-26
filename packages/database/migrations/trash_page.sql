-- The trash as a page: what somebody deleted at a stretch is one step, with counts by area and by
-- who did it. trash.sql keeps the rules for deleting, restoring and the 30 days.

-- Whose saved view it was stays between the view and its person, also in the trash.
ALTER TABLE app.trash_kind ADD COLUMN private boolean NOT NULL DEFAULT false;
UPDATE app.trash_kind SET private=true WHERE kind='rankings.view';

-- One step: a person, or a program in their name, deletes with pauses of at most ten minutes.
ALTER TABLE app.trash_entry ADD COLUMN step_id uuid;
WITH pauses AS (
 SELECT id,owner,actor,grant_id,at,at-lag(at) OVER (PARTITION BY owner,actor,grant_id ORDER BY at,id)>600000 AS starts FROM app.trash_entry),
runs AS (
 SELECT id,owner,actor,grant_id,count(*) FILTER (WHERE starts) OVER (PARTITION BY owner,actor,grant_id ORDER BY at,id) AS n FROM pauses),
steps AS (SELECT owner,actor,grant_id,n,gen_random_uuid() AS step_id FROM runs GROUP BY owner,actor,grant_id,n)
UPDATE app.trash_entry t SET step_id=s.step_id FROM runs r JOIN steps s
 ON (s.owner,s.actor,s.n)=(r.owner,r.actor,r.n) AND s.grant_id IS NOT DISTINCT FROM r.grant_id WHERE t.id=r.id;
ALTER TABLE app.trash_entry ALTER COLUMN step_id SET NOT NULL;
CREATE INDEX trash_entry_latest ON app.trash_entry(owner,actor,at DESC,id DESC);
CREATE INDEX trash_entry_step ON app.trash_entry(owner,step_id,at);

-- Every way into the trash passes here, also the one of a dismissed task. A step ends after an hour.
CREATE FUNCTION app.trash_step() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE home uuid:=coalesce(NEW.workspace_id,NEW.organization_id); last app.trash_entry;
BEGIN
 SELECT * INTO last FROM app.trash_entry t WHERE t.owner=home AND t.actor=NEW.actor AND t.grant_id IS NOT DISTINCT FROM NEW.grant_id
  ORDER BY t.at DESC,t.id DESC LIMIT 1;
 NEW.step_id:=CASE WHEN last.at>=NEW.at-600000
   AND NOT EXISTS(SELECT FROM app.trash_entry t WHERE t.owner=home AND t.step_id=last.step_id AND t.at<NEW.at-3600000)
  THEN last.step_id ELSE gen_random_uuid() END;
 RETURN NEW;
END $$;
CREATE TRIGGER trash_step BEFORE INSERT ON app.trash_entry FOR EACH ROW EXECUTE FUNCTION app.trash_step();

-- An address is no name. Without one the page speaks of a member of the team. A website that moved
-- to another organization leaves the names of its former team behind, and a connection learns the
-- name of another one only when both work for the same client.
CREATE FUNCTION app.trash_author(home uuid,person text,connection uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('by',(SELECT CASE WHEN strpos(u.name,'@')=0 THEN nullif(btrim(u.name),'') END FROM auth."user" u
   WHERE u.id=person AND EXISTS(SELECT FROM app.membership m WHERE m.user_id=u.id AND m.organization_id=t.id)),
  'connection',(SELECT CASE WHEN g.organization_id IS DISTINCT FROM t.id OR (app.channel()<>'app' AND NOT EXISTS(
      SELECT FROM app.identity() p JOIN app.access_grant own ON p.binding='grant:'||own.id WHERE own.customer_id=g.customer_id)) THEN upper(g.kind)
    WHEN g.label<>'' AND strpos(g.label,'@')=0 THEN g.label ELSE g.client END FROM app.access_grant g WHERE g.id=connection))
 FROM (SELECT coalesce((SELECT w.organization_id FROM app.workspace w WHERE w.id=home),home) AS id) t
$$;
CREATE OR REPLACE FUNCTION app.trash_view(e app.trash_entry) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',e.id,'kind',e.kind,'item',e.item,'label',e.label,'at',e.at,'expiresAt',e.expires_at,'step',e.step_id)
  ||app.trash_author(e.owner,e.actor,e.grant_id)
$$;
-- Names a person or a program in an address without the identifier of either.
CREATE FUNCTION app.trash_key(e app.trash_entry) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN e.grant_id IS NULL THEN 'person-'||left(md5(e.owner::text||e.actor),12)
  ELSE 'program-'||left(md5(e.owner::text||e.grant_id::text),12) END
$$;

-- What this person or connection may see. kinds: kinds or whole areas. who: people, programs or one
-- of the keys above.
CREATE FUNCTION app.trash_seen(w uuid,team uuid,kinds text[],who text,step uuid) RETURNS SETOF app.trash_entry
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT e.* FROM app.trash_entry e JOIN app.trash_kind own ON own.kind=e.kind
 WHERE e.owner=coalesce(w,team) AND (kinds IS NULL OR e.kind=ANY(kinds) OR split_part(e.kind,'.',1)=ANY(kinds))
  AND (step IS NULL OR e.step_id=step)
  AND e.kind=ANY(ARRAY(SELECT k.kind FROM app.trash_kind k WHERE app.trash_allows(w,team,k,false)))
  AND (NOT own.private OR e.actor=app.config('actor'))
  AND (who IS NULL OR who=CASE WHEN e.grant_id IS NULL THEN 'people' ELSE 'programs' END OR who=app.trash_key(e))
$$;
-- The page is for people who may bring something back. Whoever only reads learns nothing of it.
CREATE FUNCTION app.trash_opens(w uuid,team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN w IS NULL THEN EXISTS(SELECT FROM app.trash_kind k WHERE app.trash_allows(NULL,team,k,false))
  ELSE app.permits(w,false) AND (app.channel()<>'app' OR EXISTS(SELECT FROM app.sites(w) s WHERE s.site=w AND s.writable)) END IS TRUE
$$;
-- ready: it can come back. role: only somebody who manages the website may. gone: nothing is left of it.
CREATE FUNCTION app.trash_row(e app.trash_entry) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.trash_view(e)||jsonb_build_object('state',CASE WHEN app.trash_call(k.find,e.owner,e.item) IS NOT NULL THEN 'ready'
   WHEN e.workspace_id IS NOT NULL AND app.channel()='app' AND (app.preferences(e.workspace_id)->>'canManage')::boolean IS NOT TRUE THEN 'role'
   ELSE 'gone' END) FROM app.trash_kind k WHERE k.kind=e.kind
$$;

DROP FUNCTION app.trash_list(uuid,uuid,text[],bigint,uuid,integer);
-- Entries, newest first. checked: with the state of each.
CREATE FUNCTION app.trash_list(w uuid,team uuid,kinds text[],who text,step uuid,checked boolean,before_at bigint,before_id uuid,size integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(CASE WHEN checked THEN app.trash_row(x) ELSE app.trash_view(x) END ORDER BY x.at DESC,x.id DESC),'[]') FROM (
  SELECT e.* FROM app.trash_seen(w,team,kinds,who,step) e
  WHERE (NOT checked OR app.trash_opens(w,team)) AND (before_at IS NULL OR (e.at,e.id)<(before_at,before_id))
  ORDER BY e.at DESC,e.id DESC LIMIT least(size,201)) x
$$;
-- Steps, newest first, each with its first entries. A filter leaves only what fits it.
CREATE FUNCTION app.trash_steps(w uuid,team uuid,kinds text[],who text,before_at bigint,before_id uuid,size integer,shown integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH seen AS MATERIALIZED (SELECT e.* FROM app.trash_seen(w,team,kinds,who,NULL) e WHERE app.trash_opens(w,team)),
 steps AS (SELECT e.step_id,max(e.at) AS at,min(e.expires_at) AS until,count(*)::integer AS n FROM seen e GROUP BY e.step_id
  HAVING before_at IS NULL OR (max(e.at),e.step_id)<(before_at,before_id) ORDER BY 2 DESC,1 DESC LIMIT least(size,51))
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.step_id,'at',s.at,'expiresAt',s.until,'count',s.n,
   'kinds',(SELECT jsonb_agg(jsonb_build_object('kind',k.kind,'count',k.n) ORDER BY k.n DESC,k.kind)
     FROM (SELECT e.kind,count(*)::integer AS n FROM seen e WHERE e.step_id=s.step_id GROUP BY e.kind) k),
   'items',i.items)||jsonb_build_object('by',i.items->0->'by','connection',i.items->0->'connection') ORDER BY s.at DESC,s.step_id DESC),'[]')
 FROM steps s CROSS JOIN LATERAL (SELECT jsonb_agg(app.trash_row(x) ORDER BY x.at DESC,x.id DESC) AS items FROM (
   SELECT e.* FROM seen e WHERE e.step_id=s.step_id ORDER BY e.at DESC,e.id DESC LIMIT least(shown,20)) x) i
$$;
-- How much lies there, by area and by who deleted it.
CREATE FUNCTION app.trash_counts(w uuid,team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH seen AS MATERIALIZED (SELECT e.* FROM app.trash_seen(w,team,NULL,NULL,NULL) e WHERE app.trash_opens(w,team))
 SELECT jsonb_build_object('total',(SELECT count(*) FROM seen),
  'areas',coalesce((SELECT jsonb_agg(jsonb_build_object('area',a.area,'count',a.n) ORDER BY a.n DESC,a.area)
    FROM (SELECT split_part(e.kind,'.',1) AS area,count(*) AS n FROM seen e GROUP BY 1) a),'[]'),
  'who',coalesce((SELECT jsonb_agg(jsonb_build_object('key',p.key,'count',p.n)||app.trash_author(coalesce(w,team),p.actor,p.grant_id) ORDER BY p.n DESC,p.key)
    FROM (SELECT app.trash_key(e) AS key,min(e.actor) AS actor,(array_agg(e.grant_id))[1] AS grant_id,count(*) AS n FROM seen e GROUP BY 1
     ORDER BY 4 DESC,1 LIMIT 200) p),'[]'))
$$;
-- The entries of things a page or program knows by their own name, for taking a deletion back.
CREATE FUNCTION app.trash_named(w uuid,team uuid,kind_name text,items text[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(app.trash_view(e) ORDER BY e.at DESC,e.id DESC),'[]') FROM app.trash_seen(w,team,ARRAY[kind_name],NULL,NULL) e
 WHERE lower(e.item)=ANY(ARRAY(SELECT lower(i) FROM unnest(items) i))
$$;
-- The entry that has to come back first: an answer belongs to its question.
CREATE FUNCTION app.trash_needs(w uuid,entry uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.trash_view(q) FROM app.trash_seen(w,NULL,ARRAY['ai_visibility.answer'],NULL,NULL) e
 JOIN data.parked_row p ON p.workspace_id=w AND p.id::text=e.item
 JOIN app.trash_seen(w,NULL,ARRAY['ai_visibility.question'],NULL,NULL) q ON q.item=p.body#>>'{body,prompt}'
 WHERE e.id=entry
$$;

REVOKE ALL ON FUNCTION app.trash_step(),app.trash_author(uuid,text,uuid),app.trash_key(app.trash_entry),
 app.trash_seen(uuid,uuid,text[],text,uuid),app.trash_opens(uuid,uuid),app.trash_row(app.trash_entry),
 app.trash_list(uuid,uuid,text[],text,uuid,boolean,bigint,uuid,integer),app.trash_steps(uuid,uuid,text[],text,bigint,uuid,integer,integer),
 app.trash_counts(uuid,uuid),app.trash_named(uuid,uuid,text,text[]),app.trash_needs(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.trash_list(uuid,uuid,text[],text,uuid,boolean,bigint,uuid,integer),
 app.trash_steps(uuid,uuid,text[],text,bigint,uuid,integer,integer),app.trash_counts(uuid,uuid),
 app.trash_named(uuid,uuid,text,text[]),app.trash_needs(uuid,uuid),app.trash_opens(uuid,uuid) TO cf_app;

-- An agent of one website lies in the trash whichever way it was removed, like a task
-- (data.follow_dismissal). Agents for all websites belong to the organization and have no trash.
CREATE FUNCTION app.follow_agent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.workspace_id IS NULL THEN RETURN NULL; END IF;
 IF NEW.state<>'removed' THEN
   DELETE FROM app.trash_entry x WHERE x.owner=NEW.workspace_id AND x.kind='actions.agent' AND x.item=NEW.id::text;
 ELSE
   INSERT INTO app.trash_entry(workspace_id,kind,item,label,actor,grant_id,at,expires_at,epoch)
   SELECT NEW.workspace_id,'actions.agent',NEW.id::text,left(coalesce(NEW.name,NEW.type),200),p.actor,
     CASE WHEN p.binding LIKE 'grant:%' THEN substr(p.binding,7)::uuid END,NEW.removed_at,NEW.removed_at+2592000000,i.epoch
   FROM app.identity() p CROSS JOIN app.installation i ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.follow_agent() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER follow_agent AFTER UPDATE ON app.agent FOR EACH ROW
 WHEN ((OLD.state='removed') IS DISTINCT FROM (NEW.state='removed')) EXECUTE FUNCTION app.follow_agent();
