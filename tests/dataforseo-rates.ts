const paid = (base: number, row?: number) => ({
  priority_normal: [
    { cost: base, cost_type: 'per_request' },
    ...(row === undefined ? [] : [{ cost: row, cost_type: 'per_result' }]),
  ],
})
export function priceReply(balance = 10) {
  const labs = { live: paid(0.012, 0.00012) }
  const links = { live: paid(0.024, 0.000036) }
  const price = {
    dataforseo_labs: {
      ranked_keywords: labs,
      keyword_overview: labs,
      domain_rank_overview: labs,
      historical_rank_overview: { live: paid(0.12, 0.0012) },
      historical_serps: { live: paid(0, 0.00012) },
      relevant_pages: labs,
      competitors_domain: labs,
      domain_intersection: labs,
      related_keywords: labs,
      keyword_suggestions: labs,
      keyword_ideas: labs,
      bulk_traffic_estimation: labs,
      historical_search_volume: labs,
    },
    backlinks: {
      backlinks: links,
      summary: links,
      anchors: links,
      referring_domains: links,
      domain_pages: links,
      timeseries_summary: links,
      bulk_ranks: links,
      bulk_referring_domains: links,
      bulk_backlinks: links,
      bulk_spam_score: links,
    },
    business_data: {
      google: {
        my_business_info: { live: paid(0.0054) },
        reviews: {
          task_post: { ...paid(0.00075), priority_high: paid(0.0015).priority_normal },
          tasks_ready: paid(0),
          task_get: paid(0),
        },
      },
    },
    serp: { task_post: paid(0.0006), task_get: { advanced: paid(0) }, live: { advanced: paid(0.002) } },
  }
  return JSON.stringify({
    cost: 0,
    status_code: 20000,
    tasks: [{ cost: 0, status_code: 20000, result: [{ money: { balance }, price }] }],
  }).replace('0.000036', '3.6e-5')
}
