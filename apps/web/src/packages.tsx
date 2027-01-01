import { useLayoutEffect, useState, type ReactNode } from 'react'
import {
  ChangeExample,
  type ActionPackage,
  type WorkPackage,
  type Evidence,
  type Decision,
  type ProofValue,
} from '@crawlfoundry/contracts/evidence'
import { deadline } from '@crawlfoundry/contracts/task-work'
import { Badge, Button, Dialog, Field, Notice, Panel, Icon } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { discard, useDraftValue, remember } from './draft.ts'
import { advice, instructions, Measurement, tones, useCommand, useExpired } from './evidence.tsx'
import type { Label } from './messages.ts'
import { Progress, Start, useStartState } from './start.tsx'
import { canApply } from './work-assignment.tsx'
import { SearchComparison } from './search-comparison.tsx'

export const explanation = {
  open: 'openInfo',
  waiting: 'waitingInfo',
  declined: 'declinedInfo',
  fixed: 'fixedInfo',
  expired: 'taskExpired',
  still_present: 'stillInfo',
  not_checked: 'uncheckedInfo',
  not_comparable: 'compareInfo',
} as const satisfies Record<WorkPackage['state'], Label>
function Proof({ item, before = false }: { item: Evidence; before?: boolean }) {
  const { t, locale } = usePage()
  const expired = useExpired(item.expiresAt)
  if (item.state === 'expired' || expired)
    return (
      <Panel>
        <Notice title={t('expired')} description={t('taskExpired')} />
      </Panel>
    )
  const { snapshot } = item
  return (
    <Panel
      title={t(before ? 'before' : 'after')}
      tools={<span className="sub">{displayDate(item.checkedAt, locale)}</span>}
    >
      <div className="proof-body stack compact">
        {snapshot ? (
          <Measurement value={snapshot} />
        ) : (
          <p>{t(item.outcome === 'not_comparable' ? 'not_comparable' : 'not_checked')}</p>
        )}
        {snapshot && (
          <p className="sub">
            {t(`${snapshot.source}Source`)} · {t(snapshot.coverage === 'complete' ? 'full' : 'partial')}{' '}
            · {t('pageLimit')} {snapshot.pageLimit}
          </p>
        )}
      </div>
      <details className="page-list">
        <summary>{t('techData')}</summary>
        <dl className="facts">
          <dt>{t('resultId')}</dt>
          <dd>
            <code>{item.auditId}</code>
          </dd>
          <dt>{t('proofId')}</dt>
          <dd>
            <code>{item.evidenceId}</code>
          </dd>
          {snapshot && (
            <>
              <dt>{t('versions')}</dt>
              <dd>
                {snapshot.ruleVersion} / {snapshot.normalization}
              </dd>
            </>
          )}
          <dt>{t('expiresAt')}</dt>
          <dd>{displayDate(item.expiresAt, locale)}</dd>
        </dl>
      </details>
    </Panel>
  )
}
function CopyAdvice({ item }: { item: ProofValue }) {
  const { t } = usePage()
  const [label, setLabel] = useState<Label>('copyInstruction')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(instructions(item, t))
      setLabel('copied')
    } catch {
      setLabel('copyUnavailable')
    }
  }
  return (
    <div className="actions">
      <Button
        icon="copy"
        variant="link"
        onClick={() => {
          copy().catch(() => setLabel('copyUnavailable'))
        }}
      >
        {t('copyInstruction')}
      </Button>
      {label !== 'copyInstruction' && <span role="status">{t(label)}</span>}
    </div>
  )
}
function Example({
  value,
  setValue,
  field,
  onSave,
  disabled,
}: {
  value: string
  setValue: (input: string) => void
  field: ChangeExample['field']
  onSave: (change: ChangeExample) => void
  disabled: boolean
}) {
  const { t } = usePage()
  const check = ChangeExample.safeParse({ field, value })
  return (
    <form
      className="sample-edit stack compact"
      onSubmit={(event) => {
        event.preventDefault()
        if (check.success && !disabled) onSave(check.data)
      }}
    >
      <p className="sub">{t('editExampleText')}</p>
      <div className="actions">
        <Field
          type="text"
          maxLength={150}
          autoComplete="off"
          disabled={disabled}
          value={value}
          label={t(field === 'title' ? 'newTitle' : 'newDescription')}
          change={setValue}
        />
        <Button type="submit" disabled={!check.success || disabled} icon="check">
          {t('saveExample')}
        </Button>
      </div>
      {value && !check.success && <p role="alert">{t('invalid')}</p>}
    </form>
  )
}
function useDraft() {
  const { search, site } = usePage()
  const edit = useDraftValue(site.workspaceId, search.task)
  const [saved, setSaved] = useState<number>()
  // Once opened, the example stays open until the person folds it again.
  const [unfolded, unfold] = useState(false)
  const command = useCommand()
  const start = useStartState()
  return { edit, saved, setSaved, command, start, unfolded, unfold }
}
function Comparison({
  task,
  draft,
  head,
}: {
  task: Exclude<ActionPackage, { kind: 'search' }>
  draft: ReturnType<typeof useDraft>
  head: ReactNode
}) {
  const { t, site, data, client, openSite } = usePage()
  const [decline, setDecline] = useState(false)
  const { saved, setSaved, command, edit, unfolded, unfold } = draft
  const { before, after, packageId, workspaceId } = task
  const expired = useExpired(Math.min(before.expiresAt, after?.expiresAt ?? Infinity))
  const state = expired ? 'expired' : task.state
  const track = (input: string) =>
    remember({
      workspaceId,
      task: packageId,
      value: input,
      session: data.identity.session,
      access: site.accessRevision,
    })
  const latest = site.operations.find((job) => job.packageId === packageId)
  const baseline = before.state === 'retained' ? before.snapshot : null
  const current =
    state === 'still_present' && after?.state === 'retained' && after.snapshot
      ? after.snapshot
      : baseline
  const field =
    current?.rule === 'title_missing'
      ? 'title'
      : current?.rule === 'description_missing'
        ? 'description'
        : null
  const canChange =
    site.canStart &&
    state !== 'declined' &&
    state !== 'expired' &&
    (state !== 'open' || !task.assignment || task.assignment.mine)
  const editable =
    !task.requiresNewBaseline &&
    canChange &&
    canApply(task) &&
    baseline?.source === 'sample' &&
    state !== 'fixed' &&
    field !== null
  const dirty = editable && edit !== undefined
  useLayoutEffect(() => {
    if (!editable && edit) discard(edit)
  }, [editable, edit])
  const decide = (decision: Decision) =>
    command.run(
      () =>
        client.decide(packageId, { decision, ...(task.assignment ? { revision: task.revision } : {}) }),
      () => {
        track('')
        setDecline(false)
      },
    )
  function saveStatus() {
    return (
      <>
        {dirty && canChange && !command.busy && (
          <p role="status" className="retention">
            {t('unsavedSample')}
          </p>
        )}
        {!dirty && saved === task.revision && canChange && state !== 'fixed' && (
          <p className="retention" role="status">
            {t(state === 'open' ? 'savedExample' : 'savedAgain')}
          </p>
        )}
      </>
    )
  }

  function comparisonDetails() {
    return (
      <>
        {state !== 'expired' && (
          <div className={after ? 'proof-pair' : 'stack'}>
            <Proof item={before} before />
            {after && <Proof item={after} />}
          </div>
        )}
        {decline && canChange && state === 'open' && (
          <Dialog
            title={t('declineTitle')}
            closeLabel={t('close')}
            close={() => {
              if (!command.busy) setDecline(false)
            }}
          >
            <div className="stack">
              <p>{t('declineExplain')}</p>
              {command.error !== undefined && (
                <Notice tone="red" alert title={t(errorLabel(command.error))} />
              )}
              <div className="actions end">
                <Button disabled={command.busy} onClick={() => setDecline(false)}>
                  {t('cancel')}
                </Button>
                <Button disabled={command.busy} onClick={() => decide('declined')}>
                  {t('decline')}
                </Button>
              </div>
            </div>
          </Dialog>
        )}
      </>
    )
  }

  function nextStep() {
    return (
      <div className="task-next">
        <div role="status" className="actions">
          <span className={'tile ' + tones[state]}>
            <Icon name={state === 'fixed' ? 'done' : 'audit'} />
          </span>
          <p>
            {t(
              state === 'fixed' && field
                ? field === 'title'
                  ? 'updatedTitle'
                  : 'updatedDescription'
                : explanation[state],
            )}
          </p>
        </div>
        {canChange && task.requiresNewBaseline && (
          <Notice
            tone="amber"
            title={t('auNewBaseline')}
            description={t('auNewBaselineNote')}
            action={
              <div className="actions">
                {state === 'open' && (
                  <Button disabled={command.busy} onClick={() => setDecline(true)}>
                    {t('decline')}
                  </Button>
                )}
                <Button icon="audit" onClick={() => openSite(site, '/audit')}>
                  {t('audit')}
                </Button>
              </div>
            }
          />
        )}
        {canChange && !task.requiresNewBaseline && baseline && (
          <div className="actions">
            {state === 'open' ? (
              <>
                <Button disabled={command.busy || dirty} onClick={() => setDecline(true)}>
                  {t('decline')}
                </Button>
                {canApply(task) && (
                  <Button
                    disabled={command.busy || dirty}
                    variant="primary"
                    icon="check"
                    onClick={() => decide('applied')}
                  >
                    {t('manual')}
                  </Button>
                )}
              </>
            ) : (
              <Start
                state={draft.start}
                disabled={command.busy || dirty}
                recheck={{ packageId, baseline }}
              />
            )}
          </div>
        )}
        {!site.canStart && <Badge icon="shield">{t('readOnly')}</Badge>}
      </div>
    )
  }

  return (
    <div className="stack">
      {latest && <Progress job={latest} />}
      {/* One card: the task page's title and summary, then the advice and the actions. */}
      <Panel className="ac-work-card">
        <div className="proof-body">{head}</div>
        {current && !expired && state !== 'fixed' && state !== 'declined' && (
          <div className="stack compact proof-body">
            <p>{t(advice(current.rule))}</p>
            {current.rule === 'http_error' && current.from && <p className="sub">{t('verifyLink')}</p>}
            <CopyAdvice item={current} />
          </div>
        )}
        {editable && (
          // Example data exists only in the local demo, so the editor stays folded.
          <details
            className="sample-details"
            open={dirty || unfolded}
            onToggle={(event) => unfold(event.currentTarget.open)}
          >
            <summary>{t('editExample')}</summary>
            <Example
              value={edit?.value ?? ''}
              setValue={(input) => {
                command.dismiss()
                track(input)
                setSaved(undefined)
              }}
              field={field}
              disabled={command.busy}
              onSave={(input) =>
                command.run(
                  async () => {
                    const result = await client.edit(input)
                    if (edit) discard(edit)
                    return result
                  },
                  (result) => setSaved(result.revision),
                )
              }
            />
          </details>
        )}
        {saveStatus()}
        {nextStep()}
        {command.error !== undefined && !decline && (
          <Notice
            tone="red"
            alert
            title={t(errorLabel(command.error))}
            action={command.retryable ? <Button onClick={command.retry}>{t('retry')}</Button> : null}
          />
        )}
      </Panel>
      {comparisonDetails()}
    </div>
  )
}
function RecheckReport({ task }: { task: ActionPackage }) {
  const { t, site, search, openSite } = usePage()
  const expired = useExpired(deadline(task))
  if (
    !site.canStart ||
    !site.modules?.includes('reports') ||
    expired ||
    task.decision !== 'applied' ||
    task.before.state !== 'retained' ||
    task.after?.state !== 'retained' ||
    (task.kind !== 'search' &&
      (site.receivedAudits?.includes(task.before.auditId) ||
        task.before.snapshot?.source === 'sample' ||
        (task.state !== 'fixed' && task.state !== 'still_present')))
  )
    return null
  return (
    <div>
      <Button
        icon="report"
        onClick={() => openSite(site, '/berichte', { ...search, entry: 'new', task: task.packageId })}
      >
        {t('apDraft')}
      </Button>
    </div>
  )
}

// The evidence, fix and recheck of one package. The task page frames it.
export function WorkEvidence({ task, head }: { task: ActionPackage; head: ReactNode }) {
  const draft = useDraft()
  return (
    <>
      {task.kind === 'search' ? (
        <SearchComparison task={task} />
      ) : (
        <Comparison task={task} draft={draft} head={head} />
      )}
      <RecheckReport task={task} />
    </>
  )
}
