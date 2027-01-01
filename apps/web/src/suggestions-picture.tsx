import type { ReactNode } from 'react'
import type { ReviewCard } from '@crawlfoundry/contracts/task-work'
import { usePage } from './context.ts'
import { pagePath } from './export-values.ts'
import { figure } from './suggestions-words.ts'

type Chart = NonNullable<ReviewCard['chart']>
type Bar = { name: string; value: number; own?: boolean }

// The one picture of a suggestion, drawn from stored values alone. Undefined without any.
export function pictureOf(card: ReviewCard): ReactNode {
  const { chart = {}, action, statement } = card
  const weeks = chart.pageWeeks && chart.pageWeeks.length > 1 && <Weeks weeks={chart.pageWeeks} />
  const places = chart.weeks && chart.weeks.length > 1 && <Places weeks={chart.weeks} />
  const rate = chart.clicksPerHundred && <Rate rate={chart.clicksPerHundred} />
  const loss = statement.code === 'reviewLoss' && <Loss {...statement} />
  const sites = chart.websites && <Websites websites={chart.websites} />
  const place = statement.code === 'reviewPosition' && statement.position <= 20 && (
    <Place position={statement.position} />
  )
  if (action === 'recover') return weeks || loss || places || undefined
  return sites || rate || places || place || weeks || undefined
}

function Picture({ title, children }: { title: string; children: ReactNode }) {
  return (
    <figure className="sg-picture">
      <figcaption>{title}</figcaption>
      {children}
    </figure>
  )
}

function Bars({ title, bars, digits = 0 }: { title: string; bars: Bar[]; digits?: number }) {
  const { locale } = usePage()
  const most = Math.max(...bars.map(({ value }) => value)) || 1
  return (
    <Picture title={title}>
      <ul className="sg-bars">
        {bars.map(({ name, value, own }) => (
          <li key={name} data-own={own || undefined}>
            <span>{name}</span>
            <svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
              <rect width={Math.max(0.6, (100 * value) / most)} height="1" />
            </svg>
            <b>{figure(locale, value, digits)}</b>
          </li>
        ))}
      </ul>
    </Picture>
  )
}
function Rate({ rate }: { rate: NonNullable<Chart['clicksPerHundred']> }) {
  const { t } = usePage()
  return (
    <Bars
      title={t('sgPictureRate')}
      digits={1}
      bars={[
        { name: t('sgYourPage'), value: rate.page, own: rate.page < rate.others },
        { name: t('sgOtherPages', { count: rate.pages }), value: rate.others },
      ]}
    />
  )
}
function Loss({ before, clicks }: { before: number; clicks: number }) {
  const { t } = usePage()
  return (
    <Bars
      title={t('sgPictureLoss')}
      bars={[
        { name: t('sgBefore'), value: before },
        { name: t('sgNow'), value: clicks, own: true },
      ]}
    />
  )
}

const short = (locale: string, week: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric', timeZone: 'UTC' }).format(
    new Date(week + 'T00:00:00Z'),
  )
function Weeks({ weeks }: { weeks: NonNullable<Chart['pageWeeks']> }) {
  const { t, locale } = usePage()
  const most = Math.max(...weeks.map(({ clicks }) => clicks)) || 1
  return (
    <Picture title={t('sgPictureWeeks')}>
      <ol className="sg-weeks">
        {weeks.map(({ week, clicks }) => (
          <li
            key={week}
            aria-label={t('sgWeekValue', {
              date: short(locale, week),
              value: figure(locale, clicks),
            })}
          >
            <b>{figure(locale, clicks)}</b>
            <svg viewBox="0 -100 1 100" preserveAspectRatio="none" aria-hidden="true">
              <rect y={-Math.max(1, (100 * clicks) / most)} width="1" height="100" />
            </svg>
            <span>{short(locale, week)}</span>
          </li>
        ))}
      </ol>
    </Picture>
  )
}

// Which page stood where. Two pages that take turns are seen at once.
function Places({ weeks }: { weeks: NonNullable<Chart['weeks']> }) {
  const { t, locale, site } = usePage()
  const dates = [...new Set(weeks.map(({ week }) => week))]
  const pages = [...new Set(weeks.map(({ page }) => page))].slice(0, 3)
  return (
    <Picture title={t('sgPicturePlaces')}>
      <div className="sg-places">
        {pages.map((page) => (
          <div key={page}>
            <bdi>{pagePath(page, site.domain)}</bdi>
            <ol>
              {dates.map((week) => {
                const at = weeks.find((row) => row.week === week && row.page === page)?.position
                return (
                  <li
                    key={week}
                    data-on={at !== undefined || undefined}
                    aria-label={t('sgWeekValue', {
                      date: short(locale, week),
                      value: at === undefined ? '–' : figure(locale, at),
                    })}
                  >
                    {at !== undefined && figure(locale, at)}
                  </li>
                )
              })}
            </ol>
          </div>
        ))}
      </div>
    </Picture>
  )
}
function Place({ position }: { position: number }) {
  const { t, locale } = usePage()
  const at = Math.round(position)
  return (
    <Picture title={t('sgPicturePlace')}>
      <div className="sg-place" role="img" aria-label={t('sgPicturePlace') + ': ' + figure(locale, at)}>
        {Array.from({ length: 20 }, (_, i) => (
          <i key={i} data-on={i + 1 === at || undefined}>
            {i + 1 === at && at}
          </i>
        ))}
        <span>{t('sgFirstPage')}</span>
        <span>{t('sgSecondPage')}</span>
      </div>
    </Picture>
  )
}
function Websites({ websites }: { websites: NonNullable<Chart['websites']> }) {
  const { t } = usePage()
  return (
    <Picture title={t('sgPictureSites')}>
      <ul className="sg-sites">
        {websites.slice(0, 4).map(({ domain, links }) => (
          <li key={domain}>
            <bdi>{domain}</bdi>
            <b>{t('sgLinks', { count: links })}</b>
          </li>
        ))}
      </ul>
    </Picture>
  )
}
