-- Library receipts stay private to the writable site and the owning module.
-- An ordinary user import cannot populate the delivery marker using a
-- caller-selected document UUID or masquerade as an operator publication.
CREATE FUNCTION data.library_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE key text:=encode(sha256(convert_to('market-library/v1/'||NEW.fingerprint,'UTF8')),'hex');
BEGIN
 IF NEW.body->>'delivery' IS DISTINCT FROM 'library' OR
    NEW.id IS DISTINCT FROM overlay(overlay(left(key,32) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER library_guard BEFORE INSERT ON data.document
 FOR EACH ROW WHEN (NEW.kind IN ('domainSnapshot','marketLinks') AND NEW.body ? 'delivery')
 EXECUTE FUNCTION data.library_guard();

-- Return only exact matches and tombstones. An earlier erasure suppresses
-- this publication even if it is still listed in a restored catalogue.
CREATE FUNCTION data.library_state(w uuid,label text,entries jsonb)
RETURNS TABLE(id uuid,status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF label IS NULL OR label NOT IN ('domainSnapshot','marketLinks')
   OR session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.module_site(data.document_module(label),false) IS DISTINCT FROM w
   OR NOT EXISTS(SELECT FROM app.sites(w) s WHERE s.site=w AND s.writable)
   OR jsonb_typeof(entries) IS DISTINCT FROM 'array' OR jsonb_array_length(entries)>500
 THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY
 SELECT item.id, CASE WHEN d.id IS NOT NULL AND d.fingerprint=item.token AND d.kind=label
    AND d.body->>'delivery'='library' AND e.digest IS NULL THEN 'saved' ELSE 'removed' END
 FROM jsonb_to_recordset(entries) AS item(id uuid,token text)
 LEFT JOIN data.document d ON d.workspace_id=w AND d.id=item.id AND d.kind=label
 LEFT JOIN app.erasure e ON e.digest=encode(sha256(convert_to('document:'||w::text||':'||item.id::text,'UTF8')),'hex')
 WHERE d.id IS NOT NULL OR e.digest IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION data.library_guard(),data.library_state(uuid,text,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.library_state(uuid,text,jsonb) TO cf_app;
