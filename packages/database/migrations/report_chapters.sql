-- Customer report chapters (docs/reports.md). The customer projection now carries the
-- chapter key, one formatted table, one chart of plain numbers, the next step, the
-- theme, the depth and the frozen branding. Up to 20 sections. Monetary values stay
-- rejected everywhere except inside the logo data of the branding.
CREATE OR REPLACE FUNCTION app.report_projection(title text,body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH safe AS (
   SELECT jsonb_strip_nulls(jsonb_build_object('title',title,'layout',body->>'layout',
     'theme',body->>'theme','depth',body->>'depth',
     'period',jsonb_build_object('from',body#>>'{period,from}','to',body#>>'{period,to}'),
     'language',coalesce(body->>'language','de'),
     'intro',body->>'intro','sections',(
        SELECT jsonb_agg(jsonb_build_object('heading',s->>'heading','text',s->>'text','date',s->>'date',
          'chapter',s->>'chapter','next',s->>'next',
          'table',CASE WHEN jsonb_typeof(s->'table')='object' THEN jsonb_build_object(
            'columns',s#>'{table,columns}','numeric',s#>'{table,numeric}','rows',s#>'{table,rows}') END,
          'chart',CASE WHEN jsonb_typeof(s->'chart')='object' THEN jsonb_build_object(
            'kind',s#>>'{chart,kind}','labels',s#>'{chart,labels}','series',(
              SELECT jsonb_agg(jsonb_build_object('name',x->>'name','values',x->'values') ORDER BY o)
              FROM jsonb_array_elements(s#>'{chart,series}') WITH ORDINALITY AS series(x,o))) END,
          'metrics',(SELECT jsonb_agg(jsonb_build_object('label',m->>'label','value',m->>'value',
             'previous',m->>'previous','change',CASE WHEN nullif(btrim(m->>'previous'),'') IS NOT NULL THEN m->>'change' END) ORDER BY position_no)
             FROM jsonb_array_elements(s->'metrics') WITH ORDINALITY AS metrics(m,position_no))) ORDER BY ord)
        FROM jsonb_array_elements(body->'sections') WITH ORDINALITY AS section(s,ord)))) AS value
   WHERE body->>'kind'='report' AND coalesce(body->'draft','false'::jsonb)='false'::jsonb
     AND jsonb_array_length(body->'sections') BETWEEN 1 AND 20
 )
 SELECT CASE WHEN jsonb_typeof(body->'brand')='object' THEN value||jsonb_build_object('brand',jsonb_build_object(
     'agency',body#>>'{brand,agency}','initials',body#>>'{brand,initials}',
     'contact',body#>>'{brand,contact}','footer',body#>>'{brand,footer}',
     'primary',body#>>'{brand,primary}','accent',body#>>'{brand,accent}','font',body#>>'{brand,font}',
     'logoLight',body#>>'{brand,logoLight}','logoDark',body#>>'{brand,logoDark}'))
   ELSE value END
 FROM safe WHERE value::text !~* '[$€£¥₹₽₩₺₴₪฿₫₱¢₿]|(^|[^[:alpha:]])(EUR|USD|GBP|CHF|CAD|AUD|PLN|CZK|SEK|NOK|DKK|HUF|CNY|JPY|INR|NZD|BRL|ZAR|Franken|Zloty|Pfund|Francs?|Euro|Euros|Dollars?|Cents?)([^[:alpha:]]|$)'
   AND (jsonb_typeof(body->'brand') IS DISTINCT FROM 'object'
     OR (body->'brand')-'logoLight'-'logoDark' #>> '{}' !~* '[$€£¥₹₽₩₺₴₪฿₫₱¢₿]|(^|[^[:alpha:]])(EUR|USD|GBP|CHF|CAD|AUD|PLN|CZK|SEK|NOK|DKK|HUF|CNY|JPY|INR|NZD|BRL|ZAR|Franken|Zloty|Pfund|Francs?|Euro|Euros|Dollars?|Cents?)([^[:alpha:]]|$)')
$$;

-- The first opening of a link is kept next to the latest one. Still no visitor data.
ALTER TABLE app.public_report_link ADD COLUMN IF NOT EXISTS first_viewed_at bigint;
UPDATE app.public_report_link SET first_viewed_at=last_viewed_at
 WHERE first_viewed_at IS NULL AND last_viewed_at IS NOT NULL;

CREATE OR REPLACE FUNCTION app.report_link_view(l app.public_report_link) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',l.id,'createdAt',l.created_at,'expiresAt',l.expires_at,
   'revokedAt',l.revoked_at,'views',l.views,'lastViewedAt',l.last_viewed_at,
   'firstViewedAt',l.first_viewed_at,'password',l.password_hash IS NOT NULL)
$$;

CREATE OR REPLACE FUNCTION app.public_report_viewed(link text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.public_report_link SET views=least(views,2147483646)+1,last_viewed_at=app.slug_now(),
   first_viewed_at=coalesce(first_viewed_at,app.slug_now())
 WHERE id=link AND revoked_at IS NULL
$$;
