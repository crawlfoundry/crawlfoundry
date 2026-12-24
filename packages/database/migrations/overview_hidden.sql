-- Areas the team of a website no longer wants to be reminded of. They only leave
-- the setup list of the overview. The modules, their pages and the API stay usable.
ALTER TABLE app.workspace ADD COLUMN overview_hidden text[] NOT NULL DEFAULT '{}'
 CONSTRAINT workspace_overview_hidden CHECK (cardinality(overview_hidden)<=8 AND overview_hidden<@ARRAY[
  'monitoring','googleSearch','rankings','audit','keywords','competition','visibility','backlinks']);

-- The change names areas instead of a whole list. Two people never undo each other.
CREATE FUNCTION app.arrange_overview(w uuid,hide text[],show text[]) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE before text[]; result text[];
BEGIN
 PERFORM app.lock_management(w,false);
 IF hide IS NULL OR show IS NULL OR hide&&show THEN RAISE insufficient_privilege; END IF;
 SELECT overview_hidden INTO STRICT before FROM app.workspace WHERE id=w;
 result:=ARRAY(SELECT DISTINCT area FROM unnest(before||hide) area WHERE area=ANY(show) IS NOT TRUE ORDER BY area);
 IF result IS DISTINCT FROM before THEN
   UPDATE app.workspace SET overview_hidden=result,revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN result;
END $$;

-- Another organization starts with every area, like it starts with its own name and defaults.
CREATE FUNCTION app.reset_overview() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN NEW.overview_hidden:='{}'; RETURN NEW; END $$;
CREATE TRIGGER reset_overview BEFORE UPDATE OF organization_id ON app.workspace FOR EACH ROW
 WHEN (OLD.organization_id IS DISTINCT FROM NEW.organization_id) EXECUTE FUNCTION app.reset_overview();

REVOKE ALL ON FUNCTION app.arrange_overview(uuid,text[],text[]),app.reset_overview() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.arrange_overview(uuid,text[],text[]) TO cf_app;
