-- A run states how far it reached: why it ended and whether link metrics can
-- be assessed (CrawlExtent in the run summary). Members, readers and tokens
-- with access to the run read the end reason and its count. Blocked example
-- paths and the request log stay behind data.crawl_timeline.
GRANT SELECT (crawl_mode, crawl_stop, crawl_throttled, crawl_blocked) ON data.audit TO cf_app;
