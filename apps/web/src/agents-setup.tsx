import { useTexts } from './use-text-draft.ts'
import './agents.css'
import { useState, type ReactNode } from 'react'
import type { AgentModelsView, ModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { AgentsView } from '@crawlfoundry/contracts/agents'
import { SaveDocument } from '@crawlfoundry/contracts/documents'
import { Button, EmptyState, GhostGrid, GhostList, Icon, PageHeader, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import {
  useAgentCommands,
  useAgentModels,
  useAgents,
  useReadiness,
  type Readiness,
} from './action-api.ts'
import { useReadFailure } from './action-failure.tsx'
import { ComputerPanel, useComputer } from './agent-computer.tsx'
import { agentsWithoutModel, ModelPool, useModelSummary, type TeamModel } from './agent-models.tsx'
import { AgentProblem } from './agent-problem.tsx'
import { placeReason, type AgentState } from './agent-reasons.ts'
import { CompanyBrief, useBrief } from './company-brief.tsx'
import { useCompany, useCompanyCommands } from './company-profile-api.ts'
import { StartNow } from './task-start.tsx'
import { taskTitle } from './task-card.tsx'
import {
  keepDraft,
  modelPool,
  newDraft,
  patchDraft,
  teamChanges,
  teamRows,
  useSetupDraft,
} from './agents-draft.ts'
import type { DraftFile, Pool, SetupDraft } from './agents-draft.ts'
import { environmentLabel, euro } from './agents-labels.ts'
import { PlaceChoice, PlaceProblem, PlaceSummary } from './agents-place.tsx'
import {
  ModelNews,
  NextSteps,
  teamModels,
  TeamBrief,
  TeamCosts,
  TeamList,
  TeamSources,
} from './agents-setup-parts.tsx'
import { useLocked } from './empty-state-owner.tsx'
import { useCrumb } from './page-path.ts'
import type { Label } from './messages.ts'

const steps = [
  ['agStepPlace', 'agAskPlace'],
  ['agStepTeam', 'agAskTeam'],
  ['agStepConfirm', 'agAskConfirm'],
] as const satisfies [Label, Label][]

// One draft per website and session. The plan offers to continue it.
export function useSetupKey() {
  const { site, data } = usePage()
  return data.identity.session + ':' + site.workspaceId
}

function Head({ changing }: { changing: boolean }) {
  const { t, site } = usePage()
  const crumb = useCrumb()
  const from = { site: site.workspaceId, action: changing ? 'agenten' : 'plan' } as const
  return (
    <PageHeader
      trail={[crumb(t('acTitle'), '/action', from)]}
      title={t(changing ? 'agChangeTeam' : 'agSetUp')}
    />
  )
}

const setupState = (
  reason: AgentState['reason'] | null,
  readiness: Readiness | null | undefined,
): AgentState | undefined =>
  reason
    ? { reason, ...(readiness?.place.lastSeenAt ? { at: readiness.place.lastSeenAt } : {}) }
    : undefined

function setupModels(
  paid: boolean,
  channel: AgentsView['channel'],
  models: AgentModelsView | null | undefined,
  draft: SetupDraft,
) {
  const local = paid && channel === 'selfhost'
  const pool = paid ? modelPool(models, draft) : undefined
  return {
    local,
    pool,
    noModel: !!pool && draft.models === null,
    selection: draft.models === null ? null : (pool?.selection ?? null),
  }
}

// Three steps: where the team works, who joins at which cost, and one look at
// everything before it is saved.
export function AgentSetup() {
  const { t, site } = usePage()
  const query = useAgents()
  const view = query.data?.view
  // The steps wait for it, so a notice above them never moves them.
  const readiness = useReadiness(!!view?.canManage)
  const models = useAgentModels(!!view?.canManage)
  const checking = readiness.isLoading || models.isLoading
  const locked = useLocked(!!view && !view.canManage, 'settings', {
    organizationId: site.organizationId,
  })
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  const team = view?.agents.some((agent) => agent.state !== 'removed')
  const title = team ? 'agTeamLocked' : view ? 'agNoTeam' : 'acNotReady'
  if (view?.canManage && !checking)
    return <Setup view={view} readiness={readiness.data?.readiness} models={models.data?.models} />
  return (
    <div className="stack ac-center ac-setup">
      <Head changing={false} />
      <EmptyState
        state={query.isPending || checking ? 'running' : query.isError ? 'failed' : 'locked'}
        title={query.isError ? failure.title : t(query.isPending || checking ? 'loading' : title)}
        {...(query.isError && {
          action: failure.action,
          fine: failure.fine,
          reference: failure.reference,
        })}
        ask={locked.ask}
        backdrop={
          <GhostGrid columns="repeat(2, minmax(0, 1fr))">
            <GhostList label={t('agStepPlace')} rows={3} />
            <GhostList label={t('agStepTeam')} rows={5} />
          </GhostGrid>
        }
      />
    </div>
  )
}

const stuck = (pool: Pool, team: TeamModel[]) =>
  agentsWithoutModel(pool.view, pool.selection, team).length > 0

type FirstTask = { packageId: PackageId; title: string }
// Starting the team with the text on screen confirms it as the company profile,
// and the team plans at once. Otherwise the strategist reads the website first
// and plans after a person confirmed its proposal. An older server has no
// profile and plans at once.
function useCompanyStep({
  shown,
  starts,
  changing,
  selection,
  draft,
  change,
}: {
  shown: boolean
  starts: boolean
  changing: boolean
  selection: ModelSelection | null
  draft: SetupDraft
  change: (patch: Partial<SetupDraft>) => void
}) {
  const { t, site, client } = usePage()
  const commands = useAgentCommands()
  const { analyse, confirm } = useCompanyCommands()
  const company = useCompany().data?.company
  const readsFirst = !!company && !company.profile
  // A waiting proposal is reviewed in the plan and never written over.
  const open = readsFirst && !company.proposal
  // Once confirmed, the text stays on screen until the whole team is saved.
  const [held, hold] = useState(false)
  const active = held || (open && !changing && site.modules?.includes('knowledge') === true)
  const brief = useBrief({ enabled: active && shown, held, selection, draft, change })
  // Without a start only words the person wrote count.
  const text = !brief.loading && (starts || brief.edited) ? brief.text.trim() : ''
  // The strategist plans a task nobody works on yet. Its price is confirmed like
  // every other one. Without such a task the team starts with its next plan.
  async function openTask(): Promise<FirstTask | undefined> {
    const { packages } = await client.packages(new AbortController().signal)
    const task = packages.find(
      (row) => row.state === 'open' && row.packageId !== company?.analysis && !row.agentWork?.assignment,
    )
    if (!task) return undefined
    await commands.quote(task.packageId)
    return { packageId: task.packageId, title: taskTitle(t, task).title }
  }
  async function analysis(): Promise<FirstTask | undefined> {
    // Without a site audit there is nothing to read, and a run would still cost.
    if (!open || !site.latest) return undefined
    return { packageId: await analyse(), title: t('fpTitle') }
  }
  return {
    // What happens after the start, when nothing is confirmed here.
    readsFirst: readsFirst && !active,
    active,
    brief,
    held,
    async confirm() {
      if (!text) return
      const { id, filled } = brief
      change({ brief: { id, text, ...(filled && { found: true }) } })
      hold(true)
      await confirm(id, text).catch((error: unknown) => {
        hold(held)
        throw error
      })
    },
    // The team is saved by now. Without this task the plan offers it again.
    first: async () => (starts ? (text ? openTask() : analysis()).catch(() => undefined) : undefined),
  }
}

function CompanyStep({
  company: { active, held, brief },
  draft,
  change,
  busy,
}: {
  company: ReturnType<typeof useCompanyStep>
  draft: SetupDraft
  change: (patch: Partial<SetupDraft>) => void
  busy: boolean
}) {
  return active ? (
    <CompanyBrief brief={brief} draft={draft} change={change} disabled={busy || held} />
  ) : (
    <TeamBrief draft={draft} change={change} disabled={busy} />
  )
}

const notesOf = (draft: SetupDraft, title: string): DraftFile[] => {
  const content = draft.goals.text.trim()
  return [...(content ? [{ id: draft.goals.id, title, content, origin: null }] : []), ...draft.files]
}

// What the own computer says, or that there is none yet. Undefined as long as nobody knows.
const reported = ({ computer }: ReturnType<typeof useComputer>) =>
  computer ? (computer.computer?.state ?? 'none') : undefined

function Setup({
  view,
  readiness,
  models,
}: {
  view: AgentsView
  readiness: Readiness | null | undefined
  models: AgentModelsView | null | undefined
}) {
  const { t, locale, site, openSite, client } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('agent-setup')
  const key = useSetupKey()
  const texts = useTexts()
  const goals = texts.field('goals')
  const companyText = texts.field('company')
  const [initial] = useState(() => {
    const next = newDraft(view)
    next.goals.text = goals.read() ?? ''
    const text = companyText.read()
    if (text) next.brief = { id: crypto.randomUUID(), text }
    return next
  })
  const draft = useSetupDraft(key) ?? initial
  const change = (patch: Partial<SetupDraft>) => {
    if (patch.goals) goals.write(patch.goals.text)
    if (patch.brief) companyText.write(patch.brief.text)
    patchDraft(key, initial, patch)
  }
  const place = draft.place ?? view.environment.kind
  const own = useComputer(place === 'own_computer')
  const paid = place === 'crawlfoundry'
  const { local, pool, noModel, selection } = setupModels(paid, view.channel, models, draft)
  const missing = local && !models ? 'catalog_missing' : null
  const state = setupState(placeReason(place, readiness, reported(own)) ?? missing, readiness)
  const modelSummary = useModelSummary()
  const rows = teamRows(view, draft, pool)
  const team = rows.filter((row) => row.on)
  const cents = team.reduce((sum, row) => sum + row.budgetCents, 0)
  const updates = teamChanges(rows, paid)
  const changing = rows.some((row) => row.saved)
  const step = Math.min(draft.step, steps.length - 1)
  const noTotal = paid && draft.total === null
  const wrong = noModel || noTotal || (!!pool && stuck(pool, teamModels(t, team)))
  const [starting, begin] = useState<FirstTask>()
  function leave() {
    goals.clear()
    companyText.clear()
    keepDraft(key, undefined)
    openSite(site, '/action', { action: 'plan' })
  }
  const knowledge = site.modules?.includes('knowledge') === true
  const notes = knowledge ? notesOf(draft, t('agGoalsTitle')) : []
  const starts = !state && !changing
  const company = useCompanyStep({
    shown: step === steps.length - 1,
    starts,
    changing,
    selection,
    draft,
    change,
  })

  // Notes and place first, so a team that starts at once already works with
  // them. After a failure only the missing parts are sent again.
  async function save() {
    let rest = draft
    for (const note of notes) {
      const entry = SaveDocument.parse({
        id: note.id,
        version: null,
        title: note.title,
        body: {
          kind: 'note',
          // Goals steer the planning, a document only informs.
          category: note.origin === null ? 'goal' : 'fact',
          chamber: 'client',
          content: note.content,
          origin: note.origin,
          tags: [],
          reviewed: true,
        },
        maximumCents: 0,
      })
      await client.save(entry)
      if (note.id === rest.goals.id) goals.clear()
      rest = {
        ...rest,
        goals: note.id === rest.goals.id ? { id: crypto.randomUUID(), text: '' } : rest.goals,
        files: rest.files.filter((file) => file.id !== note.id),
      }
      keepDraft(key, rest)
    }
    await company.confirm()
    companyText.clear()
    // Read again, because an earlier try may have saved a part of it.
    const now = (await commands.agents()) ?? view
    if (place !== now.environment.kind)
      await commands.environment({ kind: place, revision: now.environment.revision })
    let changes = teamChanges(teamRows(now, draft, pool), paid)
    if (pool?.changed) {
      // Selection and saved agents change together, or the server refuses both.
      const agents = teamRows(now, draft, pool).flatMap(({ saved, model }) =>
        saved && model && JSON.stringify(model) !== JSON.stringify(saved.model)
          ? [{ agentId: saved.agentId, revision: saved.revision, model }]
          : [],
      )
      await commands.selectModels({
        selection: pool.selection,
        revision: pool.view.revision,
        agents,
      })
      const fresh = agents.length ? await commands.agents() : null
      if (fresh) changes = teamChanges(teamRows(fresh, draft, { ...pool, changed: false }), paid)
    }
    for (const agent of changes) await commands.configure(agent)
    return company.first()
  }
  const costs = noTotal
    ? t('agCostMissing')
    : paid
      ? t('agCostMax', { amount: euro(locale, cents) })
      : t('agCostNone')
  const summary = [t(environmentLabel[place][0]), t('agTeamCount', { count: team.length }), costs]
  const unchanged = !updates.length && !notes.length && !pool?.changed && place === view.environment.kind
  return (
    <div className="stack ac-center ac-setup">
      <Head changing={changing} />
      {state && <PlaceProblem state={state} act={{ setup: () => change({ step: 0 }) }} />}
      {pool && (
        <ModelNews pool={pool} rows={team} draft={draft} change={change} disabled={command.busy} />
      )}
      <ol className="panel ac-steps-bar">
        {steps.map(([label], i) => (
          <li key={label} data-step={i < step ? 'done' : i === step ? 'current' : 'next'}>
            <Button
              variant="row"
              disabled={command.busy}
              onClick={() => change({ step: i })}
              aria-current={i === step ? 'step' : undefined}
            >
              <span className="ac-dot" aria-hidden="true">
                {i < step ? <Icon name="check" /> : i + 1}
              </span>
              <span className="cell-label">
                <strong>{t(label)}</strong>
                <span className="sub">{summary[i]}</span>
              </span>
            </Button>
          </li>
        ))}
      </ol>
      <Panel className="ac-step as-step" title={t(steps[step]![1])}>
        <div className="feature-pad stack">
          {step === 0 ? (
            <>
              <PlaceChoice view={view} value={place} change={(next) => change({ place: next })} />
              {place === 'own_computer' && <ComputerPanel manage />}
              {pool && (
                <div className="stack compact">
                  <h3 className="as-title">{t('agAskModels')}</h3>
                  <ModelPool
                    view={pool.view}
                    value={draft.models === undefined ? pool.selection : draft.models}
                    change={(next) => change({ models: next })}
                    team={teamModels(t, team)}
                  />
                </div>
              )}
            </>
          ) : step === 1 ? (
            <>
              <TeamList view={view} draft={draft} rows={rows} pool={pool} paid={paid} change={change} />
              {paid ? (
                <TeamCosts draft={draft} cents={cents} change={change} />
              ) : (
                <p className="sub">{t('agCostNoneHint')}</p>
              )}
            </>
          ) : (
            <Confirm
              place={<PlaceSummary place={place} state={state} />}
              team={summary[1]}
              models={pool && (noModel ? t('amNone') : modelSummary(pool.view, pool.selection))}
              costs={costs}
              readsFirst={company.readsFirst}
            >
              {knowledge && (
                <CompanyStep company={company} draft={draft} change={change} busy={command.busy} />
              )}
            </Confirm>
          )}
          <AgentProblem error={command.error} />
        </div>
        <footer className="ac-step-foot">
          <Button
            icon="left"
            disabled={step === 0 || command.busy}
            onClick={() => change({ step: step - 1 })}
          >
            {t('back')}
          </Button>
          {step < steps.length - 1 ? (
            <Button
              variant="primary"
              icon="right"
              disabled={step === 0 ? noModel : noTotal}
              onClick={() => change({ step: step + 1 })}
            >
              {t('next')}
            </Button>
          ) : (
            <Finish
              // Saved already, for example before the connection was lost.
              done={changing && unchanged && !command.busy}
              busy={command.busy}
              start={starts}
              disabled={command.busy || wrong || unchanged}
              save={() => command.run(save, (first) => (first ? begin(first) : leave()))}
              leave={leave}
            />
          )}
        </footer>
      </Panel>
      {starting && <StartNow {...starting} close={leave} />}
    </div>
  )
}

function Confirm({
  place,
  team,
  models,
  costs,
  readsFirst,
  children,
}: {
  place: ReactNode
  team: ReactNode
  models: string | undefined
  costs: string
  readsFirst: boolean
  children: ReactNode
}) {
  const { t } = usePage()
  const rows: [Label, ReactNode][] = [
    ['agPlace', place],
    ['agTeam', team],
    ...(models ? [['amModels', models] as [Label, ReactNode]] : []),
    ['agCosts', costs],
    ['agData', <TeamSources key="data" />],
  ]
  return (
    <>
      <dl className="ac-rows">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {children}
      {readsFirst && <NextSteps />}
      <p className="sub">{t('agPromise')}</p>
    </>
  )
}

function Finish({
  done,
  busy,
  start,
  disabled,
  save,
  leave,
}: {
  done: boolean
  busy: boolean
  start: boolean
  disabled: boolean
  save: () => void
  leave: () => void
}) {
  const { t } = usePage()
  if (done)
    return (
      <Button variant="primary" icon="check" onClick={leave}>
        {t('agDone')}
      </Button>
    )
  return (
    <Button
      variant="primary"
      icon={busy ? 'loading' : start ? 'play' : 'check'}
      disabled={disabled}
      onClick={save}
    >
      {t(start ? 'agStartTeam' : 'agSaveTeam')}
    </Button>
  )
}
