-- The checkout owns its return page and the one-time acknowledgement.
ALTER TABLE billing.checkout
 ADD COLUMN return_path text,
 ADD COLUMN return_link uuid,
 ADD COLUMN provider_state text,
 ADD COLUMN credit_snapshot jsonb,
 ADD COLUMN celebrated_at bigint;

-- Take both readings under book_payment's wallet and beneficiary locks.
-- Old postings have no reliable historical daily allowance or ordering.
CREATE FUNCTION billing.posting_balance(team uuid,stamp bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('balanceCents',b->'ledgerBalanceCents','availableCents',b->'availableCents')
 FROM billing.reconciliation(team,stamp) AS snapshot(b) WHERE (b->>'matched')::boolean
$$;
REVOKE ALL ON FUNCTION billing.posting_balance(uuid,bigint) FROM PUBLIC,cf_app,cf_worker;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('billing.book_payment(jsonb,text)',
    $a$result:=billing.apply_checkout_event(pending,at_ms);$a$,
    $b$IF pending.receipt->>'action'='pay' AND billing.purchase_posts(c) AND c.provider<>'sample' THEN
     DECLARE prior jsonb:=billing.posting_balance(c.organization_id,at_ms);
     BEGIN
       result:=billing.apply_checkout_event(pending,at_ms);
       IF result='applied' THEN
         UPDATE billing.checkout SET credit_snapshot=jsonb_build_object(
           'before',prior,'after',billing.posting_balance(c.organization_id,at_ms),
           'bonusIncluded',EXISTS(SELECT FROM billing.welcome_claim w WHERE w.organization_id=c.organization_id
             AND w.beneficiary=c.beneficiary AND w.checkout_id=c.id AND w.second_grant IS NOT NULL))
         WHERE id=c.id AND organization_id=c.organization_id AND beneficiary=c.beneficiary
           AND paid_at IS NOT NULL AND credit_snapshot IS NULL;
       END IF;
     END;
   ELSE
     result:=billing.apply_checkout_event(pending,at_ms);
   END IF;$b$),
   ('billing.check_checkout(uuid,uuid)',
    $a$WHERE id=cid AND organization_id=team AND session IS NOT NULL$a$,
    $b$WHERE id=cid AND organization_id=team AND beneficiary=m.user_id AND provider<>'sample' AND session IS NOT NULL$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.name;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

-- Keep the existing admission and retry rules. A retry cannot move the return page.
CREATE FUNCTION billing.start_payment(team uuid,request uuid,net_cents integer,aid uuid,shown_gross integer,
 company boolean,page text,link_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE made jsonb:=billing.begin_checkout(team,request,net_cents,aid,shown_gross,company);
BEGIN
 IF made ? 'error' OR (page IS NULL AND link_id IS NULL) THEN RETURN made; END IF;
 IF length(page)>1024 OR left(page,1)<>'/' OR left(page,2)='//' OR page ~ '[[:cntrl:]]'
    OR (link_id IS NOT NULL AND billing.connect_origin(team,link_id) IS NULL) THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.checkout SET return_path=page,return_link=link_id
 WHERE id=(made->>'id')::uuid AND organization_id=team AND request_id=request AND account_id=aid
   AND beneficiary=(SELECT actor FROM app.identity() WHERE granted_site IS NULL)
   AND session IS NULL AND return_path IS NULL AND return_link IS NULL;
 RETURN made;
END $$;

-- Only the worker handling the matching account and session can report an unpaid outcome.
CREATE FUNCTION billing.note_payment_state(did uuid,attempt integer,cid uuid,observed text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR observed NOT IN ('failed','expired','cancelled','review') OR observed IS NULL
   THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.checkout c SET provider_state=observed
 FROM billing.payment_delivery d JOIN billing.payment_account a ON a.id=d.account_id
 JOIN app.installation i ON i.epoch=a.epoch
 WHERE d.id=did AND d.attempts=attempt AND attempt>0 AND d.done_at IS NULL AND d.kind<>'refund' AND a.sealed IS NOT NULL
   AND c.account_id=a.id AND (c.provider,c.mode,c.account)=(a.provider,a.mode,a.reference)
   AND c.session=d.object AND c.paid_at IS NULL AND (c.id=cid OR (cid IS NULL AND observed='review'))
   AND (c.provider_state IS NULL OR c.provider_state='review');
END $$;

-- Personal receipt. Paid and bonus amounts are original journal entries.
-- Refunds, disputes and reversed gifts are separate from the historical balances.
CREATE OR REPLACE FUNCTION billing.payment_status(team uuid,cid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team); cred jsonb:=app.config('credential')::jsonb; who text;
BEGIN
 IF session_user<>'cf_app' OR cred->>'kind' IS DISTINCT FROM 'session' OR cred->>'expectedAccess' IS NULL
    OR info->>'accessRevision' IS DISTINCT FROM cred->>'expectedAccess' OR info->>'billing' IS DISTINCT FROM 'true'
    OR info->>'level'='customer' THEN RAISE insufficient_privilege; END IF;
 SELECT i.actor INTO STRICT who FROM app.identity() i WHERE i.granted_site IS NULL;
 RETURN (SELECT jsonb_build_object(
   'id',c.id,'provider',c.provider,'seller',c.seller,'mode',c.mode,'netCents',c.net,'usable',billing.purchase_posts(c),
   'state',CASE WHEN EXISTS(SELECT FROM billing.checkout_event v WHERE v.checkout_id=c.id
         AND (v.provider,v.mode,v.account)=(c.provider,c.mode,c.account) AND (v.status='quarantined' OR v.conflict_hash IS NOT NULL))
       OR (c.paid_at IS NOT NULL AND billing.purchase_posts(c) AND p.id IS NULL) THEN 'review'
     WHEN c.paid_at IS NOT NULL THEN 'paid' ELSE coalesce(c.provider_state,'checking') END,
   'paidCents',CASE WHEN c.paid_at IS NOT NULL THEN
     CASE WHEN billing.purchase_posts(c) THEN p.gross ELSE c.gross END END,
   'creditedCents',coalesce(p.cents,0),'bonusCents',coalesce(g.cents,0),
   'bonusIncluded',coalesce((c.credit_snapshot->>'bonusIncluded')::boolean,false),
   'before',c.credit_snapshot->'before','after',c.credit_snapshot->'after',
   'refundedGrossCents',c.refunded_gross,'refundedNetCents',billing.refunded_net(c),
   'pendingCents',c.refund_cents,'dispute',c.dispute,
   'reversedBonusCents',coalesce((SELECT sum(CASE WHEN t.credit='reversed' THEN t.cents ELSE -t.cents END)
     FROM billing.ledger_transfer t WHERE t.organization_id=team AND t.grant_id=g.id
       AND (t.credit='reversed' OR t.debit='reversed')),0),
   'returnPath',c.return_path,'connectId',c.return_link,'celebrate',false)
 FROM billing.checkout c
 LEFT JOIN billing.ledger_event p ON p.organization_id=team AND p.beneficiary=who AND p.kind='paid' AND p.tranche=c.id
 LEFT JOIN billing.welcome_claim w ON w.organization_id=team AND w.beneficiary=who AND w.checkout_id=c.id
 LEFT JOIN billing.ledger_event g ON g.organization_id=team AND g.beneficiary=who AND g.kind='gift' AND g.id=w.second_grant
 WHERE c.id=cid AND c.organization_id=team AND c.beneficiary=who AND c.provider<>'sample');
END $$;

CREATE FUNCTION billing.claim_payment_celebration(team uuid,cid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.payment_access(team,false);
BEGIN
 UPDATE billing.checkout c SET celebrated_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE c.organization_id=team AND c.id=cid AND c.beneficiary=m.user_id AND c.mode='live'
   AND c.paid_at IS NOT NULL AND c.celebrated_at IS NULL AND c.credit_snapshot IS NOT NULL
   AND c.refunded_gross=0 AND billing.refunded_net(c)=0 AND c.refund_hold IS NULL AND c.dispute IN ('none','won')
   AND billing.payment_status(team,cid)->>'state'='paid';
 RETURN FOUND;
END $$;

-- Billing staff retain access to team invoices without seeing personal return data.
CREATE FUNCTION billing.payment_document(team uuid,cid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM billing.payment_access(team,false);
 RETURN (SELECT jsonb_build_object('paymentId',CASE WHEN c.seller<>'operator' THEN c.payment_id END,
   'accountId',c.account_id) FROM billing.checkout c WHERE c.organization_id=team AND c.id=cid AND c.provider<>'sample');
END $$;

REVOKE ALL ON FUNCTION billing.start_payment(uuid,uuid,integer,uuid,integer,boolean,text,uuid),
 billing.note_payment_state(uuid,integer,uuid,text),billing.claim_payment_celebration(uuid,uuid),
 billing.payment_document(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.start_payment(uuid,uuid,integer,uuid,integer,boolean,text,uuid),
 billing.claim_payment_celebration(uuid,uuid),billing.payment_document(uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.note_payment_state(uuid,integer,uuid,text) TO cf_worker;
