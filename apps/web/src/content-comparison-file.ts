import { placeStateOf, type ComparisonView } from '@crawlfoundry/contracts/content-comparison'
import { nameOf } from './content-comparison-buy.tsx'
import { googleOf, isPage, levelOf, quoteOf } from './content-comparison-data.ts'
import { exportRows } from './delimited.ts'
import type { Translate } from './messages.ts'

// Every question with every source and its passage, one row each.
export function exportComparison(t: Translate, { number, phrase, result }: ComparisonView) {
  if (!result) return
  const head = [
    t('cvPhrase'),
    t('cvFileQuestion'),
    t('cvFileSource'),
    t('cvFileAddress'),
    t('cvFilePlace'),
    t('cvFileLevel'),
    t('cvFileAnswer'),
  ]
  const placeOf = (place: number | null) => {
    const state = placeStateOf(place, googleOf(result))
    return state === 'ranked' ? place : t(`cvPlace_${state}`)
  }
  const rows = result.topics.flatMap((topic) =>
    result.sources.map((source) => [
      phrase,
      topic.question,
      isPage(source) ? source.host : nameOf(t, source.provider),
      isPage(source) ? source.url : null,
      isPage(source) ? placeOf(source.place) : null,
      t(`cvLevel_${levelOf(topic, source.id)}`),
      quoteOf(topic, source.id)?.text ?? null,
    ]),
  )
  exportRows('content-' + number, [head, ...rows])
}
