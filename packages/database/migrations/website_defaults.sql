INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.tracking_settings','erase','workspace_id=$1','organization_id=$1',NULL,'{}','' FROM app.erasure_rule;

-- Only the definer functions below read or write the defaults.
ALTER TABLE data.tracking_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.tracking_settings TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.tracking_settings FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION data.tracking_defaults(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('device',coalesce(t.device,'desktop'),'place',t.place,
   'depth',coalesce(t.depth,10),'excludeTerms',coalesce(t.exclude_terms,'{}'::text[]),
   'revision',coalesce(t.revision,0))
 FROM app.workspace s LEFT JOIN data.tracking_settings t ON t.workspace_id=s.id AND t.organization_id=s.organization_id
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND session_user='cf_app'
   AND ((app.permits(w,false) AND (app.channel()='app' OR (app.catalog_reader(w,'sites')
     AND (app.grant_allows(w,'sites','read') OR app.grant_allows(w,'sites','write')))))
     OR app.module_site('keywords',false)=w)
$$;

DO $$
DECLARE source text:=pg_get_functiondef('app.site_card(uuid)'::regprocedure);
 marker text:='''hidden'',s.overview_hidden';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected website card'; END IF;
 EXECUTE replace(source,marker,marker||',''revision'',s.preferences_revision,''tracking'',data.tracking_defaults(w)');
END $$;

-- Reuse the locked membership and connection checks of website changes.
CREATE FUNCTION app.lock_defaults(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.channel()='app' THEN
   PERFORM app.lock_management(w,false);
 ELSE
   PERFORM app.connection_change_site(w,'{}');
   IF app.config('credential')::jsonb->>'area' IS DISTINCT FROM 'sites'
      OR data.right_among('write') IS NOT TRUE OR app.grant_allows(w,'sites','write') IS NOT TRUE
      OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 END IF;
END $$;

CREATE FUNCTION app.save_tracking(w uuid,expected integer,kind text,town text,results integer,terms text[],preferences integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid;
BEGIN
 PERFORM app.lock_defaults(w);
 IF (kind IN ('desktop','mobile','both') AND results BETWEEN 10 AND 100 AND results%10=0
   AND (town IS NULL OR (town=btrim(town) AND length(town) BETWEEN 1 AND 64 AND town !~ '[[:cntrl:]]'))
   AND cardinality(terms)<=100 AND coalesce(array_ndims(terms),1)=1
   AND NOT EXISTS(SELECT FROM unnest(terms) x WHERE x IS NULL OR x<>btrim(x)
     OR normalize(x,NFKC) COLLATE pg_catalog."pg_unicode_fast" !~ '[[:alnum:]]' OR length(x) NOT BETWEEN 1 AND 80 OR x~'[[:cntrl:]]')) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF preferences IS NOT NULL AND NOT EXISTS(SELECT FROM app.workspace
   WHERE id=w AND organization_id=team AND preferences_revision=preferences) THEN RETURN false; END IF;
 IF expected=0 THEN
   INSERT INTO data.tracking_settings(workspace_id,organization_id,device,place,depth,exclude_terms,revision)
   SELECT w,team,kind,town,results,terms,1 FROM app.workspace WHERE id=w AND organization_id=team
   ON CONFLICT (workspace_id) DO UPDATE SET organization_id=excluded.organization_id,
     device=excluded.device,place=excluded.place,depth=excluded.depth,exclude_terms=excluded.exclude_terms,revision=1
   WHERE tracking_settings.organization_id<>excluded.organization_id;
 ELSE
   UPDATE data.tracking_settings SET device=kind,place=town,depth=results,exclude_terms=terms,revision=revision+1
   WHERE workspace_id=w AND organization_id=team AND revision=expected;
 END IF;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w AND organization_id=team;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

-- A sites grant cannot use the preferences writer to change crawler settings.
DO $$
DECLARE source text:=pg_get_functiondef('app.save_preferences(uuid,integer,text,text,text,integer,jsonb)'::regprocedure);
 marker text:='IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false);';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected preferences writer'; END IF;
 EXECUTE replace(source,marker,marker||$branch$
 ELSIF app.config('credential')::jsonb->>'area'='sites' THEN
   PERFORM app.lock_defaults(w);
   IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid
     AND page_limit=cap AND crawl=defaults) THEN RAISE insufficient_privilege; END IF;
$branch$);
END $$;

CREATE FUNCTION app.empty_domain_data(s app.workspace) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM data.audit WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.audit_edge WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.audit_exception WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.audit_link_page WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.audit_link_run WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.audit_page_performance WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.audit_performance WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.bing_day WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.bing_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.bing_site WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.business_measure WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.business_review WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.change_files WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.change_proposal WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.chrome_speed WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.chrome_speed_turn WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.company_proposal WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.competitor WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.content_brief WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.content_decision WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.data_evidence WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.discovery_candidate WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.discovery_fanout WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.discovery_metric WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.discovery_own_topic WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.discovery_run WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.discovery_task WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.discovery_topic WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.document WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.domain_check WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.domain_observation WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.edge_omission WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.edge_template WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.evidence WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.impact_measurement WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.index_monitor WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.index_ping WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.index_ping_address WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.index_ping_batch WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword_gap_hidden WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword_list WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword_position WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword_reading WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword_saved_view WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword_stage WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.keyword_tag WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.knowledge_claim WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.knowledge_page WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.link_check WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.link_mark WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.local_business WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.local_figure WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.local_import WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.local_volume WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.parked_list WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_competitor WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_day WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_dirty WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_doubt WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_feature_hit WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_hit WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_host_day WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_latest WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_point WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_serp_page WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_shift WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.rank_step WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.removed_reading WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.repository_publication WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.search_evidence WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.search_link_import WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.search_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.search_row_set WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.search_trend WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.serp_benchmark WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.serp_lookup WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.site_comparison WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.site_host WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.supplier_domain WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.supplier_idea WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.supplier_links WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.supplier_metric WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.target_check WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.target_value WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.task_link WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.task_step WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.transferred_audit WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.url_ref WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_answer WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_brand WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_citation WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_exploration WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_mention WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_plan WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_recount WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_topic WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visibility_topic_mark WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.visitor_goal WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.work_brief WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.work_package WHERE workspace_id=s.id)
$$;
REVOKE ALL ON FUNCTION app.empty_domain_data(app.workspace) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Keep the history trigger as the final guard. Also reject pending work and bound connections.
CREATE FUNCTION app.empty_domain(s app.workspace) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH stamp AS MATERIALIZED (SELECT extract(epoch FROM statement_timestamp())*1000 AS at_ms)
 -- A scoped manager must not be able to probe the organization's domain list.
 SELECT EXISTS(SELECT FROM app.membership m WHERE m.user_id=app.config('actor') AND m.active
   AND m.organization_id=s.organization_id AND (m.role IN ('owner','admin') OR m.scope='all'))
   AND s.offline AND s.origin IS NULL AND s.sample_title IS NULL AND s.sample_description IS NULL
   AND app.closure_state(s.id) IS NULL AND NOT app.transfer_pending(s.id)
   AND cardinality(app.handover_blocks(s,NULL))=0
   AND NOT EXISTS(SELECT FROM app.site_handover WHERE workspace_id=s.id AND epoch=app.config('epoch')::uuid
     AND expires_at>stamp.at_ms)
   AND NOT EXISTS(SELECT FROM app.agent WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.agent_environment WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.agent_site_cap WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.audit_lab_setting WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.automation_notification WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.automation_rule WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.data_source WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.export_file WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.grant_call WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.public_report_link WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_brand WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_delivery WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_edition WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_plan WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_recipient WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_release WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_schedule WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.report_send WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.repository_invite WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.saved_view WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.site_transfer WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.trash_entry WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.agent_seller WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.discovery_archive WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.discovery_copy WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.hold WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.journal WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.lab_charge WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.supplier_contract WHERE workspace_id=s.id)
   AND app.empty_domain_data(s)
   AND NOT EXISTS(SELECT FROM jobs.agent_offer WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.agent_run WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.agent_start WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.area_offer WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.area_schedule WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.audit_crawl WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.audit_progress WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.automation_run WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.automation_schedule WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.check_adoption WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.check_order WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.company_brief WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.company_page WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.crawl_hosts WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.crawl_pulse WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.intent WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.market_series WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.rank_campaign WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.schedule_offer WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.task_wake WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.visibility_batch WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.knowledge_analysis WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.audit_preferences WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.operation WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.market_order WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.local_volume_order WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.area_run WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.repository_connection WHERE workspace_id=s.id AND enabled)
   AND NOT EXISTS(SELECT FROM app.google_request WHERE workspace_id=s.id AND expires_at>stamp.at_ms)
   AND NOT EXISTS(SELECT FROM app.https_approval WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM app.public_https_approval WHERE workspace_id=s.id)
 FROM stamp
$$;
CREATE FUNCTION app.domain_options(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('domain',s.domain,'canCorrectDomain',
   CASE WHEN app.channel()='app' AND app.may_manage(w) THEN app.empty_domain(s) ELSE false END)
 FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid
   AND session_user='cf_app' AND app.channel()='app' AND app.permits(w,false)
$$;
CREATE FUNCTION app.correct_domain(w uuid,expected integer,host text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old_host text; team uuid:=app.config('org')::uuid;
BEGIN
 PERFORM app.lock_management(w,false);
 SELECT domain INTO old_host FROM app.workspace WHERE id=w AND organization_id=team;
 IF app.export_host(host) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE app.workspace s SET domain=host,preferences_revision=preferences_revision+1,revision=revision+1
 WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND s.preferences_revision=expected
   AND s.domain<>host AND app.empty_domain(s);
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM app.org_event(team,'correctDomain',app.config('actor'),w::text,host,old_host,host);
 RETURN true;
EXCEPTION WHEN unique_violation THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION app.lock_defaults(uuid),app.empty_domain(app.workspace),
 data.tracking_defaults(uuid),app.save_tracking(uuid,integer,text,text,integer,text[],integer),
 app.domain_options(uuid),app.correct_domain(uuid,integer,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.tracking_defaults(uuid),app.save_tracking(uuid,integer,text,text,integer,text[],integer),
 app.domain_options(uuid),app.correct_domain(uuid,integer,text) TO cf_app;
