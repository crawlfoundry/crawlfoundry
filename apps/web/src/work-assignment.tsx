import { useState } from 'react'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import { Badge, Button, Panel, Select } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'

export function canApply(task: ActionPackage) {
  return !task.assignment || (task.assignment.mine && !!task.assignment.approvedAt)
}

export function Assignment({ task }: { task: ActionPackage }) {
  const { t, client, site, locale } = usePage()
  const { assignment, packageId, revision } = task
  const editing = task.state === 'open' && site.canStart
  const [member, choose] = useState('')
  const command = useCommand()
  const team = useSiteQuery(['work-team'], (signal) => client.workTeam(signal), editing)
  if (task.state === 'expired' || (!assignment && (!editing || team.data?.members.length === 0)))
    return null
  return (
    <Panel>
      <div className="proof-body stack compact">
        {assignment && (
          <div className="feature-row split">
            <strong>
              {t('acOwner')} · <bdi>{assignment.name ?? t('acReassign')}</bdi>
            </strong>
            {assignment.approvedAt && assignment.approvedBy ? (
              <Badge tone="neutral">
                {t('acApproved')} <bdi>{assignment.approvedBy}</bdi> ·{' '}
                {displayDate(assignment.approvedAt, locale)}
              </Badge>
            ) : (
              task.state === 'open' && <Badge tone="amber">{t('acNeedsApproval')}</Badge>
            )}
          </div>
        )}
        {editing && (
          <ResultPanel query={team}>
            {({ members, workspaceId }) => {
              if (!members.length || workspaceId !== task.workspaceId) return null
              return (
                <div className="actions">
                  <Select
                    label={t('acOwner')}
                    value={member}
                    disabled={command.pending}
                    change={choose}
                    options={[
                      { value: '', label: t('acSelectMember') },
                      ...members.map(({ id, name }) => ({ value: id, label: name })),
                    ]}
                  />
                  <Button
                    disabled={!member || command.pending}
                    onClick={() =>
                      command.run(
                        () => client.decide(packageId, { action: 'assign', member, revision }),
                        () => choose(''),
                      )
                    }
                  >
                    {t('acAssign')}
                  </Button>
                  {assignment?.name && !assignment.approvedAt && (
                    <Button
                      variant="primary"
                      icon="check"
                      disabled={command.pending || !!member}
                      onClick={() =>
                        command.run(() => client.decide(packageId, { action: 'approve', revision }))
                      }
                    >
                      {t('acApprove')}
                    </Button>
                  )}
                </div>
              )
            }}
          </ResultPanel>
        )}
        {editing && assignment && !canApply(task) && <p className="sub">{t('acOnlyAssignee')}</p>}
        {command.problem}
      </div>
    </Panel>
  )
}
