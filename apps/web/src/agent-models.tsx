import { useId, useState } from 'react'
import {
  familiarModel,
  orderable,
  selectionLimit,
  type AgentModelsView,
  type ModelOption,
  type ModelSelection,
  type ModelState,
  type ModelTier,
} from '@crawlfoundry/contracts/agent-model-catalog'
import type { ModelPolicy } from '@crawlfoundry/contracts/agents'
import { Button, Check, ChoiceCard, Field, Notice, Select } from '@crawlfoundry/ui'
import { useAgentCommands } from './action-api.ts'
import { useCommand } from './evidence.tsx'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import './agent-models.css'

// Building blocks for the models of the agents. They are controlled and never
// save. The page that shows them owns the unsaved state and the server call.

export type TeamModel = { id: string; name: string; model: ModelPolicy }
type Shared = { view: AgentModelsView; disabled?: boolean | undefined }

export const auto: ModelPolicy = { policy: 'auto' }
export const fixedTo = (model: string): ModelPolicy => ({
  policy: 'fixed',
  fixedModel: { provider: 'crawlfoundry', model },
})
export const optionOf = (view: AgentModelsView, model: string) =>
  view.options.find((o) => o.model === model)
export const modelName = (view: AgentModelsView | null | undefined, model: string) =>
  (view && optionOf(view, model)?.name) ?? model.split('/').pop() ?? model

// A fixed model counts only while the selection contains it.
export function fixedModel(selection: ModelSelection, policy: ModelPolicy) {
  if (selection.policy !== 'chosen' || policy.policy !== 'fixed') return undefined
  const { model } = policy.fixedModel
  return selection.models.includes(model) ? model : undefined
}
// The model a saved agent keeps. Automatic leaves a fixed model alone.
export function keptModel(selection: ModelSelection, policy: ModelPolicy) {
  if (selection.policy === 'chosen') return fixedModel(selection, policy)
  if (policy.policy === 'auto') return undefined
  const { provider, model, connectionId } = policy.fixedModel
  return provider === 'crawlfoundry' && !connectionId ? model : undefined
}
export const storesInput = (option: ModelOption) => option.storage.kind !== 'none'
const accepted = (selection: ModelDraft) => selection?.stored ?? []
// The server knows the saved selection. A consent given here counts at once.
const stateOf = (option: ModelOption, selection: ModelDraft): ModelState =>
  option.state === 'storage_changed' && accepted(selection).includes(option.model)
    ? 'offered'
    : option.state
const usable = (view: AgentModelsView, selection: ModelSelection) =>
  selection.policy === 'chosen'
    ? selection.models.flatMap((model) => {
        const option = optionOf(view, model)
        return option && orderable(stateOf(option, selection)) ? [option] : []
      })
    : []
// What automatic may use. A model that stores input is never among them.
const free = (view: AgentModelsView, selection: ModelSelection) =>
  (selection.policy === 'chosen'
    ? usable(view, selection)
    : view.options.filter((o) => o.state === 'offered')
  ).filter((o) => familiarModel(o.model) && !storesInput(o) && o.state === 'offered')
// The next selection. Ticking a model is the consent to the note next to it.
function choose(view: AgentModelsView, models: string[], before: ModelDraft): ModelDraft {
  if (!models.length) return null
  const had = before?.policy === 'chosen' ? before.models : []
  const stored = models.filter((model) => {
    const option = optionOf(view, model)
    return had.includes(model) ? accepted(before).includes(model) : !!option && storesInput(option)
  })
  return { policy: 'chosen', models, ...(stored.length && { stored }) }
}

const same = (a: ModelSelection, b: ModelSelection) => JSON.stringify(a) === JSON.stringify(b)
// The selection to save so that one agent may use this model, or automatic without one.
// Saving is the consent to the note next to the model, and to no other. Undefined while
// the model cannot be chosen. `others` are the models the rest of the team is fixed to.
export function selectionFor(
  view: AgentModelsView,
  model: string | undefined,
  { old, others }: { old: string | undefined; others: readonly string[] },
): ModelSelection | undefined {
  const { selection, canManage } = view
  const option = model === undefined ? undefined : optionOf(view, model)
  const open = option && (orderable(option.state) || option.state === 'storage_changed')
  if (model !== undefined && !open) return undefined
  if (model === undefined && !free(view, selection).length) return undefined
  const given = accepted(selection)
  const asks = !!option && storesInput(option) && !given.includes(option.model)
  let next: ModelSelection = selection
  if (selection.policy === 'auto') {
    // The consent leaves with the last agent that works with the model.
    const stored = given.filter((name) => name === model || others.includes(name))
    if (asks) stored.push(option.model)
    next = { policy: 'auto', ...(stored.length && { stored }) }
  } else if (option) {
    let { models } = selection
    if (!models.includes(option.model)) {
      if (models.length < selectionLimit) models = [...models, option.model]
      else if (old && !others.includes(old))
        models = models.map((name) => (name === old ? option.model : name))
      else return undefined
    }
    const stored = given.filter((name) => models.includes(name))
    if (asks) stored.push(option.model)
    next = { policy: 'chosen', models, ...(stored.length && { stored }) }
  }
  if (canManage || same(next, selection)) return next
  // Whoever manages only some websites may choose from what the team already uses.
  const narrow = option && selection.policy === 'chosen' && !selection.models.includes(option.model)
  return asks || narrow ? undefined : selection
}

// The policy to save. A model outside the selection becomes automatic.
export function resolveModel(selection: ModelSelection, policy: ModelPolicy): ModelPolicy {
  const fixed = fixedModel(selection, policy)
  return fixed ? fixedTo(fixed) : auto
}

// Models in use that need a decision. Withdrawn ones come first.
export function openDecisions(
  view: AgentModelsView,
  selection: ModelSelection,
  kept: readonly string[] = [],
): ModelOption[] {
  if (selection.policy !== 'chosen') return []
  return selection.models
    .flatMap((model) => optionOf(view, model) ?? [])
    .filter(
      (o) =>
        !orderable(stateOf(o, selection)) ||
        (o.state === 'superseded' && !!o.successor && !kept.includes(o.model)),
    )
    .sort((a, b) => Number(orderable(a.state)) - Number(orderable(b.state)))
}
// Whether at least one model can start a run.
export const canRun = (view: AgentModelsView, selection: ModelSelection) =>
  (selection.policy === 'auto' ? free(view, selection) : usable(view, selection)).length > 0
// Agents on automatic that cannot start, because every selected model stores
// input. The setup must not finish while there are any.
export const agentsWithoutModel = (
  view: AgentModelsView,
  selection: ModelSelection,
  team: readonly TeamModel[],
) =>
  selection.policy === 'chosen' && usable(view, selection).length && !free(view, selection).length
    ? team.filter((a) => !fixedModel(selection, a.model))
    : []

export function useModelText() {
  const { t, locale } = usePage()
  const money = (cents: number) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)
  const regions = new Intl.DisplayNames(locale, { type: 'region', style: 'short' })
  const list = (items: string[]) => new Intl.ListFormat(locale).format(items)
  return {
    t,
    list,
    // For a list, where the whole note would not fit.
    keeps: ({ storage }: ModelOption) =>
      storage.kind === 'kept'
        ? t('amKeepsDays', { n: storage.days })
        : storage.kind === 'abuse'
          ? t('amKeepsAbuse')
          : undefined,
    price: (o: ModelOption) =>
      o.typicalRunMilliCents < 1000
        ? t('amPriceSmall', { price: money(1) })
        : t('amPrice', { price: money(Math.ceil(o.typicalRunMilliCents / 1000)) }),
    storage: ({ storage, operators, maker }: ModelOption) => {
      const names = operators?.length ? list(operators) : maker
      if (storage.kind === 'kept') return t('amStoresDays', { operators: names, n: storage.days })
      return storage.kind === 'abuse' ? t('amStoresAbuse', { operators: names }) : ''
    },
    place: ({ place }: ModelOption) => {
      const names = place.countries.map((code) => regions.of(code) ?? code)
      if (!names.length) return t('amSeat', { countries: t('amUnknown') })
      const countries = [...names, ...(place.complete ? [] : [t('amMore')])].join(', ')
      return t(place.kind === 'processing' ? 'amProcessing' : 'amSeat', { countries })
    },
  }
}

export function useModelSummary() {
  const { t } = usePage()
  return (view: AgentModelsView, selection: ModelSelection) => {
    if (selection.policy === 'auto') return t('amAuto')
    const [only] = selection.models
    return selection.models.length === 1 && only
      ? modelName(view, only)
      : t('amCount', { n: selection.models.length })
  }
}

const stateText: Record<Exclude<ModelState, 'offered'>, Label> = {
  superseded: 'amOldShort',
  withdrawn: 'amGoneShort',
  blocked: 'amBlockedShort',
  too_expensive: 'amCostlyShort',
  price_changed: 'amPriceShort',
  storage_changed: 'amStoreShort',
}
// How a row names the model of an agent: the full name and, in a few words, what is new.
export function useModelLine() {
  const { t } = usePage()
  return (view: AgentModelsView, policy: ModelPolicy, strategist: boolean) => {
    const model = keptModel(view.selection, policy)
    if (!model) {
      // Only the strategist has one model on automatic. The others follow the task.
      const now = strategist && view.strategistModel
      const news = now ? t('amNow', { model: modelName(view, now) }) : undefined
      return { name: t('agAuto'), news, stopped: false }
    }
    const option = optionOf(view, model)
    const state = option?.state ?? 'withdrawn'
    const stopped = !orderable(state)
    const next = option?.successor && t('amNew', { model: modelName(view, option.successor) })
    const why = state !== 'offered' && (stopped || !next) && t(stateText[state])
    const news = [why, next].filter(Boolean).join(' · ') || undefined
    return { name: modelName(view, model), news, stopped }
  }
}

export const tiers: [ModelTier, Label, Label][] = [
  ['strong', 'amStrong', 'amStrongHint'],
  ['balanced', 'amBalanced', 'amBalancedHint'],
  ['cheap', 'amCheap', 'amCheapHint'],
]

// `null` stands for the choice "yourself" before the first model is ticked.
export type ModelDraft = ModelSelection | null

export function StorageRule() {
  const { t, data } = usePage()
  const { allowStorage } = useAgentCommands()
  const command = useCommand('allow-model-storage')
  return (
    <Notice
      title={t('amStorageBlocked')}
      description={command.error ? t(errorLabel(command.error)) : undefined}
      action={
        data.directory?.operator && (
          <Button disabled={command.busy} onClick={() => command.run(allowStorage)}>
            {t('amAllowStorage')}
          </Button>
        )
      }
    />
  )
}

export function ModelPool({
  view,
  value,
  change,
  team = [],
  disabled = false,
}: Shared & { value: ModelDraft; change: (value: ModelDraft) => void; team?: readonly TeamModel[] }) {
  const { t } = usePage()
  const name = useId()
  const own = value?.policy !== 'auto'
  const models = value?.policy === 'chosen' ? value.models : []
  // Remembered while "Automatic" is on, so switching back loses nothing.
  const [last, remember] = useState<ModelDraft>(own ? value : null)
  const count = own ? models.length : last?.policy === 'chosen' ? last.models.length : 0
  const pick = (next: ModelDraft) => {
    remember(next)
    change(next)
  }
  return (
    <fieldset className="am-pool" disabled={disabled}>
      <legend className="sr">{t('amModels')}</legend>
      <div className="am-two">
        <ChoiceCard
          name={name}
          title={t('amAuto')}
          description={t('amAutoHint')}
          checked={!own}
          // The saved choice keeps the consents that belong to it.
          change={() => change(view.selection.policy === 'auto' ? view.selection : { policy: 'auto' })}
        />
        <ChoiceCard
          name={name}
          title={t('amOwn')}
          description={count ? t('amOwnCount', { n: count }) : t('amOwnEmpty')}
          checked={own}
          change={() => pick(last)}
        />
      </div>
      {own && view.storageBlocked && <StorageRule />}
      {own && <ModelList view={view} value={value} pick={pick} team={team} />}
    </fieldset>
  )
}

function ModelList({
  view,
  value,
  pick,
  team,
}: {
  view: AgentModelsView
  value: ModelDraft
  pick: (value: ModelDraft) => void
  team: readonly TeamModel[]
}) {
  const { t, price, place, storage, list } = useModelText()
  const models = value?.policy === 'chosen' ? value.models : []
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  const listed = view.options.filter(
    (o) => ['offered', 'storage_changed', 'price_changed'].includes(o.state) || models.includes(o.model),
  )
  const groups = tiers
    .map(([tier, title, hint]) => ({
      tier,
      title: t(title),
      hint: t(hint),
      options: listed.filter(
        (o) =>
          o.tier === tier &&
          (!wanted || `${t(title)} ${o.name} ${o.maker}`.toLowerCase().includes(wanted)),
      ),
    }))
    .filter((group) => group.options.length)
  const full = models.length >= selectionLimit
  // Name the agents that lose their fixed model. Ticking it again restores it.
  const lost = team.filter(
    ({ model }) => model.policy === 'fixed' && !models.includes(model.fixedModel.model),
  )
  if (!listed.length) return <p className="am-note sub">{t('amNoModels')}</p>
  return (
    <div className="am-box">
      <Field type="search" label={t('amSearch')} value={query} change={setQuery} />
      {groups.length ? (
        <div className="am-groups">
          {groups.map((group) => (
            <fieldset key={group.tier}>
              <legend>
                <strong>{group.title}</strong>
                <span className="sub">{group.hint}</span>
              </legend>
              {group.options.map((option) => {
                const checked = models.includes(option.model)
                return (
                  <div key={option.model} className="am-row">
                    <Check
                      label={
                        option.state === 'superseded'
                          ? t('amReplaced', { model: option.name })
                          : option.name
                      }
                      checked={checked}
                      disabled={!checked && (full || option.state === 'price_changed')}
                      change={(on) =>
                        pick(
                          choose(
                            view,
                            on
                              ? [...models, option.model]
                              : models.filter((model) => model !== option.model),
                            value,
                          ),
                        )
                      }
                    />
                    <span className="sub am-info">
                      {option.maker} · {place(option)}
                      {option.model === view.defaultModel && <> · {t('amRecommended')}</>}
                    </span>
                    {option.state === 'price_changed' && (
                      <span className="am-info">{t('amWaitInfo')}</span>
                    )}
                    {storesInput(option) && <span className="am-info am-stores">{storage(option)}</span>}
                    <span className="sub am-price">
                      <span className="sr">{t('amPriceLabel')} </span>
                      {price(option)}
                    </span>
                  </div>
                )
              })}
            </fieldset>
          ))}
        </div>
      ) : (
        <p className="am-note sub" role="status">
          {t('amNoMatch', { query: query.trim() })}
        </p>
      )}
      {full && (
        <p className="am-note" role="status">
          {t('amFull', { n: selectionLimit })}
        </p>
      )}
      {models.length > 0 && lost.length > 0 && (
        <p className="am-note" role="status">
          {t('amLost', { agents: list(lost.map((a) => a.name)), n: lost.length })}
        </p>
      )}
      <p className="am-note sub">
        {t('amPrivacy')} {listed.some(storesInput) && t('amAutoFree')} {t('amPriceNote')}
      </p>
    </div>
  )
}

type Choices = Shared & { selection: ModelSelection }
function useChoices({ view, selection }: Choices) {
  const { t } = usePage()
  return [
    // Automatic is no choice while every selected model stores input.
    { value: 'auto', label: t(free(view, selection).length ? 'amAuto' : 'amPick') },
    ...usable(view, selection).map((o) => ({
      value: o.model,
      label: o.state === 'superseded' ? t('amReplaced', { model: o.name }) : o.name,
    })),
  ]
}
const policyOf = (value: string) => (value === 'auto' ? auto : fixedTo(value))

// The model of one agent, in its own row.
export function AgentModelSelect({
  agent,
  value,
  change,
  ...shared
}: Choices & { agent: string; value: ModelPolicy; change: (value: ModelPolicy) => void }) {
  const { t } = usePage()
  const choices = useChoices(shared)
  const { view, selection, disabled = false } = shared
  if (selection.policy === 'auto') {
    const kept = keptModel(selection, value)
    return <span className="sub">{kept ? modelName(view, kept) : t('amAuto')}</span>
  }
  const model = fixedModel(selection, value)
  const option = model ? optionOf(view, model) : undefined
  const state = model && (option ? stateOf(option, selection) : 'withdrawn')
  const label =
    state &&
    !orderable(state) &&
    t(state === 'withdrawn' ? 'amMissing' : 'amPaused', { model: modelName(view, model) })
  return (
    <Select
      className={'select' + (label || (!model && !free(view, selection).length) ? ' am-gone' : '')}
      label={t('amFor', { agent })}
      disabled={disabled}
      value={model ?? 'auto'}
      options={model && label ? [{ value: model, label }, ...choices] : choices}
      change={(next) => change(policyOf(next))}
    />
  )
}

// One model for the whole team.
export function AllAgentModels({
  team,
  change,
  choose,
  ...shared
}: Choices & {
  team: readonly TeamModel[]
  change: (value: ModelPolicy) => void
  // Leads to the selection while every agent is automatic.
  choose?: () => void
}) {
  const { t } = usePage()
  const choices = useChoices(shared)
  const { selection, disabled = false } = shared
  if (selection.policy === 'auto')
    return choose ? (
      <Button variant="link" disabled={disabled} onClick={choose}>
        {t('amOwn')}
      </Button>
    ) : (
      <span className="sub">{t('amAuto')}</span>
    )
  const [first = 'auto', ...rest] = new Set(team.map((a) => fixedModel(selection, a.model) ?? 'auto'))
  const same = !rest.length && choices.some((c) => c.value === first)
  return (
    <Select
      label={t('amForAll')}
      disabled={disabled}
      value={same ? first : 'mixed'}
      options={same ? choices : [{ value: 'mixed', label: t('amMixed') }, ...choices]}
      change={(next) => next !== 'mixed' && change(policyOf(next))}
    />
  )
}

const titles: Partial<Record<ModelState, Label>> = {
  superseded: 'amNextTitle',
  withdrawn: 'amGoneTitle',
  price_changed: 'amPriceTitle',
  storage_changed: 'amStoreTitle',
}
export type ModelChange = { selection: ModelDraft; team: Record<string, ModelPolicy> }
// Proposes the successor of one model. Nothing changes without a click.
export function ModelSuccessor({
  view,
  selection,
  team,
  change,
  kept = [],
  keep,
  disabled = false,
}: Shared & {
  selection: ModelSelection
  team: readonly TeamModel[]
  change: (value: ModelChange) => void
  kept?: readonly string[]
  keep: (model: string) => void
}) {
  const { t, price, storage, list } = useModelText()
  const [old] = openDecisions(view, selection, kept)
  if (!old || selection.policy !== 'chosen') return null
  const next = old.successor ? optionOf(view, old.successor) : undefined
  const state = stateOf(old, selection)
  const works = orderable(state)
  const users = team.filter((a) => fixedModel(selection, a.model) === old.model)
  const replace = (model?: string) => {
    const models = [
      ...new Set(selection.models.flatMap((m) => (m === old.model ? (model ? [model] : []) : [m]))),
    ]
    change({
      selection: choose(view, models, selection),
      team: Object.fromEntries(users.map((a) => [a.id, model ? fixedTo(model) : auto])),
    })
  }
  const info = works
    ? t('amKeepInfo')
    : state === 'price_changed'
      ? t('amWaitInfo')
      : users.length
        ? t('amPauseInfo', { agents: list(users.map((a) => a.name)), n: users.length })
        : t('amUnusedInfo')
  const same = next?.typicalRunMilliCents === old.typicalRunMilliCents
  return (
    <div className="am-news">
      <Notice
        alert={!works}
        icon={works ? 'refresh' : 'error'}
        tone={works ? 'blue' : 'red'}
        title={t(titles[state] ?? 'amBlockedTitle', { model: old.name })}
        description={
          <>
            {next &&
              (same
                ? `${next.name} ${t('amSamePrice')}. `
                : t('amNextInfo', { model: next.name, price: price(next) }) + ' ')}
            {next && storesInput(next) && storage(next) + ' '}
            {state === 'storage_changed' && storage(old) + ' '}
            {info}
          </>
        }
      />
      <div className="am-news-actions">
        {works ? (
          <Button disabled={disabled} onClick={() => keep(old.model)}>
            {t('amKeep')}
          </Button>
        ) : (
          <Button disabled={disabled} onClick={() => replace()}>
            {t('amRemove')}
          </Button>
        )}
        {state === 'storage_changed' && (
          <Button
            disabled={disabled}
            onClick={() =>
              change({
                selection: { ...selection, stored: [...accepted(selection), old.model] },
                team: {},
              })
            }
          >
            {t('amAccept')}
          </Button>
        )}
        {next && (
          <Button icon="refresh" disabled={disabled} onClick={() => replace(next.model)}>
            {t('amSwitch', { model: next.name })}
          </Button>
        )}
      </div>
    </div>
  )
}

// Names the agents that still need a fixed model. Show it below the team.
export function ModelsNeeded({
  view,
  selection,
  team,
}: Pick<Choices, 'view' | 'selection'> & { team: readonly TeamModel[] }) {
  const { t, list } = useModelText()
  const open = agentsWithoutModel(view, selection, team)
  if (!open.length) return null
  return (
    <p className="am-note" role="status">
      {t('amNeedsFree', { agents: list(open.map((a) => a.name)), n: open.length })}
    </p>
  )
}
