import {
  Button,
  DataTable,
  Icon,
  Panel,
  RatingCourse,
  SourcedValue,
  Stars,
  WordBars,
  type Column,
} from '@crawlfoundry/ui'
import type { ListingStep } from '@crawlfoundry/contracts/agent/local-profiles'
import type { ComparedProfile, ReviewShow } from '@crawlfoundry/contracts/evaluations'
import {
  atGoogle,
  comparison,
  ratingText,
  starsText,
  stepText,
  type Chosen,
} from './business-profiles-data.ts'
import type { ComparedStep } from './business-profile-window.tsx'
import { usePage } from './context.ts'
import { dayText } from './evaluations-api.ts'

const five = ['5', '4', '3', '2', '1'] as const
const shownTopics = 8

// The rating as customers see it, how it is made up and where it comes from.
export function RatingCard({ chosen }: { chosen: Chosen }) {
  const { t, locale } = usePage()
  const { name, rating, votes, stars, history } = chosen
  const n = (value: number) => value.toLocaleString(locale)
  const [first, last] = [history[0], history.at(-1)]
  return (
    <Panel className="lp-card" title={<bdi title={name}>{name}</bdi>}>
      <div className="lp-rating">
        <strong className="lp-score">{rating === null ? '–' : ratingText(rating, locale)}</strong>
        <span>
          {rating !== null && <Stars value={rating} label={starsText(rating, t, locale)} />}
          <span className="sub">{votes === null ? '–' : t('lpCount', { count: votes })}</span>
        </span>
      </div>
      <WordBars
        label={t('lpSpread')}
        rows={five.map((star) => ({
          ...{ id: star, name: star, count: stars?.[star] ?? 0, value: stars ? n(stars[star]) : '–' },
          label: t('lpSpreadRow', { stars: Number(star), count: stars ? n(stars[star]) : '–' }),
        }))}
      />
      <h3>{t('lpCourse')}</h3>
      {history.length < 2 && <p className="sub lp-course-none">{t('lpCourseOne')}</p>}
      {first && last && (
        <RatingCourse
          label={t('lpCourseLabel', {
            ...{ from: ratingText(first.rating, locale), to: ratingText(last.rating, locale) },
            ...{ first: dayText(first.at, locale), last: dayText(last.at, locale) },
          })}
          points={history.map(({ at, rating: value }) => ({ at, value, day: dayText(at, locale) }))}
          format={(value) => ratingText(value, locale)}
        />
      )}
    </Panel>
  )
}

type Row = ReturnType<typeof comparison>[number]
// The own listing beside the others, one property per line.
export function Comparison({
  chosen,
  against,
  attributes,
  choose,
}: {
  chosen: Chosen
  against: ComparedProfile[]
  // What any of the compared listings states.
  attributes: readonly string[] | undefined
  choose: (() => void) | undefined
}) {
  const { t, locale } = usePage()
  const columns: Column<Row>[] = [
    {
      ...{ id: 'property', title: t('lpProperty'), mobile: true },
      header: <span className="sr">{t('lpProperty')}</span>,
      display: ({ label }) => <span className="sub">{t(label)}</span>,
    },
    ...[chosen, ...against].map((profile, i): Column<Row> => ({
      ...{ id: i ? 'other' : 'own', title: profile.name, mobile: true },
      header: <bdi title={profile.name}>{profile.name}</bdi>,
      display: ({ read }) => {
        if (profile.measuredAt === null || !profile.known)
          return (
            <span className="sub" title={t('lpNotYet')}>
              –
            </span>
          )
        const { text, tone, title, tip } = read(profile)
        if (tip)
          return (
            <SourcedValue mark tip={tip} className={'lp-value ' + (tone ?? '')}>
              {text}
            </SourcedValue>
          )
        return (
          <span className={'lp-value ' + (tone ?? '')} title={title}>
            {text}
          </span>
        )
      },
    })),
  ]
  return (
    <Panel
      className="lp-compare"
      title={t('lpCompare')}
      tools={
        choose && (
          <Button variant="link" onClick={choose}>
            {t('lpPick')}
          </Button>
        )
      }
    >
      <div className="lp-scroll" role="region" aria-label={t('lpCompare')} tabIndex={0}>
        <DataTable<Row>
          caption={t('lpCompare')}
          rows={comparison(t, locale, attributes)}
          columns={columns}
          identify={({ id }) => id}
          empty={null}
        />
      </div>
    </Panel>
  )
}

export function NextSteps({
  chosen,
  steps,
  show,
  compare,
}: {
  chosen: Chosen
  steps: ListingStep[]
  show: (reviews: ReviewShow) => void
  // Opens the figures behind a step.
  compare: (step: ComparedStep) => void
}) {
  const { t, locale } = usePage()
  const page = atGoogle(chosen)
  return (
    <Panel
      className="lp-steps"
      title={t('lpSteps')}
      tools={
        page && (
          <a className="btn link" href={page} target="_blank" rel="noreferrer">
            {t('lpAtGoogle')}
          </a>
        )
      }
    >
      {steps.length ? (
        <ol>
          {steps.map((step) => {
            const { icon, tone, title, why, show: reviews } = stepText(step, chosen.category, t, locale)
            const compared: ComparedStep | undefined =
              step.step === 'saturday' || step.step === 'attributes' ? step.step : undefined
            return (
              <li key={step.step}>
                <span className={'lp-step ' + tone}>
                  <Icon name={icon} />
                </span>
                <div>
                  <strong>{title}</strong>
                  <span className="sub">{why}</span>
                </div>
                {reviews && <Button onClick={() => show(reviews)}>{t('lpSeeReviews')}</Button>}
                {compared && (
                  <Button onClick={() => compare(compared)}>
                    {t(compared === 'saturday' ? 'lpSeeHours' : 'lpSeeList')}
                  </Button>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="sub lp-none">{t('lpStepsNone')}</p>
      )}
    </Panel>
  )
}

export function Topics({
  chosen,
  word,
  pick,
}: {
  chosen: Chosen
  word: string | undefined
  // Undefined: no reviews were loaded that could be shown.
  pick: ((word: string | undefined) => void) | undefined
}) {
  const { t, locale } = usePage()
  const topics = [...chosen.topics].sort((a, b) => b.reviews - a.reviews).slice(0, shownTopics)
  return (
    <Panel className="lp-topics" title={t('lpTopics')}>
      {topics.length ? (
        <WordBars
          label={t('lpTopics')}
          rows={topics.map(({ word: name, reviews: count }) => ({
            ...{ id: name, name, count, value: count.toLocaleString(locale) },
            label: t(pick ? 'lpTopicRow' : 'lpTopicOnly', { name, count }),
          }))}
          pressed={word}
          pick={pick && ((topic) => pick(topic === word ? undefined : topic))}
        />
      ) : (
        <p className="sub lp-none">{t('lpTopicsNone')}</p>
      )}
    </Panel>
  )
}
