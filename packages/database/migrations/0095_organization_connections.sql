-- The credential stays on the numbered connection. Its first customer anchors the
-- existing foreign key only. Every website belongs to a separate customer grant.
ALTER TABLE app.access_grant
 ADD COLUMN parent_id uuid, ADD COLUMN selection text,
 ADD CONSTRAINT grant_creator UNIQUE(id,organization_id,user_id),
 ADD CONSTRAINT grant_parent FOREIGN KEY(parent_id,organization_id,user_id)
   REFERENCES app.access_grant(id,organization_id,user_id) ON DELETE CASCADE,
 ADD CONSTRAINT connection_child UNIQUE(parent_id,customer_id),
 ADD CONSTRAINT grant_selection CHECK (
   (parent_id IS NULL OR (selection IS NULL AND customer_id IS NOT NULL)) AND
   (selection IS NULL OR (customer_id IS NOT NULL AND selection IN ('selected','allCurrent','allIncludingFuture'))));
-- The checks of a sign-in compare this text. Without an index each call reads every grant.
CREATE INDEX access_grant_binding ON app.access_grant(('grant:'||id::text));
-- A connection with future access keeps its budget while it reaches no website.
ALTER TABLE app.grant_mandate DROP CONSTRAINT grant_mandate_sites;
