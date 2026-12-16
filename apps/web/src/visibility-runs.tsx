import { useState } from 'react'
import { Badge, Button, Dialog, Notice, Panel, Select } from '@crawlfoundry/ui'
import type { Question, VisibilityAction, VisibilityState } from '@crawlfoundry/contracts/visibility'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { ReadAnswer } from './visibility-editor.tsx'

const outcomes = {
  completed: 'visRunCompleted',
  running: 'visRunRunning',
  removed: 'visRunRemoved',
  unavailable: 'visRunUnavailable',
  invalid: 'visRunInvalid',
  interrupted: 'visRunInterrupted',
  revoked: 'visRunRevoked',
} as const
type Attempt = VisibilityState['runs'][number]
function Attempts({ runs, question }: { runs: Attempt[]; question: Question }) {
  const { t, locale } = usePage()
  const [detail, inspect] = useState<Attempt>()
  const latest = runs[0]
  if (!latest) return null
  return (
    <>
      <details className="vis-attempts">
        <summary>
          {t('visAttempts')} · {displayDate(latest.at, locale)} · {t(outcomes[latest.state])}
        </summary>
        <p className="sub">{t('visSkipFailed')}</p>
        {runs.map((row, index) => (
          <div className="feature-row split" key={row.answer ?? index}>
            <div>
              <bdi>{row.model}</bdi> · {t(row.scheduled ? 'visRunPlanned' : 'visRunOnce')}
              <div className="sub">{displayDate(row.at, locale)}</div>
            </div>
            {row.answer ? (
              <Button variant="link" onClick={() => inspect(row)}>
                {t('visRunRead')}
              </Button>
            ) : (
              <Badge tone={row.state === 'running' ? 'blue' : 'amber'}>{t(outcomes[row.state])}</Badge>
            )}
          </div>
        ))}
      </details>
      {detail?.answer && (
        <ReadAnswer
          id={detail.answer}
          localRun={detail.scheduled ? 'scheduled' : 'once'}
          question={question}
          close={() => inspect(undefined)}
        />
      )}
    </>
  )
}

function RunPanel({ state, question }: { state: VisibilityState; question: Question }) {
  const { t, client, locale } = usePage()
  const { offer, plan } = state
  const command = useCommand()
  const [mode, choose] = useState<'run' | 'schedule'>()
  const [days, interval] = useState('7')
  const [runs, count] = useState('4')
  const [issue, report] = useState<VisibilityState['issue']>()
  const busy = command.pending || command.retryable
  const active = state.runs[0]?.state === 'running'
  const scheduled = mode === 'schedule'
  const close = () => choose(undefined)
  if (!offer && !plan && !state.runs.length)
    return state.canManage ? <span className="sub">{t('visLocalOff')}</span> : null
  const send = (input: VisibilityAction) => {
    report(undefined)
    command.run(
      async () => {
        const reply = await client.visibilityRuns(input)
        if (reply.workspaceId !== state.workspaceId || reply.prompt !== question.id)
          throw new RequestError('proxy')
        return reply
      },
      (reply) => {
        report(reply.issue)
        close()
      },
    )
  }
  const target = { prompt: question.id, version: question.version }
  function confirm() {
    if (!offer || !mode) return
    const base = { ...target, profile: offer.profile, maximumCents: 0, confirmed: true } as const
    send(
      scheduled
        ? {
            ...base,
            action: 'schedule',
            days: days === '1' ? 1 : 7,
            runs: Number(runs),
            previous: plan?.version ?? null,
          }
        : { ...base, action: 'run', request: crypto.randomUUID() },
    )
  }
  return (
    <Panel title={t('visLocalModel')}>
      <div className="feature-pad stack compact">
        {offer ? (
          <div className="feature-row split">
            <div>
              <strong>
                <bdi>{offer.model}</bdi>
              </strong>
              <div className="sub">{t('visDailyBudget', { remaining: state.remainingToday })}</div>
            </div>
            {state.canManage && (
              <div className="feature-row">
                <Button
                  icon="bot"
                  disabled={busy || active || !state.remainingToday}
                  onClick={() => choose('run')}
                >
                  {t('visRunNow')}
                </Button>
                {question.body.tracked && !plan?.active && (
                  <Button disabled={busy || active} onClick={() => choose('schedule')}>
                    {t('visRunSchedule')}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : (
          <span className="sub">{t('visLocalOff')}</span>
        )}
        {state.canManage && offer && !question.body.tracked && (
          <span className="sub">{t('visTrackToPlan')}</span>
        )}
        {plan && (
          <div className="feature-row split">
            {plan.active && plan.nextAt ? (
              <div>
                <strong>{t(plan.days === 1 ? 'visEveryDay' : 'visEveryWeek')}</strong> ·{' '}
                {t('visPlanLeft', { count: plan.remaining })}
                <div className="sub">{t('visNextRun', { date: displayDate(plan.nextAt, locale) })}</div>
              </div>
            ) : (
              <span className="sub">
                {t(plan.remaining ? 'visConsentExpired' : 'visStopped', { model: plan.model })}
              </span>
            )}
            {state.canManage && !!plan.remaining && (
              <Button
                disabled={busy}
                onClick={() => send({ ...target, action: 'pause', previous: plan.version })}
              >
                {t('visPausePlan')}
              </Button>
            )}
          </div>
        )}
        {issue && <Notice tone="amber" title={t(issue === 'quota' ? 'visRunQuota' : 'visRunBusy')} />}
        {!mode && command.problem}
        <Attempts runs={state.runs} question={question} />
      </div>
      {mode && offer && state.canManage && (
        <Dialog
          title={t(scheduled ? 'visRunSchedule' : 'visRunNow')}
          closeLabel={t('close')}
          close={() => {
            if (!command.pending) {
              command.clear()
              close()
            }
          }}
        >
          <div className="stack">
            <strong className="data-heading">{question.body.text}</strong>
            <span>
              {new Intl.DisplayNames(locale, { type: 'region' }).of(question.body.market)} ·{' '}
              {new Intl.DisplayNames(locale, { type: 'language' }).of(question.body.language)} ·{' '}
              <bdi>{offer.model}</bdi>
            </span>
            {scheduled && (
              <div className="feature-row">
                <Select
                  label={t('visRunInterval')}
                  disabled={busy}
                  value={days}
                  change={interval}
                  options={[
                    { value: '1', label: t('visEveryDay') },
                    { value: '7', label: t('visEveryWeek') },
                  ]}
                />
                <Select
                  label={t('visRunCount')}
                  disabled={busy}
                  value={runs}
                  change={count}
                  options={Array.from({ length: 30 }, (_, i) => ({
                    value: String(i + 1),
                    label: t('visRequestCount', { count: i + 1 }),
                  }))}
                />
              </div>
            )}
            <span>{t('visRunConsent', { tokens: offer.outputTokens })}</span>
            {scheduled && <span className="sub">{t('visFirstRun', { days: Number(days) })}</span>}
            <span className="sub">{t('visRunLimits')}</span>
            {command.problem}
            <div className="actions end">
              <Button
                variant="primary"
                icon={command.pending ? 'loading' : 'check'}
                disabled={busy}
                onClick={confirm}
              >
                {t(scheduled ? 'visPlanConfirm' : 'visRunConfirm')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Panel>
  )
}

export function VisibilityRuns({ question }: { question: Question }) {
  const { site, client } = usePage()
  const result = useSiteQuery(['visibility-runs', question.id], async (signal) => {
    const state = await client.visibilityRuns({ action: 'status', prompt: question.id }, signal)
    if (
      state.workspaceId !== site.workspaceId ||
      state.prompt !== question.id ||
      state.version !== question.version
    )
      throw new RequestError('proxy')
    return state
  })
  return (
    <ResultPanel query={result}>{(state) => <RunPanel state={state} question={question} />}</ResultPanel>
  )
}
