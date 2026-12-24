-- A member of an organization without any website reaches the tools as soon as one
-- listed organization lets the person buy a check. The rule is the one that admits
-- the purchase (data.check_member), so both answers always agree. People without an
-- organization keep their own condition.
DO $$
DECLARE target constant regprocedure:='app.directory()';
 source text:=pg_get_functiondef(target);
 opening constant text:='AND i.enabled AND i.allow_organizations AND app.has_login(p.actor)';
 closing constant text:='AND NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=p.actor AND m.active)';
BEGIN
 IF cardinality(string_to_array(source,opening))<>2 OR cardinality(string_to_array(source,closing))<>2
   OR strpos(source,opening)>strpos(source,closing)
 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 source:=replace(source,opening,$new$AND i.enabled AND (EXISTS(SELECT FROM jsonb_array_elements(d.items) team
         WHERE (data.check_member((team->>'organizationId')::uuid,
           CASE feature WHEN 'backlinks' THEN 'links' ELSE 'mentions' END,true)).user_id IS NOT NULL)
       OR i.allow_organizations AND app.has_login(p.actor)$new$);
 EXECUTE replace(source,closing,closing||')');
END $$;
