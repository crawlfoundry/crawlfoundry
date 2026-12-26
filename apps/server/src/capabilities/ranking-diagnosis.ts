import { instant } from '@crawlfoundry/contracts/agent/common'
import { DiagnoseInput, Diagnosis, sample } from '@crawlfoundry/contracts/agent/rankings'
import {
  assessment,
  counterText,
  counterTexts,
  diagnosisTexts,
  evidenceText,
  type RankingDiagnosis,
} from '@crawlfoundry/contracts/rankings'
import { agentContext } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { wrong } from './execute.ts'
import { place } from './measuring.ts'
import { link, named } from './ranking-query.ts'
import { capability } from './registry.ts'

// The reasons of a loss as sentences with their numbers and dates (ranking-evidence.ts), the same
// as in the view "Losses". Every reason stays a possibility: the answer names what speaks for it,
// what against and what nobody could see.

// The day and the count first, then how sure anyone can be.
function summary(found: RankingDiagnosis) {
  const { changeDate, detected, lost, compared } = found
  if (!changeDate) return assessment(found, 'en')
  const when = detected ? `The largest loss was found around ${changeDate}` : `Around ${changeDate}`
  return `${when}: ${lost} of ${compared} compared keywords lost places. ${assessment(found, 'en')}`
}
// Short enough for a program: only the days on which something was new.
function courseOf({ course }: RankingDiagnosis) {
  if (!course) return null
  const { from, to, points, rivals, titles, words, elements } = course
  const spot = (point: (typeof points)[number]) => place(point.position, point.depth)
  const moved = points.filter((point, i) => {
    const last = points[i - 1]
    return !last || last.position !== point.position
  })
  return {
    ...{ from, to },
    positions: moved.slice(-steps).map((point) => ({ day: point.day, position: spot(point) })),
    others: rivals.map(({ host, passed, before, after }) => ({ host, passed, before, after })),
    titles: titles.slice(-shown).map(({ value, from: firstSeen, to: lastSeen }) => ({
      title: value && value.slice(0, 200),
      ...{ firstSeen, lastSeen },
    })),
    words: words.slice(-shown).map(({ value, from: firstSeen, to: lastSeen }) => ({
      words: value,
      ...{ firstSeen, lastSeen },
    })),
    elements: elements && {
      always: elements.always,
      changes: elements.changes.slice(0, shown).map(({ type, shown, after, since }) => ({
        ...{ type, shown },
        ...{ notYetOn: after, seenOn: since },
      })),
    },
  }
}
const estimated =
  'What the two places usually bring at this search volume in a month, estimated and not measured.'
const steps = 40
const shown = 10

export const diagnosis = capability({
  id: 'rankings.diagnosis',
  right: 'read',
  title: { de: 'Ursache eines Rückgangs eingrenzen', en: 'Find what may explain a loss' },
  text: {
    de: 'Vergleicht Messungen, Website-Prüfungen, Ergebnisseiten und Search Console um einen Tag herum. Nennt mögliche Gründe mit Belegen und Datum, was dagegen spricht, fehlende Daten und den nächsten Schritt. Kostet nichts.',
    en: 'Compares measurements, site checks, result pages and Search Console around a day. Answers with possible reasons and their dated evidence, what speaks against a reason, missing data and the next step. Give a keyword or a page. Leave out changeDate to find the largest loss of the last 90 days. It never proves a cause, so present reasons as possibilities. Free of charge.',
  },
  input: DiagnoseInput,
  output: Diagnosis,
  rest: { method: 'GET', path: '/rankings/diagnosis' },
  untrusted: [
    ...['keywords', 'reasons.evidence', 'against.evidence'],
    ...['course.others', 'course.titles', 'pagesAhead.missingTopics'],
  ],
  example: { keywordId: sample.keyword },
  async run(call, { phrase, keywordId, url, changeDate, from, to, days }) {
    const { db, actor, site } = call
    const [first, second] = Object.entries({ phrase, keywordId, url }).flatMap(([name, value]) =>
      value === undefined ? [] : [name],
    )
    if (!first) throw wrong('phrase', 'required')
    if (second) throw wrong(second, 'custom')
    if (from && changeDate) throw wrong('changeDate', 'custom')
    if (!from !== !to) throw wrong(from ? 'to' : 'from', 'required')
    if (from && to && from > to) throw wrong('to', 'too_small')
    const found = await rankingService(db).diagnosis(actor, site.id, {
      ...(phrase && { phrase }),
      ...(keywordId && { keywordId: await named(call, keywordId) }),
      ...(url && { url }),
      ...(changeDate && { changeDate }),
      ...(from && { from, to }),
      ...(days && { days }),
    })
    const withheld = await agentContext.withheldKeywordData(db, actor, site.id)
    const seen = (value: RankingDiagnosis['keywords'][number]['before']) =>
      value && { day: value.day, position: place(value.position, value.depth), url: value.url }
    const noPair =
      found.gaps.includes('noMeasurementBefore') || found.gaps.includes('noMeasurementAfter')
    const next = found.next as keyof typeof diagnosisTexts | null
    const measure = diagnosisTexts.noMeasurementAfter.en.step
    return {
      data: {
        changeDate: found.changeDate,
        detected: noPair ? null : found.detected,
        summary: noPair ? 'There are not enough measurements to compare.' : summary(found),
        keywords: found.keywords.slice(0, shown).map(({ id, phrase, before, after }) => ({
          ...{ id, phrase },
          ...{ before: seen(before), after: seen(after) },
        })),
        compared: found.compared,
        lost: noPair ? null : found.lost,
        reasons: found.signals.map((signal) => {
          const { reason, step } = diagnosisTexts[signal.cause].en
          const { cause, strength } = signal
          return {
            cause,
            strength,
            meaning: reason,
            evidence: evidenceText(signal, 'en'),
            nextStep: step,
          }
        }),
        against: found.against.map((counter) => ({
          fact: counter.fact,
          meaning: counterTexts[counter.fact].en,
          evidence: counterText(counter, 'en'),
        })),
        gaps: found.gaps.map((gap) => {
          const { reason, step } = diagnosisTexts[gap].en
          return { gap, meaning: reason, nextStep: gap === 'noMeasurementBefore' ? measure : step }
        }),
        searchConsole: found.search,
        nextStep: noPair ? measure : next && diagnosisTexts[next].en.step,
        course: courseOf(found),
        estimatedVisits: found.estimate && {
          volume: found.estimate.volume,
          before: Math.round(found.estimate.before),
          after: Math.round(found.estimate.after),
          note: estimated + (found.search ? ' searchConsole has the measured clicks.' : ''),
        },
        pagesAhead: found.ahead && {
          state: found.ahead.state,
          comparedAt: instant(found.ahead.startedAt),
          pages: found.ahead.pages,
          measures: found.ahead.measures,
          missingTopics: found.ahead.topics,
        },
      },
      source: 'mixed',
      missing: withheld.includes('serp')
        ? [{ fields: ['keywords', 'reasons'], reason: 'not_shared' }]
        : noPair
          ? [{ fields: ['detected', 'lost'], reason: 'no_comparison' }]
          : [],
      link,
    }
  },
})
