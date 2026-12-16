import { Badge, Button, Icon, Notice, Panel } from '@crawlfoundry/ui'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import { usePage, displayDate, statusTone } from './context.ts'
import { advice, WorkState } from './evidence.tsx'
import { range } from './analytics-labels.ts'
import { useOpenRun } from './action-runs.tsx'
import { agentPlans } from './agent-plans.ts'

export function AgentPlans({ tasks }: { tasks: ActionPackage[] }) {
  const { t, site, locale, openSite } = usePage()
  const openRun = useOpenRun()
  const plans = agentPlans(site, tasks)
  if (!plans.length)
    return (
      <Notice
        icon="bot"
        title={t('taskIntro')}
        description={t(site.canStart ? 'taskHint' : 'readOnly')}
        action={
          <Button icon="audit" onClick={() => openSite(site, '/audit')}>
            {t('goAudit')}
          </Button>
        }
      />
    )
  return (
    <div className="stack">
      <p className="sub">{t(site.canStart ? 'apRules' : 'readOnly')}</p>
      <div className="ac-agents">
        {plans.map(({ task, item, run, next }) => {
          const search = 'url' in item ? item : undefined
          const audit = 'rule' in item ? item : undefined
          return (
            <Panel
              key={task.packageId}
              title={
                <span className="feature-row">
                  <Icon name="bot" />
                  {t(search ? 'apSearch' : 'acTech')}
                </span>
              }
              tools={<WorkState state={task.state} />}
            >
              <div className="feature-pad stack">
                <div className="stack compact">
                  <strong>
                    {t(
                      audit?.rule ??
                        (search?.criterion === 'clicks' ? 'acLostClicks' : 'acLostPosition'),
                    )}
                  </strong>
                  <bdi className="url-path">{audit ? audit.domain + audit.path : search?.url}</bdi>
                  {search?.query && <bdi>{search.query}</bdi>}
                  {search && <p className="sub">{range(t, locale, search.period)}</p>}
                  <p className="sub">
                    {t(
                      task.state === 'open' || task.state === 'still_present'
                        ? audit
                          ? advice(audit.rule)
                          : 'acSearchAdvice'
                        : search
                          ? 'apSearchRole'
                          : 'apAuditRole',
                    )}
                  </p>
                </div>
                <dl>
                  <div>
                    <dt>{t('acOwner')}</dt>
                    <dd>
                      <bdi>
                        {task.assignment ? (task.assignment.name ?? t('acReassign')) : t('apUnassigned')}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('apFee')}</dt>
                    <dd>{t('cost')}</dd>
                  </div>
                  <div>
                    <dt>{t('source')}</dt>
                    <dd>{t(audit ? `${audit.source}Source` : 'apSource')}</dd>
                  </div>
                </dl>
                {site.canStart && <p>{t(next)}</p>}
                {run && (
                  <div className="feature-row">
                    <Button variant="link" onClick={() => openRun(run)}>
                      {t('acLastRun')} · {displayDate(run.createdAt, locale)}
                    </Button>
                    <Badge tone={statusTone[run.status]}>{t(run.status)}</Badge>
                  </div>
                )}
                <div>
                  <Button
                    icon="next"
                    onClick={() =>
                      openSite(site, '/action', { action: 'agenten', task: task.packageId })
                    }
                  >
                    {t('acOpenPackage')}
                  </Button>
                </div>
              </div>
            </Panel>
          )
        })}
      </div>
    </div>
  )
}
