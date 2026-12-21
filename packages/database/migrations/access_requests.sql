-- Access requests. A member asks for more access from a locked view. The
-- server names the deciding person, merges repeated asks, limits the rate
-- and lets open asks expire after 30 days. Only these functions touch the table.

ALTER TABLE app.access_request FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.access_request TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.level_rank(access_level text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE access_level WHEN 'customer' THEN 0 WHEN 'read' THEN 1 WHEN 'edit' THEN 2 WHEN 'manage' THEN 3 END
$$;

-- Signed-in member with a live session and the current organization stamp.
-- Agent grants and API keys never pass.
CREATE FUNCTION app.request_actor(team uuid, expected text) RETURNS app.membership
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; m app.membership;
BEGIN
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL AND p.binding LIKE 'user:%';
 IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM app.membership WHERE user_id=who AND organization_id=team AND active;
 IF NOT FOUND OR expected IS NULL OR app.org_stamp(m) IS DISTINCT FROM expected OR NOT EXISTS(
   SELECT FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who AND "expiresAt">clock_timestamp()
 ) THEN RAISE insufficient_privilege; END IF;
 RETURN m;
END $$;

CREATE FUNCTION app.member_targets(m app.membership) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_agg(a.target ORDER BY a.target) FROM app.assignment a
   WHERE a.user_id=m.user_id AND a.organization_id=m.organization_id),'[]'::jsonb)
$$;

-- Today's access in the shape app.delegable expects. Owners count as admins here only.
CREATE FUNCTION app.member_permission(m app.membership) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('role',CASE WHEN m.role='member' THEN 'member' ELSE 'admin' END,'scope',m.scope,
   'level',m.level,'billing',m.role IN ('owner','admin') OR m.billing,'targets',app.member_targets(m))
$$;

CREATE FUNCTION app.member_covers(m app.membership, ask_kind text, ask_target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
  WHEN m.role IN ('owner','admin') OR m.scope='all' THEN true
  WHEN m.scope='none' OR ask_kind='all' THEN false
  WHEN ask_kind='site' THEN
   (m.scope='site' AND EXISTS(SELECT FROM app.assignment a
      WHERE a.user_id=m.user_id AND a.organization_id=m.organization_id AND a.target=ask_target))
   OR (m.scope='customer' AND EXISTS(SELECT FROM app.workspace w JOIN app.assignment a
      ON a.user_id=m.user_id AND a.organization_id=m.organization_id AND a.target=w.customer_id
      WHERE w.id=ask_target AND w.organization_id=m.organization_id))
  WHEN ask_kind='customer' THEN m.scope='customer' AND EXISTS(SELECT FROM app.assignment a
      WHERE a.user_id=m.user_id AND a.organization_id=m.organization_id AND a.target=ask_target)
  ELSE false END
$$;

-- Label of the target. NULL when it no longer exists in the organization.
CREATE FUNCTION app.request_target(team uuid, ask_kind text, ask_target uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE ask_kind
  WHEN 'all' THEN '*'
  WHEN 'site' THEN (SELECT w.domain FROM app.workspace w WHERE w.id=ask_target AND w.organization_id=team)
  WHEN 'customer' THEN (SELECT c.name FROM app.customer c WHERE c.id=ask_target AND c.organization_id=team AND c.name IS NOT NULL)
 END
$$;

CREATE FUNCTION app.request_target_json(ask_kind text, ask_target uuid) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE ask_kind
  WHEN 'site' THEN jsonb_build_object('kind','site','workspaceId',ask_target)
  WHEN 'customer' THEN jsonb_build_object('kind','customer','customerId',ask_target)
  ELSE jsonb_build_object('kind','all') END
$$;

-- Strict input. Anything else is a forged call.
CREATE FUNCTION app.request_parse(ask jsonb, ask_level text, OUT ask_kind text, OUT ask_target uuid)
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE field text; raw text;
BEGIN
 IF ask IS NULL OR jsonb_typeof(ask)<>'object' OR jsonb_typeof(ask->'kind') IS DISTINCT FROM 'string'
   OR ask_level IS NULL OR ask_level NOT IN ('customer','read','edit','manage')
 THEN RAISE insufficient_privilege; END IF;
 ask_kind:=ask->>'kind';
 IF ask_kind='all' THEN
   IF ask-'kind'<>'{}'::jsonb THEN RAISE insufficient_privilege; END IF;
   RETURN;
 END IF;
 field:=CASE ask_kind WHEN 'site' THEN 'workspaceId' WHEN 'customer' THEN 'customerId' END;
 IF field IS NULL THEN RAISE insufficient_privilege; END IF;
 raw:=ask->>field;
 IF ask-ARRAY['kind',field]<>'{}'::jsonb OR jsonb_typeof(ask->field) IS DISTINCT FROM 'string'
   OR raw !~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
 THEN RAISE insufficient_privilege; END IF;
 ask_target:=raw::uuid;
END $$;

-- What a member may ask for: targets they already see at a lower level.
CREATE FUNCTION app.request_visible(team uuid, me app.membership, ask_kind text, ask_target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE ask_kind
  WHEN 'all' THEN me.scope<>'none'
  WHEN 'site' THEN EXISTS(SELECT FROM app.workspace w WHERE w.id=ask_target AND w.organization_id=team)
    AND app.member_covers(me,'site',ask_target)
  WHEN 'customer' THEN EXISTS(SELECT FROM app.customer c WHERE c.id=ask_target AND c.organization_id=team AND c.name IS NOT NULL)
    AND (app.member_covers(me,'customer',ask_target) OR (me.scope='site' AND EXISTS(
      SELECT FROM app.workspace w JOIN app.assignment a ON a.target=w.id AND a.user_id=me.user_id AND a.organization_id=team
      WHERE w.organization_id=team AND w.customer_id=ask_target)))
  ELSE false END
$$;

-- Owners and admins decide everything. Managers decide inside their own area,
-- at most up to edit, and only for people whose access lies inside that area.
CREATE FUNCTION app.request_decider(m app.membership, req app.membership, ask_kind text, ask_target uuid, ask_level text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF m.active IS NOT TRUE OR req.active IS NOT TRUE OR m.user_id=req.user_id
   OR m.organization_id<>req.organization_id OR req.role<>'member' THEN RETURN false; END IF;
 IF m.role IN ('owner','admin') THEN RETURN true; END IF;
 RETURN m.level='manage' AND m.scope<>'none' AND ask_level IN ('edit','read','customer')
   AND NOT req.billing AND req.level<>'manage' AND req.scope<>'none'
   AND app.delegable(m,jsonb_build_object('role','member','scope',ask_kind,'level',ask_level,'billing',false,
     'targets',CASE WHEN ask_target IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(ask_target) END)) IS TRUE
   AND app.delegable(m,app.member_permission(req)) IS TRUE;
END $$;

-- Managers in the area first, then the most recently active person.
CREATE FUNCTION app.access_approver(team uuid, req app.membership, ask_kind text, ask_target uuid, ask_level text)
RETURNS TABLE(user_id text, name text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.user_id,u.name,CASE WHEN c.role='member' THEN 'manager' ELSE c.role END
 FROM app.membership c JOIN auth."user" u ON u.id=c.user_id
 WHERE c.organization_id=team AND c.active AND app.request_decider(c,req,ask_kind,ask_target,ask_level)
 ORDER BY c.role='member' DESC,
  greatest((SELECT max(e.at) FROM app.organization_event e WHERE e.actor=c.user_id AND e.organization_id=team),
    (SELECT max(j.created_at) FROM jobs.operation j WHERE j.actor=c.user_id AND j.organization_id=team)) DESC NULLS LAST,
  c.user_id
 LIMIT 1
$$;

CREATE FUNCTION app.access_request_contact(team uuid, expected text, ask jsonb, ask_level text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE me app.membership; k text; tgt uuid; pick record; pending jsonb;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 me:=app.request_actor(team,expected);
 SELECT p.ask_kind,p.ask_target INTO k,tgt FROM app.request_parse(ask,ask_level) p;
 IF me.role<>'member' THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF NOT app.request_visible(team,me,k,tgt) THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF app.member_covers(me,k,tgt) AND app.level_rank(me.level)>=app.level_rank(ask_level) THEN
   RETURN jsonb_build_object('error','conflict');
 END IF;
 SELECT * INTO pick FROM app.access_approver(team,me,k,tgt,ask_level);
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 SELECT jsonb_build_object('requestId',r.id,'level',r.level,'createdAt',r.created_at,'expiresAt',r.expires_at) INTO pending
 FROM app.access_request r WHERE r.organization_id=team AND r.requester_id=me.user_id AND r.kind=k
   AND r.target_id IS NOT DISTINCT FROM tgt AND r.state='open' AND r.expires_at>at_ms;
 RETURN jsonb_build_object('name',pick.name,'role',pick.role,'pending',pending);
END $$;

CREATE FUNCTION app.request_access(team uuid, expected text, ask jsonb, ask_level text, note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE me app.membership; k text; tgt uuid; pick record; prior app.access_request; holder app.membership;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); fresh uuid;
BEGIN
 me:=app.request_actor(team,expected);
 PERFORM pg_advisory_xact_lock(hashtext('cf.access_request'),hashtext(team::text||':'||me.user_id));
 SELECT p.ask_kind,p.ask_target INTO k,tgt FROM app.request_parse(ask,ask_level) p;
 IF note IS NOT NULL AND (length(note) NOT BETWEEN 1 AND 280 OR note ~ '[[:cntrl:]]') THEN RAISE insufficient_privilege; END IF;
 IF me.role<>'member' THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF NOT app.request_visible(team,me,k,tgt) THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF app.member_covers(me,k,tgt) AND app.level_rank(me.level)>=app.level_rank(ask_level) THEN
   RETURN jsonb_build_object('error','conflict');
 END IF;
 UPDATE app.access_request SET state='expired',updated_at=at_ms
 WHERE organization_id=team AND state='open' AND expires_at<=at_ms;
 DELETE FROM app.access_request WHERE organization_id=team AND state<>'open' AND updated_at<at_ms-7776000000;

 SELECT * INTO prior FROM app.access_request r WHERE r.organization_id=team AND r.requester_id=me.user_id AND r.kind=k
   AND r.target_id IS NOT DISTINCT FROM tgt AND r.state='open' FOR UPDATE;
 IF FOUND THEN
   IF prior.last_asked_at>at_ms-60000 THEN RETURN jsonb_build_object('error','rate_limited'); END IF;
   SELECT * INTO holder FROM app.membership WHERE user_id=prior.approver_id AND organization_id=team;
   -- Ask someone else after a day, or at once when the named person can no longer decide.
   IF prior.last_asked_at<=at_ms-86400000 OR NOT coalesce(app.request_decider(holder,me,k,tgt,ask_level),false) THEN
     SELECT * INTO pick FROM app.access_approver(team,me,k,tgt,ask_level);
     IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
     UPDATE app.access_request SET approver_id=pick.user_id,approver_seen_at=NULL WHERE id=prior.id;
   END IF;
   UPDATE app.access_request SET level=ask_level,reason=coalesce(note,reason),last_asked_at=at_ms,updated_at=at_ms,
     expires_at=at_ms+2592000000 WHERE id=prior.id;
   RETURN jsonb_build_object('requestId',prior.id,'merged',true,'expiresAt',at_ms+2592000000,
     'approver',(SELECT u.name FROM app.access_request r JOIN auth."user" u ON u.id=r.approver_id WHERE r.id=prior.id));
 END IF;

 IF (SELECT count(*) FROM app.access_request r WHERE r.organization_id=team AND r.requester_id=me.user_id
     AND r.created_at>at_ms-86400000)>=10 THEN
   RETURN jsonb_build_object('error','rate_limited');
 END IF;
 IF (SELECT count(*) FROM app.access_request r WHERE r.organization_id=team AND r.state='open')>=200 THEN
   RETURN jsonb_build_object('error','limit_reached');
 END IF;
 SELECT * INTO pick FROM app.access_approver(team,me,k,tgt,ask_level);
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 fresh:=gen_random_uuid();
 INSERT INTO app.access_request(id,organization_id,requester_id,approver_id,kind,target_id,level,reason,state,
   created_at,last_asked_at,expires_at,updated_at)
 VALUES(fresh,team,me.user_id,pick.user_id,k,tgt,ask_level,note,'open',at_ms,at_ms,at_ms+2592000000,at_ms);
 RETURN jsonb_build_object('requestId',fresh,'merged',false,'approver',pick.name,'expiresAt',at_ms+2592000000);
END $$;

-- Open requests the caller may decide. Everyone else gets an empty list.
CREATE FUNCTION app.access_requests(team uuid, expected text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 m:=app.request_actor(team,expected);
 RETURN jsonb_build_object('requests',coalesce((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id) FROM (
   SELECT r.created_at,r.id,jsonb_build_object('id',r.id,
     'requester',jsonb_build_object('id',u.id,'name',u.name,'email',u.email),
     'target',app.request_target_json(r.kind,r.target_id),
     'label',nullif(app.request_target(team,r.kind,r.target_id),'*'),
     'level',r.level,'reason',r.reason,'approver',ap.name,'mine',r.approver_id=m.user_id,
     'current',jsonb_build_object('scope',req.scope,'level',req.level,'targets',app.member_targets(req),'billing',req.billing),
     'memberRevision',req.revision,'createdAt',r.created_at,'expiresAt',r.expires_at) AS item
   FROM app.access_request r
   JOIN app.membership req ON req.user_id=r.requester_id AND req.organization_id=team AND req.active
   JOIN auth."user" u ON u.id=r.requester_id
   JOIN auth."user" ap ON ap.id=r.approver_id
   WHERE r.organization_id=team AND r.state='open' AND r.expires_at>at_ms
     AND app.request_target(team,r.kind,r.target_id) IS NOT NULL
     AND app.request_decider(m,req,r.kind,r.target_id,r.level)
   ORDER BY r.created_at DESC,r.id LIMIT 200) x),'[]'::jsonb));
END $$;

CREATE FUNCTION app.decide_access_request(team uuid, expected text, version integer, request uuid, decision jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; req app.membership; updated app.membership; ask app.access_request; v jsonb; note text;
 verdict text:=decision->>'decision'; addr text; before_val text; after_val text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF decision IS NULL OR jsonb_typeof(decision)<>'object' THEN RAISE insufficient_privilege; END IF;
 IF verdict='approve' THEN
   IF NOT decision ?& ARRAY['decision','revision','memberRevision','permission']
     OR decision-ARRAY['decision','revision','memberRevision','permission']<>'{}'::jsonb
     OR jsonb_typeof(decision->'memberRevision')<>'number' OR decision->>'memberRevision' !~ '^[0-9]{1,9}$'
     OR jsonb_typeof(decision->'permission')<>'object'
   THEN RAISE insufficient_privilege; END IF;
   m:=app.lock_org(team,expected,version);
   IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 ELSIF verdict='decline' THEN
   IF decision-ARRAY['decision','reason']<>'{}'::jsonb THEN RAISE insufficient_privilege; END IF;
   IF decision ? 'reason' THEN
     note:=decision->>'reason';
     IF jsonb_typeof(decision->'reason')<>'string' OR length(note) NOT BETWEEN 1 AND 280 OR note ~ '[[:cntrl:]]'
     THEN RAISE insufficient_privilege; END IF;
   END IF;
   m:=app.request_actor(team,expected);
 ELSE RAISE insufficient_privilege; END IF;

 SELECT * INTO ask FROM app.access_request r WHERE r.id=request AND r.organization_id=team FOR UPDATE;
 IF NOT FOUND OR ask.state<>'open' THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF ask.expires_at<=at_ms THEN
   UPDATE app.access_request SET state='expired',updated_at=at_ms WHERE id=ask.id;
   RETURN jsonb_build_object('error','not_found');
 END IF;
 SELECT * INTO req FROM app.membership WHERE user_id=ask.requester_id AND organization_id=team AND active FOR UPDATE;
 IF NOT FOUND OR app.request_target(team,ask.kind,ask.target_id) IS NULL THEN
   UPDATE app.access_request SET state='withdrawn',updated_at=at_ms WHERE id=ask.id;
   RETURN jsonb_build_object('error','not_found');
 END IF;
 IF NOT app.request_decider(m,req,ask.kind,ask.target_id,ask.level) THEN RAISE insufficient_privilege; END IF;

 IF verdict='decline' THEN
   UPDATE app.access_request SET state='declined',decided_by=m.user_id,decided_at=at_ms,decision_reason=note,
     updated_at=at_ms,requester_seen_at=NULL WHERE id=ask.id;
   RETURN jsonb_build_object('organizationId',team,'requestId',ask.id,'state','declined');
 END IF;

 IF (decision->>'memberRevision')::integer<>req.revision THEN RETURN jsonb_build_object('error','conflict'); END IF;
 v:=decision->'permission';
 IF v->>'role' IS DISTINCT FROM 'member' OR app.delegable(m,v) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- Managers can only extend through a request, never narrow.
 IF m.role='member' AND (v->>'scope'<>req.scope OR app.level_rank(v->>'level')<app.level_rank(req.level)
   OR (v->>'billing')::boolean<>req.billing OR EXISTS(
     SELECT FROM app.assignment a WHERE a.user_id=req.user_id AND a.organization_id=team
       AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(v->'targets') x WHERE x::uuid=a.target)))
 THEN RAISE insufficient_privilege; END IF;
 before_val:=app.member_note(req);
 after_val:=app.permission_note(v);
 IF before_val IS DISTINCT FROM after_val THEN
   PERFORM app.assign_member(team,req.user_id,v);
   SELECT u.email INTO addr FROM auth."user" u WHERE u.id=req.user_id;
   PERFORM app.org_event(team,'permissions',m.user_id,req.user_id,addr,before_val,after_val);
 END IF;
 UPDATE app.access_request SET state='approved',decided_by=m.user_id,decided_at=at_ms,granted=v,updated_at=at_ms,
   requester_seen_at=NULL WHERE id=ask.id;
 -- Other open asks of the same person that the new access already covers.
 SELECT * INTO updated FROM app.membership WHERE user_id=req.user_id AND organization_id=team;
 UPDATE app.access_request r SET state='approved',decided_by=m.user_id,decided_at=at_ms,granted=v,updated_at=at_ms,
   requester_seen_at=NULL
 WHERE r.organization_id=team AND r.requester_id=req.user_id AND r.state='open' AND r.id<>ask.id
   AND app.member_covers(updated,r.kind,r.target_id) AND app.level_rank(updated.level)>=app.level_rank(r.level);
 RETURN jsonb_build_object('organizationId',team,'requestId',ask.id,'state','approved');
END $$;

-- In-app notices across all organizations of the signed-in person.
CREATE FUNCTION app.access_request_notices() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL AND p.binding LIKE 'user:%';
 IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH every AS (
   SELECT r.id,r.organization_id,'asked' AS notice,u.name AS person,r.kind,r.target_id,r.level,r.reason,
     r.last_asked_at AS at,r.approver_seen_at IS NOT NULL AS seen
   FROM app.access_request r
   JOIN app.membership req ON req.user_id=r.requester_id AND req.organization_id=r.organization_id AND req.active
   JOIN app.membership mine ON mine.user_id=who AND mine.organization_id=r.organization_id AND mine.active
   JOIN auth."user" u ON u.id=r.requester_id
   WHERE r.approver_id=who AND r.state='open' AND r.expires_at>at_ms
     AND app.request_decider(mine,req,r.kind,r.target_id,r.level)
   UNION ALL
   SELECT r.id,r.organization_id,r.state,u.name,r.kind,r.target_id,r.level,r.decision_reason,
     r.decided_at,r.requester_seen_at IS NOT NULL
   FROM app.access_request r
   JOIN app.membership mine ON mine.user_id=who AND mine.organization_id=r.organization_id AND mine.active
   JOIN auth."user" u ON u.id=r.decided_by
   WHERE r.requester_id=who AND r.state IN ('approved','declined') AND r.decided_at>at_ms-2592000000)
  SELECT jsonb_build_object(
   'items',coalesce((SELECT jsonb_agg(x.item ORDER BY x.at DESC,x.id) FROM (
     SELECT e.at,e.id,jsonb_build_object('id',e.id,'organizationId',e.organization_id,'organization',o.name,
       'kind',e.notice,'person',e.person,'target',app.request_target_json(e.kind,e.target_id),
       'label',nullif(app.request_target(e.organization_id,e.kind,e.target_id),'*'),
       'level',e.level,'reason',e.reason,'at',e.at,'read',e.seen) AS item
     FROM every e JOIN app.organization o ON o.id=e.organization_id
     ORDER BY e.at DESC,e.id LIMIT 50) x),'[]'::jsonb),
   'unread',(SELECT count(*) FROM every WHERE NOT seen)));
END $$;

CREATE FUNCTION app.read_access_request_notices(ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; asked integer; decided integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL AND p.binding LIKE 'user:%';
 IF who IS NULL OR ids IS NULL OR cardinality(ids) NOT BETWEEN 1 AND 50 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.access_request SET approver_seen_at=at_ms
 WHERE id=ANY(ids) AND approver_id=who AND state='open' AND approver_seen_at IS NULL;
 GET DIAGNOSTICS asked=ROW_COUNT;
 UPDATE app.access_request SET requester_seen_at=at_ms
 WHERE id=ANY(ids) AND requester_id=who AND state IN ('approved','declined') AND requester_seen_at IS NULL;
 GET DIAGNOSTICS decided=ROW_COUNT;
 RETURN asked+decided;
END $$;

-- A person who leaves or becomes an admin has nothing left to ask.
CREATE FUNCTION app.withdraw_access_requests() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.active IS NOT TRUE OR NEW.role<>'member' THEN
   UPDATE app.access_request SET state='withdrawn',updated_at=floor(extract(epoch FROM clock_timestamp())*1000)
   WHERE organization_id=NEW.organization_id AND requester_id=NEW.user_id AND state='open';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER withdraw_access_requests AFTER UPDATE OF active, role ON app.membership
 FOR EACH ROW EXECUTE FUNCTION app.withdraw_access_requests();

REVOKE ALL ON FUNCTION app.level_rank(text),app.request_actor(uuid,text),app.member_targets(app.membership),
 app.member_permission(app.membership),app.member_covers(app.membership,text,uuid),app.request_target(uuid,text,uuid),
 app.request_target_json(text,uuid),app.request_parse(jsonb,text),app.request_visible(uuid,app.membership,text,uuid),
 app.request_decider(app.membership,app.membership,text,uuid,text),
 app.access_approver(uuid,app.membership,text,uuid,text),app.withdraw_access_requests()
FROM PUBLIC,cf_app,cf_worker;
REVOKE ALL ON FUNCTION app.access_request_contact(uuid,text,jsonb,text),app.request_access(uuid,text,jsonb,text,text),
 app.access_requests(uuid,text),app.decide_access_request(uuid,text,integer,uuid,jsonb),app.access_request_notices(),
 app.read_access_request_notices(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.access_request_contact(uuid,text,jsonb,text),app.request_access(uuid,text,jsonb,text,text),
 app.access_requests(uuid,text),app.decide_access_request(uuid,text,integer,uuid,jsonb),app.access_request_notices(),
 app.read_access_request_notices(uuid[]) TO cf_app;
