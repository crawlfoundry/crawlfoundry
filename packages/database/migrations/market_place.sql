-- Die Orte, die der Datenanbieter kennt, einmal je Installation. Gemeinsam für lokale Rankings,
-- Google Maps und lokales Suchvolumen. Die Liste selbst liegt nicht im Repository: Ihre
-- Nutzungsrechte erlauben keine Weitergabe. Der Worker lädt sie beim ersten Bedarf.

-- Vergleicht ohne Umlaute: 'Düsseldorf', 'Duesseldorf' und das gelieferte 'Dusseldorf' treffen sich.
-- Die Datenbank läuft mit Locale C, dort kennt lower() nur ASCII. Deshalb zuerst die Akzente entfernen,
-- dann verkleinern. Buchstaben ohne Zerlegung (Ø, Ł, Æ) stehen einzeln da.
CREATE FUNCTION data.place_fold(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT btrim(regexp_replace(replace(replace(replace(lower(
   replace(replace(replace(replace(replace(replace(translate(
     regexp_replace(normalize(value,NFD),'[\u0300-\u036f]','','g'),
     'ØøŁłĐđ','OoLlDd'),'ß','ss'),'ẞ','SS'),'Æ','AE'),'æ','ae'),'Œ','OE'),'œ','oe')),
   'ae','a'),'oe','o'),'ue','u'),'[^a-z0-9]+',' ','g'))
$$;

-- Installationsweit. Schlüssel ist der Code, Namen sind nicht eindeutig (DE 25, GB 47, US 37 doppelte Namen).
CREATE TABLE data.market_place (
 code integer PRIMARY KEY CHECK (code>0),
 parent integer,                         -- kein Fremdschlüssel: Eltern können außerhalb der Auswahl liegen
 country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),   -- genau so an den Anbieter
 kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 60),
 label_de text CHECK (length(label_de) BETWEEN 1 AND 120),    -- nur wo die Anzeige abweicht: München
 search text NOT NULL,                   -- data.place_fold(Name + label_de)
 volume boolean NOT NULL,                -- Google Ads kennt den Ort
 results boolean NOT NULL,               -- Google-Suchergebnisse kennen den Ort
 edition date NOT NULL,                  -- Stand der Liste
 retired_at bigint                       -- fehlt in der neuesten Liste: nicht mehr wählbar, alte Werte bleiben lesbar
);
CREATE INDEX market_place_country ON data.market_place(country,kind);
CREATE INDEX market_place_name ON data.market_place(country,name);

-- Stand je Land und Dienst. Keine Zeile heißt: noch nie angefordert.
-- edition, places und loaded_at gehören zur letzten erfolgreichen Liste und bleiben bei 'requested' und
-- 'failed' stehen: Solange loaded_at gesetzt ist, bleibt die Auswahl nutzbar.
CREATE TABLE data.market_place_load (
 country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
 service text NOT NULL CHECK (service IN ('volume','results')),
 state text NOT NULL CHECK (state IN ('requested','ready','failed')),
 requested_at bigint NOT NULL CHECK (requested_at>0),
 attempted_at bigint CHECK (attempted_at>0),   -- Ende des letzten Versuchs, erfolgreich oder nicht
 reason text CONSTRAINT market_place_failure CHECK (reason IN ('unavailable','incomplete','account')),  -- PlaceFailure
 edition date,
 places integer CHECK (places>0),
 loaded_at bigint CHECK (loaded_at>0),
 PRIMARY KEY (country,service),
 CHECK ((state='failed')=(reason IS NOT NULL)),
 CHECK (state<>'ready' OR loaded_at IS NOT NULL),
 CHECK (state='requested' OR attempted_at IS NOT NULL),
 CHECK ((edition IS NULL)=(loaded_at IS NULL) AND (places IS NULL)=(loaded_at IS NULL))
);

-- Öffentliche Stammdaten ohne Kundenbezug: jeder darf lesen, geschrieben wird nur in den drei Funktionen unten.
ALTER TABLE data.market_place ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.market_place FORCE ROW LEVEL SECURITY;
ALTER TABLE data.market_place_load ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.market_place_load FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.market_place TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.market_place_load TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY place_read ON data.market_place FOR SELECT TO cf_app,cf_worker USING (true);
CREATE POLICY place_read ON data.market_place_load FOR SELECT TO cf_app,cf_worker USING (true);
REVOKE ALL ON data.market_place,data.market_place_load FROM PUBLIC,cf_app,cf_worker;
GRANT SELECT ON data.market_place,data.market_place_load TO cf_app,cf_worker;

-- Merkt ein Land vor und nennt die Dienste, die zu laden sind. Leeres Feld: nichts einreihen.
-- Der Aufrufer reiht in DERSELBEN Transaktion einen Auftrag je Land ein, sonst nichts.
--  cf_app:    beim Öffnen der Ortsauswahl und bei "Erneut versuchen", nur wer die Website bearbeiten darf.
--  cf_worker: monatliche Erneuerung, nur für Länder, die schon einmal geladen wurden.
-- Mindestabstände gelten je Installation: laufend 15 Minuten, nach Fehler 5 Minuten (Worker 1 Tag), fertig 30 Tage.
-- Bleibt ein Auftrag länger als 15 Minuten ohne Ergebnis, zeigt die Oberfläche ihn als fehlgeschlagen.
CREATE FUNCTION data.request_places(land text) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; due text[];
BEGIN
 IF land IS NULL OR land NOT IN ('DE','AT','CH','GB','US','CA','AU','IE','FR','ES','IT','NL','BE','PT') THEN
  RAISE EXCEPTION 'unsupported country' USING ERRCODE='22023'; END IF;
 IF app.ready() IS NOT TRUE OR (CASE session_user
   WHEN 'cf_app' THEN app.permits(app.config('site')::uuid,true)
   WHEN 'cf_worker' THEN EXISTS(SELECT FROM data.market_place_load l WHERE l.country=land AND l.loaded_at IS NOT NULL)
   ELSE false END) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- Eine verbundene Installation hat kein eigenes Konto und bekommt keine Kopie der Liste.
 -- Das gilt auch im Eigenbetrieb, solange dort Crawl Foundry als Quelle gewählt ist, selbst wenn die Verbindung ruht.
 IF app.supply_source('data')='connect' THEN RETURN '{}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('market_place:'||land,0));
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 WITH marked AS (
  INSERT INTO data.market_place_load AS l(country,service,state,requested_at)
  SELECT land,v,'requested',at_ms FROM unnest(ARRAY['volume','results']) v
  ON CONFLICT (country,service) DO UPDATE SET state='requested',requested_at=at_ms,reason=NULL
   WHERE CASE l.state WHEN 'requested' THEN l.requested_at<=at_ms-900000
     WHEN 'failed' THEN l.attempted_at<=at_ms-CASE session_user WHEN 'cf_worker' THEN 86400000 ELSE 300000 END
     ELSE l.loaded_at<=at_ms-2592000000 END
  RETURNING l.service)
 SELECT coalesce(array_agg(service ORDER BY service),'{}') INTO due FROM marked;
 RETURN due;
END $$;
REVOKE ALL ON FUNCTION data.request_places(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.request_places(text) TO cf_app,cf_worker;

-- Nach dem letzten erfolglosen Versuch, je Dienst. Eine ältere Liste bleibt nutzbar.
-- Ein verspäteter Aufruf überschreibt nie ein fertiges Ergebnis.
CREATE FUNCTION data.fail_places(land text,kind_of text,cause text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE OR cause IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('market_place:'||land,0));
 UPDATE data.market_place_load SET state='failed',reason=cause,
   attempted_at=floor(extract(epoch FROM clock_timestamp())*1000)
  WHERE country=land AND service=kind_of AND state='requested';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION data.fail_places(text,text,text) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.fail_places(text,text,text) TO cf_worker;

-- Spielt die vollständige Liste eines Landes für einen Dienst ein. Beliebig oft wiederholbar.
-- rows: [{"code":1004234,"parent":20229,"name":"Munich,Bavaria,Germany","kind":"City","label":"München"}]
-- Orte ohne beide Dienste bekommen retired_at und bleiben lesbar. Eine leere oder stark
-- geschrumpfte Liste gilt als Fehler der Quelle und ändert nichts (ERRCODE 22023). Der Worker speichert dann
-- fail_places(land,dienst,'incomplete') in einer neuen Transaktion.
CREATE FUNCTION data.load_places(land text,kind_of text,stand date,rows jsonb,at_ms bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE total integer; before integer;
BEGIN
 IF session_user<>'cf_worker' OR kind_of NOT IN ('volume','results') OR jsonb_typeof(rows)<>'array' THEN
  RAISE EXCEPTION 'place load denied' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('market_place:'||land,0));
 total:=jsonb_array_length(rows);
 SELECT l.places INTO before FROM data.market_place_load l WHERE l.country=land AND l.service=kind_of;
 IF total=0 OR total<coalesce(before,0)/2 THEN
  RAISE EXCEPTION 'place list incomplete' USING ERRCODE='22023'; END IF;
 INSERT INTO data.market_place AS p(code,parent,country,name,kind,label_de,search,volume,results,edition,retired_at)
 SELECT r.code,r.parent,land,r.name,r.kind,r.label,
   data.place_fold(concat_ws(' ',r.name,r.label)),kind_of='volume',kind_of='results',stand,NULL
  FROM jsonb_to_recordset(rows) AS r(code integer,parent integer,name text,kind text,label text)
 ON CONFLICT (code) DO UPDATE SET parent=excluded.parent,name=excluded.name,kind=excluded.kind,
  label_de=coalesce(excluded.label_de,p.label_de),
  search=data.place_fold(concat_ws(' ',excluded.name,coalesce(excluded.label_de,p.label_de))),
  volume=p.volume OR excluded.volume,results=p.results OR excluded.results,
  edition=excluded.edition,retired_at=NULL;
 UPDATE data.market_place p SET
   volume=p.volume AND kind_of<>'volume',results=p.results AND kind_of<>'results',
   retired_at=CASE WHEN (p.volume AND kind_of<>'volume') OR (p.results AND kind_of<>'results')
     THEN NULL ELSE coalesce(p.retired_at,at_ms) END
  WHERE p.country=land AND NOT EXISTS (
   SELECT 1 FROM jsonb_to_recordset(rows) AS r(code integer) WHERE r.code=p.code);
 INSERT INTO data.market_place_load AS l(country,service,state,requested_at,attempted_at,edition,places,loaded_at)
  VALUES(land,kind_of,'ready',at_ms,at_ms,stand,total,at_ms)
  ON CONFLICT (country,service) DO UPDATE SET state='ready',reason=NULL,attempted_at=excluded.attempted_at,
   edition=excluded.edition,places=excluded.places,loaded_at=excluded.loaded_at;
 RETURN total;
END $$;
REVOKE ALL ON FUNCTION data.load_places(text,text,date,jsonb,bigint) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.load_places(text,text,date,jsonb,bigint) TO cf_worker;
REVOKE ALL ON FUNCTION data.place_fold(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.place_fold(text) TO cf_app,cf_worker;

-- Der Betreiber erfährt von einem abgelehnten Zugang. Die Liste gehört keiner Organisation,
-- deshalb entsteht kein Eintrag in deren Verlauf. Die Mail ist je Grund und Tag eindeutig.
CREATE FUNCTION data.place_notice(land text,why text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.market_place_load l WHERE l.country=land AND l.state='failed' AND l.reason=why) THEN
  RETURN NULL; END IF;
 RETURN jsonb_build_object('reason',why,'day',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD'),
  'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id));
END $$;
REVOKE ALL ON FUNCTION data.place_notice(text,text) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.place_notice(text,text) TO cf_worker;
