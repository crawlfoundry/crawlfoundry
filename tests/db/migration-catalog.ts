import assert from 'node:assert/strict'
import type { Client } from 'pg'

// Two installations can agree on the same accidental grant. Check the
// effective execution rights by overload, including optional deployment roles.
export async function checkFunctionAccess(db: Client) {
  const { rows } = await db.query(`
    SELECT signature,rolname FROM pg_roles CROSS JOIN (VALUES
      ('jobs.review_existing_actions()',ARRAY['cf_worker']),
      ('jobs.comparison_consent(uuid,uuid,uuid,text,jsonb)',ARRAY['cf_app']),
      ('jobs.comparison_visibility(uuid,uuid)',ARRAY['cf_app']),
      ('jobs.comparison_models(uuid)',ARRAY['cf_app']),
      ('jobs.comparison_cancel(uuid,uuid,uuid)',ARRAY['cf_app']),
      ('jobs.comparison_exchange(text,jsonb)',ARRAY['cf_app','cf_worker']),
      ('jobs.comparison_permit(text,uuid)','{}'),
      ('jobs.comparison_live(jobs.comparison_purchase)','{}'),
      ('jobs.comparison_settle(jsonb)','{}'),
      ('jobs.comparison_cleanup()','{}'),
      ('jobs.comparison_budget(jobs.agent_offer,app.grant_mandate)','{}'),
      ('data.agent_sale_offer(uuid)',ARRAY['cf_app']),
      ('data.sale_agent_start(uuid,uuid,integer,uuid,jsonb)',ARRAY['cf_app']),
      ('jobs.sale_service()','{}'),
      ('jobs.sale_ready(uuid)','{}'),
      ('jobs.sale_account(uuid,uuid,text)','{}'),
      ('jobs.sale_terms(uuid,uuid,uuid,text,jsonb,boolean,boolean)','{}'),
      ('jobs.agent_sale_allowed(jobs.task_wake,text,integer,integer,integer,boolean,boolean)','{}'),
      ('jobs.live_sale(jobs.agent_run,boolean)','{}'),
      ('jobs.sale_step_lease(uuid,integer,uuid,text)','{}'),
      ('billing.lock_agent_sale(uuid)','{}'),
      ('billing.agent_sale_cost(jobs.agent_run,boolean,uuid,numeric)','{}'),
      ('jobs.sale_overdue(jobs.agent_run)','{}'),
      ('jobs.recover_sales()','{}'),
      ('jobs.defer_schedule(boolean,bigint)','{}'),
      ('jobs.next_agent_job(integer)',ARRAY['cf_worker','cf_agent']),
      ('billing.chat_open(uuid)','{}'),
      ('billing.chat_conditions(app.chat,text)','{}'),
      ('billing.chat_live(app.chat,text)','{}'),
      ('billing.chat_amount(billing.chat_sale,uuid,boolean)','{}'),
      ('billing.chat_idle(uuid)','{}'),
      ('app.chat_wallet_terms(app.chat,integer,bigint,text)','{}'),
      ('billing.lock_chat_buyer(uuid)','{}'),
      ('billing.admit_chat(app.chat,jsonb,bigint)','{}'),
      ('billing.lock_chat(uuid)','{}'),
      ('billing.chat_overdue(uuid)','{}'),
      ('billing.close_chat(uuid,boolean)','{}'),
      ('jobs.recover_chat_sales()','{}'),
      ('app.chat_provider_ready()','{}'),
      ('app.chat_availability(uuid)',ARRAY['cf_app']),
      ('app.local_chat()',ARRAY['cf_app']),
      ('app.set_local_chat(integer,jsonb)',ARRAY['cf_app']),
      ('app.chat_settings(uuid)',ARRAY['cf_app']),
      ('app.set_chat_settings(uuid,text,integer,jsonb)',ARRAY['cf_app']),
      ('app.chat_model_allowed(uuid,text)','{}'),
      ('app.chat_model(uuid,text)','{}'),
      ('app.chat_change()','{}'),
      ('app.chat_feedback(uuid,uuid,text,text)',ARRAY['cf_app']),
      ('app.chat_terms(app.chat,integer,bigint)','{}'),
      ('app.chat_quote(uuid)',ARRAY['cf_app']),
      ('jobs.chat_check(jsonb,boolean)',ARRAY['cf_worker','cf_agent']),
      ('jobs.chat_reserve(jsonb,uuid,integer,integer,text)',ARRAY['cf_worker','cf_agent']),
      ('jobs.chat_account(jsonb,uuid,jsonb,integer)',ARRAY['cf_worker','cf_agent']),
      ('data.search_pages(uuid,text,uuid[],integer)',ARRAY['cf_app']),
      ('data.search_tasks(uuid,text,uuid[],jsonb,integer)',ARRAY['cf_app']),
      ('data.search_report_titles(uuid,text,integer)',ARRAY['cf_app']),
      ('app.chat_owner(uuid,uuid,text,boolean)','{}'),
      ('app.chat_stamp(uuid,text,text)','{}'),
      ('app.chat_access(uuid,boolean)',ARRAY['cf_app']),
      ('app.chat_live(app.chat,app.chat_turn)','{}'),
      ('app.chat_reader()','{}'),
      ('app.chat_guard()',ARRAY['cf_app']),
      ('app.create_chat(uuid,jsonb)',ARRAY['cf_app']),
      ('app.accept_chat(uuid,jsonb)',ARRAY['cf_app']),
      ('app.stop_chat(uuid,uuid,integer)',ARRAY['cf_app']),
      ('app.delete_chat(uuid)',ARRAY['cf_app']),
      ('app.discard_chat(uuid)',ARRAY['cf_app']),
      ('jobs.claim_chat(uuid,uuid,uuid,integer,text)',ARRAY['cf_worker','cf_agent']),
      ('jobs.write_chat(uuid,uuid,uuid,integer,text,text,text,integer,jsonb)',ARRAY['cf_worker','cf_agent']),
      ('jobs.interrupt_chats()',ARRAY['cf_worker','cf_agent']),
      ('jobs.record_agent_receipt(uuid,integer,uuid,jsonb)',ARRAY['cf_worker','cf_agent']),
      ('data.discovery_loss(uuid,uuid,integer)',ARRAY['cf_worker']),
      ('data.review_discovery(uuid,uuid,uuid,uuid,text,numeric,jsonb)',ARRAY['cf_worker']),
      ('jobs.market_due(text)',ARRAY['cf_worker']),
      ('billing.connect_review_next(uuid,uuid,text,integer)',ARRAY['cf_app']),
      ('app.alerts_off()',ARRAY['cf_app']),
      ('app.choose_alert_mail(boolean)',ARRAY['cf_app']),
      ('app.enqueue_member_mail(uuid[],text,text,text,text,text)',ARRAY['cf_app','cf_worker']),
      ('app.enqueue_automation_mail(text,text,text,text,text)','{}'),
      ('app.member_mail_ids(app.mail_outbox)','{}'),
      ('app.filter_member_mail(app.mail_outbox)','{}'),
      ('app.member_mail_delayed(app.mail_outbox)','{}'),
      ('app.member_mail_result()','{}'),
      ('app.defer_member_mail(uuid,integer,text)',ARRAY['cf_worker']),
      ('app.set_mail_origin(text)',ARRAY['cf_app']),
      ('billing.optional_mail_full(billing.connect_grant,bigint)','{}'),
      ('billing.alert_mail_cap(billing.connect_grant,bigint)','{}'),
      ('billing.end_alert_consent()','{}'),
      ('billing.stop_subscription(uuid,boolean)',ARRAY['cf_app']),
      ('billing.removal_preview(uuid)',ARRAY['cf_app']),
      ('billing.member_delivery_open(uuid,uuid,text,uuid,uuid,text,text,text,text,text)','{}'),
      ('app.mail_kinds()','{}'),
      ('billing.connect_mail_kinds(uuid,uuid,text,uuid)',ARRAY['cf_app']),
      ('billing.delivery_blocked(text,text)','{}'),
      ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)','{}'),
      ('billing.mail_delivery_open(uuid,uuid,text,uuid,uuid,text,text,text,text,text,text,text,text)',ARRAY['cf_app']),
      ('billing.report_consent_state(uuid,uuid,text,uuid,text,text,text)',ARRAY['cf_app']),
      ('billing.report_decision(uuid,uuid,text,uuid,text,text,text)','{}'),
      ('billing.report_receipt(uuid,uuid,text,uuid,uuid)',ARRAY['cf_app']),
      ('billing.answer_report(text,uuid)',ARRAY['cf_app']),
      ('app.report_route(uuid)',ARRAY['cf_app','cf_worker']),
      ('app.stop_relay_reports()','{}'),
      ('app.report_relay(uuid)','{}'),
      ('app.report_mail_status(app.report_delivery_recipient)','{}'),
      ('app.report_mail_state(app.report_delivery_recipient,text)','{}'),
      ('app.queue_report_mail(uuid,uuid,text)',ARRAY['cf_app','cf_worker']),
      ('app.report_mail_live(app.report_delivery_recipient)','{}'),
      ('app.next_report_mail()',ARRAY['cf_worker']),
      ('app.admit_report_mail(uuid,uuid,text)',ARRAY['cf_worker']),
      ('app.finish_report_connect(uuid,uuid,text,text,text)',ARRAY['cf_worker']),
      ('app.answer_report(uuid,text,text,text)',ARRAY['cf_app']),
      ('app.report_answers(uuid,uuid[])',ARRAY['cf_app']),
      ('app.report_release_key(app.report_release)','{}'),
      ('app.report_answer_state(app.report_release,text)','{}'),
      ('app.report_answer_rows(uuid,uuid,uuid)','{}'),
      ('app.report_notices(text,bigint)','{}'),
      ('app.erase_answer_exports()','{}'),
      ('app.report_mail_lookup(text,text)',ARRAY['cf_app']),
      ('app.operator_status(text)',ARRAY['cf_app']),
      ('app.automatic_backup()',ARRAY['cf_app']),
      ('app.request_backup()',ARRAY['cf_app']),
      ('app.backup_notice(boolean)',ARRAY['cf_worker']),
      ('app.backup_report(uuid,text,bigint,bigint,text,integer,bigint)',ARRAY['cf_backup']),
      ('billing.audit_capture(uuid)',ARRAY['cf_app']),
      ('billing.audit_total(integer,integer,integer,integer,integer)','{}'),
      ('billing.close_audit(jobs.operation,integer,integer,bigint,boolean)','{}'),
      ('billing.agent_receipt_hash(text)','{}'),
      ('billing.bind_agent_receipt()','{}'),
      ('billing.correct_spend(uuid,text,bigint,integer,integer)','{}'),
      ('data.discovery_fingerprint(data.discovery_task,data.discovery_send)','{}'),
      ('data.bind_discovery_review()','{}'),
      ('jobs.market_deadline(bigint,bigint)','{}'),
      ('jobs.market_evidence(jobs.market_order,jsonb,jsonb)','{}'),
      ('billing.connect_grant_control(uuid,uuid,text,jsonb)','{}'),
      ('billing.connect_book_hash(uuid)','{}')
    ) AS expected(signature,allowed)
    WHERE rolname ~ '^cf_' AND has_function_privilege(oid,signature::regprocedure,'EXECUTE')
      IS DISTINCT FROM (rolname='cf_migrate' OR rolname=ANY(allowed))`)
  assert.deepEqual(rows, [])
}

// Installation identity and timestamps vary between clean installs.
const perInstallation: Record<string, string[]> = {
  'app.installation': ['epoch'],
  'cf_schema.change': ['applied_at'],
  'billing.compute_price': ['created_at'],
  'pgboss.queue': ['created_on', 'updated_on'],
  'pgboss.version': ['bam_on'],
}

export async function migrationStartData(db: Client, epoch: string) {
  const identity = await db.query('SELECT epoch FROM app.installation')
  assert.deepEqual(identity.rows, [{ epoch }])
  const timestamps = await db.query(`
    SELECT FROM billing.compute_price WHERE created_at IS NULL OR created_at<=0
    UNION ALL SELECT FROM pgboss.queue WHERE NOT isfinite(created_on) OR NOT isfinite(updated_on)
    UNION ALL SELECT FROM pgboss.version WHERE bam_on IS NOT NULL AND NOT isfinite(bam_on)
  `)
  assert.equal(timestamps.rowCount, 0)
  // Include new tables automatically, even empty ones. ONLY counts each
  // partition once. Compare JSON as text to preserve bigint precision.
  const tables = await db.query<{ name: string; relkind: string }>(`
    SELECT format('%I.%I',n.nspname,c.relname) AS name,c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','m','S') AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
    ORDER BY 1
  `)
  const data: Record<string, string[]> = {}
  for (const { name, relkind } of tables.rows) {
    // Sequences have no composite row type. Their WAL counter can differ after restore.
    const result =
      relkind === 'S'
        ? await db.query<{ value: string }>(
            `SELECT jsonb_build_array(last_value,is_called)::text AS value FROM ONLY ${name}`,
          )
        : await db.query<{ value: string }>(
            `SELECT (to_jsonb(t)-$1::text[])::text AS value FROM ONLY ${name} t`,
            [perInstallation[name] ?? []],
          )
    data[name] = result.rows.map(({ value }) => value).sort()
  }
  return data
}

// Compare the installed objects, independently of migration digests, database
// names, physical object IDs and the data carried by a restored installation.
export async function migrationCatalog(db: Client) {
  const { rows } = await db.query<{ definition: string }>(`
    WITH namespaces AS (
      SELECT * FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
    ), relations AS (
      SELECT * FROM pg_class WHERE relnamespace IN (SELECT oid FROM namespaces)
    )
    SELECT json_build_array('schema',nspname,nspowner::regrole,nspacl)::text AS definition FROM namespaces
    UNION ALL
    SELECT json_build_array('database',datdba::regrole,datacl)::text FROM pg_database WHERE datname=current_database()
    UNION ALL
    SELECT json_build_array('default grants',defaclrole::regrole,defaclnamespace::regnamespace,
      defaclobjtype,defaclacl)::text FROM pg_default_acl
    UNION ALL
    SELECT json_build_array('relation',oid::regclass,relkind,relpersistence,relowner::regrole,relacl,reloptions,obj_description(oid,'pg_class'),
      relrowsecurity,relforcerowsecurity,pg_get_expr(relpartbound,oid),
      CASE WHEN relkind IN ('v','m') THEN pg_get_viewdef(oid)
           WHEN relkind IN ('i','I') THEN pg_get_indexdef(oid)
           WHEN relkind='p' THEN pg_get_partkeydef(oid) END)::text FROM relations
    UNION ALL
    SELECT json_build_array('column',a.attrelid::regclass,
      row_number() OVER (PARTITION BY a.attrelid ORDER BY a.attnum),a.attname,
      format_type(a.atttypid,a.atttypmod),a.attcollation::regcollation,a.attnotnull,
      a.attidentity,a.attgenerated,a.attacl,a.attstorage,a.attcompression,a.attstattarget,pg_get_expr(d.adbin,a.attrelid))::text
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped AND a.attrelid IN (SELECT oid FROM relations)
    UNION ALL
    SELECT json_build_array('constraint',conrelid::regclass,conname,convalidated,pg_get_constraintdef(oid))::text
    FROM pg_constraint WHERE connamespace IN (SELECT oid FROM namespaces)
    UNION ALL
    SELECT json_build_array('function',oid::regprocedure,proowner::regrole,proacl,pg_get_functiondef(oid))::text
    FROM pg_proc WHERE pronamespace IN (SELECT oid FROM namespaces) AND prokind<>'a'
    UNION ALL
    SELECT json_build_array('trigger',tgrelid::regclass,tgname,tgenabled,pg_get_triggerdef(oid))::text
    FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM relations)
    UNION ALL
    SELECT json_build_array('policy',schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check)::text
    FROM pg_policies WHERE schemaname IN (SELECT nspname FROM namespaces)
    UNION ALL
    SELECT json_build_array('enum',enumtypid::regtype,enumlabel,enumsortorder)::text
    FROM pg_enum WHERE enumtypid IN (SELECT oid FROM pg_type WHERE typnamespace IN (SELECT oid FROM namespaces))
  `)
  return rows.map(({ definition }) => definition).sort()
}

// Every overload is counted. New readers need a decision before they can join this list.
export const credentialReaders = {
  // Identity, scope or a downstream check of the area.
  scope: [
    'jobs.brief_shown', // Every list of purchases asks it. Lab and study wordings need the right to their area.
    'data.comparison_scope',
    'data.comparison_visibility',
    'data.comparison_visible',
    'data.comparison_cost',
    'data.comparison_candidates',
    'data.comparison_task',
    'jobs.comparison_parts',
    'jobs.comparison_admit',
    'data.answer_lab_scope', // The module, the right of the area and the role for each need.
    'data.answer_lab_content', // A page of Content opens only through the right of Content.
    'data.answer_lab_read', // Behind data.answer_lab_scope and data.answer_lab_access. Costs only for buyers.
    'jobs.study_feature',
    'jobs.study_inventory', // Names the last check and whether confirmed knowledge exists, nothing else.
    'jobs.study_read', // The right to competitors first, every run through jobs.study_visible.
    'jobs.study_idea', // The task of an idea needs the right to read the Action Center.
    'data.explorations', // Needs the feature, and a program the read right of its area.
    'data.keyword_gap_tasks', // Writes a task only with the right for the Action Center as well.
    'jobs.check_granted',
    'jobs.stop_check',
    'jobs.stop_check_run',
    'app.chat_reader',
    'app.report_directory', // Chat may only list reports on the site of this turn.
    'app.acts_in',
    'app.agent_read_scope',
    'app.catalog_reader',
    'app.channel',
    'app.grant_allows',
    'app.grant_opens',
    'app.grant_reads',
    'app.granted_areas',
    'app.identity',
    'app.market_recipient',
    'app.module_site',
    'app.own_agent',
    'app.own_agent_reads',
    'app.permits',
    'app.person_or_grant',
    'app.reaches_area',
    'app.sharing_channel',
    'app.site_events',
    'app.filtered_site_events',
    'app.sites',
    'app.workspace_numbers',
    'data.accessible_audit',
    'data.action_content',
    'data.action_events',
    'data.agent_content_audits',
    'data.agent_content_run',
    'data.content_basis',
    'data.content_links',
    'data.content_pages',
    'data.content_scores',
    'data.company_overview',
    'data.find_work',
    'data.free_work',
    'data.free_work_page',
    'data.impact_list',
    'data.lends',
    'data.lends_search',
    'data.may_read_bing',
    'data.may_read_search',
    'data.previous_task',
    'data.project_proofs',
    'data.read_data_work',
    'data.review_reader', // Separate observations by identity, channel and access stamp.
    'data.review_visible', // Source rights and the linked task, if any.
    'data.right_among',
    'data.task_impact',
    'data.task_overlay',
    'data.task_record',
    'data.tracking_defaults', // Settings only, no amounts.
    'jobs.knowledge_status',
    'jobs.run_shown',
    'app.connection_self', // The person in the app, otherwise only the connection itself.
    'app.program_start',
    'app.search_person', // A live session of the person, never a program.
    'app.whole_connection',
    'data.search_pages',
    'data.search_report_titles',
    'data.search_tasks',
  ],
  // Supplier releases and projections of purchased data.
  release: [
    'data.comparison_source', // Reuse needs permission for the original purchase.
    'data.comparison_read', // Recheck the channel before reusing answers.
    'data.answer_lab_access', // Rechecks every stored answer, word and reading for this way.
    'data.answer_lab_answers',
    'data.answer_lab_candidates', // Only open runs, and suggestions only with the Action Center.
    'data.answer_lab_scores', // A question with one withheld answer counts for nothing.
    'data.answer_lab_seed',
    'jobs.study_local', // Every list and ranking profile of a study for the way of the reader.
    'app.program_reports', // Shared reports only, checked per channel.
    'app.market_kinds',
    'app.report_readings',
    'data.report_tasks', // Behind app.report_readings. An agent sees only its own tasks.
    'billing.discovery_question_export',
    'billing.discovery_uncovered',
    'billing.market_permitted',
    'billing.ranking_profile_allowed',
    'billing.supplier_released',
    'data.ai_check_shared',
    'data.area_run_shared',
    'data.brief_withheld',
    'data.check_page_released',
    'data.check_released',
    'data.discovery_csv',
    'data.discovery_free_after',
    'data.discovery_gaps',
    'data.discovery_held',
    'data.discovery_question_rights', // Filters answers and orders by channel and source rights.
    'data.discovery_withheld',
    'data.document_shared',
    'data.shared_exploration', // The one projection of the list and the detail.
    'data.report_task_entries', // Behind data.report_tasks and data.report_work_allowed.
    'data.report_work_allowed', // Rechecks the areas and the receipts of stored tasks.
    'data.report_shown', // Behind the report readers. Withholds what this channel may not see.
    'data.report_print_hidden',
    'app.link_file_allowed', // Rechecks the account of a saved list on every download.
    'data.finding_shared',
    'data.review_sources',
    'data.review_task_visible',
    'data.review_websites',
    'data.task_suggestions', // Source rights and finding_shared for each candidate.
    'data.grids_withheld',
    'data.keyword_csv',
    'data.keyword_source_metrics',
    'data.link_gap_export',
    'data.list_checks',
    'data.lists_released',
    'data.local_businesses',
    'data.market_entities',
    'data.market_export',
    'data.market_local',
    'data.market_readable',
    'data.market_source',
    'data.market_withheld',
    'data.purchases_released',
    'data.question_open',
    'data.read_check_page',
    'data.report_withheld',
    'data.second_volumes_held',
    'data.visibility_asked',
    'data.visibility_latest_requests',
    'data.visibility_open',
    'data.visibility_outcomes',
    'data.visibility_requests',
    'data.visibility_withheld',
    'data.website_delivery',
    'data.withheld_market',
    'data.withheld_serps',
    'data.withheld_supplied_keywords',
    'jobs.area_now',
    'jobs.keyword_readable',
    'jobs.keyword_source_measurements',
    'jobs.shared_keyword_orders',
    'jobs.shared_volume_orders',
    'jobs.withheld_keyword_data',
  ],
  // Enforced by the calling operation, its scope or the read-only transaction.
  guarded: [
    'data.answer_lab_start',
    'data.answer_lab_suggestion', // Also needs the right to write in the Action Center.
    'jobs.answer_lab_buy', // A program only with its confirmed order of exactly this plan.
    'jobs.study_command',
    'jobs.study_text', // Reading and buying together, own key only, a program only with its order.
    'jobs.order_company_brief', // The buyer is checked for every source. The channel adds the study rule.
    'app.change_recent_search',
    'app.connection_activity', // Owner or the connection's own visible calls.
    'app.connection_budget',
    // Programs may only stop schedules and lower limits.
    'app.set_agent_schedule',
    'app.set_site_cap',
    'app.schedule_public_https',
    'app.set_data_source',
    'data.domain_open',
    'data.program_repository',
    'data.task_start', // Programs start only within their mandate.
    'data.publication_blocks_removal',
    'app.activity_entries',
    'app.activity_rows',
    'app.agent_bound',
    'app.agent_management_actor',
    'app.change_report_release',
    'app.connected_customer',
    'app.connection_overview',
    'app.connection_owners',
    'app.connection_targets',
    'app.export_find',
    'app.export_open',
    // Private to enqueue and worker revalidation, with session checks on admission.
    'app.link_deadline',
    'app.lock_module',
    'app.may_manage',
    'app.provider_contact',
    'app.report_file',
    'app.report_manager',
    'app.report_shareable',
    'app.report_template_access',
    'app.report_template_mine',
    'app.reports_open',
    'app.save_audit_preferences',
    // Report mail with a PDF: the role check decides, only the channel is recorded.
    'app.plan_report_send',
    'app.queue_report_print',
    'app.queue_report_mail',
    'app.save_report_plan',
    'app.save_report_plan', // With and without the PDF choice.
    'app.save_report_brand',
    'app.save_report_template',
    'app.session_digest',
    'app.site_approvals',
    'app.trash_allows',
    'app.trash_author',
    'app.trash_find_view',
    'app.trash_opens',
    'app.trash_release_report_template',
    'app.trash_row',
    'app.trash_seen',
    'billing.spending_between',
    'billing.supplier_shown',
    'data.admit_discovery_budget',
    'data.brief_card',
    'data.check_readable',
    'data.clear_periods',
    'data.continue_visibility',
    'data.decide_content',
    'data.derive_data_work', // From the content area only with the right to write in the Action Center.
    'data.detach_source',
    'data.dismiss_work',
    'data.find_ai_check',
    'data.find_link_check',
    'data.finish_visibility',
    'data.guard_knowledge_confirmation',
    'data.guard_watching',
    'data.knowledge_list',
    'data.lock_source',
    'data.lock_visibility',
    'data.measure_manager',
    'data.metric_offer',
    'data.project_work_context',
    'data.publications',
    'data.reader_activity',
    'data.reconcile_visibility',
    'data.reported_pages',
    'data.review_claim',
    'data.save_link_import',
    'data.send_visibility',
    'data.settle_visibility_receipt',
    'data.source_status',
    'data.start_check',
    'data.take_discovery_usage',
    'data.take_visibility',
    'data.trash_find_business',
    'data.trash_find_reading',
    'data.trash_find_view',
    'data.trash_restore_keyword',
    'data.unreported_changes',
    'data.visitor_ticket',
    'data.work_team',
    'jobs.agent_approvals',
    'jobs.area_offer_stamp',
    'app.report_answer_rows', // Behind app.report_directory and app.report_answers. Models never get the text.
    'app.report_notices', // Behind the notices of the signed-in person.
    'jobs.area_program_window',
    'jobs.automation_runs_in_window',
    'jobs.cancel_knowledge',
    'jobs.change_market_series',
    'jobs.check_interactive_render',
    'jobs.check_terms',
    'jobs.edit_area_schedule',
    'jobs.guard_agent_grid',
    'jobs.guard_agent_schedule',
    'jobs.guard_automation_schedule',
    'jobs.knowledge_preview',
    'jobs.lock_approval',
    'jobs.lock_area_buyer',
    'jobs.may_start_free',
    'jobs.purchase_questions',
    'jobs.queue_knowledge',
    'jobs.quote_check',
    'jobs.results_shown',
    'jobs.run_costs',
    'jobs.trash_restore_schedule',
    'jobs.visible_agent_reason',
    'jobs.work_entries',
    'jobs.work_entries', // With and without the filters of the run list.
  ],
  // Requires a session, an external grant, a write or a background role.
  closed: [
    'app.ai_actor',
    'app.chatgpt_person',
    'app.ai_manage',
    'jobs.comparison_consent', // Session or the grant of the confirmed purchase.
    'jobs.comparison_exchange', // Worker, server or session of the personal order.
    'jobs.study_wording', // The server without a credential, never a person or a program.
    'app.dashboard_activity',
    'app.dashboard_sites',
    'jobs.dashboard_entries',
    'jobs.dashboard_metric_ids',
    'app.github_hook_key',
    'app.revoke_github',
    'data.explorer_item',
    'data.exploration_receipt', // Only a buyer settles an open receipt.
    'app.chat_owner',
    'app.local_chat',
    'app.accept_chat',
    'app.delete_chat', // Refused inside a chat turn, only a person deletes.
    'app.answer_report', // Only a signed-in person approves or asks.
    'app.report_answers',
    'app.discard_chat',
    'billing.lock_chat_buyer',
    'billing.admit_chat',
    'app.activity_admin',
    'app.activity_days',
    'app.agent_access_reason',
    'app.agent_model_operator',
    'app.agent_models_ready',
    'app.agent_overview',
    'app.agent_readiness',
    'app.automation_policy_view',
    'app.blocked_contact',
    'app.buying_connection',
    'app.cancel_manager',
    'app.change_account',
    'app.choose_ai_display',
    'app.choose_alert_mail',
    'app.choose_appearance',
    'app.choose_header_balance',
    'app.choose_purchases',
    'app.closure_actor',
    'app.computer_view',
    'app.confirm_email',
    'app.connection_change_site', // External grant with sites.write.
    'app.connection_owner',
    'app.create_org',
    'app.customer_reports',
    'app.daily_enabled',
    'app.domain_options',
    'app.empty_trash',
    'app.end_connection', // Owner or the connection itself with sites.delete.
    'app.end_session',
    'app.claim_provider_models',
    'app.file_result',
    'app.github_setup',
    'app.mail_candidate',
    'app.mail_checked',
    'app.provider_checks',
    'app.queue_mail_test',
    'app.record_provider_check',
    'app.google_release_next',
    'app.google_released',
    'app.grant_opens_team',
    'app.hold_person',
    'app.invitation_info',
    'app.issue_agent_device',
    'app.issue_market_reader',
    'app.issue_measurement_reader',
    'app.issue_work_proposer',
    // The public wrapper only delegates. The private join checks session or signup proof.
    'app.join_proven',
    // Mail writes require a visitor challenge or a session. Account data requires a session.
    'app.enqueue_person_mail',
    'app.personal_email',
    'app.request_email',
    // Credential-free relay calls require a verified link or signed feedback.
    'billing.connect_mail_feedback',
    'billing.connect_mail_owner',
    'billing.mail_link_answer',
    'app.lock_defaults',
    'billing.answer_report',
    'billing.stop_subscription',
    'billing.removal_preview', // A random reference opens only its own domain.
    'app.lock_management',
    'app.lock_purchase',
    'app.lock_site_manager',
    'app.lock_team',
    'app.measurement_current',
    'app.module_defaults',
    'app.module_settings',
    'app.oauth_decide_request',
    'app.oauth_owner_sites',
    'app.oauth_preview_request',
    'app.operator_actor',
    // Figures of the operator need the live browser session of the operator.
    'app.operator_attention',
    'app.operator_change',
    'app.operator_organization',
    'app.operator_status',
    'app.operator_suggestions',
    'app.org_history',
    'app.org_timeline',
    'app.org_timeline_stamp',
    'app.organization_creation',
    'app.personal_account',
    'app.personal_actor',
    'app.personal_sessions',
    'app.program_consent_missing',
    'app.proposer_grants',
    'app.provider_models',
    'app.protect_public_https',
    'app.public_https_status',
    'app.repository_read_files',
    'app.request_actor',
    'app.reset_password',
    'app.save_automation_policy',
    'app.save_preferences',
    'app.schedule_notification_context',
    'app.service_overview',
    'app.set_agent_source',
    'app.set_mail_origin',
    'app.set_time_zone',
    'app.setup_agents_released',
    'app.setup_progress',
    'app.setup_texts_released',
    'app.store_provider_models',
    'app.team_reader',
    'app.trash_put',
    'app.trash_restore',
    'app.visitor',
    'billing.budgets',
    'billing.checkout_access',
    'billing.checkout_list',
    'billing.claim_free_audit',
    'billing.daily_limit_direct',
    'billing.free_audit_pages',
    'billing.invoice_reader',
    'billing.invoice_writer',
    'billing.lock_buyer',
    'billing.lock_client',
    'billing.monthly_limit',
    'billing.monthly_usage',
    'billing.operator_month',
    'billing.operator_totals',
    'billing.payment_access',
    'billing.payment_status',
    'billing.payment_view',
    'billing.purchase_limits',
    'billing.receive_checkout',
    'billing.spending_caller',
    'billing.supplier_balance_visible',
    'billing.wallet_history',
    'billing.wallet_summary',
    'billing.welcome_access',
    'billing.welcome_state',
    'data.abort_search_row_sync',
    'data.accepts_visit',
    // Only a signed-in person approves a result or goes live, with a checked text (content_gate.sql).
    'data.content_override',
    'data.repository_move',
    'data.review_access', // A session or an external grant with actions read access.
    'data.review_lock', // Editing role and actions write access for programs.
    'data.review_decide',
    'data.task_content',
    'data.task_result',
    'data.agent_connect_offer',
    'data.agent_sale_offer',
    'jobs.request_wake',
    'data.agent_funding',
    'data.agent_start_room',
    'data.begin_search_row_sync',
    'data.check_member',
    'data.commit_search_row_sync',
    'data.connect_agent_start',
    'data.continue_daily',
    'data.continue_daily_period',
    'data.continue_search_row_sync',
    'data.could_run',
    'data.direct_agent_start',
    'data.sale_agent_start',
    'data.discovery_ai_process', // Only the ready app server without a caller credential.
    'data.due_visibility_wallets',
    'data.guard_question',
    'data.impact_only',
    'data.index_only',
    'data.instruction_offer',
    'data.library_state',
    'data.link_charges',
    'data.lock_bing',
    'data.lock_daily',
    'data.lock_manager',
    'data.market_manager',
    'data.market_remover',
    'data.may_crawl',
    'data.may_run',
    'data.may_stop_crawl',
    'data.measure_remover',
    'data.merge_search_row_previous',
    'data.question_target',
    'data.record_answer_counts',
    'data.recover_visibility',
    'data.relay_tracking_live',
    'data.relay_tracking_maintenance',
    'data.reset_answer_counts',
    'data.restore_tracking',
    'data.take_daily',
    'data.task_start_replay',
    'data.tracking_available',
    'data.tracking_grant',
    'data.tracking_system',
    'data.trash_manages',
    'data.uncounted_answers',
    'data.visibility_shared',
    'data.write_search_row_batch',
    'jobs.advance_automation_schedule',
    'jobs.agent_buyer',
    'jobs.agent_purchase',
    'jobs.agent_runs',
    'jobs.automation_job_backref',
    'jobs.automation_job_links',
    'jobs.cancel_audit',
    // Checks belong to the organization. An own agent is no member of it.
    'jobs.check_entries',
    'jobs.check_entries', // With and without the filters of the run list.
    'jobs.claim_automation_slot',
    'jobs.collect_connect_knowledge',
    'jobs.connect_text_current',
    'jobs.connect_text_offer',
    'jobs.current_order_connection',
    'jobs.dispatch_connect_knowledge',
    'jobs.expire_visibility_app',
    'jobs.find_agent_runs',
    'jobs.finish_connect_knowledge',
    'jobs.finish_knowledge',
    'jobs.lock_agent_offer',
    'jobs.next_knowledge',
    'jobs.next_market_series',
    'jobs.next_public_slot',
    'jobs.next_visibility_batch',
    'jobs.next_visibility_receipt',
    'jobs.note_agent_order',
    'jobs.note_automation_run',
    'jobs.operator_causes',
    'jobs.operator_entries',
    'jobs.operator_queue',
    'jobs.operator_runs',
    'jobs.permits_slot_proof',
    'jobs.pin_scheduled_https',
    'jobs.ranking_gaps',
    'jobs.refuse_program',
    'jobs.run_entries',
    'jobs.run_entries', // With and without the filters of the run list.
    'jobs.run_supplier_usd',
    'jobs.save_agent_offer',
    'jobs.set_automation_run_requester',
    'jobs.settle_visibility_batch',
    'jobs.supplier_outage',
    'jobs.take_visibility_ask',
    'jobs.task_holder',
    'jobs.stale_measurements',
  ],
}
