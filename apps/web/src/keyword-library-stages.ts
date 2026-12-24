import { useMemo } from 'react'
import {
  defaultStages,
  type DefaultStage,
  type KeywordStage,
  type LookColor,
} from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import type { Translate } from './messages.ts'

// Names of the five standard columns until a website renames them.
export const stageLabel = {
  backlog: 'klStageBacklog',
  researched: 'klStageResearched',
  in_progress: 'klStageInProgress',
  published: 'klStagePublished',
  archived: 'klStageArchived',
} as const satisfies Record<DefaultStage, Parameters<Translate>[0]>
const defaultTone = {
  backlog: 'slate',
  researched: 'blue',
  in_progress: 'amber',
  published: 'teal',
  archived: 'red',
} as const satisfies Record<DefaultStage, LookColor>
const isDefault = (key: string): key is DefaultStage =>
  (defaultStages as readonly string[]).includes(key)

export function useKeywordStages(enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-stages'],
    async (signal) => {
      const res = await client.keywordStages(signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    enabled,
  )
}

export type StageLook = {
  key: string
  name: string | null
  label: string
  tone: LookColor
  count: number
}
export function stageName(stage: Pick<KeywordStage, 'key' | 'name'>, t: Translate) {
  return stage.name ?? (isDefault(stage.key) ? t(stageLabel[stage.key]) : stage.key)
}
// The board columns of the website in their order, with name and color for
// every view. Before they load, the five standard columns stand in.
export function useStages() {
  const { t } = usePage()
  const query = useKeywordStages()
  return useMemo(() => {
    const stored: Pick<KeywordStage, 'key' | 'name' | 'color' | 'count'>[] =
      query.data?.stages ??
      defaultStages.map((key) => ({ key, name: null, color: defaultTone[key], count: 0 }))
    const list: StageLook[] = stored.map((stage) => ({
      key: stage.key,
      name: stage.name,
      label: stageName(stage, t),
      tone: stage.color,
      count: stage.count,
    }))
    const byKey = new Map(list.map((stage) => [stage.key, stage]))
    return {
      list,
      loaded: !!query.data,
      label: (key: string) => byKey.get(key)?.label ?? (isDefault(key) ? t(stageLabel[key]) : key),
      tone: (key: string): LookColor =>
        byKey.get(key)?.tone ?? (isDefault(key) ? defaultTone[key] : 'slate'),
      options: list.map((stage) => ({
        value: stage.key,
        label: stage.label,
        look: 'look-' + stage.tone,
      })),
    }
  }, [query.data, t])
}
export type Stages = ReturnType<typeof useStages>
