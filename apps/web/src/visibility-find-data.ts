import { useMemo, useRef } from 'react'
import {
  FreeSource,
  runLimits,
  type CandidateQuery,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { useCandidatePages, useCandidates, type Discovery } from './keyword-discovery-data.ts'
import {
  leadingGroups,
  morePages,
  type Group,
  type Groups,
  type Question,
} from './visibility-find-rows.ts'

const { pageSize } = runLimits
const questions = (part: { questionGroups: Group[]; page: number }): CandidateQuery => ({
  ...{ tab: 'questions', groupedQuestions: true },
  ...{ ...part, pageSize },
})
const free: CandidateQuery = {
  ...{ tab: 'questions', groupedQuestions: true, sources: [...FreeSource.options] },
  ...{ page: 1, pageSize: 1 },
}
export type Found = { groups: Groups; rows: Question[] }

// The questions of one research in the order of the server. New answers replace the list at once
// when all of them are here, so it never shrinks in between.
export function useFound(discovery: Discovery, run: RunSummary | undefined, open: ReadonlySet<Group>) {
  const first = useCandidates(discovery, run, questions({ questionGroups: leadingGroups, page: 1 }))
  const here = first.data?.run === run?.number ? first.data : undefined
  const groups = here?.groups
  const rest = useCandidatePages(
    discovery,
    run,
    groups ? morePages(groups, open, pageSize).map(questions) : [],
  )
  const found = useMemo((): Found | undefined => {
    if (!here || !groups || rest.pages.some((page) => !page)) return undefined
    const rows = new Map<string, Question>()
    for (const page of [here, ...rest.pages])
      for (const row of page?.rows ?? []) if (!rows.has(row.key)) rows.set(row.key, row)
    return { groups, rows: [...rows.values()] }
  }, [here, groups, rest])
  const kept = useRef<{ run: number | undefined; found: Found }>(undefined)
  if (found) kept.current = { run: run?.number, found }
  return {
    // Everything asked for is here, nothing stands in from before.
    current: !!found && !first.isPlaceholderData,
    found: found ?? (kept.current?.run === run?.number ? kept.current?.found : undefined),
    failed: first.isError ? first : rest.failed,
  }
}

// How many questions came without a purchase.
export function useFreeCount(discovery: Discovery, run: RunSummary | undefined) {
  const { data } = useCandidates(discovery, run, free)
  return data && data.run === run?.number ? data.total : undefined
}
