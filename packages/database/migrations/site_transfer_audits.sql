-- Only complete publications of the current owner's own static exports may
-- travel. An earlier customer, delegated operator or different membership
-- generation requires a new review. No old job is reassigned or duplicated.
CREATE FUNCTION app.transfer_audits_ready(s app.workspace,subject text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM data.transferred_audit WHERE workspace_id=s.id)
  AND NOT EXISTS(SELECT FROM data.local_import WHERE workspace_id=s.id)
  AND NOT EXISTS(SELECT FROM jobs.intent WHERE workspace_id=s.id AND (resolved_at IS NULL OR cost IS DISTINCT FROM 0))
  AND NOT EXISTS(SELECT FROM billing.journal WHERE workspace_id=s.id AND amount<>0)
  AND NOT EXISTS(SELECT FROM jobs.operation j JOIN billing.ledger_event e ON e.source='audit' AND e.source_id=j.id
                  WHERE j.workspace_id=s.id)
  AND NOT EXISTS(
    SELECT FROM jobs.operation j LEFT JOIN data.audit r ON r.workspace_id=s.id AND r.id=j.result_id AND r.operation_id=j.id
    WHERE j.workspace_id=s.id AND (
       NOT s.offline OR j.organization_id<>s.organization_id OR j.customer_id<>s.customer_id
       OR j.actor IS DISTINCT FROM subject OR j.access_revision IS DISTINCT FROM
         (SELECT stamp FROM app.authority(subject,s.id))
       OR j.status<>'completed' OR j.price<>0 OR j.input->>'mode' IS DISTINCT FROM 'export'
       OR j.input ? 'packageId' OR j.public_https_approval_id IS NOT NULL OR j.owner_verified_at IS NOT NULL
       OR r.id IS NULL OR r.source<>'export' OR r.domain<>s.domain OR r.pages_checked NOT BETWEEN 1 AND 25
       OR r.rule_version IS NULL OR r.normalization IS NULL
       OR r.pages_checked<>(SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=s.id AND p.audit_id=r.id)
       OR data.expiry(r.checked_at)<=extract(epoch FROM statement_timestamp())*1000
    ))
  AND NOT EXISTS(SELECT FROM data.url_ref u WHERE u.workspace_id=s.id
   AND NOT EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=s.id AND p.url_id=u.id))
$$;

-- Bind exactly the published summaries, page facts, normalized addresses and
-- edges. Order within each bounded static audit is deterministic. Neither
-- operational IDs nor diagnostic fields are included in the disclosure.
CREATE FUNCTION app.transfer_audit_inventory(s app.workspace) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH prepared AS (
   SELECT a.id,a.pages_checked,sha256(convert_to(jsonb_build_array(
       to_jsonb(a)-'operation_id'-'internal_trace',
       (SELECT jsonb_agg(encode(sha256(convert_to(jsonb_build_array(p,u)::text,'UTF8')),'hex') ORDER BY p.ordinal)
         FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
         WHERE p.workspace_id=s.id AND p.audit_id=a.id),
       (SELECT jsonb_agg(encode(sha256(convert_to(to_jsonb(g)::text,'UTF8')),'hex') ORDER BY g.src,g.dst,g.placement)
         FROM data.graph g WHERE g.workspace_id=s.id AND g.audit_id=a.id)
     )::text,'UTF8')) digest
   FROM data.audit a WHERE a.workspace_id=s.id AND a.source='export'
 )
 SELECT jsonb_build_object('audits',count(*),'pages',coalesce(sum(pages_checked),0),
   'digest',encode(sha256(string_agg(digest,''::bytea ORDER BY id)),'hex')) FROM prepared
$$;

CREATE FUNCTION app.release_transferred_audits(s app.workspace,t app.site_transfer,client uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE copies bigint;
BEGIN
 IF app.accepting_site(s.id,s.organization_id,t.target) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.transferred_audit(workspace_id,audit_id,organization_id,customer_id,access_revision,accepted_at,fingerprint)
   SELECT a.workspace_id,a.id,w.organization_id,w.customer_id,w.access_revision,at_ms,t.inventory->>'fingerprint'
   FROM data.audit a JOIN app.workspace w ON w.id=a.workspace_id
   JOIN jobs.operation j ON j.workspace_id=a.workspace_id AND j.result_id=a.id AND j.id=a.operation_id
   WHERE a.workspace_id=s.id AND a.source='export' AND w.domain=a.domain AND w.organization_id=t.target AND w.customer_id=client
     AND j.organization_id=t.source AND j.customer_id=s.customer_id AND j.actor=t.sender
     AND j.status='completed' AND j.price=0 AND j.input->>'mode'='export';
 GET DIAGNOSTICS copies=ROW_COUNT;
 IF copies IS DISTINCT FROM (t.inventory->>'audits')::bigint THEN RAISE serialization_failure; END IF;
END $$;
REVOKE ALL ON FUNCTION app.transfer_audits_ready(app.workspace,text),app.transfer_audit_inventory(app.workspace),
 app.release_transferred_audits(app.workspace,app.site_transfer,uuid,bigint) FROM PUBLIC;
