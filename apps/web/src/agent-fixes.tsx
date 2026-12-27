import { useState, type ReactNode } from 'react'
import { agentLimits, type AgentRow } from '@crawlfoundry/contracts/agents'
import { Button, Dialog, Field } from '@crawlfoundry/ui'
import { AccessRequestDialog } from './access-request-dialog.tsx'
import { useAccessRequest } from './access-request.ts'
import { useAgentCommands, useAgentModels, useAgents } from './action-api.ts'
import { ComputerDialog } from './agent-computer.tsx'
import { AgentModelDialog } from './agent-model-dialog.tsx'
import { AgentProblem } from './agent-problem.tsx'
import type { Fix } from './agent-reasons.ts'
import { useHelper, type StateTask } from './agent-state.tsx'
import { AddAgent, BudgetDialog, ModelDialog } from './agents-dialogs.tsx'
import { euro } from './agents-labels.ts'
import { ScheduleWindow } from './agents-schedule.tsx'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import { StartNow } from './task-start.tsx'
import { SpendingRequest } from './team-spending-request.tsx'

// The windows that settle a state of the agents right where it is shown.
type Window = { agent: AgentRow; close: () => void }
// The model of one agent. The list of the installation offers more than a plain choice.
export function ModelWindow({ agent, close }: Window) {
  const { site, openSite } = usePage()
  const view = useAgents().data?.view
  const here = view?.environment.kind === 'crawlfoundry'
  const list = useAgentModels(here)
  if (!view || (here && list.isPending)) return null
  const models = here ? list.data?.models : undefined
  return models ? (
    <AgentModelDialog
      agent={agent}
      team={view.agents.filter((row) => row.state !== 'removed')}
      models={models}
      setup={() => openSite(site, '/action', { action: 'einrichtung' })}
      close={close}
    />
  ) : (
    <ModelDialog agent={agent} view={view} close={close} />
  )
}

export function FixWindow({
  fix,
  agent,
  task,
  close,
}: {
  fix: Fix
  agent: AgentRow | undefined
  task: StateTask | undefined
  close: () => void
}) {
  const view = useAgents().data?.view
  const { org } = useHelper()
  const windows: Partial<Record<Fix, () => ReactNode>> = {
    add: () => view && <AddAgent view={view} close={close} />,
    model: () => agent && <ModelWindow agent={agent} close={close} />,
    budget: () => agent && <BudgetDialog agent={agent} close={close} />,
    computer: () => <ComputerDialog close={close} />,
    schedule: () => <ScheduleWindow close={close} />,
    key: () => <ProviderSetUp kind="openrouter" close={close} />,
    cap: () => <CapDialog close={close} />,
    access: () => <AccessWindow close={close} />,
    spending: () => org && <SpendingRequest organization={org} close={close} />,
    start: () => task && <StartNow {...task} close={close} />,
    price: () => task && <StartNow {...task} close={close} />,
  }
  return windows[fix]?.() ?? null
}

function AccessWindow({ close }: { close: () => void }) {
  const { site } = usePage()
  const request = useAccessRequest({ workspaceId: site.workspaceId }, 'edit')
  return <AccessRequestDialog request={request} minimum="edit" close={close} />
}

function CapDialog({ close }: { close: () => void }) {
  const { t, locale, site } = usePage()
  const cap = useAgents().data?.view?.siteCaps?.find((row) => row.workspaceId === site.workspaceId)
  const commands = useAgentCommands()
  const command = useCommand('site-cap')
  const [value, setValue] = useState(() =>
    cap?.monthlyCents == null
      ? ''
      : (cap.monthlyCents / 100).toLocaleString(locale, {
          useGrouping: false,
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
  )
  const cents = Math.round(Number(value.trim().replace(',', '.')) * 100)
  const valid = value.trim() !== '' && cents >= 0 && cents <= agentLimits.siteCapCents
  const save = (monthlyCents: number | null) =>
    command.run(() => commands.setCap({ monthlyCents }), close)
  return (
    <Dialog title={t('awCapTitle')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (valid) save(cents)
        }}
      >
        <p>{t('awCapText')}</p>
        <Field type="text" label={t('awCapField')} value={value} change={setValue} />
        {value.trim() !== '' && !valid && (
          <p className="sub" role="alert">
            {t('agBudgetInvalid', { max: euro(locale, agentLimits.siteCapCents) })}
          </p>
        )}
        <AgentProblem error={command.error} />
        <div className="actions end">
          <Button disabled={command.busy} onClick={() => save(null)}>
            {t('awCapNone')}
          </Button>
          <Button type="submit" variant="primary" icon="check" disabled={!valid || command.busy}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
