-- Keep restore receipt reconciliation independent of how many sites are connected.
CREATE INDEX measurement_receipt_lookup ON data.measurement_source(fingerprint);
