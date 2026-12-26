-- What the pages of the owner show about a connection (ADR 0010 and 0020): its number
-- in the organization for the address, and the program behind a sign-in.
ALTER TABLE app.address_counter DROP CONSTRAINT address_counter_kind_check,ADD CONSTRAINT address_counter_kind_check
 CHECK (kind IN ('run','job','schedule','package','document','connection'));
ALTER TABLE app.access_grant ADD COLUMN number integer;
-- The guards of this table protect live changes, not this numbering.
ALTER TABLE app.access_grant DISABLE TRIGGER USER;
WITH n AS (SELECT id,row_number() OVER (PARTITION BY organization_id ORDER BY created_at,id) AS v
  FROM app.access_grant WHERE customer_id IS NOT NULL)
UPDATE app.access_grant g SET number=n.v FROM n WHERE g.id=n.id;
INSERT INTO app.address_counter(owner,kind,last)
 SELECT organization_id,'connection',max(number) FROM app.access_grant WHERE number IS NOT NULL GROUP BY organization_id;
ALTER TABLE app.access_grant ENABLE TRIGGER USER;
ALTER TABLE app.access_grant ADD CONSTRAINT connection_number UNIQUE(organization_id,number),
 ADD CONSTRAINT connection_numbered CHECK ((customer_id IS NULL)=(number IS NULL) AND number>0);
CREATE TRIGGER number_connection BEFORE INSERT ON app.access_grant FOR EACH ROW WHEN (NEW.customer_id IS NOT NULL)
 EXECUTE FUNCTION app.assign_number('connection','organization_id');

-- The program as it registered itself. Its name is a claim, the addresses it returns
-- to are what tells programs apart. ready turns true once it collected its token.
CREATE FUNCTION app.connection_client(key_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('name',o.client_name,'redirects',c.redirect_uris,
   'ready',EXISTS(SELECT FROM app.oauth_refresh_token r WHERE r.grant_id=o.grant_id))
 FROM app.oauth_connection o JOIN app.oauth_client c ON c.client_id=o.client_id WHERE o.grant_id=key_id $$;
DO $$
DECLARE source text:=pg_get_functiondef('app.connection_view(app.access_grant)'::regprocedure); old_text text:='''id'',g.id,';
BEGIN
 IF cardinality(string_to_array(source,old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of app.connection_view'; END IF;
 EXECUTE replace(source,old_text,old_text||'''number'',g.number,''client'',app.connection_client(g.id),');
END $$;

-- Whom to ask when somebody without the right opens the request of a program: the
-- owners of the organizations this person works in. Clients see no names.
CREATE FUNCTION app.connection_owners() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('name',o.name,'owners',CASE WHEN m.level='customer' THEN '[]'::jsonb ELSE
   coalesce((SELECT jsonb_agg(u.name ORDER BY u.name,u.id) FROM (SELECT x.user_id FROM app.membership x
     WHERE x.organization_id=m.organization_id AND x.active AND x.role='owner' ORDER BY x.user_id LIMIT 20) p
     JOIN auth."user" u ON u.id=p.user_id),'[]'::jsonb) END) ORDER BY o.name,o.id),'[]'::jsonb)
 FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor AND m.active AND m.role<>'owner'
 JOIN app.organization o ON o.id=m.organization_id
 WHERE session_user='cf_app' AND i.granted_site IS NULL AND app.channel()='app' $$;

-- The money of all connections in one answer: the open budget with what is used of the
-- current 30 days, and the purchases that wait for a person.
CREATE FUNCTION app.connection_spending(team uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.connection_owner(team,false);
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId',g.id,'waiting',q.waiting,
   'budget',CASE WHEN m.id IS NOT NULL THEN jsonb_build_object('perPeriodCents',m.per_period_cents,'usedCents',u.charged+u.held,
     'state',CASE WHEN m.paused_at IS NOT NULL THEN 'paused' WHEN m.supply IS DISTINCT FROM app.supply_source('data') THEN 'resting' ELSE 'active' END) END))
  FROM app.access_grant g LEFT JOIN app.grant_mandate m ON m.grant_id=g.id AND m.ended_at IS NULL AND m.ends_at>at_ms
  CROSS JOIN LATERAL billing.budget_use('grant',m.id||':'||app.mandate_period(m,at_ms)) u
  CROSS JOIN LATERAL (SELECT count(*) AS waiting FROM jobs.agent_offer o WHERE o.grant_id=g.id AND o.state='waiting' AND o.open_until>at_ms) q
  WHERE g.organization_id=team AND g.customer_id IS NOT NULL AND app.live_grant(g) AND (m.id IS NOT NULL OR q.waiting>0)),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION app.connection_client(uuid),app.connection_owners(),app.connection_spending(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.connection_owners(),app.connection_spending(uuid) TO cf_app;
