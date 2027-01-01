import { useState } from 'react'
import {
  Button,
  Check,
  Dot,
  PlaceGrid,
  Segments,
  Select,
  Spark,
  State,
  Table,
  Tap,
} from '@crawlfoundry/ui'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { CheckPlace } from '@crawlfoundry/contracts/domain-checks'
import { BrandStatus, type StoredAnswer } from '@crawlfoundry/contracts/ai-tools'
import {
  citedSites,
  matchesQuestion,
  requests,
  searches,
  sourceMap,
  type CheckedQuestion,
} from '@crawlfoundry/contracts/ai-tools-report'
import type { CheckResults } from '@crawlfoundry/contracts/domain-check-result'
import { unknownPage } from '@crawlfoundry/contracts/visibility'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { useSessionPage } from './context.ts'
import { SelectedWebsite } from './destination.tsx'
import { exportRows } from './delimited.ts'
import { AnswerText, Card } from './tools-parts.tsx'
import { AddQuestions } from './visibility-new.tsx'

const platforms = { google: 'Google', chatgpt: 'ChatGPT' }
type SourceMap = ReturnType<typeof sourceMap<CheckedQuestion>>
const monthly = (row: StoredAnswer) => searches(row) ?? requests(row)
const statusNames = {
  with_link: 'tcWithLink',
  without_link: 'tcWithoutLink',
  not_mentioned: 'tcNotNamed',
  unknown: 'tcNotKnown',
} as const
const reasonNames = {
  no_answer: 'tcMissingAnswer',
  short_answer: 'tcShortAnswer',
  no_site: 'tcMissingSite',
  no_brand: 'tcMissingBrand',
  no_sources: 'tcMissingSources',
} as const
const width = 20
const percent = (value: number | null, locale: string) =>
  value === null ? '–' : value.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 })

function Column({ map, at, go }: { map: SourceMap; at: number; go: (at: number) => void }) {
  const { t, locale } = useSessionPage()
  const row = map.questions[at]!
  const volume = monthly(row)
  return (
    <div className="tc-focus" aria-live="polite">
      <div>
        <strong>
          {platforms[row.engine]} · {row.question}
        </strong>
        <span className="sub">
          {volume === null
            ? t('tlUnknown')
            : t(row.engine === 'chatgpt' ? 'tcAiVolume' : 'tcVolume', {
                volume: volume.toLocaleString(locale),
              })}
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
  const top = { google: 1, chatgpt: 1 }
  for (const row of map.questions) top[row.engine] = Math.max(top[row.engine], monthly(row) ?? 0)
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
          weight: (monthly(row) ?? 0) / top[row.engine],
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

export type Watch = { sites: WorkspaceOverview[]; place: CheckPlace }

function WatchBar({ watch, lines }: { watch: Watch; lines: string[] }) {
  const { t } = useSessionPage()
  const { sites, place } = watch
  const [chosen, choose] = useState(sites.length === 1 ? sites[0]!.workspaceId : '')
  const [opened, open] = useState<WorkspaceOverview>()
  const target = sites.find((site) => site.workspaceId === chosen)
  return (
    <div className="feature-row">
      <Select
        label={t('tlWebsite')}
        value={target?.workspaceId ?? ''}
        change={choose}
        options={[
          { value: '', label: t('docChooseWebsite') },
          ...sites.map((site) => ({ value: site.workspaceId, label: site.domain })),
        ]}
      />
      <Button icon="target" variant="primary" disabled={!target} onClick={() => open(target)}>
        {t('tcTrack', { count: lines.length })}
      </Button>
      {opened && (
        <SelectedWebsite site={opened}>
          <AddQuestions
            asked={{ text: lines.join('\n'), preset: place }}
            close={() => open(undefined)}
          />
        </SelectedWebsite>
      )}
    </div>
  )
}

// One question may occur on both platforms. Keep one line even across filters.
function useSelection(watch: Watch | undefined) {
  const { t } = useSessionPage()
  const [picked, pick] = useState(new Map<string, string>())
  const box = ({ engine, question }: StoredAnswer) => {
    const key = question.toLowerCase()
    return (
      <Check
        hiddenLabel
        label={t('ztSelectRow', { name: platforms[engine] + ' · ' + question })}
        checked={picked.has(key)}
        change={(on) => {
          const next = new Map(picked)
          if (on) next.set(key, question)
          else next.delete(key)
          pick(next)
        }}
      />
    )
  }
  return {
    box: watch && box,
    bar: watch && picked.size > 0 && <WatchBar watch={watch} lines={[...picked.values()]} />,
  }
}

function useFindings(questions: CheckedQuestion[]) {
  const { t } = useSessionPage()
  const [brandStatus, brand] = useState<CheckedQuestion['brandStatus'] | ''>('')
  const [competitor, rival] = useState('')
  const rivals = [...new Set(questions.flatMap((row) => row.competitors ?? []))].sort()
  const reason = (row: CheckedQuestion) => row.brandReason && t(reasonNames[row.brandReason])
  const names = (row: CheckedQuestion) =>
    row.competitors === null ? t('tcNotKnown') : row.competitors.join(', ') || t('tcNoRivals')
  const label = (row: CheckedQuestion) => t(statusNames[row.brandStatus])
  const save = (items: CheckedQuestion[]) =>
    exportRows('questions', [
      [
        t('tlQuestion'),
        t('tlEngine'),
        t('tcMyBrand'),
        t('tcReason'),
        t('tcRivals'),
        t('tcSearches'),
        t('tcRequests'),
        t('tcInstead'),
        t('tlAnswer'),
      ],
      ...items.map((row) => [
        row.question,
        platforms[row.engine],
        label(row),
        reason(row),
        names(row),
        searches(row),
        requests(row),
        citedSites(row).join(', '),
        row.answer,
      ]),
    ])
  return {
    matches: (row: CheckedQuestion) =>
      matchesQuestion(row, { brandStatus: brandStatus || undefined, competitor }),
    detail: (row: CheckedQuestion) => (
      <div className="sub">
        {t('tcMyBrand')} · {label(row)}
        {row.brandReason && ' (' + reason(row) + ')'}
        <div>
          {t('tcRivals')} · <bdi>{names(row)}</bdi>
        </div>
      </div>
    ),
    tools: (items: CheckedQuestion[]) => (
      <div className="feature-row">
        <Select<CheckedQuestion['brandStatus'] | ''>
          label={t('tcMyBrand')}
          value={brandStatus}
          change={brand}
          options={[
            { value: '', label: t('tcAllBrands') },
            ...BrandStatus.options.map((value) => ({ value, label: t(statusNames[value]) })),
          ]}
        />
        {rivals.length > 0 && (
          <Select
            label={t('tcRivals')}
            value={competitor}
            change={rival}
            options={[
              { value: '', label: t('tcEveryRival') },
              ...rivals.map((value) => ({ value, label: value })),
            ]}
          />
        )}
        <Button
          icon="download"
          aria-label={t('tkExport')}
          disabled={!items.length}
          onClick={() => save(items)}
        />
      </div>
    ),
  }
}

function Questions({
  map,
  at,
  go,
  box,
  domain,
  brand,
  ask,
}: {
  domain: string
  brand: string | undefined
  ask: ((question: string) => void) | undefined
  map: SourceMap
  at: number
  go: (at: number) => void
  box: ReturnType<typeof useSelection>['box']
}) {
  const { t, locale } = useSessionPage()
  const [filter, setFilter] = useState<'gaps' | 'hits' | 'all'>('all')
  const findings = useFindings(map.questions)
  const rows = map.questions
    .map((row, i) => ({ row, i, place: map.own.places[i] }))
    .filter(
      ({ row, place }) =>
        findings.matches(row) &&
        (filter === 'all' || (place !== undefined && (filter === 'hits') === place > 0)),
    )
  const active = rows.find((row) => row.i === at) ?? rows[0]
  return (
    <>
      <Card
        title={
          map.withoutSources === map.questions.length
            ? t('tcNoSources', { count: map.withoutSources })
            : t('tcQuestions')
        }
        tools={
          map.own.places.length > 0 && (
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
          )
        }
      >
        {findings.tools(rows.map(({ row }) => row))}
        {map.withoutSources > 0 && map.own.places.length > 0 && (
          <p className="sub">{t('tcWithoutSources', { count: map.withoutSources })}</p>
        )}
        <div className="tl-scroll fill tl-table pick wrap">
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
                  <tr key={i} className={i === active?.i ? 'on' : ''} onClick={() => go(i)}>
                    <td>
                      <div className="feature-row">
                        {box && <span onClick={(event) => event.stopPropagation()}>{box(row)}</span>}
                        <Tap className="tl-link" on={i === active?.i}>
                          {platforms[row.engine]} · {row.question}
                        </Tap>
                      </div>
                      {findings.detail(row)}
                    </td>
                    <td>
                      {!sites.length ? (
                        t('tlUnknown')
                      ) : place ? (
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
                    <td className="end">{monthly(row)?.toLocaleString(locale) ?? '–'}</td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        </div>
      </Card>
      {active ? (
        <Answer map={map} at={active.i} domain={domain} brand={brand} ask={ask} />
      ) : (
        <Card>
          <State icon="search" title={t('tcNoMatches')} />
        </Card>
      )}
    </>
  )
}

// A long answer is stored only in part and shows that at its end.
const stored = ({ answer, answerTruncated }: StoredAnswer) => (answerTruncated ? answer + ' …' : answer)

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
  const place = map.own.places[at] ?? 0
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
          <span className="sub">{t(row.engine === 'google' ? 'tcSearches' : 'tcRequests')}</span>
          <strong>{monthly(row)?.toLocaleString(locale) ?? '–'}</strong>
        </div>
        <div>
          <span className="sub">{t('tcOwn', { domain })}</span>
          <strong className={!sites.length ? undefined : place ? 'tl-good' : 'tl-bad'}>
            {!sites.length
              ? t('tlUnknown')
              : place > sites.length || (place && row.sourcesTruncated)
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
      <ol className="tc-sources" title={row.sourcesTruncated && t('tcSourcesCut')}>
        {sites.map((site, i) => {
          const own = belongsTo(site, domain)
          const page = own ? row.sources.find((source) => source.domain === site) : undefined
          return (
            <li key={site} className={own ? 'own' : ''}>
              <b>{page?.place ?? i + 1}</b>
              <Dot name={site} own={own} />
              <bdi>{site}</bdi>
              {page?.url && (
                <small>{unknownPage(page.url) ? t('tcUnknownPage') : new URL(page.url).pathname}</small>
              )}
            </li>
          )
        })}
      </ol>
      <div
        className="tl-scroll short"
        tabIndex={0}
        role="region"
        aria-label={t('tlAnswer')}
        title={row.answerTruncated && t('tcAnswerCut')}
      >
        {row.answer.trim() ? (
          <AnswerText text={stored(row)} own={[domain, ...(brand ? [brand] : [])]} />
        ) : (
          t('tcMissingAnswer')
        )}
      </div>
    </Card>
  )
}

// The parent keeps the bought report, the rights and every purchase.
export function AiCheckerResult({
  report,
  compact,
  watch,
  domain,
  brand,
  ask,
}: {
  report: CheckResults['mentions']['report']
  compact?: boolean
  watch?: Watch | undefined
  domain: string
  brand?: string
  ask?: (question: string) => void
}) {
  const { t } = useSessionPage()
  const [at, setAt] = useState(0)
  const map = sourceMap(report.rows, domain)
  const { box, bar } = useSelection(watch)
  const all = {
    ...map,
    questions: [...map.questions, ...report.rows.filter((row) => !row.sources.length)],
  }
  if (!all.questions.length)
    return (
      <Card>
        <State icon="search" title={t('tcEmpty')} description={t('tcEmptyHint')} />
      </Card>
    )
  const chosen = Math.min(at, all.questions.length - 1)
  return (
    <div className="tl-stack">
      {!compact && map.questions.length > 0 && (
        <div className="tl-row wide-left">
          <SourceGrid map={map} at={Math.min(chosen, map.questions.length - 1)} go={setAt} />
          <Status map={map} domain={domain} />
        </div>
      )}
      {bar}
      <div className="tl-row">
        <Questions map={all} at={chosen} go={setAt} box={box} domain={domain} brand={brand} ask={ask} />
      </div>
    </div>
  )
}
