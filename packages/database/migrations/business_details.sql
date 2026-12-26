-- What Google Maps says about a saved business, and its reviews. Both belong to data.local_business and
-- go with it. Who wrote a review is never stored: no name, no picture and no address of the profile.
CREATE TABLE data.business_measure(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 business_id uuid NOT NULL REFERENCES data.local_business(id) ON DELETE CASCADE,
 -- The purchase in data.discovery_task. Its receipt outlives it, so there is no foreign key.
 order_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('profile','reviews')),
 market text NOT NULL CHECK(market ~ '^[A-Z]{2}$'),
 language text NOT NULL CHECK(language ~ '^[a-z]{2}$'),
 measured_at bigint NOT NULL CHECK(measured_at>0),
 -- Reviews asked for and delivered.
 asked integer NOT NULL CHECK(asked BETWEEN 0 AND 500),
 received integer NOT NULL CHECK(received BETWEEN 0 AND 500),
 rating numeric(3,2) CHECK(rating BETWEEN 0 AND 5),
 votes integer CHECK(votes>=0),
 -- Votes with one to five stars.
 stars integer[] CHECK(cardinality(stars)=5),
 -- The listing (ListingFacts). Null with a profile: Google Maps does not know it.
 facts jsonb CHECK(facts IS NULL OR (kind='profile' AND jsonb_typeof(facts)='object' AND octet_length(facts::text)<=65536)),
 CONSTRAINT business_measure_once UNIQUE(business_id,kind,measured_at)
);
CREATE INDEX business_measure_recent ON data.business_measure(workspace_id,business_id,measured_at DESC);
CREATE INDEX business_measure_age ON data.business_measure(measured_at);
CREATE TABLE data.business_review(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 business_id uuid NOT NULL REFERENCES data.local_business(id) ON DELETE CASCADE,
 -- The measurement that saw it last. A deleted one takes its reviews along.
 measure_id uuid NOT NULL REFERENCES data.business_measure(id) ON DELETE CASCADE,
 -- Recognizes the review when it is delivered again. The identifier itself would lead to its author.
 digest bytea NOT NULL CHECK(length(digest)=32),
 written_at bigint NOT NULL CHECK(written_at>0),
 rating numeric(3,2) CHECK(rating BETWEEN 0 AND 5),
 body text CHECK(length(body) BETWEEN 1 AND 5000),
 language text CHECK(length(language) BETWEEN 2 AND 12),
 photos integer NOT NULL CHECK(photos BETWEEN 0 AND 1000),
 answer text CHECK(length(answer) BETWEEN 1 AND 5000),
 answered_at bigint CHECK(answered_at IS NULL OR (answered_at>0 AND answer IS NOT NULL)),
 CONSTRAINT business_review_once UNIQUE(business_id,digest)
);
CREATE INDEX business_review_recent ON data.business_review(workspace_id,business_id,written_at DESC,id);
CREATE INDEX business_review_measure ON data.business_review(measure_id);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['business_measure','business_review'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
  EXECUTE format('CREATE POLICY worker_business ON data.%I TO cf_worker USING (workspace_id=(SELECT data.discovery_lease_site()))
   WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()))',t);
 END LOOP;
END $$;
-- Saved businesses that are not deleted.
CREATE FUNCTION data.open_businesses() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT b.id FROM data.local_business b WHERE b.workspace_id=app.module_site('keywords',false) AND b.removed_at IS NULL)
$$;
CREATE POLICY business_read ON data.business_measure FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND business_id=ANY((SELECT data.open_businesses())::uuid[]));
CREATE POLICY not_deleted ON data.business_measure AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT id::text=ANY((SELECT app.trashed(app.module_site('keywords',false),'local.reading'))::text[]));
CREATE POLICY shared_measure ON data.business_measure AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT order_id::text||':businessProfiles'=ANY((SELECT data.withheld_market())::text[]));
-- A review is visible as long as its measurement is.
CREATE POLICY review_read ON data.business_review FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false))
   AND measure_id IN (SELECT m.id FROM data.business_measure m WHERE m.kind='reviews'));
GRANT SELECT ON data.business_measure,data.business_review TO cf_app;
GRANT SELECT,INSERT ON data.business_measure TO cf_worker;
GRANT SELECT,INSERT,UPDATE ON data.business_review TO cf_worker;
-- Whether a purchase can still store what it brings: nobody deleted the business for good meanwhile.
CREATE FUNCTION data.holds_business(b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.local_business x WHERE x.id=b AND x.workspace_id=data.discovery_lease_site())
$$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,'erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM (VALUES
 (1,'data.business_review'),(2,'data.business_measure')) v(n,relation);

CREATE FUNCTION data.trash_find_business_reading(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.name FROM data.business_measure m JOIN data.local_business b ON b.id=m.business_id AND b.removed_at IS NULL
 WHERE m.workspace_id=w AND m.id=data.trash_uuid(item) AND data.trash_manages(w,app.in_trash(w,'local.reading',item))
$$;
CREATE FUNCTION data.trash_erase_business_reading(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.business_measure WHERE workspace_id=w AND id=data.trash_uuid(item)
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
VALUES('local.reading','site','keywords','data.trash_find_business_reading','data.trash_erase_business_reading',NULL,NULL);
REVOKE ALL ON FUNCTION data.open_businesses(),data.holds_business(uuid),data.trash_find_business_reading(uuid,text),data.trash_erase_business_reading(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.open_businesses() TO cf_app;
GRANT EXECUTE ON FUNCTION data.holds_business(uuid) TO cf_worker;
