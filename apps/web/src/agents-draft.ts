import { useSyncExternalStore } from 'react'
import type { AgentModelsView, ModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  agentCatalog,
  AgentType,
  type AgentId,
  type AgentRow,
  type AgentsView,
  type ConfigureAgent,
  type Environment,
  type ModelPolicy,
} from '@crawlfoundry/contracts/agents'
import { resolveModel, type ModelDraft } from './agent-models.tsx'

// Suggested limit per month for the whole team, in EUR cents. The person can
// change it before anything is saved.
export const suggestedTeamCents = 2500
export const standardAgents = AgentType.options.filter((type) => agentCatalog[type].standard)

type Change = { on?: boolean; budgetCents?: number; instructions?: string; model?: ModelPolicy }
export type NewAgent = Pick<ConfigureAgent, 'agentId' | 'type' | 'name' | 'instructions' | 'pace'>
export type DraftFile = { id: string; title: string; content: string; origin: string | null }
// The setup keeps its choices until the team is saved. No server data in here.
export type SetupDraft = {
  step: number
  place?: Environment
  // Undefined keeps the saved budgets, null is an amount that is not valid yet.
  total?: number | null
  // Undefined keeps the saved selection, null is a choice without a model yet.
  models?: ModelDraft
  added: NewAgent[]
  changes: Record<string, Change>
  goals: { id: string; text: string }
  // The text about the company. Without one the suggestion of the server applies.
  brief?: { id: string; text: string; found?: true } | undefined
  files: DraftFile[]
}
export type TeamRow = NewAgent & {
  on: boolean
  budgetCents: number
  // What was chosen, and what is saved for it with the models of the team.
  wish: ModelPolicy
  model: ModelPolicy | undefined
  saved?: AgentRow
}

export const paceOf = (type: AgentType) =>
  type === 'strategist' || type === 'reviewer' ? 'weekly' : 'daily'
export function newAgent(type: AgentType): NewAgent {
  const agentId = crypto.randomUUID() as AgentId
  return { agentId, type, name: null, instructions: '', pace: paceOf(type) }
}
export function newDraft(view: AgentsView): SetupDraft {
  const fresh = !view.agents.some((agent) => agent.state !== 'removed')
  const added = standardAgents.map(newAgent)
  return {
    step: 0,
    ...(fresh && { total: suggestedTeamCents }),
    added,
    // An existing team leaves out the standard agents somebody removed before.
    changes: fresh ? {} : Object.fromEntries(added.map((agent) => [agent.agentId, { on: false }])),
    goals: { id: crypto.randomUUID(), text: '' },
    files: [],
  }
}

// Without the model list the strategist keeps one fixed model. With it every
// agent may follow the automatic choice.
function defaultModel(view: AgentsView, type: AgentType): ModelPolicy | undefined {
  if (type !== 'strategist') return { policy: 'auto' }
  const model = view.models.find((row) => row.available) ?? view.models[0]
  return (
    model && {
      policy: 'fixed',
      fixedModel: {
        provider: model.provider,
        model: model.model,
        ...(model.connectionId ? { connectionId: model.connectionId } : {}),
      },
    }
  )
}

// The models of the team with the unsaved selection.
export type Pool = { view: AgentModelsView; selection: ModelSelection; changed: boolean }
export function modelPool(view: AgentModelsView | null | undefined, draft: SetupDraft) {
  if (!view) return undefined
  const selection = draft.models ?? view.selection
  const changed = JSON.stringify(selection) !== JSON.stringify(view.selection)
  return { view, selection, changed }
}
function savedModel(
  view: AgentsView,
  row: { type: AgentType; saved?: AgentRow },
  chosen: ModelPolicy | undefined,
  pool: Pool | undefined,
) {
  if (!pool) return chosen ?? row.saved?.model ?? defaultModel(view, row.type)
  // An agent nobody touched keeps its model as long as the selection stays.
  if (!chosen && row.saved && !pool.changed) return row.saved.model
  return resolveModel(pool.selection, chosen ?? row.saved?.model ?? { policy: 'auto' })
}

// Saved agents first, then the ones this setup adds. The limit is split evenly
// to the cent unless one agent got its own amount.
export function teamRows(view: AgentsView, draft: SetupDraft, pool?: Pool): TeamRow[] {
  const saved = view.agents.filter((agent) => agent.state !== 'removed')
  const added = draft.added.filter(
    (row) =>
      !saved.some(
        (agent) => agent.agentId === row.agentId || (row.type !== 'custom' && agent.type === row.type),
      ),
  )
  const rows: (NewAgent & { saved?: AgentRow })[] = [
    ...saved.map((agent) => ({ ...agent, saved: agent })),
    ...added,
  ]
  const isOn = (row: { agentId: string; saved?: AgentRow }) =>
    !!row.saved || (draft.changes[row.agentId]?.on ?? true)
  const team = rows.filter(isOn)
  const total = draft.total ?? saved.reduce((sum, agent) => sum + agent.budgetCents, 0)
  const share = (row: NewAgent) => {
    const place = team.findIndex((member) => member.agentId === row.agentId)
    return place < 0 ? 0 : Math.floor(total / team.length) + (place < total % team.length ? 1 : 0)
  }
  return rows.map((row) => {
    const change = draft.changes[row.agentId]
    return {
      agentId: row.agentId,
      type: row.type,
      name: row.name,
      pace: row.pace,
      instructions: change?.instructions ?? row.instructions,
      on: isOn(row),
      budgetCents:
        change?.budgetCents ??
        (draft.total === undefined ? row.saved?.budgetCents : undefined) ??
        share(row),
      wish: change?.model ?? row.saved?.model ?? { policy: 'auto' },
      model: savedModel(view, row, change?.model, pool),
      ...(row.saved && { saved: row.saved }),
    }
  })
}

// Only what differs from the saved team is written. AI on the own computer
// costs nothing here, so a new agent there starts without a budget.
export function teamChanges(rows: TeamRow[], paid: boolean): ConfigureAgent[] {
  return rows.flatMap((row): ConfigureAgent[] => {
    if (!row.on || !row.model) return []
    const { saved } = row
    if (!saved)
      return [
        {
          agentId: row.agentId,
          type: row.type,
          workspaceId: null,
          name: row.name,
          instructions: row.instructions,
          workTypes: [],
          pace: row.pace,
          state: 'active',
          budgetCents: paid ? row.budgetCents : 0,
          model: row.model,
        },
      ]
    const budgetCents = paid ? row.budgetCents : saved.budgetCents
    if (
      budgetCents === saved.budgetCents &&
      row.instructions === saved.instructions &&
      JSON.stringify(row.model) === JSON.stringify(saved.model)
    )
      return []
    return [
      {
        agentId: saved.agentId,
        type: saved.type,
        workspaceId: saved.workspaceId,
        name: saved.name,
        instructions: row.instructions,
        workTypes: saved.workTypes,
        pace: saved.pace,
        state: saved.state === 'active' ? 'active' : 'paused',
        budgetCents,
        model: row.model,
        revision: saved.revision,
      },
    ]
  })
}

// Kept in this tab while the person looks at another page. A sign-in at Google
// or a reload takes it along once. Another session never sees it.
const storageKey = 'cf.agent-setup.1'
const drafts = new Map<string, SetupDraft>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
try {
  const raw = sessionStorage.getItem(storageKey)
  sessionStorage.removeItem(storageKey)
  const kept = raw ? (JSON.parse(raw) as { until: number; drafts: [string, SetupDraft][] }) : undefined
  if (kept && kept.until > Date.now()) for (const [id, draft] of kept.drafts) drafts.set(id, draft)
} catch {
  drafts.clear()
}
if (typeof window !== 'undefined')
  window.addEventListener('pagehide', () => {
    try {
      if (drafts.size)
        sessionStorage.setItem(
          storageKey,
          JSON.stringify({ until: Date.now() + 30 * 60_000, drafts: Array.from(drafts) }),
        )
    } catch {
      /* Without room in the browser storage the setup starts again. */
    }
  })
export function keepDraft(id: string, draft: SetupDraft | undefined) {
  if (draft) drafts.set(id, draft)
  else drafts.delete(id)
  for (const listener of listeners) listener()
}
// A late answer adds to the current choices, not to the ones it started from.
export function patchDraft(id: string, initial: SetupDraft, patch: Partial<SetupDraft>) {
  keepDraft(id, { ...(drafts.get(id) ?? initial), ...patch })
}
export function useSetupDraft(id: string) {
  return useSyncExternalStore(subscribe, () => drafts.get(id))
}
