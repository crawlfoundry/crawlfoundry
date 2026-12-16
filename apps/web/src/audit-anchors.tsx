import { Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Insight } from './audit-state.tsx'

type Anchors = NonNullable<Insight<'links'>['anchors']>

// Summarizes the stored, already visible anchor texts of the whole filtered link selection.
// Always open; the table rows share the card height so no empty area remains.
export function AuditAnchors({ anchors }: { anchors: Anchors | undefined }) {
  const { t, locale } = usePage()
  if (!anchors || anchors.distinct + anchors.unlabelled + (anchors.empty ?? 0) === 0) return null
  const number = (value: number) => value.toLocaleString(locale)
  const others = Math.max(0, anchors.distinct - anchors.top.length)
  return (
    <section className="panel audit-table audit-anchors">
      <h2 title={t('auTopAnchorsScope')}>
        {t('auTopAnchors')}{' '}
        <span className="sub">{t('auTopAnchorsCount', { count: anchors.distinct })}</span>
      </h2>
      {anchors.top.length > 0 && (
        <div className="audit-anchors-rows">
          <Table caption={t('auTopAnchors')}>
            <thead>
              <tr>
                <th scope="col">{t('auAnchor')}</th>
                <th scope="col" className="number">
                  {t('auOccurrences')}
                </th>
                <th scope="col" className="number">
                  {t('auAnchorSources')}
                </th>
                <th scope="col" className="number">
                  {t('auAnchorTargets')}
                </th>
              </tr>
            </thead>
            <tbody>
              {anchors.top.map((row) => (
                <tr key={row.text}>
                  <th scope="row">
                    <bdi>{row.text}</bdi>
                  </th>
                  <td className="number">{number(row.occurrences)}</td>
                  <td className="number">{number(row.sources)}</td>
                  <td className="number">{number(row.targets)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      <dl className="audit-inventory-stats">
        <div>
          <dt>{t('auOtherAnchors')}</dt>
          <dd>{number(others)}</dd>
        </div>
        <div>
          <dt>{t('auHiddenAnchors')}</dt>
          <dd>{number(anchors.unlabelled)}</dd>
        </div>
        <div>
          <dt>{t('auEmptyAnchors')}</dt>
          <dd>{anchors.empty === null ? t('notMeasured') : number(anchors.empty)}</dd>
        </div>
      </dl>
    </section>
  )
}
