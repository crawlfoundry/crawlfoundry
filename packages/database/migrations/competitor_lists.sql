-- One bounded slice of the latest visible organic list, including empty pages.
-- An absent or unusable hit cannot prove that a competitor does not rank.
CREATE FUNCTION data.competitor_rank_pages(w uuid,target text,market text,upto text,after_page integer)
RETURNS TABLE(id uuid,list uuid,day text,parts integer,whole boolean,items jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH pages AS MATERIALIZED (
   SELECT l.* FROM data.domain_lists(w,data.market_names(target),ARRAY['domainSnapshot'],upto) l
   WHERE l.module='ranked' AND l.market_key=market AND l.place=1
 ), newest AS (
   SELECT p.list,p.workspace_id FROM pages p
   ORDER BY p.list_day DESC,p.list_at DESC,(p.workspace_id=w) DESC,p.list,p.workspace_id LIMIT 1
 )
 SELECT p.document_id,p.list,p.list_day,p.parts,
   p.whole AND (p.total IS NULL OR p.stored>=p.total),data.domain_items(d.kind,d.body)
 FROM pages p JOIN newest USING (list,workspace_id)
 JOIN data.document d ON d.workspace_id=p.workspace_id AND d.id=p.document_id AND d.kind='domainSnapshot'
 WHERE after_page>=0 AND p.ordinal>after_page AND p.ordinal<=after_page+50
 ORDER BY p.ordinal
$$;
REVOKE ALL ON FUNCTION data.competitor_rank_pages(uuid,text,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.competitor_rank_pages(uuid,text,text,text,integer) TO cf_app;
