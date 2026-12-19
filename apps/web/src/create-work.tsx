import { useState } from 'react'
import type { DataSource, DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { Badge, Button, Dialog, Notice } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, tones, useCommand, useExpired } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'

export const sourceLabel = {
  ranking: 'acSourceRanking',
  gap: 'acSourceGap',
  link: 'acSourceLink',
  market: 'acSourceMarket',
  spam: 'acSourceSpam',
} as const satisfies Record<DataSource, Label>
const outcomeLabel = {
  open: 'open',
  waiting: 'waiting',
  declined: 'declined',
  expired: 'expired',
  improved: 'acDataImproved',
  unchanged: 'acDataUnchanged',
  worse: 'acDataWorse',
} as const satisfies Record<DataWorkPackage['state'], Label>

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

function Observation({ task }: { task: DataWorkPackage }) {
  const { t, locale } = usePage()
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
  return (
    <span className="sub">
      {reading} · {displayDate(item.checkedAt, locale)}
    </span>
  )
}

export function DataCard({ task }: { task: DataWorkPackage }) {
  const { t, client, site } = usePage()
  const command = useCommand()
  const [declining, setDeclining] = useState(false)
  const expired = useExpired(dataDeadline(task))
  const state = expired ? 'expired' : task.state
  const original = task.before.state === 'retained' ? task.before.snapshot : null
  const change = (action: 'applied' | 'declined' | 'measure') =>
    command.run(
      () => client.changeDataWork(task.packageId, { action, revision: task.revision }),
      () => setDeclining(false),
    )
  const editing = site.canStart && state !== 'expired' && state !== 'declined'
  const missing = command.error instanceof RequestError && command.error.code === 'conflict'
  return (
    <div className="panel ac-card stack compact">
      <span className="actions">
        <Badge tone="neutral">{t(sourceLabel[task.source])}</Badge>
        <Badge tone={tones[state]}>{t(outcomeLabel[state])}</Badge>
      </span>
      {original && (
        <>
          <strong>
            <bdi>
              {original.source === 'link'
                ? original.url
                : original.source === 'spam'
                  ? original.domain
                  : original.keyword}
            </bdi>
          </strong>
          {original.source !== 'link' && original.source !== 'spam' && original.url && (
            <bdi className="url-path">{original.url}</bdi>
          )}
        </>
      )}
      <Observation task={task} />
      {editing && (
        <div className="actions">
          {state === 'open' ? (
            <>
              <Button disabled={command.busy} onClick={() => setDeclining(true)}>
                {t('decline')}
              </Button>
              <Button
                variant="primary"
                icon="check"
                disabled={command.busy}
                onClick={() => change('applied')}
              >
                {t('manual')}
              </Button>
            </>
          ) : (
            state !== 'improved' && (
              <Button icon="audit" disabled={command.busy} onClick={() => change('measure')}>
                {t('recheck')}
              </Button>
            )
          )}
        </div>
      )}
      {command.error !== undefined &&
        !declining &&
        (missing ? (
          <Notice tone="amber" title={t('acDataMissing')} />
        ) : (
          <LoadProblem error={command.error} {...(command.retryable ? { retry: command.retry } : {})} />
        ))}
      {declining && (
        <Dialog
          title={t('declineTitle')}
          closeLabel={t('close')}
          close={() => {
            if (!command.busy) setDeclining(false)
          }}
        >
          <div className="stack">
            <p>{t('declineExplain')}</p>
            {command.error !== undefined && (
              <Notice tone="red" alert title={t(errorLabel(command.error))} />
            )}
            <div className="actions end">
              <Button disabled={command.busy} onClick={() => setDeclining(false)}>
                {t('cancel')}
              </Button>
              <Button disabled={command.busy} onClick={() => change('declined')}>
                {t('decline')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
