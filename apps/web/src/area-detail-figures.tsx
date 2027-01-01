import type { ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { LocalOverviewRow, LocalSurface } from '@crawlfoundry/contracts/documents'
import type { LocalDocument } from './area-detail-data.ts'
import type { SidePoint } from './area-detail-side.tsx'
import { Refusal } from './area-measure.tsx'
import { Change, shortDay } from './area-places.tsx'
import { Spark } from './area-spark.tsx'
import {
  averageLevel,
  nextStepOf,
  outsideFront,
  partLevel,
  verdictOf,
  type comparePoints,
  type Counts,
  type NextStep,
} from './area-view.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import type { Label } from './messages.ts'

const verdicts = {
  none: 'lrVerdictNone',
  patchy: 'lrVerdictPatchy',
  strong: 'lrVerdictStrong',
  fair: 'lrVerdictFair',
  weak: 'lrVerdictWeak',
} as const
// Directions are enough unless two points share one.
function listed(points: readonly SidePoint[], locale: string) {
  const sides = new Set(points.map(({ side }) => side))
  return new Intl.ListFormat(locale).format(
    sides.size === points.length ? sides : points.map(({ name }) => name),
  )
}

// Without a single measured point there is nothing to count, not zero.
function Part({ value, of, good }: { value: number; of: number; good?: number }) {
  const { t } = usePage()
  if (!of) return <strong className="sub">–</strong>
  return (
    <>
      <strong className={'lr-' + partLevel(value, of, good)}>{value}</strong>
      <em>{t('lrOf', { total: of })}</em>
    </>
  )
}

export function Figures({
  counts,
  surface,
  live,
  whole,
  points,
  against,
  course,
  step,
}: {
  counts: Counts
  surface: LocalSurface
  live: boolean
  whole: boolean
  points: readonly SidePoint[]
  against:
    (Pick<ReturnType<typeof comparePoints>, 'average' | 'front' | 'top3'> & { at: number }) | undefined
  course: LocalOverviewRow['course']
  step: ReactNode
}) {
  const { t, locale } = usePage()
  const maps = surface === 'maps'
  const { average, front, top3, measured } = counts
  const hint = against ? t('lrSince', { date: shortDay(against.at, locale) }) : ''
  const failed = points.filter((point) => point.checked === null && !point.waiting).length
  const missing = points.filter((point) => outsideFront(point, whole))
  const behind = missing.some((point) => point.rank !== null)
  const interim = t('lrInterim')
  return (
    <div className="lr-kpis">
      <div>
        <span title={t(maps ? 'lrAverageMapsHint' : 'lrAverageHint')}>{t('lrAverage')}</span>
        <span className="lr-value">
          <strong className={average === null ? 'sub' : 'lr-' + averageLevel(average)}>
            {average === null
              ? '–'
              : average.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
          </strong>
          {against?.average != null && average !== null && (
            <Change
              value={against.average}
              digits={1}
              hint={t('lrSincePaired', { date: shortDay(against.at, locale) })}
            />
          )}
        </span>
        <small>
          {live
            ? interim
            : average === null
              ? t(maps ? 'lrNoHit' : 'lrNoHitPage')
              : t(verdicts[verdictOf(counts)])}
        </small>
        {course.length > 2 && (
          <Spark reverse values={course.map((day) => day.average)} label={t('lrAverage')} />
        )}
      </div>
      <div>
        <span title={t(maps ? 'lrFoundHint' : 'lrFrontHint')}>{t(maps ? 'lrFound' : 'lrFront')}</span>
        <span className="lr-value">
          <Part value={front} of={measured} />
          {against?.front != null && <Change value={against.front} hint={hint} />}
        </span>
        <small>
          {live
            ? interim
            : failed
              ? t('lrFailedPoints', { count: failed })
              : !front && !behind
                ? t('lrAtNoPoint')
                : missing.length > 2
                  ? t(behind ? 'lrOutsideCount' : 'lrMissingCount', { count: missing.length })
                  : missing.length
                    ? t(behind ? 'lrOutside' : 'lrMissing', {
                        names: listed(missing, locale),
                      })
                    : t('lrEverywhere')}
        </small>
      </div>
      <div>
        <span>{t('lrTop3')}</span>
        <span className="lr-value">
          <Part value={top3} of={measured} good={0.7} />
          {against?.top3 != null && <Change value={against.top3} hint={hint} />}
        </span>
        <small>{live ? interim : t(top3 ? 'lrMostClicks' : 'lrNoPointYet')}</small>
      </div>
      {step}
    </div>
  )
}

const steps = {
  repeat: ['lrStepRepeat', 'lrStepPartial'],
  reviews: ['lrStepReviews', 'lrStepReviewsText'],
  page: ['lrStepPage', 'lrStepPageText'],
  gaps: ['lrStepGaps', 'lrStepGapsText'],
  widen: ['lrStepWiden', 'lrStepWidenText'],
  links: ['lrStepLinks', 'lrStepLinksText'],
} as const satisfies Record<NextStep, readonly [Label, Label]>
export function Next({
  counts,
  surface,
  live,
  doc,
  points,
  phrase,
  plan,
  widen,
  say,
}: {
  counts: Counts
  surface: LocalSurface
  live: boolean
  doc: LocalDocument | undefined
  points: readonly SidePoint[]
  phrase: string
  plan: boolean
  widen: () => void
  say: (message: ReactNode) => void
}) {
  const { t, locale, client, go, search, site, path } = usePage()
  const command = useCommand(doc?.id)
  const title = <span>{t('lrNext')}</span>
  if (live || !doc || !counts.measured)
    return (
      <div className="lr-next">
        {title}
        <b>{t(live ? 'lrStepLater' : 'lrStepRepeat')}</b>
        <small>{t(live ? 'lrLeave' : 'lrStepRepeatText')}</small>
      </div>
    )
  const step = nextStepOf(counts, surface)
  const gaps = points.filter((point) => outsideFront(point, surface === 'maps'))
  const behind = gaps.some((point) => point.rank !== null)
  const [name, text] = steps[step]
  const task =
    (step === 'page' || step === 'gaps') && site.canStart && site.modules?.includes('agents') === true
  const create = () =>
    command.run(async () => {
      const made = await client.localTask(doc.id)
      say(
        <>
          {t(made.status === 'created' ? 'lrTaskCreated' : 'lrTaskThere')}{' '}
          <Button
            variant="link"
            onClick={() => go('/action', { site: search.site, task: made.packageId })}
          >
            {t('lrTaskOpen')}
          </Button>
        </>,
      )
    })
  return (
    <div className="lr-next">
      {title}
      <b>
        {step === 'gaps' && gaps.length < 3
          ? t(behind ? 'lrOutside' : 'lrStepGap', {
              names: listed(gaps, locale),
            })
          : t(step === 'gaps' && behind ? 'lrOutsideCount' : name, { count: gaps.length })}
      </b>
      <small>
        {command.error === undefined ? t(text, { phrase }) : <Refusal error={command.error} />}
      </small>
      {task ? (
        <Button
          variant="link"
          icon={command.busy ? 'loading' : 'plus'}
          disabled={command.busy}
          onClick={create}
        >
          {t('lrTaskCreate')}
        </Button>
      ) : step === 'reviews' ? (
        <Button
          variant="link"
          icon="star"
          onClick={() => go(path, { site: search.site, arSurface: 'profiles' })}
        >
          {t('lrProfile')}
        </Button>
      ) : step === 'links' ? (
        <Button variant="link" icon="external" onClick={() => go('/backlinks', { site: search.site })}>
          {t('lrLinks')}
        </Button>
      ) : (
        step === 'widen' &&
        plan && (
          <Button variant="link" icon="plus" onClick={widen}>
            {t('lrWiden')}
          </Button>
        )
      )}
    </div>
  )
}
