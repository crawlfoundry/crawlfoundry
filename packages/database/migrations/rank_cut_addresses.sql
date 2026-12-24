-- A result whose path may not be published keeps its place and its host. Its url
-- is only https://host/ and never the start page, so it is no page of the website.
ALTER TABLE data.rank_hit ADD COLUMN cut boolean NOT NULL DEFAULT false;

DO $$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
   (1,'data.rank_apply(data.keyword_reading[])',
    'WHERE a.id=i.workspace_id AND jsonb_typeof(e->''organic'')=''number''',
    'WHERE a.id=i.workspace_id AND e->''cut'' IS DISTINCT FROM ''true'' AND jsonb_typeof(e->''organic'')=''number'''),
   (2,'data.rank_apply(data.keyword_reading[])',
    'INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)',
    'INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url,cut)'),
   (3,'data.rank_apply(data.keyword_reading[])',
    'data.rank_host(e->>''url''),e->>''url''
 FROM data.rank_incoming(fresh) i',
    'data.rank_host(e->>''url''),e->>''url'',e->''cut'' IS NOT DISTINCT FROM ''true''
 FROM data.rank_incoming(fresh) i'),
   (4,'data.evidence_competitors(uuid,text,integer)',
    'min(h.url) AS url','min(h.url) FILTER (WHERE NOT h.cut) AS url')
 ) change(id,target,old,new) ORDER BY id LOOP
   source:=replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n');
   IF array_length(string_to_array(source,replace(step.old,E'\r\n',E'\n')),1) IS DISTINCT FROM 2
   THEN RAISE EXCEPTION 'unexpected % (step %)',step.target,step.id; END IF;
   EXECUTE replace(source,replace(step.old,E'\r\n',E'\n'),replace(step.new,E'\r\n',E'\n'));
 END LOOP;
END $$;
