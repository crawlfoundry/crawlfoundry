-- Latest point per keyword, including unknown and legacy results.
-- @online
CREATE INDEX rank_point_latest_features ON data.rank_point
 (workspace_id,keyword_id,day DESC,observed_at DESC,profile DESC)
 INCLUDE (depth,serp,ai,snippet,local);
