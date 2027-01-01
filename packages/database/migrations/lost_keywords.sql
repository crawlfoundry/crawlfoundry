ALTER TABLE data.domain_observation DROP CONSTRAINT domain_observation_bound;
ALTER TABLE data.domain_observation ADD CONSTRAINT domain_observation_bound CHECK (
   kind IN ('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport')
   AND module IN ('ranked','paid','lostKeywords','totals','history','pages','rivals','gap','linkTotals','anchors','referrers',
     'linkPages','linkHistory','linkDays','linkChanges','linkGap','links','lostLinks','bestLinks','sourceLinks',
     'targetKeywords','targetPages','targetReferrers','targetLinks')
   AND length(market_key) BETWEEN 1 AND 120 AND observed_day ~ '^\d{4}-\d{2}-\d{2}$'
   AND source IN ('purchase','library') AND length(label)<=64 AND rows>=0 AND (total IS NULL OR total>=0)
   AND (row_limit IS NULL OR row_limit>=0) AND orders>=0 AND charged_cents>=0
   AND (domains IS NULL OR cardinality(domains) BETWEEN 1 AND 10)) NOT VALID;
-- @online
ALTER TABLE data.domain_observation VALIDATE CONSTRAINT domain_observation_bound;
