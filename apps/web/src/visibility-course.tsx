import { TimeChart } from '@crawlfoundry/ui'
import { pointLabel } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { brandOf, byShare, pointKeys, zone, type Names } from './visibility-figures.ts'
import { share, speakerKey, speakerName, type Speaker } from './visibility-parts.tsx'

type Brand = { domain: string; own: boolean; mentionedPercent: number | null }

// How often each brand is named, measurement by measurement. The names stand beside the lines in
// the order they end in.
export function BrandCourse({
  title,
  names,
  points,
  brands,
}: {
  title: string
  names: Names
  points: readonly {
    at: number
    brands: readonly Brand[]
    questionsChanged?: boolean | null
    assistantsChanged?: boolean | null
    assistants?: readonly Speaker[]
  }[]
  brands: readonly Brand[]
}) {
  const { locale, t } = usePage()
  const keys = pointKeys(points)
  const byDay = new Map<string, string>()
  points.forEach((point, index) => {
    const changes: string[] = []
    if (point.questionsChanged) changes.push(t('kvQuestionsChanged'))
    if (point.assistantsChanged) changes.push(t('kvAssistantsChanged'))
    for (const speaker of point.assistants ?? []) {
      const earlier = points[index - 1]?.assistants?.find(
        (row) => speakerKey(row) === speakerKey(speaker),
      )
      if (earlier && earlier.model !== speaker.model)
        changes.push(t('kvModelChanged', { name: speakerName(speaker) }))
    }
    if (changes.length) byDay.set(keys[index]!, changes.join(' · '))
  })
  const known = names.filter((row) => row.own || row.name)
  const line = ({ domain, own }: Pick<Brand, 'domain' | 'own'>) => ({
    label: brandOf(names, domain, own).name,
    points: points.map((point, i) => ({
      date: keys[i] ?? '',
      value:
        point.brands.find((row) => row.domain === domain && row.own === own)?.mentionedPercent ?? null,
    })),
  })
  const own = known.find((row) => row.own)
  if (!own) return null
  return (
    <div className="kv-course">
      <TimeChart
        title={title}
        source="ai"
        height={236}
        legend={false}
        series={line(own)}
        events={{ label: t('kvChanges'), byDay }}
        others={names.filter((row) => !row.own).map((row) => line(row))}
        display={(value) => share(value, locale)}
        tick={(key) => pointLabel(key, locale, zone(), false)}
        date={(key) => pointLabel(key, locale, zone())}
      />
      <ul className="kv-ends" aria-hidden="true">
        {byShare(brands.filter((row) => brandOf(names, row.domain, row.own).known || row.own)).map(
          (row) => {
            const { name, look } = brandOf(names, row.domain, row.own)
            return (
              <li key={row.domain} className={look + (row.own ? ' own' : '')} title={row.domain}>
                <i />
                <bdi>{name}</bdi>
              </li>
            )
          },
        )}
      </ul>
    </div>
  )
}
