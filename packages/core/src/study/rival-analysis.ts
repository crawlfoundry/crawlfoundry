import {
  StudyInput,
  StudyPage,
  StudyResult,
  type StudySource,
  type Gap,
  type Strategy,
  type SitemapPage,
} from '@crawlfoundry/contracts/competitor-study'
import { pageKey } from '@crawlfoundry/contracts/domain-view'
import { patternsOf, versusOf } from './page-patterns.ts'
import { ratedPages, strength } from './page-standing.ts'
import { sitemapArticles } from './page-subjects.ts'
import { avoidable, distinct, strategiesOf } from './rival-strategies.ts'
import { fixedTemplate, filled, type Language } from './strategy-texts.ts'
import { strategyCheck, questionFor, type Asked } from './strategy-tasks.ts'

function bulkChanges(sitemap: readonly SitemapPage[]) {
  const days = Map.groupBy(
    sitemap.filter(({ changed }) => changed),
    ({ changed }) => changed,
  )
  const largest = Math.max(0, ...[...days.values()].map((group) => group.length))
  return sitemap.length >= 30 && largest > sitemap.length / 6
}

function winners(pages: StudyPage[], previous: StudyPage[], partial: boolean) {
  if (partial || !previous.length) return []
  const listed = (rows: StudyPage[]) => rows.filter((p) => p.standing !== 'unlisted')
  const now = listed(pages)
  const old = new Map(listed(previous).map((page) => [pageKey(page.url), page]))
  if (old.size !== now.length) return []
  const result: string[] = []
  for (const row of now) {
    const key = pageKey(row.url)
    const prior = old.get(key)
    if (
      !prior ||
      prior.article !== row.article ||
      prior.basis !== row.basis ||
      (strength(row) === null) !== (strength(prior) === null)
    )
      return []
    if (row.standing === 'strong' && (prior.standing === 'weak' || prior.standing === 'middle'))
      result.push(key)
  }
  return result
}

function concentration(rows: StudyPage[]) {
  if (!rows.length || rows.some((p) => p.visits === null)) return null
  const visits = rows.map((page) => page.visits!).sort((a, b) => b - a)
  const total = visits.reduce((sum, value) => sum + value, 0)
  let reached = 0
  return total ? visits.findIndex((value) => (reached += value) >= total * 0.8) + 1 : 0
}

export function evaluate(
  raw: StudyInput,
  previous: StudyPage[],
  sources: StudySource[],
  language: Language,
): { result: StudyResult; pages: StudyPage[] } {
  const input = StudyInput.parse(raw)
  const { area, pages, topics, present } = ratedPages(input, previous)
  const inSitemap = sitemapArticles(input.sitemap, area)
  const rebuilt = bulkChanges(inSitemap)
  const patterns = patternsOf(
    rebuilt
      ? pages.map((p) => ({ ...p, features: p.features && { ...p.features, ageDays: null } }))
      : pages,
    input.ownPages,
  )
  const versus = versusOf(pages, input.ownPages)
  const listed = pages.filter((page) => page.standing !== 'unlisted')
  const articles = listed.filter((page) => page.article)
  const keywordCounts = listed.flatMap(({ keywords }) => keywords ?? [])
  const partial =
    sources.some((s) => s.partial && ['pages', 'keywords', 'rankings'].includes(s.kind)) ||
    (input.listing.total !== null && input.pages.length < input.listing.total)
  const gaps: Record<Gap, boolean> = {
    partial_list: partial,
    pages_not_read: articles.some((page) => !page.features),
    no_sitemap: !input.sitemap.length,
    bulk_change_dates: rebuilt,
    no_publish_dates: !input.read.some((p) => p.published),
    no_page_history: !listed.some((p) => p.previous !== null),
    few_keywords: input.keywords.length < listed.length * 5,
    own_without_rankings: !input.ownPages.some(({ keywords }) => keywords !== null),
    own_features_partial: !versus.length || versus.some(({ verdict }) => verdict === 'unknown'),
  }
  const strategies = strategiesOf({
    input,
    pages,
    topics,
    patterns,
    versus,
    key: (url) => pageKey(present(url)),
  })
  const searches = distinct(input.keywords, input.rival)
  // The counterpart of the own page an idea begins with, else its first example.
  const askedOf = ({ target, ownPages, evidence }: Strategy): Asked => {
    const own = target ?? ownPages[0]
    const examples = evidence.flatMap(({ url }) => listed.find((page) => page.url === url) ?? [])
    const model =
      listed.find(({ ownUrl }) => own && ownUrl === own) ??
      examples.find(({ ownUrl }) => ownUrl) ??
      examples[0]
    const key = model && pageKey(present(model.url))
    return {
      phrase: searches.find(({ url }) => pageKey(present(url)) === key)?.phrase,
      topic: topics.find(({ id }) => id !== 'other' && id === model?.topic)?.label,
    }
  }
  const day = input.listing.day
  const result = StudyResult.parse({
    rival: input.rival,
    own: input.own,
    day,
    area,
    sources,
    previousId: null,
    newWinners: winners(pages, previous, partial),
    coverage: {
      listed: listed.length,
      total: input.listing.total,
      visitsListed:
        listed.length && listed.every((p) => p.visits !== null)
          ? Math.round(listed.reduce((sum, p) => sum + p.visits!, 0))
          : null,
      visitsTotal: input.basis === 'visits' ? input.listing.visits : null,
      articles: articles.length,
      read: pages.filter((p) => p.features).length,
      sitemapArticles: inSitemap.length,
      floor:
        partial && input.listing.byKeywords && keywordCounts.length === listed.length && listed.length
          ? Math.min(...keywordCounts)
          : null,
      fourFifths: concentration(articles),
      gaps: (Object.keys(gaps) as Gap[]).filter((gap) => gaps[gap]),
    },
    authority: input.authority,
    history: input.history,
    topics,
    patterns,
    versus,
    ideas: strategies.map((strategy) => ({
      ...strategy,
      ...filled(fixedTemplate(strategy, language), strategy, language),
      evidence: strategy.evidence.map((entry) => ({ ...entry, day })),
      check: strategyCheck(strategy.kind, language),
      question: questionFor(strategy, askedOf(strategy), language),
      wording: 'fixed',
      ref: null,
      packageId: null,
    })),
    avoid: avoidable(pages, input),
  })
  return { result, pages: StudyPage.array().parse(pages) }
}
