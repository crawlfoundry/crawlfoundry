-- Tags and topics go to the trash like lists and come back with their keywords (keyword_trash.sql).

ALTER TABLE data.keyword_tag ADD COLUMN removed_name text, ADD COLUMN removed_keywords uuid[];
CREATE POLICY not_removed ON data.keyword_tag AS RESTRICTIVE TO cf_app
 USING (removed_name IS NULL) WITH CHECK (removed_name IS NULL);
-- A topic is only a name on its keywords, so they remember it. Every deletion has a number of its own:
-- the name is free at once and can be deleted again. A keyword keeps the last topic it lost.
ALTER TABLE data.keyword ADD COLUMN topic_removal uuid, ADD COLUMN removed_topic text,
 ADD CONSTRAINT keyword_topic_removal_bound CHECK ((topic_removal IS NULL)=(removed_topic IS NULL));
CREATE INDEX keyword_topic_removal ON data.keyword(workspace_id,topic_removal) WHERE topic_removal IS NOT NULL;

CREATE FUNCTION data.trash_find_tag(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(t.removed_name,t.name) FROM data.keyword_tag t
 WHERE t.workspace_id=w AND t.id=data.trash_uuid(item) AND data.trash_manages(w,t.removed_name IS NOT NULL)
$$;
-- The keywords lose the tag now and get it back when the tag is restored.
CREATE FUNCTION data.trash_park_tag(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.keyword_tag; members uuid[]; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('kw-tag:'||w::text,0));
 SELECT * INTO STRICT t FROM data.keyword_tag x WHERE x.workspace_id=w AND x.id=data.trash_uuid(item) FOR UPDATE;
 WITH changed AS (UPDATE data.keyword SET tags=array_remove(tags,t.name),updated_at=greatest(updated_at,at_ms),version=version+1
   WHERE workspace_id=w AND tags @> ARRAY[t.name] AND tags<>'{}' RETURNING id)
 SELECT array_agg(id) INTO members FROM changed;
 UPDATE data.keyword_tag SET removed_name=t.name,removed_keywords=members,name='trash:'||replace(t.id::text,'-','') WHERE id=t.id;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_restore_tag(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.keyword_tag; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('kw-tag:'||w::text,0));
 SELECT * INTO STRICT t FROM data.keyword_tag x WHERE x.workspace_id=w AND x.id=data.trash_uuid(item) FOR UPDATE;
 IF EXISTS(SELECT FROM data.keyword_tag x WHERE x.workspace_id=w AND x.name=t.removed_name) THEN RETURN 'duplicate'; END IF;
 -- tagCatalogLimit and tagLimit in the contracts.
 IF (SELECT count(*) FROM data.keyword_tag x WHERE x.workspace_id=w AND x.removed_name IS NULL)>=500 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.keyword_tag SET name=t.removed_name,removed_name=NULL,removed_keywords=NULL WHERE id=t.id;
 UPDATE data.keyword SET tags=tags||t.removed_name,updated_at=greatest(updated_at,at_ms),version=version+1
  WHERE workspace_id=w AND id=ANY(t.removed_keywords) AND cardinality(tags)<20;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_erase_tag(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.keyword_tag WHERE workspace_id=w AND id=data.trash_uuid(item) AND removed_name IS NOT NULL
$$;

-- item: the topic itself, or the number of its deletion once it lies in the trash.
CREATE FUNCTION data.trash_find_topic(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(
  (SELECT min(k.removed_topic) FROM data.keyword k WHERE k.workspace_id=w AND k.topic_removal=data.trash_uuid(item)
   HAVING count(*)>0 AND data.trash_manages(w,true)),
  (SELECT min(k.topic) FROM data.keyword k WHERE k.workspace_id=w AND k.topic=item AND k.removal IS NULL
   HAVING count(*)>0 AND data.trash_manages(w)))
$$;
CREATE FUNCTION data.trash_park_topic(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE batch uuid:=gen_random_uuid(); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE data.keyword k SET topic_removal=batch,removed_topic=k.topic,topic=NULL,updated_at=greatest(k.updated_at,at_ms),version=k.version+1
  WHERE k.workspace_id=w AND k.topic=trash_park_topic.item;
 UPDATE app.trash_entry e SET item=batch::text WHERE e.owner=w AND e.kind='keywords.topic' AND e.item=trash_park_topic.item;
 RETURN NULL;
END $$;
-- A keyword that has another topic by now keeps that one.
CREATE FUNCTION data.trash_restore_topic(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.keyword SET topic=coalesce(topic,removed_topic),topic_removal=NULL,removed_topic=NULL,
  updated_at=greatest(updated_at,floor(extract(epoch FROM clock_timestamp())*1000)::bigint),version=version+1
 WHERE workspace_id=w AND topic_removal=data.trash_uuid(item);
 SELECT NULL::text;
$$;
CREATE FUNCTION data.trash_erase_topic(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.keyword SET topic_removal=NULL,removed_topic=NULL WHERE workspace_id=w AND topic_removal=data.trash_uuid(item)
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
SELECT 'keywords.'||v.thing,'site','keywords','data.trash_find_'||v.thing,'data.trash_erase_'||v.thing,'data.trash_park_'||v.thing,'data.trash_restore_'||v.thing
FROM (VALUES ('tag'),('topic')) v(thing);
