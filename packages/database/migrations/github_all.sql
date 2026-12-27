-- Account scope never changes the website binding.
DO $$
DECLARE source text; change text[];
BEGIN
 FOREACH change SLICE 1 IN ARRAY ARRAY[
   ['app.service_overview(uuid,text)','r.state=''ready'',r.state<>''ready'',r.last_ok',
    'r.state IN (''ready'',''all''),r.state NOT IN (''ready'',''all''),r.last_ok'],
   ['app.github_projects(uuid,uuid)','i.state=''ready''','i.state IN (''ready'',''all'')'],
   ['app.set_repository(uuid,integer,jsonb)','state=''ready'' FOR SHARE','state IN (''ready'',''all'') FOR SHARE'],
   ['app.github_accounts(uuid,uuid)','''baseBranch'',p.base_branch',
    '''baseBranch'',p.base_branch,''homepageHost'',p.homepage_host,''updatedAt'',p.updated_at'],
   ['app.store_github(uuid,bigint,text,text,boolean,text,jsonb)','owner,repo,base_branch)',
    'owner,repo,base_branch,homepage_host,updated_at)'],
   ['app.store_github(uuid,bigint,text,text,boolean,text,jsonb)','x->>''baseBranch''',
    'x->>''baseBranch'',x->>''homepageHost'',(x->>''updatedAt'')::bigint'],
   ['app.store_github(uuid,bigint,text,text,boolean,text,jsonb)','base_branch=excluded.base_branch;',
    'base_branch=excluded.base_branch,
     homepage_host=excluded.homepage_host,updated_at=excluded.updated_at;']
 ] LOOP
   source:=pg_get_functiondef(change[1]::regprocedure);
   IF cardinality(string_to_array(source,change[2]))<>2 THEN RAISE EXCEPTION 'Unexpected %',change[1]; END IF;
   EXECUTE replace(source,change[2],change[3]);
 END LOOP;

 -- Keep the five-argument entry point for earlier callers.
 source:=pg_get_functiondef('app.accept_github(text,bigint,text,text,jsonb)'::regprocedure);
 FOREACH change SLICE 1 IN ARRAY ARRAY[
   ['projects jsonb)','projects jsonb, unlimited boolean)'],
   ['login,sort,false,v.workspace_id::text','login,sort,unlimited,v.workspace_id::text'],
   ['IF jsonb_array_length(projects)=0 THEN',
    'IF unlimited AND jsonb_array_length(projects)<>1 THEN RAISE insufficient_privilege; END IF;
 IF jsonb_array_length(projects)=0 THEN']
 ] LOOP
   IF cardinality(string_to_array(source,change[1]))<>2 THEN RAISE EXCEPTION 'Unexpected app.accept_github'; END IF;
   source:=replace(source,change[1],change[2]);
 END LOOP;
 EXECUTE source;
END $$;
REVOKE ALL ON FUNCTION app.accept_github(text,bigint,text,text,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_github(text,bigint,text,text,jsonb,boolean) TO cf_app;
