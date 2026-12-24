import { useState } from 'react'
import type { DataSource, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { Button } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import type { Label, Locale, Translate } from './messages.ts'

export const sourceLabel = {
  ranking: 'acSourceRanking',
  gap: 'acSourceGap',
  link: 'acSourceLink',
  market: 'acSourceMarket',
  spam: 'acSourceSpam',
} as const satisfies Record<DataSource, Label>
// What there is to do. The source stays the line below the title.
export const dataTitle = {
  ranking: 'acTitleRanking',
  gap: 'acTitleGap',
  link: 'acTitleLink',
  market: 'acTitleRanking',
  spam: 'acTitleSpam',
} as const satisfies Record<DataSource, Label>
export function dataDeadline(task: DataWorkPackage) {
  return Math.min(task.before.expiresAt, task.after?.expiresAt ?? Infinity)
}

export function useDataWork() {
  const { client, site } = usePage()
  return useSiteQuery(['data-work'], async (signal) => {
    const result = await client.dataWork(signal)
    if (
      result.workspaceId !== site.workspaceId ||
      result.packages.some((task) => task.workspaceId !== site.workspaceId)
    )
      throw new RequestError('proxy')
    return result.packages
  })
}

// Reads only data the workspace already stored. The server adds each subject once.
export function CreateDataWork() {
  const { t, client, site } = usePage()
  const command = useCommand()
  const [created, setCreated] = useState<number>()
  if (!site.canStart || !(site.modules?.includes('keywords') || site.modules?.includes('backlinks')))
    return null
  return (
    <>
      <Button
        icon="list"
        disabled={command.busy}
        onClick={() =>
          command.run(
            () => client.createDataWork(),
            (result) => setCreated(result.created ?? 0),
          )
        }
      >
        {t('acDataCreate')}
      </Button>
      <span role="status" className="sub">
        {created === undefined
          ? null
          : created
            ? t('acDataCreated', { count: created })
            : t('acDataNone')}
      </span>
      {command.error !== undefined && (
        <LoadProblem error={command.error} {...(command.retryable ? { retry: command.retry } : {})} />
      )}
    </>
  )
}

// The latest stored reading of a data work package in one line.
export function dataReading(t: Translate, locale: Locale, task: DataWorkPackage) {
  const item =
    task.after?.state === 'retained' ? task.after : task.before.state === 'retained' ? task.before : null
  if (!item) return null
  const value = item.snapshot
  const reading =
    value.source === 'link'
      ? t('acDataStatus', { status: value.status, links: value.links.toLocaleString(locale) })
      : value.source === 'spam'
        ? value.spam === null || value.links === 0
          ? t('acDataSpamGone')
          : t('acDataSpam', { spam: value.spam, links: value.links.toLocaleString(locale) })
        : value.position === null
          ? t('acDataGone')
          : value.source === 'gap'
            ? t('acDataRival', { rival: value.rival, position: value.position })
            : value.source === 'market'
              ? marketReading(value, value.position)
              : t('acDataPosition', { position: value.position })
  function marketReading(
    signal: Extract<DataWorkPackage['before'], { state: 'retained' }>['snapshot'] & {
      source: 'market'
    },
    position: number,
  ) {
    switch (signal.signal) {
      case 'striking':
        return t('acSignalStriking', { position })
      case 'pageTwo':
        return t('acSignalPageTwo', { position })
      case 'feature':
        return t('acSignalFeature', {
          traffic: (signal.traffic ?? 0).toLocaleString(locale),
          count: signal.features?.length ?? 0,
        })
      case 'authority':
        return t('acSignalAuthority', {
          own: (signal.own ?? 0).toLocaleString(locale),
          average: (signal.average ?? 0).toLocaleString(locale),
        })
    }
  }
  return reading
}
