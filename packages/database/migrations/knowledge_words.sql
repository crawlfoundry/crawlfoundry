-- Only a person can replace the list. Older editors omit it. An explicit [] clears it.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.guard_knowledge_confirmation()', $a$ RETURN NEW;$a$,
    $b$ IF TG_OP='UPDATE' AND NEW.kind='profile' AND OLD.body ? 'words' AND NOT NEW.body ? 'words' THEN
   NEW.body:=jsonb_set(NEW.body,'{words}',OLD.body->'words');
 END IF;
 RETURN NEW;$b$),
   ('data.profile_state(uuid)', $a$'tone',d.body->'tone')$a$,
    $b$'tone',d.body->'tone') || CASE WHEN d.body ? 'words' THEN jsonb_build_object('words',d.body->'words') ELSE '{}'::jsonb END$b$),
   ('data.company_state(uuid)', $a$'tone',r.body->'tone')$a$,
    $b$'tone',r.body->'tone') || CASE WHEN r.body ? 'words' THEN jsonb_build_object('words',r.body->'words') ELSE '{}'::jsonb END$b$),
   ('data.suggest_company(uuid,uuid,jsonb)', $a$IF (proposal IS NOT NULL AND jsonb_typeof(content)='object'$a$,
    $b$IF octet_length(content::text)>32768 THEN RETURN 'too_large'; END IF;
 IF (proposal IS NOT NULL AND jsonb_typeof(content)='object'$b$),
   ('data.suggest_company(uuid,uuid,jsonb)', $a$AND content->'statements'<>'[]'::jsonb$a$,
    $b$AND (content->'statements'<>'[]'::jsonb OR content ? 'wordList')
   AND (NOT content ? 'wordList' OR (
     jsonb_typeof(content#>'{wordList,words}')='array' AND jsonb_array_length(content#>'{wordList,words}')<=100
     AND jsonb_typeof(content#>'{wordList,sources}')='array' AND jsonb_array_length(content#>'{wordList,sources}') BETWEEN 1 AND 5))$b$),
   ('data.propose_company(uuid,integer,uuid,jsonb,bigint)',
    $a$OR jsonb_array_length(body->'statements')+jsonb_array_length(body->'questions')=0$a$,
    $b$OR (jsonb_array_length(body->'statements')+jsonb_array_length(body->'questions')=0 AND NOT body ? 'wordList')
   OR (body ? 'wordList' AND (
     jsonb_typeof(body#>'{wordList,words}') IS DISTINCT FROM 'array' OR jsonb_array_length(body#>'{wordList,words}')>100
     OR jsonb_typeof(body#>'{wordList,sources}') IS DISTINCT FROM 'array' OR jsonb_array_length(body#>'{wordList,sources}') NOT BETWEEN 1 AND 5))$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
