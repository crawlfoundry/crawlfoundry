import type { AnswerResults } from '@crawlfoundry/contracts/visibility-export'

// One line for each assistant over the measured days. A day without an answer is a gap, never a zero.
export function modelTrends(
  { days, day, trends }: Pick<AnswerResults, 'days' | 'day' | 'trends'>,
  metric: 'mentioned' | 'cited',
) {
  const shown = days.filter((date) => !day || date <= day).toReversed()
  return trends.map(({ model, points }) => ({
    label: model,
    points: shown.map((date) => {
      const point = points.find((row) => row.day === date)
      return { date, value: point ? Math.round((100 * point[metric]) / point.answers) : null }
    }),
  }))
}
