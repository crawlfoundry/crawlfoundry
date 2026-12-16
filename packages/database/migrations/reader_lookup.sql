-- Fast revocation and active credential lookup, including CLI-created grants.
CREATE INDEX active_reader_lookup ON app.access_grant(workspace_id,user_id,expires_at DESC) WHERE NOT revoked;
