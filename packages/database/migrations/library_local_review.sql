-- Only a gap in the last twelve observations can change the old average.
-- Stream candidates once and use the primary key for changed rows.
DO $averages$
DECLARE changed record;
BEGIN
 FOR changed IN
   SELECT t.id,t.workspace_id,t.average AS prior,fixed.average
   FROM data.search_trend t
   CROSS JOIN LATERAL (
     SELECT round(avg(m.volume))::bigint AS average
     FROM jsonb_to_recordset(CASE WHEN jsonb_array_length(t.months)>12
       THEN jsonb_path_query_array(t.months,'$[last - 11 to last]') ELSE t.months END)
       AS m(month text,volume bigint)
     WHERE m.month>to_char(((t.months -> -1 ->> 'month')||'-01')::date-interval '1 year','YYYY-MM')
   ) fixed
   WHERE t.average IS NOT NULL
     AND coalesce(t.months -> -12,t.months -> 0)->>'month' <=
       to_char(((t.months -> -1 ->> 'month')||'-01')::date-interval '1 year','YYYY-MM')
     AND t.average IS DISTINCT FROM fixed.average
 LOOP
   UPDATE data.search_trend SET average=changed.average
   WHERE id=changed.id AND workspace_id=changed.workspace_id AND average IS NOT DISTINCT FROM changed.prior;
 END LOOP;
END $averages$;

-- The draft needs both the original monthly anchor and the date bound to the offer.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$a$UPDATE jobs.area_schedule SET
       config=cmd->'config'$a$,
    $b$IF c.cadence='monthly' AND cmd->>'cadence'='monthly' AND c.maximum_runs>1
        AND (cmd->>'maximumRuns')::int>1 AND c.first_at<start_ms
        AND jobs.campaign_after(c.first_at,c.cadence,start_ms-1)=start_ms THEN
       due_ms:=start_ms;
       start_ms:=c.first_at;
     END IF;
     UPDATE jobs.area_schedule SET
       config=cmd->'config'$b$),
   ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$a$next_at=NULL,resume_at=NULL,$a$,
    $b$next_at=NULL,resume_at=due_ms,$b$),
   ('jobs.area_schedule_summary(jobs.area_schedule,bigint)',$a$'firstAt',c.first_at,$a$,
    $b$'firstAt',coalesce(c.resume_at,c.first_at),$b$),
   ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$a$due_ms:=start_ms;
   ELSE$a$,
    $b$due_ms:=start_ms;
     IF c.resume_at=due_ms THEN start_ms:=c.first_at; END IF;
   ELSE$b$)
 ) v(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
