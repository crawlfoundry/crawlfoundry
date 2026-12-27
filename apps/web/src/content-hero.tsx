import { ScoreArea } from '@crawlfoundry/ui'
import type { ReactNode } from 'react'
import {
  type Opportunity,
  type PageScore,
  ScorePart,
  type StepAction,
} from '@crawlfoundry/contracts/agent/content'
import { usePageClicks } from './content-api.ts'
import {
  bandOf,
  bandWord,
  clicksChange,
  ClicksDelta,
  Missing,
  missingText,
  PositionDelta,
  Ring,
  unscoredText,
  useFigures,
  usePartShares,
  valuesOf,
} from './content-parts.tsx'
import { afterSteps } from './content-steps.tsx'
import { usePage } from './context.ts'
import { Spark } from './domain-view-charts.tsx'

function PartArea({
  score,
  after,
  part,
  choose,
}: {
  score: PageScore
  after: ReturnType<typeof afterSteps>
  part: ScorePart
  choose: (part: ScorePart) => void
}) {
  const { t } = usePage()
  const shares = usePartShares()
  return (
    <ScoreArea
      label={t('coPartsLabel')}
      pressed={part}
      pick={(id) => choose(ScorePart.parse(id))}
      parts={shares(valuesOf(score.parts)).map((share) => ({
        ...share,
        to: after.values[share.id],
        tip: [
          `${share.name} ${share.value ?? '–'}.`,
          t(`coAsks_${share.id}`),
          share.value !== null
            ? t('coCounts', { weight: share.weight })
            : !score.unscored &&
              missingText(t, score.parts.find((entry) => entry.part === share.id)?.reason),
        ]
          .filter(Boolean)
          .join(' '),
      }))}
    />
  )
}

function Stats({ row, pageId }: { row: Opportunity; pageId: PageScore['pageId'] }) {
  const { t } = usePage()
  const { number, signed } = useFigures()
  const { query } = usePageClicks(pageId, '3m')
  const before = row.clickHistory?.[0]?.clicks
  const falling = (clicksChange(row.clicks, before) ?? 0) < 0
  const weeks = (query.data?.weeks ?? []).filter(({ days }) => days === 7)
  const entry = (label: string, value: ReactNode, tip?: string) => (
    <div>
      <span className="cl" title={tip}>
        {label}
      </span>
      <span className="kv">{value}</span>
    </div>
  )
  return (
    <div className="cx-stats">
      {entry(
        t('coClicks'),
        row.clicks === null ? (
          <Missing why={missingText(t, row.searchReason)} />
        ) : (
          <>
            <strong>{number(row.clicks)}</strong>
            <ClicksDelta now={row.clicks} before={before} />
            {weeks.length > 2 && (
              <Spark
                values={weeks.map(({ clicks }) => clicks)}
                color={falling ? 'var(--viz-bad)' : 'var(--viz-good)'}
              />
            )}
          </>
        ),
        t('coThreeMonths'),
      )}
      {entry(
        t('coPosition'),
        row.position === null ? (
          <Missing why={missingText(t, row.positionReason)} />
        ) : (
          <>
            <strong>{number(row.position, 1)}</strong>
            <PositionDelta now={row.position} before={row.previousPosition} />
          </>
        ),
        t('coPositionText'),
      )}
      {entry(
        t('coPossible'),
        row.potential === null ? (
          <Missing why={missingText(t, row.potentialReason)} />
        ) : (
          <>
            <strong className={row.potential ? 'c-good' : undefined}>{signed(row.potential)}</strong>
            <span className="sub">{t('coMonthly')}</span>
          </>
        ),
        t('coPossibleText'),
      )}
    </div>
  )
}

export function Hero({
  score,
  row,
  chosen,
  part,
  choose,
}: {
  score: PageScore
  row: Opportunity | undefined
  chosen: ReadonlySet<StepAction>
  part: ScorePart
  choose: (part: ScorePart) => void
}) {
  const { t } = usePage()
  const after = afterSteps(score, chosen)
  const now = score.score
  const then = now === null ? undefined : Math.min(100, Math.round(now + after.gained))
  const count = score.steps.filter(({ action }) => chosen.has(action)).length
  const known = score.parts.filter(({ value }) => value !== null).length
  const word =
    now === null
      ? t('coUnrated')
      : score.provisional
        ? t('coEarly')
        : known < score.parts.length
          ? t('coKnownParts', { count: known })
          : t(bandWord[bandOf(now)])
  return (
    <section className="panel cx-hero" aria-label={t('coScore')}>
      <div className="score">
        <Ring value={now} to={then} size={142} width={11} word={word} />
        <span className="promise">
          {now === null ? (
            unscoredText(t, score)
          ) : then !== undefined && then > now ? (
            <>
              {t('coPromise', { count })} <b>{then}</b>
            </>
          ) : (
            t(score.steps.length ? 'coChooseSteps' : 'coAllGood')
          )}
        </span>
      </div>
      <div className="chart">
        <PartArea {...{ score, after, part, choose }} />
      </div>
      {row ? <Stats row={row} pageId={score.pageId} /> : <div className="cx-stats" aria-busy="true" />}
    </section>
  )
}
