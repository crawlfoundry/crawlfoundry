CREATE FUNCTION data.save_inspections(w uuid,source_id uuid,expected text,started bigint,entries jsonb,issue text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item jsonb; target_url text; reading jsonb; at_ms bigint; host text; property text; changed boolean:=false;
BEGIN
 PERFORM data.lock_source(w,'googleSearch');
 IF expected IS NULL OR data.inspection_authority(w,source_id) IS DISTINCT FROM expected THEN RETURN false; END IF;
 SELECT a.domain,s.target INTO host,property FROM data.measurement_source s JOIN app.workspace a ON s.workspace_id=a.id WHERE s.id=source_id AND a.id=w;
 IF NOT FOUND THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF started IS NULL OR started<=0 OR started>at_ms OR entries IS NULL OR jsonb_typeof(entries)<>'array'
    OR jsonb_array_length(entries) NOT BETWEEN 1 AND 3 OR octet_length(entries::text)>32768
    OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty') THEN RAISE insufficient_privilege; END IF;
 -- Use the request timestamp for both comparison and storage. A slow, older
 -- response must never replace a newer check that finished first.
 FOR item IN SELECT jsonb_array_elements(entries) LOOP
   target_url:=item->>'url';
   IF target_url IS NULL OR target_url !~ '^https?://' OR split_part(target_url,'/',3)<>host
      OR (NOT starts_with(property,'sc-domain:') AND NOT starts_with(target_url,property)) THEN RAISE insufficient_privilege; END IF;
   IF issue IS NOT NULL THEN
     -- Never create a history entry for an address the provider did not inspect.
     UPDATE data.inspection_history SET failure=issue,attempted_at=started
       WHERE source=source_id AND url=target_url AND attempted_at<started;
   ELSE
     reading:=item->'observation';
     IF reading IS NULL OR jsonb_typeof(reading)<>'object'
       OR reading - ARRAY['verdict','robots','indexing','fetch','crawledAt','googleCanonical','userCanonical']<>'{}'::jsonb
       THEN RAISE insufficient_privilege; END IF;
     INSERT INTO data.inspection_history AS h(source,url,current,checked_at,attempted_at) VALUES(source_id,target_url,reading,started,started)
     ON CONFLICT(source,url) DO UPDATE SET previous=h.current,previous_at=h.checked_at,
       current=excluded.current,checked_at=started,attempted_at=started,failure=NULL WHERE h.attempted_at<started;
   END IF;
   IF NOT FOUND AND (issue IS NULL OR EXISTS(
     SELECT FROM data.inspection_history WHERE source=source_id AND url=target_url
   )) THEN RETURN false; END IF;
   changed:=changed OR FOUND;
 END LOOP;
 IF changed THEN
   DELETE FROM data.inspection_history WHERE source=source_id AND url IN(
     SELECT r.url FROM data.inspection_history r WHERE r.source=source_id ORDER BY r.checked_at DESC,r.url OFFSET 200);
   PERFORM app.changed(w);
 END IF;
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION data.save_inspections(uuid,uuid,text,bigint,jsonb,text) TO cf_app;
