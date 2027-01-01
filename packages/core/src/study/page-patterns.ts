import { compareGroups, corrected, mean, median } from './page-statistics.ts'
import {
  featureNames,
  isMark,
  type Feature,
  type Pattern,
  type RatedPage,
  type Versus,
  type OwnPage,
} from '@crawlfoundry/contracts/competitor-study'

// What strong pages of one website have that its weak pages lack. Same website, same area: the
// strength of the domain is the same on both sides. It stays a connection, never a cause.

export const minimum = { group: 12, solid: 20, topic: 3 } as const
const valueOf = (page: Pick<RatedPage, 'features'>, feature: Feature) => {
  const value = page.features?.[feature]
  return value == null ? null : Number(value)
}
const valuesOf = (pages: readonly Pick<RatedPage, 'features'>[], feature: Feature) =>
  pages.map((page) => valueOf(page, feature)).filter((value) => value !== null)
const summary = (values: readonly number[], feature: Feature) =>
  Math.round((isMark(feature) ? mean(values)! : median(values)!) * 1000) / 1000

export function patternsOf(pages: readonly RatedPage[], own: readonly OwnPage[]): Pattern[] {
  const read = pages.filter((page) => page.article && page.features)
  const strong = read.filter((page) => page.standing === 'strong')
  const weak = read.filter((page) => page.standing === 'weak')
  // The second look: share of keywords on the first page. It does not depend on how often
  // something is searched for.
  const ranked = read
    .filter(
      (page) => page.top10Share !== null && page.standing !== 'unlisted' && page.standing !== 'unknown',
    )
    .sort((a, b) => b.top10Share! - a.top10Share!)
  const third = Math.floor(ranked.length / 3)

  const side = (rows: readonly Pick<RatedPage, 'features'>[], feature: Feature) => {
    const values = valuesOf(rows, feature)
    return values.length ? { pages: values.length, value: summary(values, feature) } : null
  }
  const cross = read.filter((page) => page.standing === 'unlisted')
  const mine = own.filter((page) => page.article)
  const compared = featureNames.map((feature) => {
    const [a, b] = [valuesOf(strong, feature), valuesOf(weak, feature)]
    const enough = a.length >= minimum.group && b.length >= minimum.group
    return { feature, a, b, enough, result: enough ? compareGroups(a, b) : null }
  })
  const chances = corrected(compared.map(({ result }) => result?.chance ?? null))
  return compared
    .map(({ feature, a, b, enough, result }, index): Pattern => {
      const chance = chances[index]!
      const extra = { own: side(mine, feature), unlisted: side(cross, feature) }
      if (!enough || !result || chance === null)
        return {
          ...extra,
          feature,
          level: 'few',
          strong: a.length ? { pages: a.length, value: summary(a, feature) } : null,
          weak: b.length ? { pages: b.length, value: summary(b, feature) } : null,
          effect: null,
          chance: null,
          topics: { same: 0, tested: 0 },
          ranks: null,
          examples: [],
        }
      const effect = result.effect
      const topics = { same: 0, tested: 0 }
      for (const group of Map.groupBy([...strong, ...weak], ({ topic }) => topic).values()) {
        if (group[0]?.topic === 'other') continue
        const x = valuesOf(
          group.filter((page) => page.standing === 'strong'),
          feature,
        )
        const y = valuesOf(
          group.filter((page) => page.standing === 'weak'),
          feature,
        )
        if (Math.min(x.length, y.length) < minimum.topic) continue
        const inside = compareGroups(x, y)!
        topics.tested++
        if (inside.effect * effect > 0) topics.same++
      }
      const high = valuesOf(
        ranked.filter((p) => p.top10Share! > ranked[third]!.top10Share!),
        feature,
      )
      const low = valuesOf(
        ranked.filter((p) => p.top10Share! < ranked[ranked.length - third - 1]!.top10Share!),
        feature,
      )
      const byRank = Math.min(high.length, low.length) >= minimum.group ? compareGroups(high, low) : null
      const size = Math.abs(effect)
      const solid = chance <= 0.05 && size >= 0.33 && Math.min(a.length, b.length) >= minimum.solid
      const level = solid ? 'solid' : chance <= 0.2 && size >= 0.2 ? 'hint' : 'none'
      const typical = strong
        .filter((page) => {
          const value = valueOf(page, feature)
          return (
            value !== null &&
            (isMark(feature)
              ? (value === 1) === effect > 0
              : effect > 0
                ? value >= median(a)!
                : value <= median(a)!)
          )
        })
        .sort((x, y) => (y.visits ?? 0) - (x.visits ?? 0))
      return {
        ...extra,
        feature,
        level,
        strong: { pages: a.length, value: summary(a, feature) },
        weak: { pages: b.length, value: summary(b, feature) },
        effect: Math.round(effect * 1000) / 1000,
        chance: Math.round(chance * 10_000) / 10_000,
        topics,
        ranks: byRank ? byRank.effect * effect > 0 && Math.abs(byRank.effect) >= 0.15 : null,
        examples: typical.slice(0, 3).map(({ url }) => url),
      }
    })
    .sort((a, b) => order[a.level] - order[b.level] || Math.abs(b.effect ?? 0) - Math.abs(a.effect ?? 0))
}
const order = { solid: 0, hint: 1, none: 2, few: 3 } as const

// The own articles beside those of the competitor. even: within a fifth, or ten points for a mark.
export function versusOf(pages: readonly RatedPage[], own: readonly OwnPage[]): Versus[] {
  const read = pages.filter(
    (p) => p.article && p.features && p.standing !== 'unlisted' && p.standing !== 'unknown',
  )
  const strong = read.filter((page) => page.standing === 'strong')
  return featureNames.flatMap((feature): Versus[] => {
    const rival = valuesOf(read, feature)
    if (rival.length < minimum.group) return []
    const [best, mine] = [
      valuesOf(strong, feature),
      valuesOf(
        own.filter((page) => page.article),
        feature,
      ),
    ]
    const value = summary(rival, feature)
    const measure = best.length >= minimum.group ? summary(best, feature) : value
    const ownValue = mine.length >= 5 ? summary(mine, feature) : null
    const slack = isMark(feature) ? 0.1 : Math.max(Math.abs(measure) * 0.2, 0.5)
    const less = lowerIsBetter.has(feature) ? -1 : 1
    const lead = ownValue === null ? 0 : (ownValue - measure) * less
    return [
      {
        feature,
        rival: value,
        strong: best.length >= minimum.group ? measure : null,
        own: ownValue,
        verdict:
          ownValue === null
            ? 'unknown'
            : Math.abs(lead) <= slack
              ? 'even'
              : lead > 0
                ? 'ahead'
                : 'behind',
      },
    ]
  })
}
// For these a lower value is the better one.
const lowerIsBetter = new Set<Feature>(['ageDays', 'paragraphWords', 'depth', 'titleChars'])
