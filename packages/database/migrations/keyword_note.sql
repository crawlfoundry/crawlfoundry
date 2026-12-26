-- One note per keyword, free text beside topic, priority and target page.
ALTER TABLE data.keyword ADD COLUMN note text,
 ADD CONSTRAINT keyword_note_bound CHECK (note IS NULL OR (length(note) BETWEEN 1 AND 2000
   AND note=btrim(note) AND note !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'));
GRANT UPDATE(note) ON data.keyword TO cf_app;
