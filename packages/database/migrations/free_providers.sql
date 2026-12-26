-- Two free services of the installation: field data of Chrome users and Bing Webmaster Tools
-- (docs/public/providers.md). They carry a key and no price, limit or usage.
ALTER TABLE app.provider_setting DROP CONSTRAINT provider_setting_bound;
ALTER TABLE app.provider_setting ADD CONSTRAINT provider_setting_bound CHECK (
   kind IN ('dataforseo','autocomplete','openai','gemini','anthropic','perplexity','openrouter','crux','bing')
   AND jsonb_typeof(settings)='object' AND length(settings::text)<=8192
   AND length(sealed)<=16384 AND (hint IS NULL OR (sealed IS NOT NULL AND length(hint)<=4))
   AND version>0 AND (price_version IS NULL OR price_version>0)
   AND (kind='dataforseo')=(price_version IS NOT NULL) AND (price_version IS NULL)=(valid_until IS NULL)
   AND (kind='autocomplete' AND settings->>'mode'='direct' OR sealed IS NOT NULL)
   AND (test_outcome IS NULL OR test_outcome IN ('ok','auth','unavailable','invalid'))
   AND (tested_at IS NULL)=(test_outcome IS NULL)
 );
-- The secret of one client never serves another.
DO $$
DECLARE source text; mark text:='OR p.settings->>''address'' IS DISTINCT FROM s->>''address''';
BEGIN
 source:=pg_get_functiondef('app.store_provider_setting(text,int,jsonb,text,text)'::regprocedure);
 IF cardinality(string_to_array(source,mark))<>2 THEN RAISE EXCEPTION 'Unexpected definition of app.store_provider_setting'; END IF;
 EXECUTE replace(source,mark,mark||' OR p.settings->>''clientId'' IS DISTINCT FROM s->>''clientId''');
END $$;
