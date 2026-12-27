import type { VisibilityRunLine } from '@crawlfoundry/contracts/visibility-schedule'
import { isAppProvider, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { euro } from './order-money.tsx'
import { assistantName } from './overview-ai-data.ts'
import { providerName } from './provider-names.ts'
import './visibility-schedule.css'

// One name for an assistant, wherever a measurement is shown.
export const nameOf = (provider: VisibilityProvider) =>
  assistantName({ provider, model: providerName(provider) })

export function answerCount(lines: readonly VisibilityRunLine[]) {
  const sum = (key: 'asked' | 'delivered' | 'missing' | 'unresolved' | 'ordered' | 'waiting') =>
    lines.reduce((total, line) => total + line[key], 0)
  return {
    asked: sum('asked'),
    delivered: sum('delivered'),
    missing: sum('missing'),
    unresolved: sum('unresolved'),
    ordered: sum('ordered'),
    waiting: sum('waiting'),
  }
}

// The color of the number says whether something is missing.
export function answerTone(
  { asked, delivered }: Pick<VisibilityRunLine, 'asked' | 'delivered'>,
  running: boolean,
) {
  if (delivered === asked) return 'vs-good'
  return running ? 'vs-info' : delivered ? 'vs-warn' : 'vs-bad'
}

// Answers and cost of one run for each provider.
export function RunLines({
  lines,
  running,
  chargedCents,
}: {
  lines: VisibilityRunLine[]
  running: boolean
  // The whole run, rounded once. Without it the table leaves out the amounts.
  chargedCents?: number | null
}) {
  const { t, locale } = usePage()
  const total = answerCount(lines)
  // While a run is on its way its open answers are ordinary waiting.
  const missing = total.missing > 0
  const unresolved = !running && total.unresolved > 0
  // Only orders to the apps take minutes or hours, so only they say where a question is.
  const ordered = total.ordered > 0
  const waiting = lines.some((line) => line.waiting > 0 && isAppProvider(line.provider))
  const amounts = chargedCents != null
  return (
    <div className="vs-lines">
      <Table caption={t('vsAnswers')}>
        <thead>
          <tr>
            <th scope="col">{t('vsProvider')}</th>
            <th scope="col">{t('vsDelivered')}</th>
            {ordered && <th scope="col">{t('vsOrdered')}</th>}
            {waiting && <th scope="col">{t('vsQueued')}</th>}
            {missing && <th scope="col">{t('vsNotDelivered')}</th>}
            {unresolved && <th scope="col">{t('vsUnresolved')}</th>}
            {amounts && <th scope="col">{t('vsBilled')}</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.provider}>
              <th scope="row">
                {nameOf(line.provider)}
                <small className="sub">
                  <bdi>{line.model}</bdi>
                </small>
              </th>
              <td className={answerTone(line, running)}>
                {t('vsOf', { delivered: line.delivered, asked: line.asked })}
              </td>
              {ordered && <td>{line.ordered || '–'}</td>}
              {waiting && <td>{line.waiting || '–'}</td>}
              {missing && <td>{line.missing || '–'}</td>}
              {unresolved && <td>{line.unresolved || '–'}</td>}
              {amounts && <td>{euro(Math.round((line.costMicros ?? 0) / 10_000), locale)}</td>}
            </tr>
          ))}
          {lines.length > 1 && (
            <tr className="vs-sum">
              <th scope="row">{t('vsTotal')}</th>
              <td>{t('vsOf', { delivered: total.delivered, asked: total.asked })}</td>
              {ordered && <td>{total.ordered || '–'}</td>}
              {waiting && <td>{total.waiting || '–'}</td>}
              {missing && <td>{total.missing || '–'}</td>}
              {unresolved && <td>{total.unresolved || '–'}</td>}
              {amounts && <td>{euro(chargedCents, locale)}</td>}
            </tr>
          )}
        </tbody>
      </Table>
    </div>
  )
}
