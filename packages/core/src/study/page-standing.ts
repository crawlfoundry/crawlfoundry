import { pageKey, pathOf } from '@crawlfoundry/contracts/domain-view'
import type {
  Course,
  RatedPage,
  StudyInput,
  StudyPage,
  RivalPage,
  Topic,
} from '@crawlfoundry/contracts/competitor-study'
import { articleArea, inArea, matcher, label, topicId, topicLabel, topicsOf } from './page-subjects.ts'
import { compareGroups, corrected, signChance } from './page-statistics.ts'

export function courseOf({ risen, fallen }: Pick<RivalPage, 'risen' | 'fallen'>): Course {
  if (risen === null || fallen === null || risen + fallen < 6) return 'unknown'
  if (signChance(risen, fallen) > 0.1) return 'steady'
  return risen > fallen ? 'rising' : 'falling'
}

export function strength(row: Pick<StudyPage, 'visits' | 'basis' | 'top10Terms'>) {
  if (row.basis === 'visits') return row.visits
  return row.basis === 'top10' ? row.top10Terms : null
}

// One observation per destination. Keep the whole strongest row, never sum estimates.
function destinations(input: StudyInput) {
  const aliases = new Map(input.read.map((p) => [pageKey(p.url), p.finalUrl]))
  const present = (url: string) => {
    const seen = new Set<string>()
    while (aliases.has(pageKey(url)) && !seen.has(pageKey(url))) {
      seen.add(pageKey(url))
      url = aliases.get(pageKey(url))!
    }
    return url
  }
  const read = new Map(input.read.map((p) => [pageKey(present(p.finalUrl)), p]))
  const listed = new Map<string, RivalPage>()
  const facts = (url: string) => input.pageFacts[pageKey(url)] ?? input.pageFacts[pageKey(present(url))]
  const score = (row: RivalPage) =>
    strength({
      visits: row.visits,
      basis: input.basis,
      top10Terms: facts(row.url)?.top10Terms ?? null,
    }) ?? -1
  for (const row of input.pages) {
    const key = pageKey(present(row.url))
    const prior = listed.get(key)
    if (!prior || score(row) > score(prior)) listed.set(key, row)
  }
  return { present, read, listed, facts }
}

function thirds(pages: StudyPage[]) {
  const measured = pages
    .filter((p) => p.article && p.standing !== 'unlisted' && strength(p) !== null)
    .sort((a, b) => strength(b)! - strength(a)!)
  if (measured.length < 6) return
  const n = Math.floor(measured.length / 3)
  const high = strength(measured[n]!)!
  const low = strength(measured[measured.length - n - 1]!)!
  for (const row of measured) {
    const value = strength(row)!
    row.standing = value > high ? 'strong' : value < low ? 'weak' : 'middle'
  }
}

function change(current: number | null, old: StudyPage | undefined, basis: StudyPage['basis']) {
  const previous =
    current !== null && old?.basis === basis && old.standing !== 'unlisted' ? strength(old) : null
  const delta = current === null || previous === null ? null : current - previous
  const course: Course =
    delta === null ? 'unknown' : delta > 0 ? 'rising' : delta < 0 ? 'falling' : 'steady'
  return { previous, delta, course }
}

export function ratedPages(input: StudyInput, previous: StudyPage[]) {
  const { present, read, listed, facts } = destinations(input)
  const area = articleArea([...listed.values()].map(({ url }) => ({ url: present(url) })))
  const earlier = new Map(previous.map((p) => [pageKey(present(p.url)), p]))
  const known = new Map<string, string>()
  for (const { url } of [...input.sitemap, ...listed.values(), ...read.values()]) {
    const address = present(url)
    if (inArea(address, area)) known.set(pageKey(address), address)
  }
  const folders = topicsOf([...known.values()], area)
  const folderOf = (url: string) => folders.get(known.get(pageKey(url)) ?? '') ?? ''
  const match = matcher(input.ownPages, area)
  const rate = (key: string): StudyPage => {
    const page = read.get(key)
    const row = listed.get(key)
    const url = row?.url ?? page!.url
    const address = present(url)
    const article = inArea(address, area)
    const title = page?.title ?? label(pathOf(address).split('/').filter(Boolean).at(-1) ?? '')
    const own = match(address, title)
    const detail = facts(url)
    const basis = input.basis
    const visits = basis === 'visits' ? (row?.visits ?? null) : null
    const top10Terms = detail?.top10Terms ?? null
    const current = row ? strength({ visits, top10Terms, basis }) : null
    return {
      url: address,
      path: pathOf(address),
      title,
      article,
      topic: article ? topicId(folderOf(address)) : 'outside',
      standing: row ? 'unknown' : 'unlisted',
      visits,
      keywords: row?.keywords ?? null,
      top10Share: row?.keywords && row.top10 !== null ? Math.min(1, row.top10 / row.keywords) : null,
      risen: row?.risen ?? null,
      fallen: row?.fallen ?? null,
      ...change(current, earlier.get(key), basis),
      keywordTrend: row ? courseOf(row) : 'unknown',
      near: Math.round(own.near * 100) / 100,
      ownUrl: own.url,
      ownShared: false,
      features: page?.features ?? null,
      basis,
      top10Terms,
      links: detail?.links ?? null,
      sourceKeys: detail?.sourceKeys ?? [],
      quote: detail?.quote && detail.quote.length + title.length <= 160 ? detail.quote : null,
    }
  }
  const pages = Array.from(new Set([...listed.keys(), ...read.keys()]), rate)
  thirds(pages)
  const used = new Map<string, number>()
  for (const { ownUrl, article } of pages)
    if (ownUrl && article) used.set(ownUrl, (used.get(ownUrl) ?? 0) + 1)
  for (const page of pages) page.ownShared = page.ownUrl !== null && (used.get(page.ownUrl) ?? 0) > 2
  return { area, pages, topics: topicsFrom(pages, [...known.values()].map(folderOf)), present }
}

function topicsFrom(pages: readonly StudyPage[], folders: readonly string[]): Topic[] {
  const names = new Map(folders.map((folder) => [topicId(folder), folder]))
  const sizes = new Map<string, number>()
  for (const folder of folders) sizes.set(topicId(folder), (sizes.get(topicId(folder)) ?? 0) + 1)
  const total = { pages: 0, listed: 0 }
  const topics = [
    ...Map.groupBy(
      pages.filter((page) => page.article),
      ({ topic }) => topic,
    ),
  ]
    .map(([id, group]) => {
      const listed = group.filter((page) => page.standing !== 'unlisted')
      const count = (test: (page: RatedPage) => boolean) => listed.filter(test).length
      const size = Math.max(sizes.get(id) ?? 0, group.length)
      total.pages += size
      total.listed += listed.length
      return {
        id,
        label: topicLabel(names.get(id) ?? ''),
        pages: size,
        listed: listed.length,
        strong: count((page) => page.standing === 'strong'),
        visits:
          listed.length && listed.every((p) => p.visits !== null)
            ? Math.round(listed.reduce((sum, page) => sum + page.visits!, 0))
            : null,
        examples: listed
          .filter((p) => strength(p) !== null)
          .sort((a, b) => strength(b)! - strength(a)!)
          .slice(0, 3)
          .map((p) => p.url),
        rising: count((page) => page.course === 'rising'),
        falling: count((page) => page.course === 'falling'),
        covered: count((page) => page.ownUrl !== null && !page.ownShared),
        near: Math.round((group.reduce((sum, page) => sum + page.near, 0) / group.length) * 100) / 100,
      }
    })
    .sort(
      (a, b) => (b.visits ?? -1) - (a.visits ?? -1) || b.strong - a.strong || a.id.localeCompare(b.id),
    )
  // Topics without a single page on the list still belong to the rest.
  total.pages = Math.max(total.pages, folders.length)
  const marks = (yes: number, all: number) => Array.from({ length: all }, (_, i) => (i < yes ? 1 : 0))
  const chances = corrected(
    topics.map(({ listed, pages: size }) =>
      size >= 8 && total.pages - size >= 8
        ? compareGroups(marks(listed, size), marks(total.listed - listed, total.pages - size))!.chance
        : null,
    ),
  )
  const share = (value: number) => Math.round(value * 1000) / 1000
  return topics.map((topic, i) => ({
    ...topic,
    found: share(topic.listed / topic.pages),
    foundElsewhere:
      total.pages > topic.pages
        ? share((total.listed - topic.listed) / (total.pages - topic.pages))
        : null,
    chance: chances[i] == null ? null : Math.round(chances[i] * 10_000) / 10_000,
  }))
}
