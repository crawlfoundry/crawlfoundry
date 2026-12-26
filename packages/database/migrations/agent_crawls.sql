-- Crawls that cost money (docs/adr/0020-agent-access.md). Where our own computing has a
-- price, a program starts a crawl only through a confirmed preview, inside its budget or
-- with the yes of a person. Every other way ends at the trigger below, whatever its size.
CREATE TRIGGER note_agent_order AFTER INSERT ON jobs.operation FOR EACH ROW
 WHEN (NEW.price>0 OR NEW.compute_version IS NOT NULL) EXECUTE FUNCTION jobs.note_agent_order('audit');

DO $$ DECLARE r record; source text; BEGIN
 FOR r IN SELECT * FROM (VALUES
  -- A confirmed crawl is its own permission. Any other start needs the right to run.
  ('data.may_crawl(uuid)','data.right_among(''run'')',
   '(data.right_among(''run'') OR (jobs.agent_purchase()).kind=''audit.crawl'')'),
  -- The trigger above decides about the price now, also for crawls without these options.
  ('jobs.check_interactive_render()',' AND (app.channel()=''app'' OR NEW.compute_version IS NULL)',''),
  -- Asked before the first page. A crawl that already runs is delivered.
  ('jobs.bind_authority(uuid,integer)','AND b.price_version=j.price_version AND b.price=j.price);',
   'AND b.price_version=j.price_version AND b.price=j.price) AND (EXISTS(SELECT FROM jobs.intent i WHERE i.operation_id=op) OR jobs.agent_may_send(''audit'',op));'),
  -- Our own crawler reads the website of the client. Nobody else's data is in it.
  ('billing.order_needs(text,uuid,uuid)','  -- next source',E'  WHEN ''audit'' THEN RETURN;\n  -- next source')
  ) v(routine,old,new) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old,r.new);
 END LOOP;
END $$;

INSERT INTO app.grant_opening(area,need,feature) VALUES ('audit','buy','') ON CONFLICT DO NOTHING;
