-- Match operation_read for audits and visibility_status for AI attempts. The
-- session may inspect a run without permission to see the payer's ledger.
CREATE FUNCTION jobs.run_entries(w uuid)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH target AS MATERIALIZED (
   SELECT a.organization_id AS team,a.customer_id AS customer,app.config('actor') AS subject,
     app.admin_session() AS admin,billing.wallet_summary(a.organization_id) IS NOT NULL AS costs,
     app.module_site('visibility',false)=w AS visibility
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid AND session_user='cf_app'
     AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('action')='read' AND app.permits(w,false)
 )
 SELECT j.id,'audit',j.status,j.created_at,j.actor=t.subject,
   CASE WHEN s.operation_id IS NULL THEN 'manual' ELSE 'schedule' END,
   'Site Audit Website-Prüfung Website audit',
   jsonb_build_object('channel','audit','auditId',CASE WHEN j.status='completed' THEN j.result_id END,
     'packageId',j.input->>'packageId','reason',j.reason,'cancelRequested',j.cancel_requested_at IS NOT NULL,
     'startedAt',j.started_at,'finishedAt',coalesce(c.created_at,l.created_at),
     'priceVersion',CASE WHEN t.costs THEN j.price_version END,
     'maximumCents',CASE WHEN t.costs THEN j.price END,
     'chargedCents',CASE WHEN t.costs THEN coalesce(c.amount,CASE WHEN l.amount IS NOT NULL THEN 0 END) END,
     'releasedCents',CASE WHEN t.costs THEN coalesce(l.amount,CASE WHEN c.amount IS NOT NULL THEN 0 END) END)
 FROM target t JOIN jobs.operation j ON j.workspace_id=w AND j.organization_id=t.team
   AND (t.admin OR j.customer_id=t.customer)
 LEFT JOIN jobs.public_https_slot s ON s.operation_id=j.id AND s.approval_id=j.public_https_approval_id
 LEFT JOIN billing.journal c ON c.workspace_id=w AND c.operation_id=j.id AND c.entry='capture'
 LEFT JOIN billing.journal l ON l.workspace_id=w AND l.operation_id=j.id AND l.entry='release'
 UNION ALL
 SELECT r.id,'visibility',
   CASE WHEN issue.failure IS NOT NULL THEN 'failed' WHEN r.finished_at IS NULL THEN 'running' ELSE 'completed' END,
   r.started_at,r.actor=t.subject,CASE WHEN r.plan IS NULL THEN 'manual' ELSE 'schedule' END,
   'KI-Sichtbarkeit AI visibility KI-Tracking AI tracking '||r.model,
   jsonb_build_object('channel','visibility','promptId',p.id,'model',r.model,'failure',issue.failure,
     'answerId',CASE WHEN r.finished_at IS NOT NULL AND r.failure IS NULL THEN a.id END,
     'finishedAt',r.finished_at,'priceVersion',NULL,'maximumCents',0,'chargedCents',0)
 FROM target t JOIN data.visibility_run r ON t.visibility AND r.workspace_id=w
 JOIN data.document p ON p.workspace_id=w AND p.id=r.prompt AND p.kind='prompt'
 LEFT JOIN data.document a ON a.workspace_id=w AND a.id=r.id AND a.kind='answer'
 CROSS JOIN LATERAL (
   SELECT CASE WHEN r.finished_at IS NULL AND r.started_at<=extract(epoch FROM statement_timestamp())*1000-60000
     THEN 'interrupted' ELSE r.failure END AS failure
 ) issue
$$;
REVOKE ALL ON FUNCTION jobs.run_entries(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.run_entries(uuid) TO cf_app;
