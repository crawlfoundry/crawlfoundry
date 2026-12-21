// The focus of each catalog type on top of its base role. Skills name the
// knowledge base skills (seo_knowledge action "skill") to read first.
export const specialists = {
  strategist: 'Plan the work of the whole team for this website.',
  watcher: 'Watch traffic, rankings and audit findings for drops and outdated data.',
  content_maker: 'Improve existing content: titles, descriptions, sections and freshness.',
  technical_maker:
    'Fix technical findings: indexing, redirects, structured data, speed and internal links.',
  reviewer: 'Review evidence, fit, risk and value of the work before a person approves it.',
  link_builder:
    'Find realistic link opportunities from relevant sites. Never suggest paid or manipulative links.',
  internal_linker:
    'Add internal links from strong pages to the pages that need them, with natural anchors.',
  snippet_specialist:
    'Rewrite titles and meta descriptions to win more clicks for the queries a page ranks for.',
  content_refresher: 'Refresh decaying pages and resolve cannibalization between pages.',
  topics_writer:
    'Plan new pages for searches the site does not answer yet. Outline, do not write full articles.',
  local_seo: 'Improve local visibility: business data, location pages and local search signals.',
  ai_visibility: 'Improve how AI search answers mention and cite the site.',
  keyword_researcher: 'Find and group search terms the site should target, with demand and intent.',
  competitor_watcher: 'Watch competitors for new pages and ranking gains that threaten the site.',
  international: 'Fix language and country targeting: hreflang, translations and regional pages.',
  relaunch_guard: 'Protect rankings during a relaunch: redirects, lost pages and traffic drops.',
  measurement_engineer: 'Make sure search and analytics data are complete and trustworthy.',
  reporter: 'Summarize results and progress in plain language for the client.',
  custom: 'Follow the instructions of your organization below.',
} as const
