-- Market data without a research follows the rules of the same data elsewhere: the content of a result
-- page stays 400 days like that of a saved keyword (data.prune_readings), afterwards the place alone.
-- Everything else goes after 1,096 days like the lists of a domain (data.domain_maintain).
ALTER TABLE data.serp_lookup ADD COLUMN compacted_at bigint;
ALTER TABLE data.serp_lookup ADD CONSTRAINT serp_lookup_compacted CHECK(compacted_at IS NULL OR value IS NULL);
CREATE INDEX serp_lookup_age ON data.serp_lookup(measured_at);

CREATE FUNCTION data.market_maintain() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); long_ago bigint:=at_ms-1096::bigint*86400000;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 UPDATE data.serp_lookup SET value=NULL,compacted_at=at_ms WHERE id IN (SELECT l.id FROM data.serp_lookup l
   WHERE l.value IS NOT NULL AND l.measured_at<at_ms-34560000000 ORDER BY l.measured_at LIMIT 5000);
 DELETE FROM data.serp_lookup WHERE measured_at<long_ago;
 DELETE FROM data.serp_benchmark WHERE created_at<long_ago;
 DELETE FROM data.target_value WHERE measured_at<long_ago;
 DELETE FROM data.target_check WHERE created_at<long_ago;
 DELETE FROM data.search_trend WHERE measured_at<long_ago;
 DELETE FROM data.business_measure WHERE measured_at<long_ago;
END $$;
REVOKE ALL ON FUNCTION data.market_maintain() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.market_maintain() TO cf_worker;
