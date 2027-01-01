import { createHash } from 'node:crypto'
import { clickRates, expectedClicks } from '@crawlfoundry/contracts/keyword-insights'
import { strength } from './page-standing.ts'
import { formatOf, terms } from './page-subjects.ts'
import {
  rivalLimits,
  type Feature,
  type Pattern,
  type StudyPage as RatedPage,
  type StudyInput,
  type RivalKeyword,
  type Strategy,
  type Topic,
  type Versus,
} from '@crawlfoundry/contracts/competitor-study'

// Turns findings into at most seven strategies. Each one stands on pages that can be opened and on
// figures of the analysis. What the data does not support is left out, not weakened.

// Below this the own website hardly speaks about the subject.
export const nearEnough = 0.4
const actionable = new Set<Feature>([
  'answerFirst',
  'tables',
  'lists',
  'steps',
  'example',
  'images',
  'video',
  'code',
  'textLinks',
  'outLinks',
  'questionHeadings',
  'subheadings',
  'words',
  'paragraphWords',
  'ownData',
  'author',
  'dateShown',
  'ageDays',
  'faqMarkup',
])

const byVisits = (a: RatedPage, b: RatedPage) =>
  (strength(b) ?? -1) - (strength(a) ?? -1) || a.url.localeCompare(b.url)
const proof = (pages: readonly RatedPage[]) =>
  pages.slice(0, 5).map(({ url, title, visits, top10Terms }) => ({ url, title, visits, top10Terms }))
const sum = (pages: readonly RatedPage[]) =>
  Math.round(pages.reduce((total, page) => total + (strength(page) ?? 0), 0))
const labelOf = (page: RatedPage) => page.title.slice(0, 80) || page.topic
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'other'

// "error 404" and "404 error" are one search with one volume.
export function distinct(rows: readonly RivalKeyword[], rival: string) {
  const brand = terms(rival.split('.')[0]!)[0] ?? rival
  const kept = new Map<string, RivalKeyword>()
  for (const row of rows) {
    if (row.intent === 'navigational' || terms(row.phrase).includes(brand)) continue
    const key = row.phrase
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2)
      .sort()
      .join(' ')
    const other = kept.get(key)
    if (!other || (row.volume ?? 0) > (other.volume ?? 0)) kept.set(key, row)
  }
  return [...kept.values()].sort(
    (a, b) => (b.volume ?? 0) - (a.volume ?? 0) || a.phrase.localeCompare(b.phrase),
  )
}
// Places 10 and 5 for searches where the competitor proves that page one is within reach. The volume
// alone would promise thousands of visits for words whose results get hardly any clicks, so the
// estimate for the page of the competitor, moved to the same place, is the upper bound.
export function benefitOf(rows: readonly RivalKeyword[]): Strategy['benefit'] {
  const known = rows.filter((row) => row.volume !== null && row.position <= clickRates.length)
  if (!known.length) return null
  const clicks = ({ volume, visits, position }: RivalKeyword, place: number) =>
    Math.min(
      expectedClicks(volume, place)!,
      visits === null ? Infinity : (visits * clickRates[place - 1]!) / clickRates[position - 1]!,
    )
  const at = (place: number) => Math.round(known.reduce((sum, row) => sum + clicks(row, place), 0))
  return { from: at(10), to: at(5), keywords: known.length }
}
const effortOf = (pages: number): Strategy['effort'] =>
  pages <= 2 ? 'small' : pages <= 8 ? 'medium' : 'large'

export type Findings = {
  input: StudyInput
  pages: readonly RatedPage[]
  topics: readonly Topic[]
  patterns: readonly Pattern[]
  versus: readonly Versus[]
  key: (url: string) => string
}

function canReach(page: RatedPage | undefined, position: number) {
  return page && page.near >= nearEnough && (page.course === 'falling' || position > 7)
}

function relevant(input: StudyInput) {
  const offer = new Set(input.fitTerms.flatMap(terms))
  return (page: RatedPage) => {
    if (!offer.size) return true
    return terms(page.path + ' ' + page.title).some((term) => offer.has(term))
  }
}

export function strategiesOf({ input, pages, topics, patterns, versus, key }: Findings): Strategy[] {
  const fits = relevant(input)
  const listed = pages
    .filter(
      (page) =>
        page.article && fits(page) && page.standing !== 'unlisted' && page.standing !== 'unknown',
    )
    .sort(byVisits)
  const totals = (rows: RatedPage[]) => ({
    [input.basis === 'visits' ? 'visits' : 'top10Terms']: sum(rows),
  })
  const keywords = distinct(input.keywords, input.rival)
  const relevantByKey = new Map(listed.map((page) => [key(page.url), page]))
  const phrasesOf = (group: readonly RatedPage[]) => {
    const keys = new Set(group.map(({ url }) => key(url)))
    return keywords.filter(({ url }) => keys.has(key(url)))
  }
  const ownByUrl = new Map(input.ownPages.map((page) => [key(page.url), page]))
  const unseen = (url: string) => ownByUrl.get(key(url))?.keywords === 0

  const subjects = topics
    .filter((topic) => topic.id !== 'other' && topic.listed >= 3 && topic.strong > 0)
    .flatMap((topic): { strategy: Strategy; weight: number }[] => {
      const missing = listed.filter(
        (page) => page.topic === topic.id && (!page.ownUrl || page.ownShared) && page.near >= nearEnough,
      )
      if (missing.length < 2 || !missing.some((page) => page.standing === 'strong')) return []
      const rows = phrasesOf(missing)
      const visits = sum(missing)
      return [
        {
          strategy: {
            id: 'topic:' + createHash('sha256').update(topic.id).digest('hex').slice(0, 20),
            kind: 'topic',
            subject: topic.label,
            // A folder in which hardly any page works is no recipe.
            confidence:
              topic.strong >= 3 &&
              topic.chance !== null &&
              topic.chance <= 0.05 &&
              topic.found > topic.foundElsewhere!
                ? 'solid'
                : 'hint',
            evidence: proof(missing),
            figures: {
              pages: topic.pages,
              listed: topic.listed,
              strong: topic.strong,
              missing: missing.length,
              ...totals(missing),
            },
            target: null,
            ownPages: [
              ...new Set(
                listed.filter((page) => page.topic === topic.id).flatMap(({ ownUrl }) => ownUrl ?? []),
              ),
            ].slice(0, 5),
            benefit: benefitOf(rows),
            effort: effortOf(missing.length),
            phrases: rows.slice(0, 5).map(({ phrase }) => phrase),
          },
          weight: visits * (missing.reduce((total, page) => total + page.near, 0) / missing.length),
        },
      ]
    })
    .sort((a, b) => b.weight - a.weight)
    .map(({ strategy }) => strategy)

  const covered = listed.filter(
    (page) => page.standing === 'strong' && page.ownUrl && !page.ownShared && unseen(page.ownUrl),
  )
  const strengthen: Strategy[] = covered.length
    ? [
        {
          id: 'strengthen:covered',
          kind: 'strengthen',
          subject: topics.find(({ id }) => id === covered[0]!.topic)?.label || labelOf(covered[0]!),
          confidence: covered.length >= 3 ? 'solid' : 'hint',
          evidence: proof(covered),
          figures: { pages: covered.length, ...totals(covered) },
          target: covered[0]!.ownUrl,
          ownPages: [...new Set(covered.map(({ ownUrl }) => ownUrl!))].slice(0, 5),
          benefit: benefitOf(phrasesOf(covered)),
          effort: effortOf(covered.length),
          phrases: phrasesOf(covered)
            .slice(0, 5)
            .map(({ phrase }) => phrase),
        },
      ]
    : []

  const compared = new Map(versus.map((row) => [row.feature, row]))
  const byUrl = new Map(listed.map((page) => [page.url, page]))
  const features = patterns
    .filter(({ feature, level }) => (level === 'solid' || level === 'hint') && actionable.has(feature))
    // More of it only helps where the own website has less. An unmeasured own value asks for a look.
    .filter(({ feature, effect }) => {
      const lower = feature === 'ageDays' || feature === 'paragraphWords'
      if (effect === null || (lower ? effect >= 0 : effect <= 0)) return false
      const row = compared.get(feature)
      if (!row || row.verdict === 'unknown') return true
      return row.verdict === 'behind' && Math.sign(row.strong! - row.own!) === Math.sign(effect)
    })
    .map(({ feature, level, strong, weak, examples }): Strategy => {
      const own = compared.get(feature)?.own ?? null
      // A model about a subject of the own website shows more than a stronger one about another.
      const shown = examples
        .flatMap((url) => byUrl.get(url) ?? [])
        .sort((a, b) => Number(b.near >= nearEnough) - Number(a.near >= nearEnough))
      const mine = input.ownPages
        .filter((page) => page.features[feature] !== null)
        .filter((page) =>
          strong!.value >= weak!.value
            ? Number(page.features[feature]) < strong!.value
            : Number(page.features[feature]) > strong!.value,
        )
        .filter((page) => listed.some(({ ownUrl }) => ownUrl === page.url))
        .map(({ url }) => url)
      return {
        id: 'feature:' + slug(feature),
        kind: 'feature',
        subject: feature,
        confidence: level === 'solid' && own !== null ? 'solid' : 'hint',
        evidence: proof(shown),
        figures: {
          strong: strong!.value,
          weak: weak!.value,
          strongPages: strong!.pages,
          weakPages: weak!.pages,
          ...(own !== null && { own }),
        },
        target: mine[0] ?? null,
        ownPages: mine.slice(0, 5),
        // How much a single feature brings cannot be calculated from a connection.
        benefit: null,
        effort: feature === 'ownData' || feature === 'words' ? 'medium' : 'small',
        phrases: [],
      }
    })
    .filter(({ evidence }) => evidence.length > 0)

  const reachable = keywords.filter(
    ({ position, volume, difficulty, url }) =>
      position >= 4 &&
      (volume ?? 0) >= 50 &&
      difficulty !== null &&
      difficulty <= 35 &&
      canReach(relevantByKey.get(key(url)), position),
  )
  const attacks = new Set(reachable.map(({ url }) => key(url)))
  const open = listed.filter((page) => attacks.has(key(page.url)))
  const gain = benefitOf(reachable)
  // A handful of visits is not worth a task.
  const attack: Strategy[] =
    reachable.length >= 2 && open.length && (!gain || gain.to >= 10)
      ? [
          {
            id: 'attack:reachable',
            kind: 'attack',
            subject: topics.find(({ id }) => id === open[0]!.topic)?.label || labelOf(open[0]!),
            confidence: 'hint',
            evidence: proof(open),
            figures: {
              keywords: reachable.length,
              pages: open.length,
              difficulty: Math.round(Math.max(...reachable.map((row) => row.difficulty!))),
            },
            target: open.find(({ ownUrl }) => ownUrl)?.ownUrl ?? null,
            ownPages: [...new Set(open.flatMap(({ ownUrl }) => ownUrl ?? []))].slice(0, 5),
            benefit: gain,
            effort: effortOf(open.length),
            phrases: reachable.slice(0, 5).map(({ phrase }) => phrase),
          },
        ]
      : []

  const outside = pages
    .filter((page) => fits(page) && !page.article && page.path !== '/' && (page.visits ?? 0) >= 10)
    .sort(byVisits)
  const formats = [...Map.groupBy(outside, ({ url }) => formatOf(url))].flatMap(
    ([format, group]): Strategy[] =>
      format
        ? [
            {
              id: 'format:' + format,
              kind: 'format',
              subject: format,
              confidence: 'hint',
              evidence: proof(group),
              figures: { pages: group.length, visits: sum(group) },
              target: null,
              ownPages: [],
              benefit: benefitOf(phrasesOf(group)),
              effort: 'large',
              phrases: phrasesOf(group)
                .slice(0, 5)
                .map(({ phrase }) => phrase),
            },
          ]
        : [],
  )
  const candidates = [
    ...subjects.slice(0, 2),
    ...strengthen,
    ...features.slice(0, 2),
    ...attack,
    ...formats.slice(0, 1),
    ...subjects.slice(2),
    ...features.slice(2),
    ...formats.slice(1),
  ]
  const chosen = new Set<string>()
  return candidates
    .filter((idea) => {
      const topic = 'subject:' + idea.subject.toLowerCase()
      const target = idea.target && 'page:' + key(idea.target)
      if (!idea.evidence.length || chosen.has(topic) || (target && chosen.has(target))) return false
      chosen.add(topic)
      if (target) chosen.add(target)
      return true
    })
    .slice(0, rivalLimits.strategies)
}

export function avoidable(pages: readonly RatedPage[], input: StudyInput) {
  const fits = relevant(input)
  return pages
    .filter((p) => p.article && p.standing === 'strong' && !fits(p))
    .sort(byVisits)
    .slice(0, 5)
    .map(({ url }) => url)
}
