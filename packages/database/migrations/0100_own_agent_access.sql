ALTER TABLE jobs.agent_run
 ADD COLUMN proof_hash text,
 ADD COLUMN proof_generation integer,
 ADD CONSTRAINT agent_run_proof CHECK (
   (proof_hash IS NULL AND proof_generation IS NULL) OR
   (proof_hash IS NOT NULL AND proof_hash ~ '^[0-9a-f]{64}$'
     AND proof_generation IS NOT NULL AND proof_generation>0));
