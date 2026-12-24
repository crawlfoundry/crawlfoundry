-- The confirmed company profile for an agent outside the installation. Only the
-- profile a person saved for the website of the key: no proposal, goal, note or
-- document leaves with it. NULL without a profile or without the module.
CREATE FUNCTION data.proposer_company(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.proposer_grant(w);
 RETURN (SELECT jsonb_build_object('version',d.version,'brand',d.body->'brand','audience',d.body->'audience',
   'offer',d.body->'offer','tone',d.body->'tone')
  FROM data.company_ready(w) d WHERE d.kind='profile' AND data.company_available(w) LIMIT 1);
END $$;
REVOKE ALL ON FUNCTION data.proposer_company(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.proposer_company(uuid) TO cf_app;
