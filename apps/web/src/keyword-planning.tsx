import { useState, type ReactNode } from 'react'
import { Button, Dialog, Field, Select, TextArea } from '@crawlfoundry/ui'
import {
  Description,
  KeywordNote,
  type KeywordChange,
  type KeywordRow,
  type Priority,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { readTargetPage } from './keyword-target-page.ts'

export function PriorityField({
  value,
  change,
}: {
  value: Priority | ''
  change: (value: Priority | '') => void
}) {
  const { t } = usePage()
  return (
    <Select<Priority | ''>
      label={t('klPriority')}
      value={value}
      options={[
        { value: 'high', label: t('klPriorityHigh') },
        { value: 'medium', label: t('klPriorityMedium') },
        { value: 'low', label: t('klPriorityLow') },
        { value: '', label: t('klPriorityNone') },
      ]}
      change={change}
    />
  )
}

// An address or only its path on the own website. Empty removes the page.
export function TargetPageField({ value, change }: { value: string; change: (value: string) => void }) {
  const { t, site } = usePage()
  const invalid = readTargetPage(value, site.domain) === undefined
  return (
    <>
      <Field
        type="text"
        optional
        label={t('klTargetPage')}
        value={value}
        maxLength={1024}
        change={change}
      />
      <p className="sub">{t(invalid ? 'klInvalidTargetPage' : 'klTargetPageHint')}</p>
    </>
  )
}

// Topic, priority, target page and note of one keyword, saved in one step.
export function PlanningDialog({
  row,
  busy,
  problem,
  change,
  close,
}: {
  row: KeywordRow
  busy: boolean
  problem: ReactNode
  change: (next: KeywordChange, after?: () => void) => void
  close: () => void
}) {
  const { t, site } = usePage()
  const [topic, setTopic] = useState(row.topic ?? '')
  const [priority, setPriority] = useState<Priority | ''>(row.priority ?? '')
  const [page, setPage] = useState(row.targetPage ?? '')
  const [note, setNote] = useState(row.note ?? '')
  const target = readTargetPage(page, site.domain)
  const remark = note.trim()
  const name = topic.trim()
  const valid =
    target !== undefined &&
    (!name || Description.safeParse(name).success) &&
    (!remark || KeywordNote.safeParse(remark).success)
  return (
    <Dialog title={t('klGroupPlanning')} closeLabel={t('close')} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          change(
            {
              type: 'plan',
              topic: name || null,
              priority: priority || null,
              targetPage: target,
              note: remark || null,
            },
            close,
          )
        }}
      >
        <Field
          type="text"
          optional
          label={t('klTopic')}
          value={topic}
          maxLength={64}
          change={setTopic}
        />
        <div className="field">
          <span aria-hidden="true">{t('klPriority')}</span>
          <PriorityField value={priority} change={setPriority} />
        </div>
        <TargetPageField value={page} change={setPage} />
        <TextArea label={t('klNote')} value={note} change={setNote} rows={3} maxLength={2000} />
        {problem}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" icon="done" disabled={busy || !valid}>
            {t('klApply')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
