import { useId, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AgentModelsView, ModelOption } from '@crawlfoundry/contracts/agent-model-catalog'
import type { AgentRow } from '@crawlfoundry/contracts/agents'
import { Button, ChoiceCard, Dialog, Notice } from '@crawlfoundry/ui'
import { useAgentCommands } from './action-api.ts'
import { AgentProblem } from './agent-problem.tsx'
import { configureOf } from './agents-dialogs.tsx'
import { displayName } from './agents-labels.ts'
import {
  auto,
  fixedTo,
  keptModel,
  modelName,
  optionOf,
  selectionFor,
  StorageRule,
  storesInput,
  tiers,
  useModelLine,
  useModelText,
} from './agent-models.tsx'
import { RequestError } from './api.ts'
import { useCommand } from './evidence.tsx'
import { ModelField, ModelSearch, type ModelEntry } from './model-choice.tsx'

// Automatic stands for no model of its own.
const automatic = ''

// The model of one agent: automatic, the successor of its model, the model itself or any
// other one on offer. One button saves, and saving is the consent to the note shown.
export function AgentModelDialog({
  agent,
  team,
  models,
  setup,
  close,
}: {
  agent: AgentRow
  team: readonly AgentRow[]
  models: AgentModelsView
  setup: () => void
  close: () => void
}) {
  const { t, price, storage, keeps } = useModelText()
  const line = useModelLine()
  const commands = useAgentCommands()
  const cache = useQueryClient()
  const command = useCommand('model-' + agent.agentId)
  const name = useId()
  const { selection } = models
  const old = keptModel(selection, agent.model)
  const [value, pick] = useState(old ?? automatic)
  const others = team.flatMap((member) =>
    member.agentId === agent.agentId ? [] : (keptModel(selection, member.model) ?? []),
  )
  const chosen = (model: string) => selectionFor(models, model || undefined, { old, others })
  const oldOption = old ? optionOf(models, old) : undefined
  const successor = oldOption?.successor ? optionOf(models, oldOption.successor) : undefined
  const next = successor && chosen(successor.model) ? successor : undefined
  const cards = [automatic, old, next?.model]
  const rest = tiers.flatMap(([tier, title]) =>
    models.options.flatMap((option) =>
      option.tier === tier && !cards.includes(option.model) && chosen(option.model)
        ? [{ option, group: t(title) }]
        : [],
    ),
  )
  const other = cards.includes(value) ? undefined : optionOf(models, value)
  const cost = (option: ModelOption) => t('amPerRun', { price: price(option) })
  const entries = rest.map(({ option, group }): ModelEntry => {
    const { model, maker, state } = option
    const replaced = state === 'superseded' && t('amOldShort')
    return {
      id: model,
      label: option.name,
      group,
      chosen: model === value,
      search: [group, maker, option.name, model].join(' '),
      detail: [maker, cost(option), keeps(option), replaced].filter(Boolean).join(' · '),
    }
  })

  const strategist = agent.type === 'strategist'
  const now = strategist && models.strategistModel
  const autoText = !chosen(automatic)
    ? t('amAutoMissing')
    : now
      ? t('amAutoNow', { model: modelName(models, now) })
      : t(strategist ? 'agModelStrategist' : 'agAutoHint')
  const state = oldOption?.state ?? 'withdrawn'
  const oldText =
    state === 'price_changed'
      ? t('amWaitInfo')
      : old && !chosen(old)
        ? line(models, agent.model, strategist).news
        : t('amUntilNow')

  const policy = value ? fixedTo(value) : auto
  const target = chosen(value)
  const changed =
    JSON.stringify(policy) !== JSON.stringify(agent.model) ||
    (value === old && state === 'storage_changed')
  const conflict = command.error instanceof RequestError && command.error.code === 'conflict'
  async function save() {
    if (!target) return
    const { agentId, revision } = agent
    try {
      // The selection goes along unchanged too, so the server notices when it is an old one.
      if (models.canManage)
        await commands.selectModels({
          selection: target,
          revision: models.revision,
          agents: [{ agentId, revision, model: policy }],
        })
      else await commands.configure({ ...configureOf(agent), model: policy })
    } catch (error) {
      if (error instanceof RequestError && error.code === 'conflict')
        await cache.invalidateQueries({ queryKey: ['feature'] })
      throw error
    }
  }
  const stores = (option: ModelOption) => <span className="am-stores">{storage(option)}</span>
  return (
    <Dialog
      title={t('agModelOf', { agent: displayName(t, agent) })}
      closeLabel={t('close')}
      close={() => !command.busy && close()}
    >
      <form
        className="stack am-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          command.run(save, close)
        }}
      >
        <fieldset className="ac-models" disabled={command.busy}>
          <legend className="sr">{t('agModel')}</legend>
          <ChoiceCard
            name={name}
            title={t('agAutoRecommended')}
            description={autoText}
            checked={value === automatic}
            disabled={!chosen(automatic)}
            change={() => pick(automatic)}
          />
          {next && oldOption && (
            <ChoiceCard
              name={name}
              title={next.name}
              description={
                <>
                  {t('amSuccessorOf', { model: oldOption.name })} · {cost(next)}
                  {storesInput(next) && stores(next)}
                </>
              }
              checked={value === next.model}
              change={() => pick(next.model)}
            />
          )}
          {old && (
            <ChoiceCard
              name={name}
              title={modelName(models, old)}
              description={
                <>
                  {oldText}
                  {oldOption && ' · ' + cost(oldOption)}
                  {oldOption && chosen(old) && storesInput(oldOption) && stores(oldOption)}
                </>
              }
              checked={value === old}
              disabled={!chosen(old)}
              change={() => pick(old)}
            />
          )}
          {entries.length > 0 && (
            <ModelField
              label={t('amOther')}
              chosen={!!other}
              disabled={command.busy}
              face={
                <>
                  <strong>{other ? other.name : t('amOtherPick')}</strong>
                  <small>
                    {other
                      ? other.maker + ' · ' + cost(other)
                      : t('amOtherCount', { n: entries.length })}
                  </small>
                </>
              }
            >
              <ModelSearch
                label={t('amOther')}
                placeholder={t('amSearch')}
                entries={entries}
                none={t('prvModelNone')}
                pick={(model, done) => {
                  pick(model)
                  done()
                }}
              />
            </ModelField>
          )}
        </fieldset>
        <p className="am-note sub" role="status">
          {other && storesInput(other) ? storage(other) : t('amPriceNote')}
        </p>
        {models.storageBlocked && <StorageRule />}
        {conflict ? (
          <Notice tone="amber" alert title={t('amConflict')} />
        ) : (
          <AgentProblem error={command.error} />
        )}
        <div className="actions end">
          <Button variant="link" className="am-team" disabled={command.busy} onClick={setup}>
            {t('agChangeTeam')}
          </Button>
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon="check"
            disabled={!changed || !target || command.busy}
          >
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
