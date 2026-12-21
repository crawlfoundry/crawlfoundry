import { useState } from 'react'
import { Button, EmptyState, GhostTable, Notice, Table } from '@crawlfoundry/ui'
import { platformHosts, poolHost, poolLimit } from '@crawlfoundry/contracts/competitors'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { usePoolMembers } from './competitor-pool.tsx'
import { CompetitorPool } from './competitor-pool.tsx'
import { rivalRows, shortHost, type KeywordGap, type Line, type Side } from './competitors-data.ts'
import { Mark, Meter } from './competitors-chart.tsx'
import { Card, DomainName, FetchButton, type Shared } from './competitors-parts.tsx'

// Market views of the analysis: keyword gaps, organic competitors as pool
// suggestions and the compact hint where only the own measurement could answer.

// Keywords of the rivals the domain lacks, one row per keyword, the most traffic first.
type GapRow = {
  phrase: string
  volume: number | null
  traffic: number
  rivals: { side: Side; position: number }[]
}
function gapRows(shared: Shared, rivals: Side[]) {
  const rows = new Map<string, GapRow>()
  for (const side of rivals) {
    const gap = shared.keywordGaps.get(side.host)
    for (const row of gap?.report.rows ?? []) {
      const key = row.phrase.toLowerCase()
      const entry = rows.get(key) ?? {
        phrase: row.phrase,
        volume: row.stats?.volume ?? null,
        traffic: 0,
        rivals: [],
      }
      entry.rivals.push({ side, position: row.position })
      entry.traffic += row.traffic ?? 0
      entry.volume ??= row.stats?.volume ?? null
      rows.set(key, entry)
    }
  }
  return [...rows.values()].toSorted(
    (a, b) =>
      b.rivals.length - a.rivals.length ||
      (b.volume ?? 0) - (a.volume ?? 0) ||
      b.traffic - a.traffic ||
      a.phrase.localeCompare(b.phrase),
  )
}
function gapLines(shared: Shared, domain: string | undefined, rivals: Side[]): Line[] {
  return domain
    ? rivals
        .filter((s) => !shared.keywordGaps.has(s.host))
        .map((s) => ({ domain, module: 'gap', rival: s.host }))
    : []
}
function newestGap(gaps: Map<string, { date: string; report: KeywordGap }>) {
  return [...gaps.values()]
    .map((g) => g.date)
    .sort()
    .at(-1)
}

// Overview card without the own measurement: how many keywords each rival has that you lack.
export function KeywordGapCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const rivals = shared.sides.slice(1)
  const lines = gapLines(shared, shared.gapDomain, rivals)
  const counts = rivals.map((side) => {
    const gap = shared.keywordGaps.get(side.host)
    return {
      side,
      gap,
      count: gap?.report.rows.length ?? 0,
      traffic: gap?.report.rows.reduce((sum, row) => sum + (row.traffic ?? 0), 0) ?? 0,
    }
  })
  const max = Math.max(1, ...counts.map((c) => c.count))
  const date = newestGap(shared.keywordGaps)
  return (
    <Card
      title={t('caKeywordGap')}
      note={date ? t('caAsOf', { date: formatDay(date, locale, false) }) : t('caKeywordGapIntro')}
      foot={
        <span className="ca-legend">
          <span>{t('caKeywordGapFoot')}</span>
          <span className="ca-grow" />
          {lines.length > 0 && <FetchButton shared={shared} lines={lines} domain={t('caKeywordGap')} />}
        </span>
      }
    >
      <div className="ca-mini">
        <Table caption={t('caKeywordGap')}>
          <thead>
            <tr>
              <th scope="col">
                <span className="ca-hidden">{t('caDomain')}</span>
              </th>
              <th scope="col">{t('caKeywordGapShare')}</th>
              <th scope="col" className="number">
                {t('caKeywordsCol')}
              </th>
            </tr>
          </thead>
          <tbody>
            {counts.map(({ side, gap, count }) => (
              <tr key={side.host}>
                <th scope="row">
                  <DomainName side={side} short />
                </th>
                {gap ? (
                  <>
                    <td className="ca-bar-cell">
                      <Meter parts={[{ share: count / max, color: side.color }]} />
                    </td>
                    <td className="number">
                      <b className="ca-num">{fmt.int(count)}</b>
                    </td>
                  </>
                ) : (
                  <td colSpan={2} className="ca-row-fetch">
                    <FetchButton
                      shared={shared}
                      lines={[{ domain: shared.gapDomain ?? '', module: 'gap', rival: side.host }]}
                      domain={side.host}
                      small
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

// The keyword gap as a table: keywords the rivals rank for and the own website lacks.
export function KeywordGapTable({ shared, rivals }: { shared: Shared; rivals?: Side[] }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const list = rivals ?? shared.sides.slice(1)
  const [shown, setShown] = useState(50)
  const rows = gapRows(shared, list)
  const lines = gapLines(shared, shared.gapDomain, list)
  const date = newestGap(shared.keywordGaps)
  const fetched = list.filter((s) => shared.keywordGaps.has(s.host)).length
  return (
    <section className="panel ca-table-card ca-keyword-gap">
      <header className="panel-title ca-toolbar">
        <h2>{t('caKeywordGap')}</h2>
        <span className="ca-note">
          {date
            ? t('caKeywordGapNote', {
                count: fmt.int(rows.length),
                date: t('caAsOf', { date: formatDay(date, locale, false) }),
              })
            : t('caKeywordGapIntro')}
        </span>
        <span className="ca-grow" />
        {lines.length > 0 && (
          <FetchButton
            shared={shared}
            lines={lines}
            domain={t('caKeywordGap')}
            label={fetched ? t('caLinkGapMore', { count: lines.length }) : t('caKeywordGapFetch')}
          />
        )}
      </header>
      {rows.length ? (
        <div className="ca-scroll">
          <Table caption={t('caKeywordGap')}>
            <thead>
              <tr>
                <th scope="col">{t('caKeyword')}</th>
                <th scope="col" className="number">
                  {t('caVolume')}
                </th>
                <th scope="col">{t('caRankedBy')}</th>
                <th scope="col" className="number">
                  {t('caTrafficMonth')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((row) => (
                <tr key={row.phrase}>
                  <th scope="row">
                    <bdi>{row.phrase}</bdi>
                  </th>
                  <td className="number">{fmt.int(row.volume)}</td>
                  <td>
                    <span className="ca-marks">
                      {row.rivals.map(({ side, position }) => (
                        <span key={side.host} title={side.host} className="ca-mark-chip">
                          <Mark side={side} />
                          {shortHost(side.host)} · {position}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className="number">{fmt.big(row.traffic)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <div className="ca-pad">
          <Notice
            icon="search"
            title={t(date ? 'caKeywordGapEmpty' : 'caKeywordGapNone')}
            description={t('caKeywordGapHint')}
          />
        </div>
      )}
      {rows.length > shown && (
        <footer className="ca-card-foot">
          <span className="ca-legend">
            <span>
              {t('caLinkGapFoot', {
                shown: fmt.int(shown),
                total: fmt.int(rows.length),
                fetched: fmt.int(fetched),
                rivals: fmt.int(list.length),
              })}
            </span>
            <span className="ca-grow" />
            <Button variant="ghost" onClick={() => setShown((n) => n + 50)}>
              {t('more')}
            </Button>
          </span>
        </footer>
      )}
    </section>
  )
}

// Duel without own measurement: keywords of B the left side lacks.
export function DuelKeywordGap({
  shared,
  A,
  B,
  nameA,
  nameB,
}: {
  shared: Shared
  A: Side
  B: Side
  nameA: string
  nameB: string
}) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const gap = shared.keywordGaps.get(B.host)
  const rows = (gap?.report.rows ?? [])
    .toSorted((x, y) => (y.stats?.volume ?? 0) - (x.stats?.volume ?? 0) || x.position - y.position)
    .slice(0, 8)
  const lines: Line[] = [{ domain: A.host, module: 'gap', rival: B.host }]
  return (
    <Card
      title={t('caKeywordGap')}
      note={
        gap
          ? t('caAsOf', { date: formatDay(gap.date, locale, false) })
          : t('caKeywordGapDuel', { a: nameA, b: nameB })
      }
      foot={
        <span className="ca-legend">
          {gap && (
            <span>
              {t('caKeywordGapDuelFoot', { count: fmt.int(gap.report.rows.length), name: nameA })}
            </span>
          )}
          <span className="ca-grow" />
          <FetchButton
            shared={shared}
            lines={lines}
            domain={B.host}
            label={gap ? t('caRefresh') : t('caFetch')}
          />
        </span>
      }
    >
      {rows.length ? (
        <div className="ca-mini ca-list-table">
          <Table caption={t('caKeywordGap')}>
            <thead>
              <tr>
                <th scope="col">{t('caKeyword')}</th>
                <th scope="col" className="number">
                  {t('caVolume')}
                </th>
                <th scope="col" className="number">
                  {t('caPositionShort', { name: nameB })}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.phrase}>
                  <th scope="row">
                    <bdi className="ca-truncate">{row.phrase}</bdi>
                  </th>
                  <td className="number">{fmt.int(row.stats?.volume)}</td>
                  <td className="number">{row.position}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <Notice
          icon="search"
          title={t(gap ? 'caKeywordGapEmpty' : 'caKeywordGapNone')}
          description={t('caKeywordGapDuel', { a: nameA, b: nameB })}
        />
      )}
    </Card>
  )
}

// Where only the own measurement can answer: one compact line with the way to rankings.
export function RankingsHint({ compact = false }: { compact?: boolean }) {
  const { t, site, openSite } = usePage()
  const open = (
    <Button variant={compact ? 'link' : 'plain'} onClick={() => openSite(site, '/rankings')}>
      {t('caOpenRankings')}
    </Button>
  )
  if (compact)
    return (
      <span className="ca-own-none">
        <span>{t('caOwnNone')}</span>
        {open}
      </span>
    )
  return (
    <section className="panel ca-hint">
      <Notice icon="chart" title={t('caOwnNoneTitle')} description={t('caOwnNoneText')} action={open} />
    </section>
  )
}

// The pool is empty: organic competitors from the market data of the own
// website as suggestions, beside the pool itself. Nothing needs rankings.
export function EmptyPool({ shared, changed }: { shared: Shared; changed: () => void }) {
  const { t } = usePage()
  const own = shared.sides[0]!
  const members = usePoolMembers()
  const [busy, setBusy] = useState<string>()
  const rivals = rivalRows(shared.figures.get(own.host))
    .filter((row) => {
      const host = poolHost(row.domain)
      return (
        host !== own.host &&
        !host.endsWith('.' + own.host) &&
        !members.hosts.has(host) &&
        !platformHosts.some((p) => host === p || host.endsWith('.' + p))
      )
    })
    .slice(0, 8)
  const rivalsDoc = shared.figures.get(own.host)?.rivals
  const lines: Line[] = rivalsDoc ? [] : [{ domain: own.host, module: 'rivals' }]
  const max = Math.max(1, ...rivals.map((r) => r.intersections ?? 0))
  return (
    <div className="stack ca-empty">
      <div className="ca-empty-grid">
        <Card
          title={t('caSuggestTitle')}
          note={t('caSuggestNote')}
          className="ca-suggest"
          foot={
            <span className="ca-legend">
              <span>{t('caSuggestFoot', { limit: poolLimit })}</span>
              <span className="ca-grow" />
              {lines.length > 0 && (
                <FetchButton
                  shared={shared}
                  lines={lines}
                  domain={own.host}
                  label={t('caSuggestFetch')}
                />
              )}
            </span>
          }
        >
          {rivals.length ? (
            <div className="ca-mini">
              <Table caption={t('caSuggestTitle')}>
                <thead>
                  <tr>
                    <th scope="col">{t('caDomain')}</th>
                    <th scope="col">{t('caCommon')}</th>
                    <th scope="col" className="number">
                      {t('caKeywordsCol')}
                    </th>
                    <th scope="col">
                      <span className="ca-hidden">{t('caAdd')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rivals.map((row) => (
                    <tr key={row.domain}>
                      <th scope="row">
                        <bdi className="ca-truncate">{row.domain}</bdi>
                      </th>
                      <td className="ca-bar-cell">
                        <Meter
                          parts={[
                            { share: (row.intersections ?? 0) / max, color: 'var(--viz-domain-1)' },
                          ]}
                        />
                      </td>
                      <td className="number">
                        <b className="ca-num">{shared.fmt.int(row.intersections)}</b>
                      </td>
                      <td className="number">
                        {members.canManage && (
                          <Button
                            variant="ghost"
                            icon={busy === row.domain ? 'loading' : 'plus'}
                            disabled={!!busy || members.full}
                            aria-label={t('caAddDomain', { domain: row.domain })}
                            onClick={() => {
                              setBusy(row.domain)
                              members
                                .confirm(row.domain, 'analysis')
                                .then(changed)
                                .catch(() => undefined)
                                .finally(() => setBusy(undefined))
                            }}
                          >
                            {t('caAdd')}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ) : (
            // The pool beside it adds a competitor by hand, so nothing leads elsewhere.
            <EmptyState
              state={rivalsDoc ? 'empty' : 'start'}
              height={300}
              className="ca-empty-state"
              backdrop={
                <GhostTable
                  label={t('caSuggestTitle')}
                  columns={[t('caDomain'), t('caCommon'), t('caKeywordsCol')]}
                  rows={6}
                />
              }
              title={rivalsDoc ? t('caSuggestNone') : t('caEmptyTitle')}
              note={t('caSuggestText')}
            />
          )}
        </Card>
        <CompetitorPool source="analysis" changed={changed} className="ca-empty-pool" />
      </div>
    </div>
  )
}
