import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, schemaLevel, validateHistory } from '@crawlfoundry/database/migrate'
import { beforeMigration } from './before-migration.ts'

type Former = Awaited<ReturnType<typeof beforeMigration>>

async function populate({ db, f }: Former) {
  await db.query("SELECT set_config('cf.test_site',$1,true),set_config('cf.test_owner',$2,true)", [
    f.a,
    f.owner.subject,
  ])
  await db.query(`
    DO $legacy$
    DECLARE
      site_id uuid:=current_setting('cf.test_site')::uuid;
      person_id text:=current_setting('cf.test_owner');
      team_id uuid; client_id uuid; installation_id uuid;
      stamp text:=repeat('a',64);
      clock_ms bigint:=billing.now_ms();
      old_link uuid:=gen_random_uuid(); sale uuid:=gen_random_uuid();
      allowance uuid:=gen_random_uuid(); batch uuid:=gen_random_uuid();
      answer_id uuid:=gen_random_uuid(); exploration uuid:=gen_random_uuid();
      source_ref uuid:=gen_random_uuid(); keyword_ref uuid:=gen_random_uuid();
      campaign uuid:=gen_random_uuid(); execution uuid:=gen_random_uuid();
      check_ref uuid:=gen_random_uuid(); purchase uuid:=gen_random_uuid();
      research uuid:=gen_random_uuid(); invoice uuid:=gen_random_uuid(); archive_id uuid:=gen_random_uuid();
      domain_ref uuid:=gen_random_uuid(); approval uuid:=gen_random_uuid();
      report uuid:=gen_random_uuid(); delivery uuid:=gen_random_uuid();
      work_id uuid:=gen_random_uuid(); agent_job uuid:=gen_random_uuid();
    BEGIN
      SELECT organization_id,customer_id INTO STRICT team_id,client_id FROM app.workspace WHERE id=site_id;
      SELECT epoch INTO STRICT installation_id FROM app.installation;
      INSERT INTO app.system_event(at,event,target) VALUES (1,'update_started',installation_id);
      INSERT INTO app.password_reset(user_id,token_hash,epoch,created_at,expires_at)
        VALUES(person_id,stamp,installation_id,1,2);
      INSERT INTO app.email_change(user_id,email,token_hash,epoch,created_at,expires_at)
        VALUES(person_id,'change@example.test',stamp,installation_id,1,2);
      INSERT INTO app.attempt_limit(kind,subject,ends_at) VALUES('signup',stamp,2);
      INSERT INTO app.invitation(id,organization_id,epoch,issuer,issuer_stamp,token_hash,email,permission,created_at,expires_at)
        VALUES(gen_random_uuid(),team_id,installation_id,person_id,stamp,stamp,'invite@example.test','{}',1,2);
      INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at)
        VALUES('signup:'||stamp,'message','old@example.test','Crawl Foundry: 123456','old',1),
          ('auto:'||execution||':finished:'||person_id,'automation','old@example.test','Done','old',1),
          ('unrelated','message','other@example.test','Keep','body',1);
      INSERT INTO app.export_file(organization_id,kind,format,name,actor,binding,at,expires_at)
        VALUES(team_id,'team.spending','csv','sample.csv',person_id,'session',1,2);
      INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,
        key_hash,price_version,daily_limit,issued_at,expires_at,revoked_at)
        VALUES(old_link,'local',team_id,person_id,gen_random_uuid(),installation_id,gen_random_uuid(),stamp,1,10,1,5,4);
      INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,charged,state,accepted_at,settled_at)
        VALUES(gen_random_uuid(),old_link,team_id,'text','text',2,1,'complete',2,3);
      INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,settled_at,
        charged,state,receipt) VALUES(sale,old_link,gen_random_uuid(),stamp,2,1,2,3,0,'failed','{}');
      INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,sent_at,closed_at)
        VALUES(sale,1,stamp,'text/knowledge','{}',0.01,'lost',2,3);
      INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
        VALUES(answer_id,'openrouter',1,0,1,2);
      PERFORM billing.grant_gift(team_id,gen_random_uuid(),gen_random_uuid(),person_id,1,clock_ms,clock_ms+86400000);
      INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
        VALUES(allowance,'workspace',site_id::text,'cents','daily',25);
      INSERT INTO billing.counter(budget,"window") VALUES(allowance,'0');
      INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,profile,model,started_at,finished_at)
        VALUES(answer_id,site_id,gen_random_uuid(),gen_random_uuid(),person_id,stamp,stamp,'local',1,2);
      INSERT INTO billing.visibility_hold(run_id,budget,"window",amount,settled) VALUES(answer_id,allowance,'0',0,true);
      INSERT INTO data.visibility_exploration(id,workspace_id,organization_id,customer_id,actor,request,
        prompt_text,brand,market,language,providers,maximum_cents,state,created_at,finished_at)
        VALUES(exploration,site_id,team_id,client_id,person_id,gen_random_uuid(),'Question','Site','DE','de','[]',0,'completed',1,2);
      INSERT INTO billing.visibility_exploration_hold(exploration_id,budget,"window",amount,settled)
        VALUES(exploration,allowance,'0',0,true);
      INSERT INTO jobs.visibility_batch(id,source,organization_id,workspace_id,actor,request,payer,price_version,
        markup,state,maximum_cents,budget_micros,cost_cents,measured_at,finished_at)
        VALUES(batch,'manual',team_id,site_id,person_id,gen_random_uuid(),'operator',1,1,'settled',0,0,0,1,2);
      INSERT INTO jobs.visibility_ask(run_id,prompt,provider,model,state,maximum_micros,actual_micros,touched_at)
        VALUES(batch,gen_random_uuid(),'local','local','failed',0,0,2);
      INSERT INTO jobs.visibility_dispatch(run_id,provider,queue,state,account_hash,sent_at,maximum_usd,meter_cents,next_check)
        VALUES(batch,'chatgpt_app','standard','closed',stamp,1,0.01,0,2);

      INSERT INTO data.measurement_source(id,workspace_id,organization_id,customer_id,feature,epoch,provider,
        target,label,sealed,fingerprint,created_at)
        VALUES(source_ref,site_id,team_id,client_id,'googleSearch',installation_id,'gsc','example.test','Sample',stamp,stamp,1);
      INSERT INTO data.search_row_set(workspace_id,organization_id,source_id,span,period_from,period_to,fetched_at,state)
        VALUES(site_id,team_id,source_ref,7,'2026-03-01','2026-03-07',1,'active');
      INSERT INTO data.keyword(workspace_id,id,phrase,normalized,source,market,language,device,location,engine,lists,tracked,created_at,updated_at)
        VALUES(site_id,keyword_ref,'Legacy','legacy','manual','DE','de','desktop','','google','{}',false,1,1);
      INSERT INTO data.rank_point(workspace_id,keyword_id,day,observed_at,source,device,market,language,location,depth)
        VALUES(site_id,keyword_ref,clock_ms/86400000,clock_ms,'manual','desktop','DE','de','',10);
      INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
        VALUES(site_id,'other.example','confirmed','{manual}',1,2,2);
      INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
        VALUES(site_id,clock_ms/86400000,1) ON CONFLICT ON CONSTRAINT rank_dirty_pk DO UPDATE SET marked_at=1;
      INSERT INTO data.domain_profile(id,organization_id,customer_id,domain,created_at,updated_at)
        VALUES(domain_ref,team_id,client_id,'old.example',1,2);
      INSERT INTO data.domain_observation(profile_id,workspace_id,document_id,kind,module,market_key,observed_day,
        fetched_at,source,label,rows,partial)
        VALUES(domain_ref,site_id,gen_random_uuid(),'domainSnapshot','ranked','DE','2026-01-01',1,'library','Sample',0,false);
      INSERT INTO data.domain_check(id,organization_id,workspace_id,number,kind,domain,market_key,scope,actor,
        state,simulated,created_at,finished_at)
        VALUES(check_ref,team_id,site_id,1,'prompt','old.example','DE','{}',person_id,'complete',true,1,2);
      INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows)
        VALUES(check_ref,'storedAnswers',1,'2026-01-01',0);
      INSERT INTO jobs.check_order(id,organization_id,workspace_id,customer_id,check_id,epoch,actor,kind,input,
        payer,channel,scope_key,price_version,eur_per_usd,external_usd,external_cents,maximum_cents,simulated,
        state,created_at,expires_at,accepted_at,settled_at,charged_cents)
        VALUES(purchase,team_id,site_id,client_id,check_ref,installation_id,person_id,'prompt','{}',
          'operator','selfhost',stamp,1,1,0.01,1,0,true,'settled',1,3,1,2,0);
      INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,closed_at)
        VALUES(purchase,'storedAnswers',1,0.01,1,'stored',0,2);

      INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
        created_by,created_at,updated_at)
        VALUES(research,site_id,team_id,1,'["legacy"]','DE','de','{base}',person_id,1,1);
      INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,sources,provenance,created_at)
        VALUES(research,site_id,'legacy','Legacy',1,'{supplier_related}','[]',1);
      INSERT INTO data.discovery_task(id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,
        maximum_cents,charged_cents,actor,idempotency,created_at,expires_at,accepted_at,finished_at)
        VALUES(invoice,site_id,team_id,client_id,research,'metrics','completed','{}',
          1,1,person_id,gen_random_uuid(),1,4,2,3);
      INSERT INTO data.discovery_send(task_id,step,part,sender,state,maximum_eur,cost_eur,sent_at,answered_at)
        VALUES(invoice,0,0,gen_random_uuid(),'answered',0.01,0.01,2,3),
          (invoice,1,0,gen_random_uuid(),'answered',0.01,0,2,3);
      INSERT INTO billing.discovery_archive(id,organization_id,workspace_id,customer_id,kind,accepted_at,
        finished_at,state,maximum_cents,charged_cents,held_cents)
        VALUES(archive_id,team_id,site_id,client_id,'metrics',2,3,'completed',1,1,0);
      INSERT INTO billing.discovery_archive_line(task_id,step,part,cost_eur,operator_only,provider,rate)
        VALUES(archive_id,0,0,0.01,false,'dataforseo','1');

      INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,plan,state,price_version,exposure,created_at,expires_at)
        VALUES(gen_random_uuid(),site_id,team_id,client_id,installation_id,person_id,
          stamp,stamp,stamp,stamp,'{}','quoted',1,1,1,2);
      INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at)
        VALUES(gen_random_uuid(),site_id,team_id,client_id,installation_id,person_id,
          stamp,stamp,stamp,stamp,stamp,'{"simulated":true}','domainSnapshot','quoted',1,1,1,2);
      INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
        VALUES(1,'DE','Germany','Country','germany',true,true,'2026-01-01') ON CONFLICT DO NOTHING;
      INSERT INTO jobs.local_volume_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,market,language,place,phrases,ordered,plan,state,
        price,price_version,created_at,expires_at)
        VALUES(gen_random_uuid(),site_id,team_id,client_id,installation_id,person_id,
          stamp,stamp,stamp,stamp,'DE','de',1,'["legacy"]',1,'{"simulated":true}','quoted',0,1,1,2);
      INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,
        slot_at,accepted_at,maximum_cents,state,next_check,settled_at)
        VALUES(gen_random_uuid(),site_id,team_id,client_id,installation_id,stamp,1,1,0,'ready',2,2);
      INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,result,
        maximum_cents,created_at)
        VALUES(answer_id,site_id,team_id,client_id,person_id,false,'stored','ready',1,1);
      INSERT INTO jobs.knowledge_analysis(id,workspace_id,organization_id,epoch,stamp,buyer_hash,plan,created_at,expires_at,state)
        VALUES(gen_random_uuid(),site_id,team_id,installation_id,stamp,stamp,
          jsonb_build_object('paths',array_fill('/'::text,ARRAY[100])),1,2,'completed');
      INSERT INTO data.knowledge_page(workspace_id,page,fingerprint) VALUES(site_id,'/',stamp);
      INSERT INTO app.public_https_approval(id,workspace_id,organization_id,customer_id,epoch,actor,version,
        origin,source_id,authority,approved_at,expires_at,cadence)
        VALUES(approval,site_id,team_id,client_id,installation_id,person_id,1,
          'https://old.example',source_ref,stamp,1,86400000,'hourly');
      INSERT INTO app.public_https_schedule(approval_id,request_id,created_at,first_at,page_limit,runs,zone)
        VALUES(approval,gen_random_uuid(),1,2,10,2,'UTC');
      -- A finished run from the past needs no reservation today.
      ALTER TABLE jobs.operation DISABLE TRIGGER USER;
      INSERT INTO jobs.operation(id,number,organization_id,workspace_id,customer_id,actor,input,created_at,status,
        result_id,price_version,access_revision)
        VALUES(gen_random_uuid(),9001,team_id,site_id,client_id,person_id,'{"mode":"sample"}',1,'failed',gen_random_uuid(),1,stamp);
      ALTER TABLE jobs.operation ENABLE TRIGGER USER;
      INSERT INTO jobs.automation_schedule(id,workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
        modules_stamp,tool_kind,name,scope,rhythm,state,created_at,updated_at)
        VALUES(campaign,site_id,team_id,client_id,installation_id,person_id,stamp,stamp,'audit','Old',
          '{"kind":"audit","mode":"standard","maxPages":10}',
          '{"frequency":"daily","timeOfDay":"08:00","timezone":"UTC","startDate":"2026-01-01"}','paused',1,2);
      INSERT INTO jobs.automation_run(id,schedule_id,slot_at,workspace_id,organization_id,status,created_at,finished_at)
        VALUES(execution,campaign,1,site_id,team_id,'completed',1,2);
      INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,
        event,title,message,detail,delivered_in_app,delivered_email,created_at)
        VALUES(site_id,team_id,campaign,person_id,'finished','Run','Done',
          jsonb_build_object('runId',execution),false,true,2);

      INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
        VALUES(site_id,report,'report','Old','{"kind":"report"}',stamp,1,2);
      INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,
        content,created_by,created_at,epoch)
        VALUES('LegacyReport',site_id,report,team_id,stamp,'{}',person_id,1,installation_id);
      INSERT INTO app.report_plan(workspace_id,document_id,organization_id,recipients,origin,updated_by,updated_at)
        VALUES(site_id,report,team_id,'[]','https://old.example',person_id,1);
      INSERT INTO app.report_send(id,workspace_id,document_id,organization_id,recipients,expiry,origin,
        due_at,state,created_by,created_at,finished_at,epoch)
        VALUES(gen_random_uuid(),site_id,report,team_id,'["old@example.test"]','30d','https://old.example',
          1,'sent',person_id,1,2,installation_id);
      INSERT INTO app.report_delivery(id,workspace_id,document_id,organization_id,link_id,created_by,created_at)
        VALUES(delivery,site_id,report,team_id,'LegacyReport',person_id,1);
      INSERT INTO app.report_delivery_recipient(delivery_id,ord_no,address) VALUES(delivery,1,'old@example.test');
      INSERT INTO data.work_package(workspace_id,id,created_at,creator,fingerprint)
        VALUES(site_id,work_id,1,person_id,stamp);
      INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,package_id,environment,runner,
        provider,model,chosen_by,state,actor,request,playbook_version,knowledge_version,input_digest,
        maximum_cents,charged_cents,created_at,finished_at,settled_at)
        VALUES(agent_job,team_id,site_id,client_id,work_id,'own_server','connection',
          'crawlfoundry','local','user','completed',person_id,gen_random_uuid(),'1','1',stamp,0,0,1,2,2);
      INSERT INTO data.task_step(workspace_id,package_id,seq,at,actor,kind,summary,brief_version)
        VALUES(site_id,work_id,200,2,'system','noted','Old',1);
      INSERT INTO data.change_proposal(id,workspace_id,package_id,run_id,source,instruction,summary,state,actor,
        brief_version,created_at)
        VALUES(gen_random_uuid(),site_id,work_id,agent_job,'instruction','{}','Old','ready','system',1,2);
      UPDATE app.installation SET paused=true;
    END $legacy$;
    COMMIT`)
}

// Include relations that only gain an index. Compare the same set after rollback and retries.
async function inventory({ db }: Former) {
  const tables = `
    app.attempt_limit app.automation_notification app.customer app.email_change app.export_file
    app.installation app.invitation app.mail_outbox app.password_reset app.provider_usage
    app.public_https_approval app.public_https_schedule app.public_report_link app.report_delivery
    app.report_delivery_recipient app.report_plan app.report_send app.system_event billing.budget
    billing.connect_grant billing.connect_order billing.connect_part billing.connect_sale
    billing.counter billing.discovery_archive billing.discovery_archive_line billing.ledger_event
    billing.visibility_exploration_hold billing.visibility_hold data.change_proposal
    data.competitor data.discovery_candidate data.discovery_run data.discovery_send
    data.discovery_task data.document data.domain_check data.domain_check_page
    data.domain_observation data.domain_profile data.keyword data.knowledge_page
    data.measurement_source data.rank_dirty data.rank_point data.search_row_set data.task_step
    data.visibility_exploration data.visibility_run data.work_package jobs.agent_run jobs.area_run
    jobs.automation_run jobs.automation_schedule jobs.check_call jobs.check_order
    jobs.company_brief jobs.keyword_order jobs.knowledge_analysis jobs.local_volume_order
    jobs.market_order jobs.operation jobs.visibility_ask jobs.visibility_batch
    jobs.visibility_dispatch
  `
    .trim()
    .split(/\s+/)
  const { rows } = await db.query<{ relation: string; total: number }>(
    tables
      .map((name) => `SELECT '${name}' AS relation,count(*)::int AS total FROM ${name}`)
      .join(' UNION ALL ') + ' ORDER BY relation',
  )
  for (const row of rows) assert.ok(row.total > 0, row.relation)
  return rows
}

async function checkBoundaries({ db }: Former) {
  const { rows } = await db.query(`
    SELECT t.name FROM unnest(ARRAY[
      'billing.connect_mail_control','billing.connect_mail_hook','billing.connect_mail_replay',
      'billing.connect_send','billing.mail_block','app.budget_delegate','billing.budget_ceiling',
      'data.tracking_settings','data.question_demand','app.report_print','app.alert_opt_out','billing.report_consent'
    ]) AS t(name)
    JOIN pg_class c ON c.oid=t.name::regclass
    LEFT JOIN app.erasure_rule r ON r.relation=t.name
    WHERE NOT c.relrowsecurity OR NOT c.relforcerowsecurity OR r.mode IS NULL
      OR has_any_column_privilege('cf_worker',c.oid,'SELECT,INSERT,UPDATE')
      OR has_any_column_privilege('cf_app',c.oid,'INSERT,UPDATE')
      OR has_table_privilege('cf_worker',c.oid,'DELETE,TRUNCATE')
      OR has_table_privilege('cf_app',c.oid,'DELETE,TRUNCATE')
      OR has_any_column_privilege('cf_app',c.oid,'SELECT')<>(t.name='data.question_demand')`)
  assert.deepEqual(rows, [])
  const { rows: permissions } = await db.query(`
    SELECT has_column_privilege('cf_app','data.question_demand','estimate','SELECT') AS estimate,
      has_column_privilege('cf_app','data.question_demand','check_id','SELECT') AS private,
      has_function_privilege('cf_worker','jobs.crawl_batch(uuid,integer,uuid,integer)','EXECUTE') AS worker,
      has_function_privilege('cf_app','jobs.crawl_batch(uuid,integer,uuid,integer)','EXECUTE') AS app,
      has_function_privilege('cf_worker','app.join_proven(text,text,text)','EXECUTE') AS bypass`)
  assert.deepEqual(permissions, [
    { estimate: true, private: false, worker: true, app: false, bypass: false },
  ])
  const unchecked = await db.query(`
    SELECT conname FROM pg_constraint WHERE NOT convalidated AND conname IN
       ('connect_order_source_check','domain_check_bound','mail_connect_route','keyword_values','ledger_event_source',
       'discovery_candidate_bound','task_step_bound','change_proposal_bound')`)
  assert.deepEqual(unchecked.rows, [])
}

async function checkRows({ db, f }: Former) {
  const { rows } = await db.query(
    `SELECT
      (SELECT compare FROM data.search_row_set WHERE state='active') AS comparison,
      (SELECT file_checks FROM jobs.automation_schedule) AS files,
      (SELECT assets FROM app.public_https_schedule) AS assets,
      (SELECT marked_at=1 FROM data.rank_dirty WHERE workspace_id=$1 ORDER BY day DESC LIMIT 1) AS retained,
      (SELECT NOT requires_code FROM app.invitation) AS invitation,
      (SELECT NOT pdf FROM app.report_plan) AS plan,
      (SELECT NOT pdf FROM app.report_send) AS send,
      (SELECT NOT pdf FROM app.report_delivery) AS delivery,
      (SELECT report_due IS NULL AND report_event IS NULL FROM app.report_delivery_recipient) AS dormant,
      (SELECT team_access IS NULL FROM app.export_file) AS unverified,
      (SELECT revoked_at=4 AND mail_verified_at IS NULL FROM billing.connect_grant) AS revoked,
      (SELECT source='text' AND charged=1 FROM billing.connect_order) AS preserved,
      (SELECT sum(cents)=1 FROM billing.ledger_event WHERE organization_id=$2 AND kind='gift') AS credit,
      (SELECT customer_id IS NULL FROM data.visibility_run) AS history,
      (SELECT customer_id IS NULL FROM jobs.visibility_batch) AS batch,
      (SELECT bool_and(captured IS NULL AND settled_at IS NULL) FROM billing.visibility_hold) AS legacy,
      (SELECT array_agg(operator_missing ORDER BY step) FROM data.discovery_send) AS missing,
      (SELECT count(*)::int FROM billing.operator_proof_gaps) AS gaps,
      (SELECT delivered_in_app AND NOT delivered_email AND mail_status='upgrade'
         FROM app.automation_notification) AS fallback,
      (SELECT state='failed' AND failure='setup' AND text_body='' FROM app.mail_outbox WHERE purpose='automation') AS stopped,
      (SELECT state='failed' AND subject='Crawl Foundry' AND text_body='' AND delivery_reason='code_undelivered'
         FROM app.mail_outbox WHERE idempotency LIKE 'signup:%') AS cleared,
      (SELECT state='pending' AND text_body='body' FROM app.mail_outbox WHERE idempotency='unrelated') AS unrelated,
      (SELECT paused FROM app.installation) AS paused`,
    [f.a, f.org],
  )
  assert.deepEqual(rows, [
    {
      comparison: 'previous',
      files: false,
      assets: false,
      retained: true,
      invitation: true,
      plan: true,
      send: true,
      delivery: true,
      dormant: true,
      unverified: true,
      revoked: true,
      preserved: true,
      credit: true,
      history: true,
      batch: true,
      legacy: true,
      missing: [true, false],
      gaps: 2,
      fallback: true,
      stopped: true,
      cleared: true,
      unrelated: true,
      paused: true,
    },
  ])
}

async function checkErasure({ db, f }: Former) {
  await db.query(
    `INSERT INTO app.budget_delegate(organization_id,user_id,incarnation,workspace_id,granted_by,created_at)
     SELECT organization_id,user_id,incarnation,$2,CASE WHEN user_id=$3 THEN $4 ELSE $3 END,1
     FROM app.membership WHERE organization_id=$1 AND user_id IN ($3,$4)`,
    [f.org, f.a, f.editor.subject, f.reader.subject],
  )
  await db.query("INSERT INTO billing.budget_ceiling VALUES($1,'workspace',$2,123,$3,1)", [
    f.org,
    f.a,
    f.editor.subject,
  ])
  await db.query('SELECT app.forget_person($1,$1)', [f.editor.subject])
  const grants = await db.query('SELECT user_id,granted_by FROM app.budget_delegate')
  assert.deepEqual(grants.rows, [{ user_id: f.reader.subject, granted_by: null }])
  const limits = await db.query('SELECT ceiling_cents,set_by FROM billing.budget_ceiling')
  assert.deepEqual(limits.rows, [{ ceiling_cents: 123, set_by: null }])
}

await test('703 rolls back late marker failures and retries the complete paused installation', async () => {
  await using resources = new AsyncDisposableStack()
  const former = await beforeMigration(resources, 'cloud_signup_notice.sql')
  const { db, epoch, urls } = former
  await populate(former)
  assert.equal((await validateHistory(db)).existing, 703)
  const before = await inventory(former)
  const upgrade = () => migrate(urls.migrate, epoch, policy)
  const { rows } = await db.query<{ definition: string }>(
    "SELECT pg_get_functiondef('jobs.knowledge_pages(uuid)'::regprocedure) AS definition",
  )
  const original = rows[0]!.definition
  const marker = 'ORDER BY place LIMIT 300'
  assert.equal(original.split(marker).length, 2)
  for (const replacement of ['ORDER BY place  LIMIT 300', marker + ' /* ' + marker + ' */']) {
    await db.query(original.replace(marker, replacement))
    await assert.rejects(upgrade(), /Unexpected definition of jobs\.knowledge_pages/)
    assert.equal((await validateHistory(db)).existing, 703)
    assert.deepEqual(await inventory(former), before)
    const { rows: rolledBack } = await db.query(`
      SELECT to_regclass('data.rank_point_latest_features') IS NULL AS index_gone,
        to_regclass('app.report_print') IS NULL AS table_gone,
        (SELECT state='pending' AND text_body='old' FROM app.mail_outbox WHERE purpose='automation') AS pending,
        (SELECT paused FROM app.installation) AS paused`)
    assert.deepEqual(rolledBack, [{ index_gone: true, table_gone: true, pending: true, paused: true }])
  }
  await db.query(original)
  await upgrade()
  assert.equal((await validateHistory(db, { exact: true })).existing, schemaLevel)
  assert.deepEqual(await inventory(former), before)
  await checkRows(former)
  await checkBoundaries(former)
  await upgrade()
  assert.deepEqual(await inventory(former), before)
  await checkRows(former)
  await checkErasure(former)
})

await test('703 matches a pending Connect notice to its event within the run', async () => {
  await using resources = new AsyncDisposableStack()
  const former = await beforeMigration(resources, 'cloud_signup_notice.sql')
  await populate(former)
  const { db, upgrade } = former
  await db.query(`
    DELETE FROM app.mail_outbox WHERE purpose='automation';
    UPDATE app.automation_notification SET delivered_in_app=true,delivered_email=false;
    INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,
      event,title,message,detail,delivered_in_app,delivered_email,created_at)
      SELECT workspace_id,organization_id,schedule_id,recipient_user_id,
        'budget_low','Budget','Low',detail,false,false,3 FROM app.automation_notification;
    INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at,
      connect_link,connect_team,connect_template,connect_language)
      SELECT 'auto:'||(detail->>'runId')||':5:connect','automation','connect','connect','',3,
        gen_random_uuid(),organization_id,5,'de' FROM app.automation_notification WHERE event='budget_low'`)
  await upgrade('all')
  const { rows } = await db.query(`
    SELECT event,delivered_in_app,delivered_email,mail_status FROM app.automation_notification ORDER BY event`)
  assert.deepEqual(rows, [
    { event: 'budget_low', delivered_in_app: true, delivered_email: false, mail_status: 'upgrade' },
    { event: 'finished', delivered_in_app: true, delivered_email: false, mail_status: null },
  ])
})

await test('703 recovers a pending threshold notice after its rule was deleted', async () => {
  await using resources = new AsyncDisposableStack()
  const former = await beforeMigration(resources, 'cloud_signup_notice.sql')
  await populate(former)
  const { db, upgrade } = former
  await db.query(`
    INSERT INTO app.automation_rule(schedule_id,workspace_id,event,channels,created_at,updated_at)
      SELECT schedule_id,workspace_id,'threshold_reached','{email}',1,1 FROM app.automation_notification;
    UPDATE app.automation_notification n SET event=r.event,rule_id=r.id
      FROM app.automation_rule r WHERE r.schedule_id=n.schedule_id;
    UPDATE app.mail_outbox SET idempotency='auto:'||(n.detail->>'runId')||':'||n.rule_id||
      ':threshold_reached:'||n.recipient_user_id FROM app.automation_notification n WHERE purpose='automation';
    DELETE FROM app.automation_rule WHERE id IN (SELECT rule_id FROM app.automation_notification)`)
  await upgrade('all')
  const { rows } = await db.query(`
    SELECT rule_id,delivered_in_app,delivered_email,mail_status FROM app.automation_notification`)
  assert.deepEqual(rows, [
    { rule_id: null, delivered_in_app: true, delivered_email: false, mail_status: 'upgrade' },
  ])
})

await test('703 keeps closed digests when notifications were read together', async () => {
  await using resources = new AsyncDisposableStack()
  const former = await beforeMigration(resources, 'cloud_signup_notice.sql')
  await populate(former)
  const { db, upgrade } = former
  await db.query(`
    UPDATE app.automation_notification SET email_digest_status='sent';
    UPDATE app.mail_outbox SET idempotency='auto-digest:'||n.recipient_user_id||':'||n.organization_id||':'||n.id
      FROM app.automation_notification n WHERE purpose='automation';
    INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,
      event,title,message,delivered_in_app,delivered_email,email_digest_status,created_at)
      SELECT workspace_id,organization_id,schedule_id,recipient_user_id,
        'failed','Earlier','Failed',true,false,'sent',1 FROM app.automation_notification;
    INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,
      event,title,message,delivered_in_app,delivered_email,email_digest_status,created_at)
      SELECT workspace_id,organization_id,schedule_id,recipient_user_id,
        'budget_low','Budget','Low',true,true,'sent',1 FROM app.automation_notification WHERE event='finished';
    INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,state,created_at,finished_at)
      SELECT 'auto-digest:'||recipient_user_id||':'||organization_id||':'||id,
        'automation','old@example.test','Earlier','','sent',1,2
      FROM app.automation_notification WHERE event='budget_low'`)
  await db.query('UPDATE app.automation_notification SET read_at=4')
  await upgrade('all')
  const { rows } = await db.query(
    'SELECT event,delivered_email,mail_status FROM app.automation_notification ORDER BY event',
  )
  assert.deepEqual(rows, [
    { event: 'budget_low', delivered_email: true, mail_status: null },
    { event: 'failed', delivered_email: false, mail_status: null },
    { event: 'finished', delivered_email: false, mail_status: 'upgrade' },
  ])
})

await test('703 excludes a concurrent attempt and resumes online work after a lost commit reply', async () => {
  await using resources = new AsyncDisposableStack()
  const former = await beforeMigration(resources, 'cloud_signup_notice.sql')
  await populate(former)
  const { db, epoch, urls } = former
  const upgrade = () => migrate(urls.migrate, epoch, policy, { online: 'defer' })
  const finish = () => migrate(urls.migrate, epoch, policy, { online: 'finish' })
  const before = await inventory(former)

  for (const key of ['cf.schema', 'cf.schema.online']) {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    try {
      await assert.rejects(upgrade(), /Migration already running/)
      if (key !== 'cf.schema') await assert.rejects(finish(), /Migration already running/)
      assert.equal((await validateHistory(db)).existing, 703)
    } finally {
      await db.query('ROLLBACK')
    }
  }

  await upgrade()
  // The controller died before it could record the commit.
  await upgrade()
  assert.equal((await validateHistory(db, { exact: true })).existing, schemaLevel)
  const halfway = await db.query(`
    SELECT to_regclass('data.rank_point_latest_features') IS NULL AS deferred,
           to_regclass('data.search_row_set_compared') IS NOT NULL AS unique_ready,
           (SELECT paused FROM app.installation) AS paused,
           (SELECT convalidated FROM pg_constraint WHERE conrelid='data.keyword'::regclass
              AND conname='keyword_values') AS checked`)
  assert.deepEqual(halfway.rows, [{ deferred: true, unique_ready: true, paused: true, checked: false }])
  const usageIndexes = async () =>
    (
      await db.query<{
        relname: string
      }>(`SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        WHERE i.indrelid='app.provider_usage'::regclass AND i.indisvalid
          AND c.relname IN ('chat_cost','chat_request','chat_sale_usage') ORDER BY c.relname`)
    ).rows.map((row) => row.relname)
  assert.deepEqual(await usageIndexes(), ['chat_request'])
  const ledger = await db.query(`
    SELECT convalidated,conenforced FROM pg_constraint
    WHERE conrelid='billing.ledger_event'::regclass AND conname='ledger_event_source'`)
  assert.deepEqual(ledger.rows, [{ convalidated: false, conenforced: true }])
  await assert.rejects(db.query('UPDATE data.discovery_candidate SET words=0'), {
    code: '23514',
    constraint: 'discovery_candidate_bound',
  })
  await checkRows(former)
  // An unrelated object must never be dropped as an interrupted build.
  await db.query('CREATE INDEX rank_point_latest_features ON data.discovery_candidate(words)')
  await assert.rejects(finish(), { code: '42P07' })
  assert.equal((await validateHistory(db, { exact: true })).existing, schemaLevel)
  await db.query('DROP INDEX data.rank_point_latest_features')
  // The services already run. Every write of theirs holds the shared schema lock, and
  // new ones must get it while the indexes are built.
  const writer = new Client({ connectionString: urls.app })
  resources.defer(() => writer.end())
  await writer.connect()
  const write = async () => {
    await writer.query("BEGIN; SELECT pg_advisory_xact_lock_shared(hashtext('cf.schema'))")
    await delay(40)
    await writer.query('COMMIT')
  }
  await writer.query("BEGIN; SELECT pg_advisory_xact_lock_shared(hashtext('cf.schema'))")
  let finishing = true
  const finished = finish().finally(() => (finishing = false))
  finished.catch(() => undefined)
  await delay(1500)
  await writer.query('COMMIT')
  while (finishing) await write()
  await finished
  const index = async () =>
    (
      await db.query<{ id: string }>(`SELECT indexrelid::text AS id FROM pg_index
      WHERE indexrelid='data.rank_point_latest_features'::regclass AND indisvalid`)
    ).rows
  const built = await index()
  assert.equal(built.length, 1)
  assert.deepEqual(await usageIndexes(), ['chat_cost', 'chat_request', 'chat_sale_usage'])
  await finish()
  assert.deepEqual(await index(), built)
  assert.deepEqual(await inventory(former), before)
  await checkRows(former)
  await checkBoundaries(former)
})
