import type { StudyFinding } from '@crawlfoundry/contracts/evidence'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { usePage } from './context.ts'
import { dayRange } from './export-values.ts'

// The idea of a deep analysis this task came from.
export const studyOf = (task: AnyTask) =>
  'workspaceId' in task &&
  task.kind === 'data' &&
  task.before.state === 'retained' &&
  task.before.snapshot.source === 'study'
    ? task.before.snapshot
    : undefined

// The pages an idea stands on: one heading for the measure and its day, one line for each page.
export function StudyExamples({ finding }: { finding: StudyFinding }) {
  const { t, locale } = usePage()
  const groups = Map.groupBy(finding.evidence, ({ unit, day }) => `${unit ?? ''} ${day}`)
  return (
    <section className="stack compact">
      <h3 className="sub">{t('acStudyExamples')}</h3>
      <div className="ac-found">
        {[...groups].map(([key, rows]) => {
          const { unit, day } = rows[0]!
          return (
            <div key={key} className="ac-found-group">
              {unit && <strong>{t(`acStudy_${unit}`, { day: dayRange([day], locale) ?? '–' })}</strong>}
              <ul className="feature-plain">
                {rows.map(({ url, label, value }) => (
                  <li key={url}>
                    <a className="ac-out" href={url} target="_blank" rel="noreferrer">
                      <bdi>{label}</bdi>
                    </a>
                    {value !== null && (
                      <strong>{value.toLocaleString(locale, { maximumFractionDigits: 0 })}</strong>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </section>
  )
}
