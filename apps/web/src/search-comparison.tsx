import { useState } from 'react'
import type { SearchEvidence, SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import { Badge, Button, Dialog, Notice, Panel } from '@crawlfoundry/ui'
import { range } from './analytics-labels.ts'
import { errorLabel, RequestError } from './api.ts'
import { deadline } from './action-data.ts'
import { Measurements } from './content-queries.tsx'
import { displayDate, usePage } from './context.ts'
import { WorkState, useCommand, useExpired } from './evidence.tsx'
import { searchValue } from './search-performance-detail.tsx'
import { Assignment, canApply } from './work-assignment.tsx'
import { ApproveMeasurement } from './agent-plans-measure.tsx'

type Retained = Extract<SearchEvidence, { state: 'retained' }>

function Observation({ evidence, baseline }: { evidence: Retained; baseline?: Retained }) {
  const { t, locale } = usePage()
  const { snapshot, checkedAt } = evidence
  const prior = baseline?.snapshot ?? snapshot.previous
  return (
    <Panel
      title={t(baseline ? 'after' : 'before')}
      tools={<span className="sub">{displayDate(checkedAt, locale)}</span>}
    >
      <div className="proof-body stack compact ct-page">
        <strong>{range(t, locale, snapshot.period)}</strong>
        {prior && (
          <p className="sub">
            {t('msPrevious')} · {range(t, locale, prior.period)}
          </p>
        )}
        <Measurements row={snapshot.values} previous={prior?.values} />
        <details>
          <summary>{t('techData')}</summary>
          <dl className="facts">
            <dt>{t('proofId')}</dt>
            <dd>
              <code>{evidence.evidenceId}</code>
            </dd>
            <dt>{t('expiresAt')}</dt>
            <dd>{displayDate(evidence.expiresAt, locale)}</dd>
          </dl>
        </details>
      </div>
    </Panel>
  )
}

export function SearchComparison({ task }: { task: SearchWorkPackage }) {
  const { t, client, site, openSite, locale, search } = usePage()
  const { before, after, assignment, packageId, revision } = task
  const expired = useExpired(deadline(task))
  const command = useCommand()
  const [decline, setDecline] = useState(false)
  if (expired || task.state === 'expired' || before.state !== 'retained')
    return <Notice title={t('expired')} description={t('taskExpired')} />
  const base = before.snapshot
  const failure =
    command.error instanceof RequestError &&
    command.error.code === 'conflict' &&
    task.decision === 'applied'
      ? 'acSearchMissing'
      : errorLabel(command.error)
  const decide = (decision: 'applied' | 'declined') =>
    command.run(
      () => client.decide(packageId, { decision, revision }),
      () => setDecline(false),
    )
  const measure = () => command.run(() => client.decide(packageId, { action: 'measure', revision }))
  return (
    <div className="stack">
      <Panel
        title={t(base.criterion === 'clicks' ? 'acLostClicks' : 'acLostPosition')}
        tools={<WorkState state={task.state} />}
      >
        <div className="proof-body stack compact">
          <strong>
            <bdi className="url-path">{base.url}</bdi>
          </strong>
          {base.previous && (
            <div>
              {t(base.criterion === 'clicks' ? 'msClicks' : 'msPosition')} ·{' '}
              {searchValue(base.criterion, base.previous.values[base.criterion], locale)} →{' '}
              <strong>{searchValue(base.criterion, base.values[base.criterion], locale)}</strong>
            </div>
          )}
          {base.query && (
            <div>
              {t('msQueryOne')} · <bdi>{base.query}</bdi>
            </div>
          )}
          <p>{t('acSearchAdvice')}</p>
          <p className="sub">{t('acSearchCheck')}</p>
          <Button
            variant="link"
            icon="search"
            onClick={() => openSite(site, '/uebersicht', { tab: 'google', zeit: `${base.span}` })}
          >
            Google Search Console · {range(t, locale, base.period)}
          </Button>
        </div>
      </Panel>
      <Assignment key={revision} task={task} />
      {site.canStart ? (
        <div className="actions">
          {task.state === 'open' && assignment.mine && (
            <>
              <Button disabled={command.busy} onClick={() => setDecline(true)}>
                {t('decline')}
              </Button>
              {canApply(task) && (
                <Button
                  variant="primary"
                  icon="check"
                  disabled={command.busy}
                  onClick={() => decide('applied')}
                >
                  {t('manual')}
                </Button>
              )}
            </>
          )}
          {task.decision === 'applied' &&
            (search.action === 'agenten' ? (
              <ApproveMeasurement key={revision} task={task} busy={command.busy} measure={measure} />
            ) : (
              <Button variant="primary" icon="chart" disabled={command.busy} onClick={measure}>
                {t('acMeasure')}
              </Button>
            ))}
        </div>
      ) : (
        <div>
          <Badge icon="shield">{t('readOnly')}</Badge>
        </div>
      )}
      {command.error !== undefined && !decline && (
        <Notice
          tone="amber"
          alert
          title={t(failure)}
          action={command.retryable ? <Button onClick={command.retry}>{t('retry')}</Button> : null}
        />
      )}
      <div className={after ? 'proof-pair' : 'stack'}>
        <Observation evidence={before} />
        {after?.state === 'retained' && <Observation evidence={after} baseline={before} />}
      </div>
      <div className="sub">
        {t('packageId')} <code>{packageId}</code> · {t('revision')} {revision}
      </div>
      {decline && task.state === 'open' && (
        <Dialog title={t('declineTitle')} closeLabel={t('close')} close={() => setDecline(false)}>
          <div className="stack">
            <p>{t('declineExplain')}</p>
            {command.error !== undefined && <Notice tone="red" alert title={t(failure)} />}
            <div className="actions end">
              <Button disabled={command.busy} onClick={() => setDecline(false)}>
                {t('cancel')}
              </Button>
              <Button disabled={command.busy} onClick={() => decide('declined')}>
                {t('decline')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
