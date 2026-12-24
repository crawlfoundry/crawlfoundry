-- A value entered by hand or from a file for a keyword with a place is true there only
-- (docs/rankings-read.md). Rankings show national search volume, so such a
-- value never counts as one. Bought data and keyword research are national.
DO $$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
   (1,'data.rank_known_volume(uuid,uuid,text)',
    'AND data.rank_volume_of(m.value) IS NOT NULL',
    'AND data.rank_volume_of(m.value) IS NOT NULL
     AND (m.source=''provider'' OR EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=kw AND k.location=''''))'),
   (2,'data.rank_capture()',
    'WHERE n.kind=''metrics'' AND data.rank_volume_of(n.value) IS NOT NULL',
    'WHERE n.kind=''metrics'' AND data.rank_volume_of(n.value) IS NOT NULL
     AND (n.source=''provider'' OR EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=n.workspace_id
       AND k.id=n.keyword_id AND k.location=''''))')
 ) change(id,target,old,new) ORDER BY id LOOP
   source:=replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n');
   IF array_length(string_to_array(source,step.old),1) IS DISTINCT FROM 2
   THEN RAISE EXCEPTION 'unexpected % (step %)',step.target,step.id; END IF;
   EXECUTE replace(source,step.old,replace(step.new,E'\r\n',E'\n'));
 END LOOP;
END $$;

-- Stored points of a keyword with a place that took over such a value get the national
-- one or none. A point whose volume was also bought stays. The triggers of the points
-- carry the change into the day sums, the latest rows and the host sums.
UPDATE data.rank_point p SET volume=data.rank_known_volume(p.workspace_id,p.keyword_id,p.profile)
FROM data.keyword k
WHERE k.workspace_id=p.workspace_id AND k.id=p.keyword_id AND k.location<>'' AND p.volume IS NOT NULL
 AND EXISTS(SELECT FROM data.keyword_reading m WHERE m.workspace_id=p.workspace_id AND m.keyword_id=p.keyword_id
   AND m.kind='metrics' AND m.source<>'provider' AND data.rank_volume_of(m.value)=p.volume)
 AND NOT EXISTS(SELECT FROM data.keyword_reading m WHERE m.workspace_id=p.workspace_id AND m.keyword_id=p.keyword_id
   AND m.kind='metrics' AND m.source='provider' AND (m.profile='' OR m.profile=p.profile)
   AND data.rank_volume_of(m.value)=p.volume);
