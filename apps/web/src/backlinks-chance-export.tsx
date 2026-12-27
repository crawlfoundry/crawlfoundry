import { useEffect } from 'react'
import type { z } from 'zod'
import type { BacklinkTable, BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'
import type { LinkGapAnswer, LinkGapQuery } from '@crawlfoundry/contracts/competitor-insights'
import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { listLimit } from '@crawlfoundry/contracts/market-insights'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { exportRows } from './delimited.ts'
import { ExportBacklinks } from './backlinks-export.tsx'
import { gapRows, sitePageRows, type SitePage } from './backlinks-search-gap-data.ts'
import { useBacklinks, type BacklinkTarget } from './backlinks-state.ts'
import { fileCheck } from './export-backlinks.ts'
import { useMarketExport } from './market-export.tsx'

type GapPage = z.output<typeof LinkGapAnswer>

// What stands behind the shown chances and has to be allowed to leave.
export const listChecks = (data: BacklinkTable | undefined) => (data ? fileCheck(data, undefined) : [])
export const gapChecks = (rivals: string[]): MarketExport[] => [{ kind: 'linkGaps', rivals }]

export function useChanceCopy(checks: MarketExport[]) {
  const { problem, pending, run } = useMarketExport(checks)
  const copy = (rows: string[]) =>
    run({
      checks,
      write: () => {
        navigator.clipboard.writeText(rows.join('\n')).catch(() => undefined)
      },
    })
  return { problem, pending, copy }
}

// The files of the chances. Lost domains are a list like any other and use its window. The
// missing domains and the own pages join several sources and leave as one table each.
export function ExportChances({
  target,
  gaps,
  lost,
  pages,
  asked,
  done,
}: {
  target: BacklinkTarget
  // The shown filter and order, and the competitors the list compares with.
  gaps: { query: LinkGapQuery; rivals: string[] } | undefined
  lost: { query: BacklinkTableQuery & { table: 'domains' }; data: BacklinkTable | undefined } | undefined
  pages: { rows: SitePage[]; data: BacklinkTable | undefined } | undefined
  asked: boolean
  done: () => void
}) {
  const { t } = usePage()
  const api = useBacklinks()
  const file = useMarketExport([target.domain, !gaps, !pages])
  const name = (kind: string, day: string) => ['backlinks', kind, target.domain, day].join('-')
  const { data, rows } = pages ?? {}
  useEffect(() => {
    if (!asked || lost) return
    if (gaps)
      file.run(async (signal) => {
        const found: GapPage['rows'] = []
        let next: string | null = null
        do {
          const page: GapPage = await api.gaps(
            { ...gaps.query, limit: listLimit, ...(next && { cursor: next }) },
            signal,
          )
          found.push(...page.rows)
          next = page.nextCursor
          if (!next && found.length !== page.total) throw new RequestError('conflict')
        } while (next)
        const day = new Date().toISOString().slice(0, 10)
        return {
          checks: gapChecks(gaps.rivals),
          write: () => exportRows(name('gaps', day), gapRows(found, t)),
        }
      })
    else if (rows)
      file.run({
        checks: listChecks(data),
        write: () => exportRows(name('pages', data?.date ?? ''), sitePageRows(rows, t)),
      })
    done()
  }, [asked])
  if (asked && lost?.data)
    return (
      <ExportBacklinks
        target={target}
        query={lost.query}
        data={lost.data}
        filtered={!!lost.query.text}
        close={done}
      />
    )
  return file.problem ?? null
}
