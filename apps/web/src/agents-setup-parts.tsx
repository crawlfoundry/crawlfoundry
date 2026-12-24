import { useState } from 'react'
import type { AgentsView, ModelPolicy } from '@crawlfoundry/contracts/agents'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import {
  Button,
  Check,
  Dialog,
  Field,
  FileField,
  Icon,
  Notice,
  Segments,
  TextArea,
} from '@crawlfoundry/ui'
import { agentCatalog, agentLimits } from '@crawlfoundry/contracts/agents'
import { usePage } from './context.ts'
import {
  AgentModelSelect,
  AllAgentModels,
  ModelSuccessor,
  ModelsNeeded,
  type TeamModel,
} from './agent-models.tsx'
import { AddAgent, BudgetField, budgetCents, RightsDots } from './agents-dialogs.tsx'
import type { Pool, SetupDraft, TeamRow } from './agents-draft.ts'
import { agentName, agentRole, euro, rightLabel, rights } from './agents-labels.ts'
import { readKnowledgeFile } from './knowledge-data.ts'
import { useSource } from './overview-sources.ts'
import { SourcePicker } from './source-picker.tsx'
import type { Translate } from './messages.ts'

type Change = (patch: Partial<SetupDraft>) => void

export const teamModels = (t: Translate, rows: TeamRow[]): TeamModel[] =>
  rows.map((row) => ({
    id: row.agentId,
    name: row.name ?? t(agentName[row.type]),
    model: row.wish,
  }))
const withModels = (draft: SetupDraft, team: Record<string, ModelPolicy>) => ({
  ...draft.changes,
  ...Object.fromEntries(
    Object.entries(team).map(([id, model]) => [id, { ...draft.changes[id], model }]),
  ),
})

// A model in use has a successor or is gone. The choice waits for saving.
export function ModelNews({
  pool,
  rows,
  draft,
  change,
  disabled,
}: {
  pool: Pool
  rows: TeamRow[]
  draft: SetupDraft
  change: Change
  disabled: boolean
}) {
  const { t } = usePage()
  const [kept, keep] = useState<string[]>([])
  return (
    <ModelSuccessor
      view={pool.view}
      selection={pool.selection}
      team={teamModels(t, rows)}
      change={(next) => change({ models: next.selection, changes: withModels(draft, next.team) })}
      kept={kept}
      keep={(model) => keep([...kept, model])}
      disabled={disabled}
    />
  )
}

export function TeamList({
  view,
  draft,
  rows,
  pool,
  paid,
  change,
}: {
  view: AgentsView
  draft: SetupDraft
  rows: TeamRow[]
  pool: Pool | undefined
  paid: boolean
  change: Change
}) {
  const { t, locale } = usePage()
  const [open, show] = useState<TeamRow | 'add'>()
  const amend = (row: TeamRow, patch: SetupDraft['changes'][string]) =>
    change({
      changes: { ...draft.changes, [row.agentId]: { ...draft.changes[row.agentId], ...patch } },
    })
  const name = (row: TeamRow) => row.name ?? t(agentName[row.type])
  const team = rows.filter((row) => row.on)
  return (
    <div className={'as-team' + (pool ? ' models' : '')}>
      {pool && (
        <div className="as-all">
          <span>{t('agAllModels')}</span>
          <AllAgentModels
            view={pool.view}
            selection={pool.selection}
            team={teamModels(t, team)}
            choose={() => change({ step: 0 })}
            change={(model) =>
              change({
                changes: withModels(draft, Object.fromEntries(team.map((row) => [row.agentId, model]))),
              })
            }
          />
        </div>
      )}
      <ul className="feature-plain">
        {rows.map((row) => {
          const right = rights[agentCatalog[row.type].role]
          return (
            <li key={row.agentId} data-off={!row.on}>
              {/* A saved agent leaves the team through its own dialog under Agents. */}
              <Check
                label={name(row)}
                checked={row.on}
                disabled={!!row.saved || row.type === 'strategist'}
                change={(on) => amend(row, { on })}
              />
              <span className="sub">
                {row.type === 'custom' ? row.instructions : t(agentRole[row.type])}
              </span>
              <span className="ac-right">
                <RightsDots level={right} />
                {t(rightLabel[right][0])}
              </span>
              {pool && (
                <span className="as-model">
                  {row.on && (
                    <AgentModelSelect
                      view={pool.view}
                      selection={pool.selection}
                      agent={name(row)}
                      value={row.wish}
                      change={(model) => amend(row, { model })}
                    />
                  )}
                </span>
              )}
              <span className="as-share">
                {row.on && paid ? t('agUpTo', { amount: euro(locale, row.budgetCents) }) : ''}
              </span>
              <Button
                icon="edit"
                variant="ghost"
                className="icon-only"
                aria-label={t('agEditOf', { agent: name(row) })}
                title={t('agChange')}
                disabled={!row.on}
                onClick={() => show(row)}
              />
            </li>
          )
        })}
      </ul>
      <Button variant="link" icon="plus" onClick={() => show('add')}>
        {t('agAdd')}
      </Button>
      {pool && <ModelsNeeded view={pool.view} selection={pool.selection} team={teamModels(t, team)} />}
      {open === 'add' ? (
        <AddAgent
          view={view}
          taken={new Set(rows.map((row) => row.type))}
          add={(agent) => change({ added: [...draft.added, agent] })}
          close={() => show(undefined)}
        />
      ) : (
        open && (
          <EditAgent
            row={open}
            title={name(open)}
            paid={paid}
            save={(patch) => amend(open, patch)}
            close={() => show(undefined)}
          />
        )
      )}
    </div>
  )
}

function EditAgent({
  row,
  title,
  paid,
  save,
  close,
}: {
  row: TeamRow
  title: string
  paid: boolean
  save: (patch: { budgetCents?: number; instructions: string }) => void
  close: () => void
}) {
  const { t } = usePage()
  const [budget, setBudget] = useState(String(row.budgetCents / 100))
  const [instructions, write] = useState(row.instructions)
  const cents = budgetCents(budget)
  return (
    <Dialog title={title} closeLabel={t('close')} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (paid && cents === null) return
          // An untouched share keeps following the limit of the team.
          const own = paid && cents !== null && cents !== row.budgetCents
          save({ instructions: instructions.trim(), ...(own && { budgetCents: cents }) })
          close()
        }}
      >
        {row.type !== 'custom' && <p className="sub">{t(agentRole[row.type])}</p>}
        {paid && <BudgetField value={budget} change={setBudget} />}
        <TextArea
          label={t('agInstructions')}
          rows={3}
          maxLength={agentLimits.instructions}
          value={instructions}
          change={write}
          placeholder={t('agInstructionsHint')}
        />
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" icon="check" disabled={paid && cents === null}>
            {t('agApply')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

const amounts = [1000, 2500, 5000]
export function TeamCosts({
  draft,
  cents,
  change,
}: {
  draft: SetupDraft
  cents: number
  change: Change
}) {
  const { t, locale } = usePage()
  const total = draft.total === undefined ? cents : draft.total
  const [own, open] = useState(total === null || !amounts.includes(total))
  const [text, type] = useState(total === null ? '' : String(total / 100))
  const whole = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  })
  // A new limit replaces amounts that were set for single agents.
  function apply(next: number | null) {
    const changes = Object.fromEntries(
      Object.entries(draft.changes).map(([id, row]) => {
        const kept = { ...row }
        delete kept.budgetCents
        return [id, kept]
      }),
    )
    change({ total: next, changes })
  }
  return (
    <div className="stack compact">
      <div className="as-costs">
        <strong>{t('agLimit')}</strong>
        <Segments
          label={t('agLimitLabel')}
          value={own ? 'own' : String(total)}
          change={(value) => {
            open(value === 'own')
            if (value === 'own') type(total === null ? '' : String(total / 100))
            else apply(Number(value))
          }}
          options={[
            ...amounts.map((amount) => ({
              value: String(amount),
              label: whole.format(amount / 100),
            })),
            { value: 'own', label: t('agOtherAmount') },
          ]}
        />
      </div>
      {own && (
        <div className="as-amount">
          <Field
            type="text"
            label={t('agAmountEuro')}
            value={text}
            change={(value) => {
              type(value)
              apply(budgetCents(value))
            }}
          />
          {draft.total === null && (
            <p className="sub" role="alert">
              {t('agBudgetInvalid', { max: euro(locale, agentLimits.budgetCents) })}
            </p>
          )}
        </div>
      )}
      <p className="sub">
        {total !== null && total !== cents && t('agTogetherCost', { amount: euro(locale, cents) }) + ' '}
        {t('agLimitHint')}
      </p>
    </div>
  )
}

// Site Audit and Search Console always count. A missing one never blocks.
export function TeamSources() {
  const { t, site, openSite } = usePage()
  const search = useSource('googleSearch').data
  const [open, show] = useState<SourceState>()
  const running = site.operations.some(
    (run) => !run.packageId && (run.status === 'queued' || run.status === 'running'),
  )
  return (
    <span className="as-sources">
      {site.latest ? (
        <span className="ac-state good">
          <Icon name="check" />
          {t('acSourceAudit')}
        </span>
      ) : running ? (
        <span className="ac-state info">
          <Icon name="activity" />
          {t('agAuditRuns')}
        </span>
      ) : (
        <Button variant="link" icon="audit" onClick={() => openSite(site, '/audit')}>
          {t('agAuditMissing')}
        </Button>
      )}
      {search?.source ? (
        <span className="ac-state good">
          <Icon name="check" />
          {t('agSearchConsole')}
        </span>
      ) : (
        search &&
        (search.canManage && search.providers.length ? (
          <Button variant="link" icon="link" onClick={() => show(search)}>
            {t('agSearchConnect')}
          </Button>
        ) : (
          <span className="ac-state quiet">{t('agSearchMissing')}</span>
        ))
      )}
      {open && (
        <SourcePicker state={open} close={() => show(undefined)} complete={() => show(undefined)} />
      )}
    </span>
  )
}

// What happens after the start, while no company profile is confirmed.
export function NextSteps() {
  const { t, site } = usePage()
  return (
    <section className="stack compact">
      <h3 className="as-title">{t('agNext')}</h3>
      <ol className="as-next">
        {!site.latest && <li>{t('agNextAudit')}</li>}
        <li>{t('agNextRead')}</li>
        <li>{t('agNextConfirm')}</li>
        <li>{t('agNextPlan')}</li>
      </ol>
    </section>
  )
}

// Shown above the plan of a team that still works without Search Console.
export function SearchHint() {
  const { t } = usePage()
  const search = useSource('googleSearch').data
  const [open, show] = useState<SourceState>()
  if (!search || search.source || !search.canManage || !search.providers.length) return null
  return (
    <div className="panel as-problem">
      <Notice
        icon="search"
        tone="blue"
        title={t('agSearchMissing')}
        description={t('agSearchHint')}
        action={
          <Button icon="link" onClick={() => show(search)}>
            {t('agConnect')}
          </Button>
        }
      />
      {open && (
        <SourcePicker state={open} close={() => show(undefined)} complete={() => show(undefined)} />
      )}
    </div>
  )
}

// Text files of the setup. They become notes under "Knowledge".
export function useBriefFile(draft: SetupDraft, change: Change) {
  const { t } = usePage()
  const [failed, fail] = useState(false)
  async function add(file: File, done?: (content: string) => void) {
    fail(false)
    const data = await readKnowledgeFile(file)
    if (!data) return fail(true)
    const title = data.title || t('agFileTitle')
    change({ files: [...draft.files, { ...data, id: crypto.randomUUID(), title }] })
    done?.(data.content)
  }
  return {
    load: (file: File, done?: (content: string) => void) => void add(file, done).catch(() => fail(true)),
    problem: failed && <Notice alert tone="red" title={t('knFileError')} />,
  }
}
export function BriefFiles({
  draft,
  change,
  disabled,
}: {
  draft: SetupDraft
  change: Change
  disabled: boolean
}) {
  const { t } = usePage()
  if (!draft.files.length) return null
  return (
    <ul className="feature-plain as-files" aria-label={t('agFiles')}>
      {draft.files.map((file) => (
        <li key={file.id}>
          <Icon name="document" />
          <span>{file.origin ?? file.title}</span>
          <Button
            icon="close"
            variant="ghost"
            className="icon-only"
            aria-label={t('agRemoveOf', { agent: file.origin ?? file.title })}
            title={t('agRemove')}
            disabled={disabled}
            onClick={() => change({ files: draft.files.filter((row) => row.id !== file.id) })}
          />
        </li>
      ))}
    </ul>
  )
}

export function TeamBrief({
  draft,
  change,
  disabled,
}: {
  draft: SetupDraft
  change: Change
  disabled: boolean
}) {
  const { t } = usePage()
  const file = useBriefFile(draft, change)
  return (
    <section className="stack compact">
      <h3 className="as-title">{t('agBrief')}</h3>
      <TextArea
        label={t('agGoals')}
        rows={3}
        maxLength={agentLimits.instructions}
        disabled={disabled}
        value={draft.goals.text}
        change={(text) => change({ goals: { ...draft.goals, text } })}
        placeholder={t('agGoalsHint')}
      />
      <BriefFiles draft={draft} change={change} disabled={disabled} />
      <div className="as-upload">
        <FileField
          label={t('agAddFile')}
          accept=".txt,.md"
          disabled={disabled}
          change={([chosen]) => chosen && file.load(chosen)}
        />
        <span className="sub">{t('agFileHint')}</span>
      </div>
      {file.problem}
    </section>
  )
}
