import { useState, type ReactNode } from 'react'
import { Bar, Button, Course, Dot, Segments, State, StepBars, Table } from '@crawlfoundry/ui'
import {
  backlinkReport,
  domainFilters,
  filterDomains,
  ratedFrom,
  singleLinks,
  strongFrom,
  suspectFrom,
  type BacklinkCheck,
  type BacklinkReport,
  type DomainFilter,
  type LinkingDomain,
  type LostLink,
} from '@crawlfoundry/contracts/backlink-check'
import { SingleLinks } from './backlink-check-links.tsx'
import { useSessionPage } from './context.ts'
import { exportRows } from './delimited.ts'
import { Card } from './tools-parts.tsx'

const kinds: Record<string, string> = { 'message-boards': 'forums', unknown: 'other' }
const known = ['blogs', 'cms', 'ecommerce', 'forums', 'news', 'organization', 'wikis']
function useNames() {
  const { t, locale } = useSessionPage()
  return {
    kind: (name: string | null) => {
      if (name === null) return '–'
      const kind = kinds[name] ?? name
      return kind === 'other' || known.includes(kind) ? t('tkKindName', { kind }) : name
    },
    month: (day: string) =>
      new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
        Date.parse(day),
      ),
    number: (value: number) => value.toLocaleString(locale),
  }
}

function Question({
  title,
  verdict,
  rating,
  children,
  figure,
}: {
  title: string
  verdict: string
  rating: 'good' | 'medium' | 'bad' | null
  children: ReactNode
  figure: ReactNode
}) {
  const { t } = useSessionPage()
  return (
    <Card className="tk-question">
      <div>
        <h2>{title}</h2>
        <p>
          {rating ? <strong className={'tl-' + rating}>{verdict}</strong> : t('tkNoRating')} {children}
        </p>
      </div>
      {figure}
    </Card>
  )
}

const tiles = 92
function Tiles({ scores, suspect }: { scores: number[]; suspect: number }) {
  const { t, locale } = useSessionPage()
  if (!scores.length) return null
  const count = Math.min(tiles, scores.length)
  // Long lists are drawn as an even sample of the sorted scores.
  const shown = Array.from(
    { length: count },
    (_, i) => scores[Math.floor(((i + 0.5) * scores.length) / count)]!,
  )
  return (
    <div
      className="tk-tiles"
      role="img"
      aria-label={t('tkCleanText', {
        suspect: suspect.toLocaleString(locale),
        tested: scores.length.toLocaleString(locale),
      })}
    >
      {shown.map((score, i) => (
        <i key={i} className={score >= suspectFrom ? 'bad' : score >= suspectFrom / 2 ? 'medium' : ''} />
      ))}
    </div>
  )
}

type Shown = DomainFilter | 'lost'
type Row = LinkingDomain | LostLink
const filterLabels = {
  all: 'tkAll',
  strong: 'tkStrongOnly',
  fresh: 'tkFresh',
  suspect: 'tkSuspect',
} as const

function Rows({ rows, filter, detailed }: { rows: Row[]; filter: Shown; detailed: boolean }) {
  const { t } = useSessionPage()
  const { kind, month, number } = useNames()
  const lost = filter === 'lost'
  return (
    <div className="tl-wide tl-table tk-table">
      <Table caption={t(lost ? 'tkLostLinks' : 'tkDomains')}>
        <thead>
          <tr>
            <th>{t('tlWebsite')}</th>
            <th className="end" title={t('tkAuthorityHint')}>
              {t(filter === 'suspect' ? 'tkSuspicion' : 'tkAuthority')}
            </th>
            {detailed && (
              <>
                <th className="extra">{t('tkKind')}</th>
                <th className="extra">{t('tkAnchor')}</th>
                <th className="extra">{t('tkTarget')}</th>
              </>
            )}
            {!lost && <th className="end">{t('tkLinks')}</th>}
            <th className="end">{t(lost ? 'tkSeen' : 'tkSince')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const day = 'seen' in row ? row.seen : row.first
            return (
              <tr key={i}>
                <td title={'from' in row ? row.from : undefined}>
                  <Dot name={row.domain} />
                  <bdi>{row.domain}</bdi>
                  {filter === 'all' && 'fresh' in row && row.fresh && (
                    <b className="tl-good">{t('tkNewMark')}</b>
                  )}
                  {'linked' in row && row.linked && <b className="tl-good">{t('tkLinkedMark')}</b>}
                </td>
                <td className="end">
                  {filter === 'suspect' ? (
                    <strong className="tl-bad">{row.spam}</strong>
                  ) : (
                    <strong className={(row.authority ?? 0) >= strongFrom ? 'tl-good' : ''}>
                      {row.authority ?? '–'}
                    </strong>
                  )}
                </td>
                {detailed && (
                  <>
                    <td className="extra">{kind(row.kind)}</td>
                    <td className="extra">{row.anchor ?? (row.page ? t('tkNoText') : '–')}</td>
                    <td className="extra sub">{row.page ?? '–'}</td>
                  </>
                )}
                {'links' in row && (
                  <td className="end">{row.links === null ? '–' : number(row.links)}</td>
                )}
                <td className="end sub">{day ? month(day) : '–'}</td>
              </tr>
            )
          })}
        </tbody>
      </Table>
    </div>
  )
}

function Domains({
  lead,
  report,
  name,
  more,
  checkLost,
  exportDisabled,
}: {
  // The switch to the single links, when there are any.
  lead: ReactNode
  exportDisabled: boolean
  report: BacklinkReport
  name: string
  more: ReactNode
  checkLost: ReactNode
}) {
  const { t } = useSessionPage()
  const { kind, number } = useNames()
  const [filter, setFilter] = useState<Shown>('all')
  const [size, setSize] = useState(10)
  const { lost } = report
  const rows: Row[] = filter === 'lost' ? (lost?.rows ?? []) : filterDomains(report.domains, filter)
  const sample =
    filter !== 'lost'
      ? report.sample
      : lost && lost.total > lost.rows.length
        ? { rated: lost.rows.length, total: lost.total }
        : null
  const next = filter === 'lost' ? null : more
  const save = () => {
    const head = [
      t('tlWebsite'),
      t('tkAuthority'),
      t('tkSuspicion'),
      t('tkKind'),
      t('tkAnchor'),
      t('tkTarget'),
    ]
    exportRows(filter === 'lost' ? name + '-lost' : name, [
      filter === 'lost'
        ? [...head, t('tkFrom'), t('tkSince'), t('tkSeen')]
        : [...head, t('tkLinks'), t('tkSince')],
      ...rows.map((row) => [
        row.domain,
        row.authority,
        row.spam,
        row.kind === null ? null : kind(row.kind),
        row.anchor,
        row.page,
        ...('seen' in row ? [row.from, row.first, row.seen] : [row.links, row.first]),
      ]),
    ])
  }
  return (
    <Card
      lead={lead}
      title={lead ? undefined : t(filter === 'lost' ? 'tkLostLinks' : 'tkDomains')}
      tools={
        <>
          <Segments
            label={t('tkFilter')}
            value={filter}
            change={(value) => {
              setFilter(value)
              setSize(10)
            }}
            options={[
              ...domainFilters.map((value) => ({
                value,
                label: t(filterLabels[value], { count: filterDomains(report.domains, value).length }),
              })),
              // Without a count while lost links were not checked.
              { value: 'lost', label: lost ? t('tkLost', { count: lost.total }) : t('tkLostOpen') },
            ]}
          />
          <Button icon="download" disabled={exportDisabled || !rows.length} onClick={save}>
            {t('tkExport')}
          </Button>
        </>
      }
    >
      {rows.length ? (
        <Rows
          rows={rows.slice(0, size)}
          filter={filter}
          detailed={filter === 'lost' || report.domains.some((row) => row.page !== null)}
        />
      ) : filter === 'lost' && !lost ? (
        <div className="tk-open">
          <p className="sub">{t('tkLostUnchecked')}</p>
          {checkLost}
        </div>
      ) : (
        <p className="sub">{t(filter === 'lost' ? 'tkLostNone' : 'tkNone')}</p>
      )}
      {(rows.length > size || sample || next) && (
        <footer className="tk-foot">
          {rows.length > size ? (
            <Button variant="link" onClick={() => setSize(size + 50)}>
              {t('tlMore', { count: Math.min(50, rows.length - size) })}
            </Button>
          ) : (
            <span />
          )}
          <span className="tl-tools">
            {sample && (
              <span className="sub">
                {t(filter === 'lost' ? 'tkLostSample' : 'tkSample', {
                  rated: number(sample.rated),
                  total: number(sample.total),
                })}
              </span>
            )}
            {next}
          </span>
        </footer>
      )}
    </Card>
  )
}

function Shares({ title, rows }: { title: string; rows: { name: string; count: number }[] }) {
  const { number } = useNames()
  const shown = rows.slice(0, 7)
  return (
    <Card title={title}>
      <ul className="tl-rank plain">
        {shown.map((row, i) => (
          <li key={i}>
            <bdi title={row.name}>{row.name}</bdi>
            <Bar value={row.count} max={shown[0]!.count} tone="backlinks" />
            <strong>{number(row.count)}</strong>
          </li>
        ))}
      </ul>
    </Card>
  )
}

// Both slots hold the parent's buttons with their price: `more` buys the next
// page of domains, `checkLost` the lost links.
export function BacklinkCheckResult({
  data,
  more,
  checkLost,
  exportDisabled,
}: {
  exportDisabled: boolean
  data: BacklinkCheck
  more?: ReactNode
  checkLost?: ReactNode
}) {
  const { t, locale } = useSessionPage()
  const { kind, month, number } = useNames()
  const report = backlinkReport(data)
  const links = singleLinks(data)
  const [view, setView] = useState<'domains' | 'links'>('domains')
  const { strength, growth, clean } = report
  if (report.total === 0 && !report.domains.length && !report.lost?.rows.length)
    return (
      <Card>
        <State
          icon="link"
          title={t('tkEmpty')}
          description={t('tkEmptyText', { domain: data.domain })}
        />
      </Card>
    )
  const range = growth.range
  const lead = (
    <Segments
      label={t('tkView')}
      value={view}
      change={setView}
      options={[
        { value: 'domains', label: t('tkViewDomains') },
        { value: 'links', label: t('tkViewLinks') },
      ]}
    />
  )
  const shares = [
    {
      title: t('tkAnchors'),
      rows: report.anchors.map((row) => ({ ...row, name: row.name ?? t('tkNoText') })),
    },
    { title: t('tkTargets'), rows: report.pages },
    { title: t('tkKind'), rows: report.kinds.map((row) => ({ ...row, name: kind(row.name) })) },
  ].filter((entry) => entry.rows.length)
  return (
    <div className="tl-stack">
      <Question
        title={t('tkStrong')}
        rating={strength.rating}
        verdict={t('tkStrength', { rating: strength.rating ?? 'bad' })}
        figure={
          strength.rated > 0 && (
            <StepBars
              axis={t('tkAuthority')}
              hint={t('tkAuthorityHint')}
              steps={strength.steps.map((step) => ({
                label: `${step.from}–${step.to}`,
                value: step.count,
                text: number(step.count),
                good: step.from >= strongFrom,
              }))}
            />
          )
        }
      >
        {report.total !== null &&
          t('tkReferring', { domains: number(report.total), domain: data.domain })}{' '}
        {strength.rated > 0 &&
          t('tkStrengthText', {
            rated: number(strength.rated),
            strong: strength.strong,
            from: ratedFrom,
          })}
      </Question>
      <Question
        title={t('tkGrowing')}
        rating={growth.rating}
        verdict={t('tkGrowth', { rating: growth.rating ?? 'bad' })}
        figure={
          growth.history.length > 1 ? (
            <Course
              label={t('tkDomains')}
              number={number}
              points={growth.history.map((row) => ({ label: month(row.date), value: row.domains }))}
            />
          ) : (
            <p className="sub">{t('tkNoHistory')}</p>
          )
        }
      >
        {range &&
          t(range.change > 0 ? 'tkGained' : range.change < 0 ? 'tkDropped' : 'tkSteady', {
            since: month(range.from.date),
            count: number(Math.abs(range.change)),
          })}
      </Question>
      <Question
        title={t('tkClean')}
        rating={clean.rating}
        verdict={t('tkCleanness', { rating: clean.rating ?? 'bad' })}
        figure={<Tiles scores={clean.scores} suspect={clean.suspect} />}
      >
        {clean.tested > 0 &&
          t('tkCleanText', {
            suspect: clean.suspect.toLocaleString(locale),
            tested: clean.tested.toLocaleString(locale),
          })}{' '}
        {clean.followSample
          ? t('tkFollow', {
              count: number(clean.followSample.count),
              share: clean.followSample.share.toLocaleString(locale, { style: 'percent' }),
            })
          : clean.follow !== null &&
            t('tkFollowMinimum', {
              share: clean.follow.toLocaleString(locale, { style: 'percent', roundingMode: 'floor' }),
            })}
      </Question>
      {view === 'links' ? (
        <SingleLinks
          lead={lead}
          rows={links}
          total={data.links?.total ?? links.length}
          name={`links-${data.domain}-${data.date}`}
          exportDisabled={exportDisabled}
        />
      ) : (
        <Domains
          lead={links.length > 0 && lead}
          report={report}
          name={`backlinks-${data.domain}-${data.date}`}
          more={more}
          checkLost={checkLost}
          exportDisabled={exportDisabled}
        />
      )}
      {shares.length > 0 && (
        <div className={'tl-row n' + shares.length}>
          {shares.map((entry) => (
            <Shares key={entry.title} {...entry} />
          ))}
        </div>
      )}
    </div>
  )
}
