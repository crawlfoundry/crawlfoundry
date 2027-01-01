import type { ComparisonView, Result } from '@crawlfoundry/contracts/content-comparison'
import { Button } from '@crawlfoundry/ui'
import { Answers } from './content-comparison-answers.tsx'
import { delivered, googleOf, lostParts, sourceRows } from './content-comparison-data.ts'
import { LostList } from './content-comparison-lost.tsx'
import { Bars } from './content-comparison-wants.tsx'
import { usePage } from './context.ts'
import { euro } from './order-money-data.ts'

// Too little arrived to compare anything. What is missing stands first with its way on, and what is
// proven stays readable below it.
export function Thin({ view, again }: { view: ComparisonView; again: (() => void) | undefined }) {
  const { t, locale, site } = usePage()
  const { result, chargedCents } = view
  const parts = lostParts(view.parts)
  const open = result && googleOf(result).state === 'open'
  const kept = result && {
    ...result,
    answers: result.answers.filter((answer) => delivered(answer)),
  }
  const shown = kept && (kept.answers.length > 0 || sourceRows(kept, site.domain).length > 0)
  return (
    <>
      <section className="panel cv-thin">
        <small>
          <bdi>{view.phrase}</bdi>
        </small>
        <h2>{t(result ? 'cvThin' : 'cvFailed')}</h2>
        {result && <p className="cv-say">{t(open ? 'cvThinOpen' : 'cvThinText')}</p>}
        <LostList view={view} parts={parts} />
        <footer>
          <p className="sub">
            {chargedCents === 0
              ? t('cvNothingCharged')
              : chargedCents !== null && t('cvCharged', { amount: euro(chargedCents, locale) })}
          </p>
          {again && parts.length > 1 && (
            <Button icon="refresh" title={t('cvAgainHint')} onClick={again}>
              {t('cvThinAll')}
            </Button>
          )}
        </footer>
      </section>
      {shown && <Kept view={view} result={kept} />}
    </>
  )
}

function Kept({ view, result }: { view: ComparisonView; result: Result }) {
  const { t } = usePage()
  return (
    <section className="panel cv-thin">
      <h2>{t('cvKept')}</h2>
      {result.topics.length > 0 && <Bars result={result} />}
      <Answers view={view} result={result} />
    </section>
  )
}
