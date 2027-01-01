-- Read a contiguous prefix of the same open effect, including earlier generations.
-- Recheck the lease and authority on every batch. Keep read_crawl for older workers.
CREATE FUNCTION jobs.crawl_batch(op uuid,fence integer,effect uuid,start_seq integer)
RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 j jobs.operation;
 item record;
 bytes integer := 0;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 IF jobs.bind(op,fence) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF j.status<>'running' OR j.cancel_requested_at IS NOT NULL OR NOT jobs.progress_eligible(j)
    OR start_seq IS NULL OR start_seq NOT BETWEEN 0 AND 2*(j.input->>'pageLimit')::integer+2
    OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op AND t.workspace_id=j.workspace_id
      AND t.effect_id=effect AND t.resolved_at IS NULL)
 THEN RETURN; END IF;
 FOR item IN SELECT c.seq,c.entry FROM jobs.audit_crawl c
   WHERE c.operation_id=op AND c.workspace_id=j.workspace_id AND c.effect_id=effect
     AND c.seq>=start_seq AND c.generation<=fence
   ORDER BY c.seq LIMIT 32
 LOOP
   EXIT WHEN item.seq<>start_seq;
   RETURN NEXT item.entry;
   bytes := bytes+octet_length(item.entry::text);
   EXIT WHEN bytes>=1048576;
   start_seq := start_seq+1;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION jobs.crawl_batch(uuid,integer,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.crawl_batch(uuid,integer,uuid,integer) TO cf_worker;
