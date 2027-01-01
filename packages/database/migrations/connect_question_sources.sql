-- Free discovery still requires an active share for this website.
CREATE FUNCTION data.connect_question_source(w uuid, gid uuid, ai boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (
   SELECT FROM app.workspace s
   JOIN billing.connect_share h ON h.organization_id=s.organization_id AND h.grant_id=gid
   JOIN billing.connect_grant g ON g.id=h.grant_id
   JOIN billing.connect_local l ON l.grant_id=g.id
   JOIN app.provider_setting p ON p.grant_id=g.id AND p.kind='dataforseo'
   WHERE session_user='cf_app' AND s.id=w AND s.organization_id=app.config('org')::uuid
     AND w=app.module_site(CASE WHEN ai THEN 'visibility' ELSE 'keywords' END,false)
     AND h.monthly_limit>0 AND g.side='local' AND billing.connect_link_live(g)
     AND g.peer_epoch=g.epoch AND l.left_at IS NULL AND l.status->>'state'='active'
     AND app.supply_source('data')='connect' AND p.settings->>'login'='connect.'||g.id
     AND p.valid_until>billing.now_ms() AND p.settings#>'{link,priceVersion}'=l.status#>'{tariff,priceVersion}'
     AND p.settings->>'eurPerUsd'=l.status#>>'{tariff,eurPerUsd}'
     AND (CASE WHEN ai THEN billing.connect_answers_sold(l.status,'dataforseo')
          ELSE billing.connect_offered(l.status,'keywordDiscovery') END)
 )
$$;
REVOKE ALL ON FUNCTION data.connect_question_source(uuid,uuid,boolean) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.connect_question_source(uuid,uuid,boolean) TO cf_app;
