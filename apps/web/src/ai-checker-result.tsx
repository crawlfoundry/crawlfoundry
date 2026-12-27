import { useState } from 'react'
import { Button, Dot, PlaceGrid, Segments, Spark, State, Table, Tap } from '@crawlfoundry/ui'
import type { StoredAnswers } from '@crawlfoundry/contracts/ai-tools'
import { citedSites, sourceMap, type SourceMap } from '@crawlfoundry/contracts/ai-tools-report'
import { unknownPage } from '@crawlfoundry/contracts/visibility'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { useSessionPage } from './context.ts'
import { AnswerText, Card } from './tools-parts.tsx'

const platforms = { google: 'Google', chatgpt: 'ChatGPT' }
const width = 20
const percent = (value: number | null, locale: string) =>
  value === null ? '–' : value.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 })

function Column({ map, at, go }: { map: SourceMap; at: number; go: (at: number) => void }) {
  const { t, locale } = useSessionPage()
  const row = map.questions[at]!
  return (
    <div className="tc-focus" aria-live="polite">
      <div>
        <strong>
          {platforms[row.engine]} · {row.question}
        </strong>
        <span className="sub">
          {row.volume === null
            ? t('tlUnknown')
            : t('tcVolume', { volume: row.volume.toLocaleString(locale) })}
        </span>
      </div>
      <Button
        variant="ghost"
        icon="left"
        aria-label={t('tcPrevious')}
        disabled={!at}
        onClick={() => go(at - 1)}
      />
      <Button
        variant="ghost"
        icon="right"
        aria-label={t('tcNext')}
        disabled={at === map.questions.length - 1}
        onClick={() => go(at + 1)}
      />
    </div>
  )
}

function SourceGrid({ map, at, go }: { map: SourceMap; at: number; go: (at: number) => void }) {
  const { t, locale } = useSessionPage()
  const [hover, setHover] = useState<number | null>(null)
  const start = Math.floor(at / width) * width
  const shown = map.questions.slice(start, start + width)
  const top = Math.max(1, ...map.questions.map((row) => row.volume ?? 0))
  const sites = [map.own, ...map.sites.filter((site) => !site.own).slice(0, 9)]
  const count = map.questions.length
  return (
    <Card
      title={t('tcMap')}
      hint={t('tcMapHint')}
      tools={
        count > width && (
          <div className="tc-pages">
            <Button
              variant="ghost"
              icon="left"
              aria-label={t('tcEarlier')}
              disabled={!start}
              onClick={() => go(start - width)}
            />
            <span className="sub">
              {t('tcRange', { from: start + 1, to: start + shown.length, count })}
            </span>
            <Button
              variant="ghost"
              icon="right"
              aria-label={t('tcLater')}
              disabled={start + width >= count}
              onClick={() => go(start + width)}
            />
          </div>
        )
      }
    >
      <Column map={map} at={hover ?? at} go={go} />
      <PlaceGrid
        head={t('tlWebsite')}
        end={t('tcReach')}
        endHint={t('tcReachHint')}
        columns={shown.map((row) => ({
          label: platforms[row.engine] + ' · ' + row.question,
          weight: (row.volume ?? 0) / top,
        }))}
        rows={sites.map((site) => ({
          name: site.domain,
          own: site.own,
          places: site.places,
          end: percent(site.reach, locale),
        }))}
        at={at}
        start={start}
        cell={(domain, question, place) => t('tcCell', { domain, question, place })}
        go={go}
        hover={setHover}
      />
    </Card>
  )
}

function Status({ map, domain }: { map: SourceMap; domain: string }) {
  const { t, locale } = useSessionPage()
  const { own, rank } = map
  const facts = [
    ...map.platforms.map(({ engine, cited, count }) => [
      t('tcCited') + ' · ' + platforms[engine],
      t('tcCitedOf', { cited, count }),
    ]),
    [t('tcReach'), percent(own.reach, locale)],
    [t('tcAverage'), own.average?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '–'],
  ]
  return (
    <Card title={t('tcStatus')} className="tc-status">
      <div className="big">
        <strong className={rank ? undefined : 'tl-bad'}>
          {rank ? t('tlPlace', { place: rank }) : t('tlMissing')}
        </strong>
        <span className="sub">
          {rank
            ? t(own.reach === null ? 'tcRankCount' : 'tcRank', { count: map.sites.length })
            : t('tcNoRank', { domain })}
        </span>
      </div>
      <dl>
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {map.pages.length > 0 && (
        <div className="tl-foot">
          <h3>{t('tcPages')}</h3>
          <ul className="tc-own">
            {map.pages.slice(0, 5).map((page) => (
              <li key={page.url}>
                <bdi title={page.url}>
                  {unknownPage(page.url) ? t('tcUnknownPage') : new URL(page.url).pathname}
                </bdi>
                <span className="sub">{t('tcAnswers', { count: page.answers })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}

function Questions({ map, at, go }: { map: SourceMap; at: number; go: (at: number) => void }) {
  const { t, locale } = useSessionPage()
  const [filter, setFilter] = useState<'gaps' | 'hits' | 'all'>(map.gaps.length ? 'gaps' : 'all')
  const rows = map.questions
    .map((row, i) => ({ row, i, place: map.own.places[i]! }))
    .filter(({ place }) => filter === 'all' || (filter === 'hits') === place > 0)
  return (
    <Card
      title={t('tcQuestions')}
      tools={
        <Segments
          label={t('tcQuestions')}
          value={filter}
          change={setFilter}
          options={[
            { value: 'gaps', label: t('tcGaps', { count: map.gaps.length }) },
            { value: 'hits', label: t('tcHits', { count: map.own.cited }) },
            { value: 'all', label: t('tcAll', { count: map.questions.length }) },
          ]}
        />
      }
    >
      {map.withoutSources > 0 && (
        <p className="sub">{t('tcWithoutSources', { count: map.withoutSources })}</p>
      )}
      <div className="tl-scroll fill tl-table pick">
        <Table caption={t('tcQuestions')}>
          <thead>
            <tr>
              <th>{t('tlQuestion')}</th>
              <th>{t('tcInstead')}</th>
              <th className="end" title={t('tlVolumeHint')}>
                {t('tlVolume')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row, i, place }) => {
              const sites = citedSites(row)
              return (
                <tr key={i} className={i === at ? 'on' : ''} onClick={() => go(i)}>
                  <td>
                    <Tap className="tl-link" on={i === at}>
                      {platforms[row.engine]} · {row.question}
                    </Tap>
                  </td>
                  <td>
                    {place ? (
                      <strong className="tl-good">{t('tlPlace', { place })}</strong>
                    ) : (
                      <span className="tl-dots">
                        {sites.slice(0, 4).map((site) => (
                          <Dot key={site} name={site} />
                        ))}
                        <small>{sites[0]}</small>
                      </span>
                    )}
                  </td>
                  <td className="end">{row.volume?.toLocaleString(locale) ?? '–'}</td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

function Answer({
  map,
  at,
  domain,
  brand,
  ask,
}: {
  map: SourceMap
  at: number
  domain: string
  brand: string | undefined
  ask: ((question: string) => void) | undefined
}) {
  const { t, locale } = useSessionPage()
  const row = map.questions[at]!
  const place = map.own.places[at]!
  const sites = citedSites(row)
  return (
    <Card
      title={platforms[row.engine] + ' · ' + row.question}
      tools={
        ask && (
          <Button icon="search" onClick={() => ask(row.question)}>
            {t('tcAsk')}
          </Button>
        )
      }
    >
      <div className="tc-facts">
        <div>
          <span className="sub">{t('tlVolume')}</span>
          <strong>{row.volume?.toLocaleString(locale) ?? '–'}</strong>
        </div>
        <div>
          <span className="sub">{t('tcOwn', { domain })}</span>
          <strong className={place ? 'tl-good' : 'tl-bad'}>
            {place > sites.length
              ? t('tlPlace', { place })
              : place
                ? t('tlPlaceOf', { place, count: sites.length })
                : t('tcNotCited')}
          </strong>
        </div>
        {row.months.length > 1 && (
          <div>
            <span className="sub">{t('tcMonths', { count: row.months.length })}</span>
            <Spark values={row.months} label={t('tlVolume')} />
          </div>
        )}
      </div>
      <ol className="tc-sources">
        {sites.map((site, i) => {
          const own = belongsTo(site, domain)
          const page = own ? row.sources.find((source) => source.domain === site) : undefined
          return (
            <li key={site} className={own ? 'own' : ''}>
              <b>{page?.place ?? i + 1}</b>
              <Dot name={site} own={own} />
              <bdi>{site}</bdi>
              {page && (
                <small>{unknownPage(page.url) ? t('tcUnknownPage') : new URL(page.url).pathname}</small>
              )}
            </li>
          )
        })}
      </ol>
      <div className="tl-scroll short" tabIndex={0} role="region" aria-label={t('tlAnswer')}>
        <AnswerText text={row.answer} own={[domain, ...(brand ? [brand] : [])]} />
      </div>
    </Card>
  )
}

// The parent keeps the bought report, the rights and every purchase.
export function AiCheckerResult({
  report,
  domain,
  brand,
  ask,
}: {
  report: StoredAnswers
  domain: string
  brand?: string
  ask?: (question: string) => void
}) {
  const { t } = useSessionPage()
  const [at, setAt] = useState(0)
  const map = sourceMap(report.rows, domain)
  if (!map.questions.length && map.withoutSources)
    return (
      <Card title={t('tcNoSources', { count: map.withoutSources })}>
        {report.rows.map((row) => (
          <details key={row.engine + row.question}>
            <summary>{row.question}</summary>
            <AnswerText text={row.answer} own={[domain, ...(brand ? [brand] : [])]} />
          </details>
        ))}
      </Card>
    )
  if (!map.questions.length)
    return (
      <Card>
        <State icon="search" title={t('tcEmpty')} description={t('tcEmptyHint')} />
      </Card>
    )
  const chosen = Math.min(at, map.questions.length - 1)
  return (
    <div className="tl-stack">
      <div className="tl-row wide-left">
        <SourceGrid map={map} at={chosen} go={setAt} />
        <Status map={map} domain={domain} />
      </div>
      <div className="tl-row">
        <Questions map={map} at={chosen} go={setAt} />
        <Answer map={map} at={chosen} domain={domain} brand={brand} ask={ask} />
      </div>
    </div>
  )
}
