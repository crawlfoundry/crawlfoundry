import './overview-ai.css'
import { useState, type ReactNode } from 'react'
import {
  Button,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostTable,
  Loading,
  Panel,
} from '@crawlfoundry/ui'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { useConnect, windowOf } from './connect-visit.ts'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { AnswersPanel } from './overview-ai-answers.tsx'
import { VisitsPanel } from './overview-ai-visits.tsx'
import { useSource } from './overview-sources.ts'
import { offersMonitoring } from './source-measurement.ts'
import { InstallScript, sourceNeedsAttention, SourceStatus } from './source-install.tsx'
import { AddPrompt } from './visibility-editor.tsx'
import { useAnswerSummary } from './visibility-summary-query.tsx'

type Popup = { kind: 'install'; state: SourceState } | { kind: 'question' }

// Two questions, one surface each: do assistants mention the website, and do visitors
// come through them. A part that is not set up stands above as the shared empty state.
export function OverviewAi({ head }: { head: (period: boolean) => ReactNode }) {
  const { site, t, path, search, go } = usePage()
  const source = useSource('monitoring')
  const summary = useAnswerSummary()
  const [popup, open] = useState<Popup>()
  const begin = useConnect()
  const close = () => open(undefined)
  const state = source.data
  const noSource = !!state && !state.source
  const noQuestions = summary.data?.questions === 0
  const none = noSource || !source.isEnabled
  const nothing = noQuestions && none
  // Each surface loads on its own. Only while one part is missing, the other one decides what stands here.
  const loading = (source.isLoading && (summary.isLoading || noQuestions)) || (summary.isLoading && none)
  // The right to connect does not help without a source of the installation.
  const operator = noSource && state.canManage && !offersMonitoring(state)

  const connect = noSource && state.canManage && offersMonitoring(state) && (
    <Button variant="primary" icon="link" onClick={() => begin('visitors')}>
      {t('ovaConnect')}
    </Button>
  )
  const add = noQuestions && site.canStart && (
    <Button
      variant={connect && nothing ? 'plain' : 'primary'}
      icon="plus"
      onClick={() => open({ kind: 'question' })}
    >
      {t('ovaAdd')}
    </Button>
  )
  return (
    <div className="stack">
      {head(!loading && !nothing)}
      {loading ? (
        <Loading label={t('loading')} />
      ) : noSource && noQuestions ? (
        <NothingYet connect={connect} add={add} operator={operator} />
      ) : (
        <>
          {noQuestions && <NoQuestions add={add} />}
          {noSource && <NoSource connect={connect} operator={operator} />}
          {summary.isLoading ? (
            <Waiting title={t('ovaAnswers')} />
          ) : summary.isError ? (
            <LoadProblem query={summary} />
          ) : (
            !noQuestions &&
            summary.data && (
              <AnswersPanel
                data={summary.data}
                choose={(ztOrigin) => go(path, { ...search, ztOrigin }, true)}
              />
            )
          )}
          {source.isLoading ? (
            <Waiting title={t('ovaVisits')} />
          ) : source.isError ? (
            <LoadProblem query={source} />
          ) : (
            state?.source && (
              <>
                {sourceNeedsAttention(state, state.source) && (
                  <SourceStatus
                    state={state}
                    source={state.source}
                    install={state.canManage ? () => open({ kind: 'install', state }) : undefined}
                    fix={
                      state.canManage && state.source
                        ? () => begin(...windowOf(state.source!.provider))
                        : undefined
                    }
                  />
                )}
                <VisitsPanel key={state.source.id} state={state} source={state.source} />
              </>
            )
          )}
        </>
      )}
      {popup?.kind === 'install' && <InstallScript initial={popup.state} close={close} />}
      {popup?.kind === 'question' && <AddPrompt close={close} />}
    </div>
  )
}

function Waiting({ title }: { title: string }) {
  const { t } = usePage()
  return (
    <Panel className="oa-panel" title={title}>
      <Loading label={t('loading')} />
    </Panel>
  )
}

type Action = ReactNode
function NothingYet({ connect, add, operator }: { connect: Action; add: Action; operator: boolean }) {
  const { t } = usePage()
  const ready = !!connect || !!add
  const lock = useLocked(!ready && !operator)
  return (
    <EmptyState
      state={ready ? 'connect' : 'locked'}
      backdrop={
        <GhostGrid columns="1fr 1fr">
          <GhostChart label={t('ovaVisits')} />
          <GhostTable
            label={t('ovaAnswers')}
            columns={[t('ovaAssistant'), t('ovaNamed'), t('ovaLinked')]}
            rows={6}
          />
        </GhostGrid>
      }
      title={t('ovaTitle')}
      note={ready ? t('ovaTitleNote') : undefined}
      ask={operator ? <p className="es-note">{t('esProviderOperator')}</p> : lock.ask}
      action={
        ready ? (
          <div className="actions oa-actions">
            {connect}
            {add}
          </div>
        ) : undefined
      }
    />
  )
}

function NoSource({ connect, operator }: { connect: Action; operator: boolean }) {
  const { t } = usePage()
  const lock = useLocked(!connect && !operator, 'settings')
  const visits = t('ovaUnitVisits', { count: 2 })
  return (
    <EmptyState
      state={connect ? 'connect' : 'locked'}
      backdrop={
        <>
          <GhostGrid columns="1fr 2.4fr">
            <GhostKpis labels={[visits, t('ovaShareVisits')]} />
            <GhostChart label={t('ovaByDay')} />
          </GhostGrid>
          <GhostGrid columns="1fr 1fr">
            <GhostTable
              label={t('ovaServices')}
              columns={[t('ovaService'), visits, t('ovaChange')]}
              rows={5}
            />
            <GhostTable
              label={t('ovaPages')}
              columns={[t('ovaPage'), visits, t('ovaChange')]}
              rows={5}
            />
          </GhostGrid>
        </>
      }
      title={t('ovaVisits')}
      note={connect ? t('ovaVisitsNote') : undefined}
      ask={operator ? <p className="es-note">{t('esProviderOperator')}</p> : lock.ask}
      action={connect || undefined}
    />
  )
}

function NoQuestions({ add }: { add: Action }) {
  const { t } = usePage()
  const lock = useLocked(!add)
  const answers = t('visObservations')
  return (
    <EmptyState
      state={add ? 'start' : 'locked'}
      backdrop={
        <>
          <GhostGrid columns="1fr 2.4fr">
            <GhostKpis labels={[t('ovaNamed'), t('ovaLinked')]} />
            <GhostChart label={t('ovaLineShare')} />
          </GhostGrid>
          <GhostGrid columns="1fr 1fr 1fr">
            <GhostTable
              label={t('ovaWho')}
              columns={[t('ovaAssistant'), t('ovaNamed'), t('ovaLinked')]}
              rows={5}
            />
            <GhostTable
              label={t('ovaOthers')}
              columns={[t('ovaBrand'), answers, t('ovaShare')]}
              rows={5}
            />
            <GhostTable label={t('ovaSources')} columns={[t('ovaDomain'), answers]} rows={5} />
          </GhostGrid>
        </>
      }
      title={t('ovaAnswers')}
      note={add ? t('ovaAnswersNote') : undefined}
      ask={lock.ask}
      action={add || undefined}
    />
  )
}
