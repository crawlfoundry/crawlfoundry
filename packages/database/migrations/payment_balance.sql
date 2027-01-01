-- Keep payment_view's session, billing and membership checks. The summary
-- uses the same snapshot as the list but covers every page of the ledger.
DO $$
DECLARE
 source text:=pg_get_functiondef('billing.payment_view(uuid,integer)'::regprocedure);
 anchor constant text:=$a$'items',coalesce(items,'[]'::jsonb),'total',coalesce(total,0)$a$;
BEGIN
 IF cardinality(string_to_array(source,anchor))<>2 THEN RAISE EXCEPTION 'Unexpected payment view'; END IF;
 EXECUTE replace(source,anchor,anchor||$b$,
   'credit',CASE WHEN (book->>'matched')::boolean THEN (
     WITH lots AS (
       SELECT f.*,CASE WHEN f.kind='paid' THEN 'paid'
         WHEN f.grant_id=w.first_grant THEN 'start'
         WHEN f.grant_id=w.second_grant THEN 'bonus' ELSE 'other' END AS category,
         CASE WHEN f.eligible AND (f.kind='opening' OR f.granted_at<=stamp)
           AND (f.expires_at IS NULL OR f.expires_at>stamp) THEN f.available ELSE 0 END AS liquid
       FROM billing.funding(team) f LEFT JOIN billing.welcome_claim w
         ON w.organization_id=team AND w.beneficiary=f.beneficiary
     ), shares AS (
       -- Like wallet_reserve, use the earliest expiring gift first. The daily
       -- allowance belongs to a person, not to each gift they have received.
       SELECT category,available+reserved+blocked AS remaining,
         CASE WHEN (book->>'availableCents')::bigint=0 THEN 0
           WHEN kind<>'gift' THEN liquid
           ELSE least(liquid,greatest(0,billing.gift_remaining(beneficiary,stamp)-
             coalesce(sum(liquid) OVER (PARTITION BY kind,beneficiary ORDER BY expires_at NULLS LAST,
               granted_at,grant_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0))) END AS usable
       FROM lots
     ), amounts AS (
       SELECT category,sum(remaining) AS balance,sum(usable) AS usable FROM shares GROUP BY category
     )
     SELECT jsonb_build_object(
       'sources',coalesce(jsonb_object_agg(category,jsonb_build_object(
         'balanceCents',balance,'availableCents',usable)),'{}'::jsonb),
       'qualifyUntil',(SELECT w.qualify_until FROM billing.welcome_claim w
         WHERE w.organization_id=team AND w.beneficiary=who AND w.second_grant IS NULL AND w.qualify_until>stamp))
     FROM amounts
   ) END$b$);
END $$;
