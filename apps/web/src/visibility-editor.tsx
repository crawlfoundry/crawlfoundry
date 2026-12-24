import { useState } from 'react'
import { type Answer, Prompt, type DocumentId } from '@crawlfoundry/contracts/documents'
import { answerLinks, evidence, mentions, type Question } from '@crawlfoundry/contracts/visibility'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Badge, Button, Check, Dialog, Field, Notice, Select, TextArea } from '@crawlfoundry/ui'
import { useQuery } from '@tanstack/react-query'
import { usePage, displayDate } from './context.ts'
import { RequestError, workspaceApi } from './api.ts'
import { Destination } from './destination.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { RemoveDocument, useSave } from './documents.tsx'

import { marketNames } from './keyword-dialogs.tsx'
import type { Campaign } from './visibility-data.ts'

type Owner = { action?: ReturnType<typeof useCommand> | undefined }
function PromptForm({
  action,
  target,
  initial,
  tracked,
  preset,
}: {
  target: WorkspaceOverview
  initial: string
  tracked: boolean
  preset?: Partial<Campaign> | undefined
} & Owner) {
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
              text: initial,
              brand: preset?.brand ?? target.displayName ?? target.domain,
              market: preset?.market ?? settings.market,
              language: preset?.language ?? settings.language,
              tracked,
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
  edit?: { question: Question; close: () => void }
} & Owner) {
  const { t, locale, openSite } = usePage()
  const [value, setValue] = useState(initial)
  const { save, pending, problem } = useSave(target, action)
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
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
      <span className="sub">{t('visTarget', { domain: target.domain })}</span>
      <fieldset className="vis-fields stack" disabled={pending || action?.retryable}>
        <TextArea
          label={t('visQuestion')}
          value={value.text}
          change={(text) => setValue({ ...value, text })}
          required
          maxLength={1200}
          rows={3}
        />
        <Field
          label={t('visBrand')}
          type="text"
          maxLength={120}
          value={value.brand}
          change={(brand) => setValue({ ...value, brand })}
        />
        <div className="feature-row">
          <Select
            label={t('kwMarket')}
            value={value.market}
            options={marketNames(locale)}
            change={(market) => setValue({ ...value, market })}
          />
          <Select
            label={t('kwLanguage')}
            value={value.language}
            options={Prompt.shape.language.options.map((v) => ({
              value: v,
              label: languages.of(v) ?? v,
            }))}
            change={(language) => setValue({ ...value, language })}
          />
        </div>
        <div className="stack compact">
          <Check
            label={t('visInclude')}
            checked={value.tracked}
            change={(tracked) => setValue({ ...value, tracked })}
          />
          <span className="sub">{t('visTrackInfo')}</span>
        </div>
      </fieldset>
      {problem}
      <div className="feature-row split">
        <span className="sub">{t('visCost')}</span>
        <Button
          type="submit"
          variant="primary"
          icon={pending ? 'loading' : 'check'}
          disabled={pending || action?.retryable || !Prompt.safeParse(value).success}
        >
          {t('visQuestionSaved')}
        </Button>
      </div>
    </form>
  )
}

export function AddPrompt({
  text = '',
  global = false,
  tracked = false,
  preset,
  question,
  close,
}: {
  text?: string
  global?: boolean
  tracked?: boolean
  preset?: Partial<Campaign> | undefined
  question?: Question
  close: () => void
}) {
  const { t, site } = usePage()
  const command = useCommand()
  if (!global && !site.canStart) return null
  return global ? (
    <Destination title={t('visAdd')} feature="visibility" close={close}>
      {(target, action) => (
        <PromptForm action={action} initial={text} tracked={tracked} target={target} preset={preset} />
      )}
    </Destination>
  ) : (
    <Dialog
      close={() => {
        if (!command.pending) close()
      }}
      title={t(question ? 'visEdit' : 'visAdd')}
      closeLabel={t('close')}
    >
      {question ? (
        <Fields target={site} action={command} initial={question.body} edit={{ question, close }} />
      ) : (
        <PromptForm action={command} initial={text} tracked={tracked} target={site} preset={preset} />
      )}
    </Dialog>
  )
}
export function AnswerEvidence({
  answer,
  brand,
  domain,
  localRun,
}: {
  answer: Answer
  brand: string
  domain: string
  localRun?: 'once' | 'scheduled' | undefined
}) {
  const { t, locale } = usePage()
  const links = answerLinks(answer)
  const result = evidence(answer, brand, domain, links)
  const [other, setOther] = useState('')
  const comparison = other.trim() ? mentions(answer.response, other) : undefined
  return (
    <div className="stack">
      <div className="feature-row">
        <strong>{answer.model}</strong>
        <span className="sub">{displayDate(answer.observedAt, locale)}</span>
        <Badge>
          {t(
            localRun === 'once'
              ? 'visRunOnce'
              : localRun === 'scheduled'
                ? 'visRunPlanned'
                : 'visManual',
          )}
        </Badge>
      </div>
      <div className="feature-row">
        <strong className="data-heading">{brand}</strong>
        <Badge tone={result.mentioned ? 'teal' : 'neutral'}>
          {t(result.mentioned ? 'visYes' : 'visNo')}
        </Badge>
        <Badge tone={result.cited ? 'teal' : 'neutral'}>
          {t(result.cited ? 'visCited' : 'visNotCited')} · {domain}
        </Badge>
        {result.mentioned && answer.mentionRank && (
          <Badge>
            {t('visPlace')} {answer.mentionRank}
          </Badge>
        )}
      </div>
      <div className="stack compact">
        <strong>{t('visAnswer')}</strong>
        <blockquote className="evidence-text">{answer.response}</blockquote>
      </div>
      <Field
        type="text"
        label={t('visCompare')}
        value={other}
        maxLength={120}
        change={setOther}
        optional
      />
      {comparison !== undefined && (
        <div role="status">
          <Badge tone={comparison ? 'teal' : 'neutral'}>{t(comparison ? 'visYes' : 'visNo')}</Badge>
        </div>
      )}
      {(
        [
          [t('visCitations'), links.citationUrls],
          [t('visSources'), links.sourceUrls],
          [t('vtQueries'), [...new Set(answer.followUps)]],
        ] as const
      ).map(([label, rows]) => (
        <div key={label} className="stack compact">
          <strong>
            {label} · {rows.length}
          </strong>
          {!rows.length && label === t('vtQueries') && <span className="sub">{t('vtAbsent')}</span>}
          {rows.map((r, i) => (
            <div className="sub" key={i}>
              {r}
            </div>
          ))}
        </div>
      ))}
      {localRun && <div className="sub">{t('visLocalSources')}</div>}
      <div className="sub">{t('visLogic')}</div>
    </div>
  )
}

// Imported and tracked answers share the stored answer ID. localRun describes provenance only.
export function useAnswerReader() {
  const { client, site } = usePage()
  return async (id: DocumentId, prompt: DocumentId, signal: AbortSignal) => {
    const record = await client.document('answer', id, signal)
    if (
      record.workspaceId !== site.workspaceId ||
      record.kind !== 'answer' ||
      record.id !== id ||
      record.body.kind !== 'answer' ||
      record.body.prompt !== prompt
    )
      throw new RequestError('proxy')
    return { ...record, body: record.body }
  }
}

export function ReadAnswer({
  question,
  id,
  close,
  localRun,
}: {
  question: Question
  id: DocumentId
  close: () => void
  localRun?: 'once' | 'scheduled' | undefined
}) {
  const { site, t } = usePage()
  const read = useAnswerReader()
  const query = useSiteQuery(['document', 'answer', id], (signal) => read(id, question.id, signal))
  return (
    <Dialog title={t('visEvidence')} closeLabel={t('close')} close={close}>
      <ResultPanel query={query}>
        {(record) =>
          record.workspaceId === site.workspaceId &&
          question.workspaceId === site.workspaceId &&
          record.body.kind === 'answer' &&
          record.body.prompt === question.id ? (
            <div className="stack">
              <strong className="data-heading">{question.body.text}</strong>
              <AnswerEvidence
                answer={record.body}
                domain={site.domain}
                brand={question.body.brand}
                localRun={localRun}
              />
              <div className="actions end">
                <RemoveDocument record={record} done={close} />
                <Button onClick={close}>{t('close')}</Button>
              </div>
            </div>
          ) : (
            <Notice title={t('notAvailable')} />
          )
        }
      </ResultPanel>
    </Dialog>
  )
}
