import { useState } from 'react'
import { Prompt } from '@crawlfoundry/contracts/documents'
import type { Question } from '@crawlfoundry/contracts/visibility'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Button, Dialog, Notice, TextArea } from '@crawlfoundry/ui'
import { useQuery } from '@tanstack/react-query'
import { usePage } from './context.ts'
import { workspaceApi } from './api.ts'
import { Destination } from './destination.tsx'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { useSave } from './documents.tsx'
import type { Campaign } from './visibility-data.ts'
import { AddQuestions, AudienceFields } from './visibility-new.tsx'

type Action = ReturnType<typeof useCommand>

// The question as it will be asked for the chosen website.
function PromptForm({
  action,
  target,
  text,
  preset,
}: {
  action: Action
  target: WorkspaceOverview
  text: string
  preset?: Partial<Campaign> | undefined
}) {
  const { data, generation, t } = usePage()
  const options = useQuery({
    queryKey: ['preferences', generation, target.workspaceId, target.accessRevision],
    gcTime: 0,
    queryFn: ({ signal }) => workspaceApi(data.identity.session, target).settings(signal),
  })
  return (
    <ResultPanel query={options}>
      {(settings) =>
        settings.workspaceId === target.workspaceId ? (
          <Fields
            action={action}
            target={target}
            initial={{
              kind: 'prompt',
              text,
              brand: preset?.brand ?? target.displayName ?? target.domain,
              market: preset?.market ?? settings.market,
              language: preset?.language ?? settings.language,
              tracked: true,
            }}
          />
        ) : (
          <Notice title={t('notAvailable')} icon="error" tone="red" />
        )
      }
    </ResultPanel>
  )
}

function Fields({
  target,
  initial,
  action,
  edit,
}: {
  target: WorkspaceOverview
  initial: Prompt
  action: Action
  edit?: { question: Question; close: () => void }
}) {
  const { t, openSite } = usePage()
  const [value, setValue] = useState(initial)
  const { save, pending, problem } = useSave(target, action)
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault()
        const label = Array.from(value.text.trim().replace(/\s+/gu, ' ')).slice(0, 100).join('')
        save(
          label,
          value,
          (record) => {
            if (record.workspaceId !== target.workspaceId || record.kind !== 'prompt') return
            if (edit) edit.close()
            else openSite(target, '/ki/prompts', { entry: record.id })
          },
          edit?.question,
        )
      }}
    >
      <fieldset className="kv-form stack" disabled={pending || action.retryable}>
        <TextArea
          label={t('kvQuestion')}
          value={value.text}
          change={(text) => setValue({ ...value, text })}
          required
          maxLength={1200}
          rows={3}
        />
        <AudienceFields value={value} change={(part) => setValue({ ...value, ...part })} />
      </fieldset>
      {problem}
      <div className="actions end">
        <Button
          type="submit"
          variant="primary"
          icon={pending ? 'loading' : 'check'}
          disabled={pending || action.retryable || !Prompt.safeParse(value).success}
        >
          {t('save')}
        </Button>
      </div>
    </form>
  )
}

// An untied check supplies the websites it can be saved to.
export function AddPrompt({
  text = '',
  sites,
  preset,
  close,
}: {
  text?: string
  sites?: WorkspaceOverview[] | undefined
  preset?: Partial<Campaign> | undefined
  close: () => void
}) {
  const { t, site } = usePage()
  if (sites)
    return (
      <Destination title={t('kvNew')} feature="visibility" sites={sites} close={close}>
        {(target, action) => <PromptForm action={action} text={text} target={target} preset={preset} />}
      </Destination>
    )
  return site.canStart ? <AddQuestions asked={{ text, preset }} close={close} /> : null
}

// Only a question without answers can still change, else they would belong to another one.
export function EditQuestion({ question, close }: { question: Question; close: () => void }) {
  const { t, site } = usePage()
  const command = useCommand()
  return (
    <Dialog
      close={() => {
        if (!command.pending) close()
      }}
      title={t('kvEdit')}
      closeLabel={t('close')}
    >
      <Fields target={site} action={command} initial={question.body} edit={{ question, close }} />
    </Dialog>
  )
}
