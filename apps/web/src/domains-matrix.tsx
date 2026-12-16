import { useMemo, useState } from 'react'
import { normalize, pageSize } from '@crawlfoundry/contracts/keywords'
import { Button, DataTable, Field, Notice } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import type { DomainSample } from './domains-data.ts'
import { matrixRows } from './domains-matrix-data.ts'
import { readingLabel } from './keyword-library-data.ts'

type Row = ReturnType<typeof matrixRows>[number]
type Cell = Row['cells'][number]

function Position({ rank }: { rank: Cell['now'] }) {
  const { t } = usePage()
  if (rank != null) return <strong>#{rank}</strong>
  const known = rank === null
  return (
    <span title={t(known ? 'doMiss' : 'dmUncertain')}>
      <span aria-hidden="true">{known ? '–' : '?'}</span>
      <span className="sr">{t(known ? 'doMiss' : 'dmUncertain')}</span>
    </span>
  )
}

function Reading({ cell, phrase }: { cell: Cell; phrase: string }) {
  const { t } = usePage()
  const { before, now, domain, change } = cell
  const direction =
    before === undefined || now === undefined || before === now
      ? ''
      : now !== null && (before === null || before > now)
        ? 'dm-better'
        : 'dm-worse'
  return (
    <>
      <bdi className="dm-cell-domain sub" aria-hidden="true">
        {domain}
      </bdi>
      <span className={'dm-pair ' + direction}>
        <Position rank={before} /> → <Position rank={now} />
      </span>
      {change && (
        <details className="dm-page-change">
          <summary aria-label={t('dmMatrixProof', { domain, keyword: phrase })}>
            {t('dmMatrixSwitch')}
          </summary>
          <span className="sub">{t('dmEarlier')}</span>
          <a target="_blank" rel="noopener noreferrer" href={change.from}>
            <bdi>{change.from}</bdi>
          </a>
          <span className="sub">{t('dmLatest')}</span>
          <a target="_blank" rel="noopener noreferrer" href={change.to}>
            <bdi>{change.to}</bdi>
          </a>
        </details>
      )}
    </>
  )
}

export function RankMatrix({ data, source }: { data: DomainSample; source: string | undefined }) {
  const { t, locale } = usePage()
  const [text, find] = useState('')
  const [changed, restrict] = useState(false)
  const [page, go] = useState(1)
  const pairs = useMemo(() => matrixRows(data), [data])
  if (!pairs.length) return <Notice title={t('dmNoHistory')} icon="history" />
  const needle = normalize(text)
  const rows = pairs.filter(
    (row) =>
      (!changed || row.cells.some((cell) => cell.change)) && normalize(row.phrase).includes(needle),
  )
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    ...(!source && { timeStyle: 'medium' }),
    timeZone: 'UTC',
  })
  return (
    <>
      <div className="feature-toolbar">
        <Field
          label={t('keyword')}
          value={text}
          maxLength={180}
          change={(next) => {
            find(next)
            go(1)
          }}
        />
        <Button
          aria-pressed={changed}
          active={changed}
          icon="filter"
          onClick={() => {
            restrict(!changed)
            go(1)
          }}
        >
          {t('dmMatrixChanged')}
        </Button>
        <span className="sub" role="status">
          {t('doMatches', { n: rows.length, total: pairs.length })}
        </span>
        <Pages page={page} total={rows.length} limit={pageSize} change={go} />
      </div>
      <div className="dm-matrix" tabIndex={0} role="region" aria-label={t('dmMatrix')}>
        <DataTable<Row>
          caption={t('dmMatrix')}
          rows={rows.slice((page - 1) * pageSize, page * pageSize)}
          identify={(row) => row.phrase}
          empty={<Notice title={t(changed ? 'dmMatrixNoPage' : 'kwNoResults')} icon="filter" />}
          columns={[
            {
              id: 'keyword',
              title: t('keyword'),
              mobile: true,
              display: ({ phrase, latest, previous }) => (
                <>
                  <strong>
                    <bdi>{phrase}</bdi>
                  </strong>
                  <div className="sub">
                    {format.format(previous.observedAt)} → {format.format(latest.observedAt)} UTC
                  </div>
                  <div className="sub">
                    <bdi>{source ?? t(readingLabel(latest.source))}</bdi> · {t('kwDepth')} {latest.depth}
                  </div>
                </>
              ),
            },
            ...data.domains.map((domain, i) => ({
              id: domain,
              title: domain,
              mobile: true,
              display: ({ phrase, cells }: Row) => {
                const cell = cells[i]
                return cell && <Reading cell={cell} phrase={phrase} />
              },
            })),
          ]}
        />
      </div>
      <div className="feature-footer sub stack compact">
        <span>{t('dmMatrixCoverage', { matched: pairs.length, total: data.rows.length })}</span>
        <span>{t('dmMatrixHint')}</span>
      </div>
    </>
  )
}
