-- Extend only the rows on the operator's page. A capture records the person
-- at reservation time. For Connect that is the approver, not a local user.
-- Later changes to memberships and links must not move or multiply charges.
DO $$
DECLARE
 source text:=pg_get_functiondef('app.operator_users(text,text,text,boolean,integer)'::regprocedure);
 last_field constant text:=$a$'monthCents',app.person_month(x.id,n.at_ms))$a$;
BEGIN
 IF cardinality(string_to_array(source,last_field))<>2 THEN RAISE EXCEPTION 'Unexpected operator user list'; END IF;
 EXECUTE replace(source,last_field,last_field||$b$
   || CASE WHEN app.service_mode()='cloud' THEN (
     SELECT jsonb_build_object(
       'cloudCents',coalesce(sum(c.cents) FILTER (WHERE c.source<>'connect'),0),
       'connectCents',coalesce(sum(c.cents) FILTER (WHERE c.source='connect'),0),
       'cloudUsed',count(*) FILTER (WHERE c.source<>'connect')>0 OR
         x.id IN (SELECT e.actor FROM app.organization_event e WHERE e.action='addSite'),
       'connectLinks',(SELECT count(*) FROM billing.connect_grant g WHERE g.approver=x.id
         AND g.side='cloud' AND g.term=2 AND g.redeemed_at IS NOT NULL AND g.revoked_at IS NULL))
     FROM billing.ledger_event c WHERE c.beneficiary=x.id AND c.kind='capture'
   ) ELSE '{}'::jsonb END$b$);
END $$;
