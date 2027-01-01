-- Connect the search lab with tasks, evidence, receipts and domain corrections.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 -- The chat reads saved versions and checks. The rights of autonomous agents stay unchanged.
 ('app.chat_reader()',$a$'measurements','citations','cited_domains']$a$,
  $b$'measurements','citations','cited_domains','lab_list','lab_read','lab_check']$b$),
 ('app.empty_domain_data(app.workspace)',$a$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)$a$,$b$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.answer_lab WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.answer_lab_text WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.answer_lab_check WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.answer_lab WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM jobs.answer_lab_part WHERE workspace_id=s.id)$b$),
 ('data.task_origin(uuid,uuid)',$a$WHEN 'market' THEN 'market'$a$,$b$WHEN 'market' THEN 'market' WHEN 'answer_lab' THEN 'answer_lab'$b$),
 ('data.data_feature(text)',$a$WHEN 'market' THEN 'keywords'$a$,$b$WHEN 'market' THEN 'keywords' WHEN 'answer_lab' THEN 'visibility'$b$),
 ('data.data_candidates(uuid,text,bigint)',$a$ORDER BY (e.value->>'spam')::int DESC,(e.value->>'links')::numeric DESC NULLS LAST,e.key LIMIT 5)$a$,
  $b$ORDER BY (e.value->>'spam')::int DESC,(e.value->>'links')::numeric DESC NULLS LAST,e.key LIMIT 5)
 UNION ALL (SELECT DISTINCT ON (l.ref) 'answer_lab',l.ref,NULL::uuid,NULL::uuid,l.at_ms,l.finding FROM data.answer_lab_candidates(w) l
   WHERE octet_length(l.finding::text)<=4096 ORDER BY l.ref,l.at_ms DESC,l.run_id)$b$),
 ('data.data_followup(uuid,data.data_evidence,bigint,text)',$a$coalesce(e.lost_day,e.last_seen)::date)*1000)::bigint>since$a$,
  $b$coalesce(e.lost_day,e.last_seen)::date)*1000)::bigint>since
 UNION ALL (SELECT a.measured_at,NULL::uuid,CASE WHEN b.snapshot->>'cited' IS NULL OR (b.snapshot->>'cited')::boolean=x.cited THEN 'unchanged'
   WHEN x.cited THEN 'improved' ELSE 'worse' END,b.snapshot||jsonb_build_object('cited',x.cited,'speaker',data.answer_lab_speaker(a))
 FROM data.answer_lab r JOIN data.answer_lab_answers(w) a ON data.claim_key(a.question)=data.claim_key(r.question)
 JOIN data.document q ON q.workspace_id=w AND q.id=a.prompt AND q.body->>'market'=r.market AND q.body->>'language'=r.language
 CROSS JOIN LATERAL (SELECT EXISTS(SELECT FROM data.visibility_citation c WHERE c.workspace_id=w AND c.answer=a.answer AND c.kind='cited' AND c.url=r.target) cited) x
 WHERE b.source='answer_lab' AND r.workspace_id=w AND r.number=(b.snapshot->>'number')::int AND data.answer_lab_access(r)
   AND (b.snapshot->>'speaker' IS NULL OR data.answer_lab_speaker(a)=b.snapshot->>'speaker') AND a.measured_at>since ORDER BY a.measured_at,a.answer LIMIT 1)$b$),
 ('data.finding_shared(uuid,text,uuid,uuid,bigint)',$a$WHEN kind='ranking' THEN$a$,
  $b$WHEN kind='answer_lab' THEN data.answer_lab_scope(w,'read') AND app.grant_allows(w,'actions','read') AND EXISTS(
    SELECT FROM data.answer_lab r WHERE r.workspace_id=w AND r.created_at=moment AND data.answer_lab_access(r))
  WHEN kind='ranking' THEN$b$),
 ('data.data_proof(data.data_evidence)',$a$WHEN e.id IS NULL THEN NULL$a$,
  $b$WHEN e.id IS NULL THEN NULL WHEN e.source='answer_lab' AND NOT EXISTS(SELECT FROM data.answer_lab r WHERE r.workspace_id=e.workspace_id
    AND r.number=(e.snapshot->>'number')::int AND data.answer_lab_access(r)) THEN jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at,'state','withheld')$b$),
 ('billing.operator_ai_receipts(bigint,bigint)',$a$WHEN b.source='analysis' THEN 'websiteAnalysis'$a$,$b$WHEN b.source='analysis' THEN 'websiteAnalysis' WHEN b.source='answer_lab' THEN 'answerLab'$b$),
 ('billing.operator_totals(bigint,bigint,boolean)',$a$WHEN 'analysis' THEN 'websiteAnalysis'$a$,$b$WHEN 'analysis' THEN 'websiteAnalysis' WHEN 'answer_lab' THEN 'answerLab'$b$)
 ) changes(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
