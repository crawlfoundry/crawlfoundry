import type { Answer, ComparisonView, Result } from '@crawlfoundry/contracts/content-comparison'
import { Icon, SiteMark } from '@crawlfoundry/ui'
import { nameOf } from './content-comparison-buy.tsx'
import { delivered, google, names, partOf, sourceRows } from './content-comparison-data.ts'
import { LostActions, useLostText } from './content-comparison-lost.tsx'
import { usePage } from './context.ts'
import { AnswerText } from './tools-parts.tsx'

// Who answers the questions today: the assistants in their own words, then the websites behind them.
export function Answers({ view, result }: { view: ComparisonView; result: Result }) {
  const { t, site } = usePage()
  const rows = sourceRows(result, site.domain)
  const total = result.topics.length
  return (
    <div className="cv-who-answers">
      {result.answers.length > 0 && (
        <div className="cv-answers" data-count={result.answers.length}>
          {result.answers.map((answer) => (
            <Said key={answer.provider} {...{ view, result, answer }} />
          ))}
        </div>
      )}
      {rows.length > 0 && (
        <section className="cv-sources">
          <h3>{t(rows.some((row) => row.answered) ? 'cvWho' : 'cvWhoSeen')}</h3>
          <ul>
            {rows.map(({ host, url, place, placeState, own, by, answered, read }) => (
              <li key={host} data-own={own || undefined}>
                <SiteMark domain={host} />
                <a href={url} target="_blank" rel="noreferrer" title={t('cvOpenSource', { host })}>
                  <bdi>{own ? t('cvYourSite') : host}</bdi>
                  <Icon name="external" />
                </a>
                {placeState === 'ranked' ? (
                  <span>{place && t('cvPlace', { place })}</span>
                ) : (
                  <span title={placeState === 'outside' ? undefined : t(`cvPlaceTip_${placeState}`)}>
                    {t(`cvPlace_${placeState}`)}
                  </span>
                )}
                <span>
                  {by.length > 0 &&
                    t('cvUsedBy', { names: by.map((provider) => nameOf(t, provider)).join(', ') })}
                </span>
                {read ? (
                  <b>{total > 0 && t('cvOfQuestions', { count: answered, total })}</b>
                ) : (
                  <b className="sub" title={t('cvNotReadTip')}>
                    {t('cvNotRead')}
                  </b>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

type One = { view: ComparisonView; result: Result; answer: Answer }
function Said({ view, result, answer }: One) {
  const { t, site } = usePage()
  const why = useLostText()
  const { provider, text, state } = answer
  const name = nameOf(t, provider)
  if (delivered(answer) && text) {
    const named = names(answer, result, site.domain)
    return (
      <article>
        <header>
          <strong>{name}</strong>
          <b
            className={named ? 'cv-good' : 'cv-bad'}
            title={named ? t('cvNamesTip') : t('cvNamesNotTip', { domain: site.domain })}
          >
            {t(named ? 'cvNames' : 'cvNamesNot')}
          </b>
        </header>
        <div
          className="cv-answer"
          role="region"
          tabIndex={0}
          lang=""
          aria-label={t('cvAnswerOf', { name })}
        >
          <AnswerText text={text} own={[site.domain]} />
        </div>
      </article>
    )
  }
  // Google answered without results, so there is no overview either.
  const noOverview = answer.noOverview || answer.reason === 'no_results'
  const open = state === 'unknown' || state === 'waiting'
  const title = noOverview ? 'cvNoOverview' : open ? 'cvWaiting' : 'cvNoAnswer'
  // The overview of Google comes with the results page and is asked for with it.
  const asked = noOverview || state !== 'failed' ? undefined : partOf(view, provider)
  const part = asked?.state === 'failed' ? asked : undefined
  return (
    <article className="cv-none">
      <header>
        <strong>{name}</strong>
        <b className="sub">{t(title)}</b>
      </header>
      <p>
        {noOverview
          ? t('cvNoOverviewText')
          : part
            ? why(part)
            : t(open ? 'cvWaitingText' : state === 'skipped' ? 'cvSkippedText' : 'cvNoAnswerText', {
                name,
              })}
      </p>
      {part && (
        <LostActions
          view={view}
          part={part}
          label={t(provider === google ? 'cvAskGoogle' : 'cvRetry')}
        />
      )}
    </article>
  )
}
