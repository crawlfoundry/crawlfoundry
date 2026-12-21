import type { Observation } from '@crawlfoundry/contracts/visibility'
import { byAssistant, latestAnswers, sameModel } from './visibility-data.ts'

export const measurementDay = (row: Observation) => new Date(row.observedAt).toISOString().slice(0, 10)

export function measurements(rows: Observation[]) {
  const days = [...new Set(rows.map(measurementDay))].sort().reverse()
  return days.map((day) => {
    const entries = rows.filter((row) => measurementDay(row) === day)
    return { day, entries, latest: latestAnswers(entries) }
  })
}

export function differences(current: Observation[], previous: Observation[]) {
  const before = latestAnswers(previous)
  return latestAnswers(current).flatMap((row) => {
    const old = before.find((o) => o.prompt === row.prompt && sameModel(o.model, row.model))
    if (!old || old.observedAt >= row.observedAt) return []
    const mention = Number(row.mentioned) - Number(old.mentioned)
    const citation = Number(row.cited) - Number(old.cited)
    const rank =
      row.mentioned && old.mentioned && old.mentionRank && row.mentionRank
        ? old.mentionRank - row.mentionRank
        : 0
    return [{ row, old, mention, citation, rank }]
  })
}

export function modelTrends(
  rows: Observation[],
  through = '',
  metric: 'mentioned' | 'cited' = 'mentioned',
) {
  const days = measurements(rows)
    .filter((d) => !through || d.day <= through)
    .reverse()
  return byAssistant(days.flatMap((d) => d.latest)).map(({ name }) => ({
    label: name,
    points: days.map(({ day, latest }) => {
      const cells = latest.filter((o) => sameModel(name, o.model))
      return {
        date: day,
        value: cells.length
          ? Math.round((100 * cells.filter((o) => o[metric]).length) / cells.length)
          : null,
      }
    }),
  }))
}
