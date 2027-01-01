-- Unconfirmed lab offers must not start orders through the generic purchase endpoints.
UPDATE jobs.agent_offer
 SET expires_at=greatest(created_at+1,billing.now_ms())
 WHERE kind='ai_visibility.lab' AND state='offered' AND expires_at>billing.now_ms();
UPDATE jobs.agent_offer
 SET open_until=billing.now_ms()
 WHERE kind='ai_visibility.lab' AND state='waiting' AND open_until>billing.now_ms();

-- Keep settlement and retention, without running the old dispatcher or scheduling calibrations.
DO $$
DECLARE
 body text:=pg_get_functiondef('jobs.comparison_maintenance()'::regprocedure);
 former text:=pg_get_functiondef('jobs.answer_lab_tick()'::regprocedure);
 marker text:='DELETE FROM data.content_comparison WHERE expires_at<=t;';
 first_step text:='DELETE FROM jobs.answer_lab WHERE id IN';
 next_step text:='INSERT INTO data.answer_lab_check(';
 cleanup text;
BEGIN
 IF cardinality(string_to_array(body,marker))<>2 OR cardinality(string_to_array(former,first_step))<>2
   OR cardinality(string_to_array(former,next_step))<>2 OR strpos(former,next_step)<=strpos(former,first_step)
 THEN RAISE EXCEPTION 'Unexpected maintenance definition'; END IF;
 cleanup:=substring(former FROM strpos(former,first_step) FOR strpos(former,next_step)-strpos(former,first_step));
 EXECUTE replace(body,marker,marker||$maintenance$
 DECLARE
  now_ms bigint:=billing.now_ms();
  pending record;
  item jobs.answer_lab;
 BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('cf.answer_lab')) THEN RETURN; END IF;
  FOR pending IN SELECT id,workspace_id,organization_id,epoch,delivery,generation FROM jobs.answer_lab
   WHERE state IN ('queued','running','waiting') AND
    (stop OR deadline<=now_ms OR epoch<>app.config('epoch')::uuid OR
     (state='running' AND lease_until<=now_ms))
   ORDER BY deadline LIMIT 20 LOOP
   PERFORM billing.lock_text_order(pending.id);
   SELECT * INTO item FROM jobs.answer_lab
    WHERE id=pending.id AND workspace_id=pending.workspace_id AND organization_id=pending.organization_id
     AND epoch=pending.epoch AND delivery=pending.delivery AND generation IS NOT DISTINCT FROM pending.generation
     AND state IN ('queued','running','waiting') AND
      (stop OR deadline<=now_ms OR epoch<>app.config('epoch')::uuid OR
       (state='running' AND lease_until<=now_ms))
    FOR UPDATE SKIP LOCKED;
   IF FOUND THEN
    PERFORM jobs.answer_lab_close(item,CASE WHEN item.stop THEN 'cancelled'
     WHEN item.deadline<=now_ms THEN 'expired' ELSE 'interrupted' END);
   END IF;
  END LOOP;
 $maintenance$||cleanup||' END;');
END $$;
