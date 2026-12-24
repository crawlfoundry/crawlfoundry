import { useId, useState } from 'react'
import {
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
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import './agent-models.css'

// Building blocks for the models of the agents. They are controlled and never
// save. The page that shows them owns the unsaved state and the server call.

export type TeamModel = { id: string; name: string; model: ModelPolicy }
type Shared = { view: AgentModelsView; disabled?: boolean | undefined }

const auto: ModelPolicy = { policy: 'auto' }
const fixedTo = (model: string): ModelPolicy => ({
  policy: 'fixed',
  fixedModel: { provider: 'crawlfoundry', model },
})
const optionOf = (view: AgentModelsView, model: string) => view.options.find((o) => o.model === model)
export const modelName = (view: AgentModelsView, model: string) =>
  optionOf(view, model)?.name ?? model.split('/').pop() ?? model

// A fixed model counts only while the selection contains it.
export function fixedModel(selection: ModelSelection, policy: ModelPolicy) {
  if (selection.policy !== 'chosen' || policy.policy !== 'fixed') return undefined
  const { model } = policy.fixedModel
  return selection.models.includes(model) ? model : undefined
}
export const storesInput = (option: ModelOption) => option.storage.kind !== 'none'
const accepted = (selection: ModelDraft) =>
  selection?.policy === 'chosen' ? (selection.stored ?? []) : []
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
  ).filter((o) => !storesInput(o))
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

function useModelText() {
  const { t, locale } = usePage()
  const money = (cents: number) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)
  const regions = new Intl.DisplayNames(locale, { type: 'region', style: 'short' })
  const list = (items: string[]) => new Intl.ListFormat(locale).format(items)
  return {
    t,
    list,
    price: (o: ModelOption) =>
      o.typicalRunMilliCents < 1000
        ? t('amPriceSmall', { price: money(1) })
        : t('amPrice', { price: money(Math.ceil(o.typicalRunMilliCents / 1000)) }),
    storage: ({ storage }: ModelOption) =>
      storage.kind === 'kept'
        ? t('amStoresDays', { n: storage.days })
        : storage.kind === 'abuse'
          ? t('amStoresAbuse')
          : '',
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

const tiers: [ModelTier, Label, Label][] = [
  ['strong', 'amStrong', 'amStrongHint'],
  ['balanced', 'amBalanced', 'amBalancedHint'],
  ['cheap', 'amCheap', 'amCheapHint'],
]

// `null` stands for the choice "yourself" before the first model is ticked.
export type ModelDraft = ModelSelection | null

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
          change={() => change({ policy: 'auto' })}
        />
        <ChoiceCard
          name={name}
          title={t('amOwn')}
          description={count ? t('amOwnCount', { n: count }) : t('amOwnEmpty')}
          checked={own}
          change={() => pick(last)}
        />
      </div>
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
    (o) => ['offered', 'storage_changed'].includes(o.state) || models.includes(o.model),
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
                      label={option.name}
                      checked={checked}
                      disabled={full && !checked}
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
                    </span>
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
      label: o.name,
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
  if (selection.policy === 'auto') return <span className="sub">{t('amAuto')}</span>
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
            {next && storesInput(next) && storage(next) + '. '}
            {state === 'storage_changed' && storage(old) + '. '}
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
