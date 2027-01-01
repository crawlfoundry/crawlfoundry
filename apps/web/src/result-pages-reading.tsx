import type { ReactNode } from 'react'
import { Button, CardEmpty, Icon, Loading, UrlLink } from '@crawlfoundry/ui'
import { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import type { ResultPage } from '@crawlfoundry/contracts/result-pages'
import { LineChart } from './competitors-chart.tsx'
import { sideOf } from './competitors-data.ts'
import { displayDate, usePage } from './context.ts'
import { CutAddress } from './cut-address.tsx'
import { LoadProblem } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { serpIcon, serpLabel } from './rankings-serp-types.ts'
import {
  lastMonths,
  monthText,
  placeText,
  stored,
  subjectKey,
  subjectSearch,
  useResultPages,
  useStoredChanged,
  type Subject,
} from './result-pages-data.ts'
import { SearchedNote } from './rank-doubt.tsx'
import { OwnPosition } from './result-pages-parts.tsx'

// One result page: its results on the left, what else stands on it on the right. The panel
// has one height, its two columns scroll on their own and always leave room for the bar.
export function ResultReading({
  subject,
  back,
  lookUp,
  again,
  polling,
}: {
  subject: Subject
  back: { href: string; run: () => void }
  lookUp: (phrase: string) => void
  again: () => void
  polling: boolean
}) {
  const { t, go, href, site, locale, openSite, client } = usePage()
  const api = useResultPages()
  const changed = useStoredChanged()
  const command = useCommand('result-page')
  const query = useSiteQuery(
    [stored, { part: subjectKey(subject) }],
    (signal) => api.page(subject, signal),
    true,
    (value) => value.running && polling,
  )
  const page = query.data
  const here = { site: site.workspaceId }
  const view = (name: 'history' | 'compare') => ({ ...here, ...subjectSearch(subject, name) })
  const readable = !!page?.results.length
  function save() {
    const { phrase, ...place } = subject
    command.run(
      () =>
        client.importKeywords(
          ImportKeywords.parse({
            ...{ ...place, engine: 'google', source: 'manual', list: null, tracked: false },
            ...{ maximumCents: 0, entries: [{ phrase, topic: null }] },
          }),
        ),
      () => {
        changed().catch(() => undefined)
      },
    )
  }
  return (
    <section className="panel srp-page" aria-label={subject.phrase}>
      <header className="panel-title">
        <Button
          variant="ghost"
          icon="left"
          className="icon-only srp-back"
          aria-label={t('srpBack')}
          title={t('srpBack')}
          href={back.href}
          onClick={back.run}
        />
        <div className="srp-name">
          <h2 title={subject.phrase}>{subject.phrase}</h2>
          <span className="sub">
            {placeText({ ...subject, town: page?.town ?? subject.town ?? null }, locale, t)}
          </span>
        </div>
        <Button
          icon="trend"
          href={href('/ergebnisse', view('history'))}
          onClick={() => go('/ergebnisse', view('history'))}
        >
          {t('srpCourse')}
        </Button>
        <Button
          icon="compare"
          disabled={!readable}
          title={t('srpCompare')}
          href={href('/ergebnisse', view('compare'))}
          onClick={() => go('/ergebnisse', view('compare'))}
        >
          {t('srpComparison')}
        </Button>
      </header>
      {query.isError ? (
        <div className="srp-body">
          <div className="srp-hits-column">
            <LoadProblem query={query} />
          </div>
        </div>
      ) : (
        <div className="srp-body" aria-busy={!page || undefined}>
          <div className="srp-hits-column" tabIndex={0} role="group" aria-label={t('srpHitsNone')}>
            {page ? <Hits page={page} again={again} /> : <Loading label={t('loading')} />}
          </div>
          <div className="srp-beside">
            <div className="srp-more" tabIndex={0} role="group" aria-label={t('srpOnPage')}>
              {page && <Beside page={page} lookUp={lookUp} />}
            </div>
            <OwnYear page={page} />
          </div>
        </div>
      )}
      {command.problem}
      <footer className="srp-foot">
        <span className="page-stand">
          {page?.measuredAt &&
            t('srpStand', { date: displayDate(page.measuredAt, locale), depth: page.depth })}
        </span>
        {page?.measuredAt && !page.running && (
          <Button variant="link" icon="refresh" disabled={!site.canStart} onClick={again}>
            {t('srpAgain')}
          </Button>
        )}
        {page &&
          (page.keywordId ? (
            <Button
              variant="link"
              icon="bookmark"
              title={t('srpSaved')}
              href={href('/keyword', { ...here, term: page.keywordId, origin: 'research' })}
              onClick={() =>
                openSite(site, '/keyword', { term: page.keywordId ?? '', origin: 'research' })
              }
            >
              {t('srpOpenKeyword')}
            </Button>
          ) : (
            <Button
              variant="link"
              icon="bookmark"
              title={t('srpUnsaved')}
              disabled={!site.canStart || command.pending}
              onClick={save}
            >
              {t('srpSave')}
            </Button>
          ))}
      </footer>
    </section>
  )
}

function Hits({ page, again }: { page: ResultPage; again: () => void }) {
  const { t, site } = usePage()
  const { results, measuredAt } = page
  if (!results.length && !page.unknown?.length) {
    const fetching = page.running
    const text = fetching
      ? 'srpFetching'
      : page.expired
        ? 'srpExpired'
        : measuredAt
          ? 'srpNoHits'
          : 'srpMissing'
    return (
      <div className="srp-nothing" role="status">
        <p>{t(text)}</p>
        <SearchedNote searched={page.searched} />
        {fetching ? (
          <Icon name="loading" />
        ) : (
          <Button icon="search" disabled={!site.canStart} onClick={again}>
            {t(measuredAt ? 'srpAgain' : 'srpLookUp')}
          </Button>
        )}
      </div>
    )
  }
  return (
    <>
      <h3 className="srp-head">
        {t('srpHits', { count: results.length + (page.unknown?.length ?? 0) })}
        <span>
          {t('srpOwn')} <OwnPosition {...page} />
        </span>
      </h3>
      <SearchedNote searched={page.searched} />
      {page.unknown?.length && (
        <p className="sub">{t('srpUnknownPlaces', { places: page.unknown.join(', ') })}</p>
      )}
      <ol className="srp-hits">
        {results.map((hit, index) => (
          <li key={index} className={hit.own ? 'own' : undefined}>
            <span className="srp-place-number">{hit.position}</span>
            <b title={hit.title ?? undefined}>{hit.title ?? hit.host}</b>
            {hit.url ? <UrlLink url={hit.url} host /> : <CutAddress host={hit.host} />}
          </li>
        ))}
      </ol>
    </>
  )
}

function Beside({ page, lookUp }: { page: ResultPage; lookUp: (phrase: string) => void }) {
  const { t, site } = usePage()
  // Nothing was looked up, or its details are gone.
  if (
    !page.results.length &&
    !page.unknown?.length &&
    (page.running || page.expired || !page.measuredAt)
  )
    return <CardEmpty text={t('srpLater')} shape="rows" />
  const { types } = page
  const none = <p className="sub">{t('srpNothingHere')}</p>
  const part = (title: string, content: ReactNode) => (
    <section>
      <h3 className="srp-head">{title}</h3>
      {content}
    </section>
  )
  return (
    <>
      {part(
        t('srpOnPage'),
        types.length ? (
          <ul className="srp-chips">
            {types.map((type) => (
              <li key={type}>
                <Icon name={serpIcon(type)} />
                {serpLabel(type, t)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="sub">{t('srpOnlyHits')}</p>
        ),
      )}
      {part(
        t('srpQuestions'),
        page.questions.length ? (
          <ul className="srp-asks">
            {page.questions.map((question) => (
              <li key={question}>
                <Icon name="help" />
                <span>{question}</span>
              </li>
            ))}
          </ul>
        ) : (
          none
        ),
      )}
      {part(
        t('srpRelated'),
        page.related.length ? (
          <ul className="srp-chips">
            {page.related.map((phrase) => (
              <li key={phrase}>
                <Button disabled={!site.canStart} title={t('srpLookUp')} onClick={() => lookUp(phrase)}>
                  {phrase}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          none
        ),
      )}
    </>
  )
}

// Its place and size never change, so choosing another phrase only changes the line.
function OwnYear({ page }: { page: ResultPage | undefined }) {
  const { t, locale, site } = usePage()
  const months = lastMonths(12)
  const known = new Map(
    page?.course.map(({ at, position }) => [new Date(at).toISOString().slice(0, 7), position]),
  )
  const values = months.map((month) => known.get(month) ?? null)
  const worst = Math.max(10, ...values.map((value) => value ?? 1))
  const high = worst > 10 ? Math.ceil(worst / 10) * 10 : 10
  return (
    <section className="srp-year">
      <h3 className="srp-head">{t('srpOwnYear')}</h3>
      {page &&
        (values.some((value) => value !== null) ? (
          <LineChart
            days={months}
            lines={[
              { key: 'own', side: sideOf({ host: site.domain, label: null, own: true }, 0), values },
            ]}
            axis={{ low: 1, high, ticks: high === 10 ? [1, 5, 10] : [1, high / 2, high] }}
            format={(value) => String(Math.round(value))}
            dayText={(month) => monthText(month, locale)}
            label={t('srpOwnYear')}
            invert
            height={112}
            width={320}
          />
        ) : (
          <CardEmpty text={t('srpNoCourse')} shape="line" />
        ))}
    </section>
  )
}
