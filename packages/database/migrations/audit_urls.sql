-- Sort a single authorized, unexpired run. Hydrate only the selected evidence
-- on the detail route, never the full graph or the raw page facts.
CREATE FUNCTION data.url_window(w uuid,a uuid,kind text,ordering text,reverse_order boolean,page_number int)
RETURNS TABLE(url_id uuid,path text,status int,incoming int,outgoing int,findings int,total int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE OR page_number IS NULL
    OR page_number NOT BETWEEN 1 AND 10000 OR kind IS NULL OR kind NOT IN ('all','issues','errors','clean')
    OR ordering IS NULL OR ordering NOT IN ('path','status','incoming','outgoing','findings') OR reverse_order IS NULL
 THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS (SELECT FROM data.audit r JOIN jobs.operation j ON j.workspace_id=w AND j.id=r.operation_id
   WHERE r.workspace_id=w AND r.id=a AND j.status='completed' AND j.result_id=a
   AND data.expiry(r.checked_at)>extract(epoch FROM transaction_timestamp())*1000)
 THEN RETURN; END IF;
 RETURN QUERY WITH selected AS (
   SELECT p.url_id,u.path,p.status,p.incoming,p.outgoing,cardinality(p.issues) AS findings,
     CASE ordering WHEN 'status' THEN p.status WHEN 'incoming' THEN p.incoming
       WHEN 'outgoing' THEN p.outgoing WHEN 'findings' THEN cardinality(p.issues) END AS metric
    FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
    WHERE p.workspace_id=w AND p.audit_id=a AND CASE kind
     WHEN 'errors' THEN p.status>=400 WHEN 'issues' THEN cardinality(p.issues)>0
     WHEN 'clean' THEN cardinality(p.issues)=0 ELSE true END
 )
 SELECT s.url_id,s.path,s.status,s.incoming,s.outgoing,s.findings,count(*) OVER()::int
 FROM selected s ORDER BY
   CASE WHEN NOT reverse_order THEN s.metric END ASC,
   CASE WHEN reverse_order THEN s.metric END DESC,
   CASE WHEN reverse_order AND ordering='path' THEN s.path END COLLATE "C" DESC,
   s.path COLLATE "C",s.url_id
 LIMIT 20 OFFSET (page_number-1)*20;
END $$;

CREATE FUNCTION data.url_findings(w uuid,a uuid,u uuid) RETURNS TABLE(item jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.observation(w,a,p.url_id,k.rule)
 FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) AS k(rule)
 WHERE session_user='cf_app' AND app.permits(w,false) AND p.workspace_id=w AND p.audit_id=a AND p.url_id=u
 AND EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
    AND data.expiry(r.checked_at)>extract(epoch FROM transaction_timestamp())*1000)
 ORDER BY k.rule
$$;
GRANT EXECUTE ON FUNCTION data.url_window(uuid,uuid,text,text,boolean,int),data.url_findings(uuid,uuid,uuid) TO cf_app;
