import { useTexts } from './use-text-draft.ts'
import { useEffect, useRef, useState } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { DocumentTitle, Note } from '@crawlfoundry/contracts/documents'
import {
  Button,
  Check,
  Dialog,
  Field,
  FileField,
  PageHeader,
  Notice,
  Panel,
  Select,
  TextArea,
} from '@crawlfoundry/ui'
import { categories, chambers, options } from './knowledge-index.ts'
import { usePage } from './context.ts'
import { focusTitle, useCrumb } from './page-path.ts'
import { useDocument, useSave } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { type NoteEntry, noteTags } from './knowledge-data.ts'
import { sourceTypes, useKnowledgeFile } from './knowledge-source.ts'

type DocumentDraft = { name: string; body: Note; tags: string }

function invalidDates({ validFrom, validUntil }: Note) {
  return (
    !Note.shape.validFrom.safeParse(validFrom).success ||
    !Note.shape.validUntil.safeParse(validUntil).success ||
    Boolean(validFrom && validUntil && validUntil < validFrom)
  )
}

function DocumentFields({
  draft,
  change,
  file,
}: {
  draft: DocumentDraft
  change: (draft: DocumentDraft) => void
  file: ReturnType<typeof useKnowledgeFile>
}) {
  const { t } = usePage()
  const { name, body, tags } = draft
  function amend(values: Partial<Note>, fields?: Partial<Pick<DocumentDraft, 'name' | 'tags'>>) {
    // Review applies to the whole entry, including its title and tags in the brief.
    change({ ...draft, ...fields, body: { ...body, reviewed: false, ...values } })
  }
  return (
    <>
      {!body.content && (
        <div className="stack compact">
          <p className="sub">{t('knFileHint')}</p>
          <div>
            <FileField
              label={t('knFile')}
              accept={sourceTypes}
              disabled={file.busy}
              change={([chosen]) => {
                if (chosen)
                  file.load(chosen, (data) =>
                    amend({ content: data.content, origin: data.origin }, { name: name || data.title }),
                  )
              }}
            />
          </div>
          {file.problem && <Notice alert title={t(file.problem)} tone="red" />}
        </div>
      )}
      <Field
        type="text"
        label={t('knName')}
        maxLength={200}
        value={name}
        change={(name) => amend({}, { name })}
      />
      <div className="kn-grid">
        <div className="kn-select">
          <span aria-hidden="true">{t('knCategory')}</span>
          <Select
            label={t('knCategory')}
            value={body.category ?? ''}
            options={[{ value: '', label: t('knUnknown') }, ...options(categories, t)]}
            change={(category) => amend({ category: category || undefined })}
          />
        </div>
        <div className="kn-select">
          <span aria-hidden="true">{t('knChamber')}</span>
          <Select
            label={t('knChamber')}
            value={body.chamber ?? ''}
            options={[{ value: '', label: t('knUnknown') }, ...options(chambers, t)]}
            change={(chamber) => amend({ chamber: chamber || undefined })}
          />
        </div>
      </div>
      <TextArea
        required
        rows={8}
        label={t('knText')}
        maxLength={150000}
        value={body.content}
        change={(content) => amend({ content })}
      />
      <Field
        type="text"
        optional
        label={t('knOrigin')}
        maxLength={240}
        value={body.origin ?? ''}
        change={(origin) => amend({ origin: origin || null })}
      />
      <TextArea
        label={t('knTagsLabel')}
        rows={3}
        maxLength={1000}
        value={tags}
        change={(tags) => amend({}, { tags })}
      />
      {!noteTags(tags) && <Notice alert title={t('knTagError')} tone="red" />}
      <div className="kn-grid">
        <Field
          type="date"
          optional
          label={t('knValidFrom')}
          value={body.validFrom ?? ''}
          change={(validFrom) => amend({ validFrom: validFrom || undefined })}
        />
        <Field
          type="date"
          optional
          label={t('knValidUntil')}
          value={body.validUntil ?? ''}
          change={(validUntil) => amend({ validUntil: validUntil || undefined })}
        />
      </div>
      {invalidDates(body) && <Notice alert title={t('knBadDate')} tone="red" />}
      <p className="sub">{t('knReviewHint')}</p>
      <Check label={t('knCheck')} checked={body.reviewed} change={(reviewed) => amend({ reviewed })} />
    </>
  )
}

// Changes a note with everything it has. New ones start beside the company page (knowledge-add.tsx).
export function KnowledgeEditor({ previous, close }: { previous: NoteEntry; close: () => void }) {
  const { t, site } = usePage()
  const crumb = useCrumb()
  const original = previous.body
  const field = useTexts().field('note', previous.id + ':' + previous.version)
  const restored = field.read()
  const current = useDocument('note', previous.id)
  const stale = current.data && current.data.version !== previous.version
  const [note, write] = useState<DocumentDraft>({
    name: previous.title,
    body: { ...original, content: restored ?? original.content },
    tags: original.tags.join('\n'),
  })
  const [dirty, touch] = useState(restored !== undefined)
  const [confirm, ask] = useState(false)
  const file = useKnowledgeFile()
  const loading = file.busy
  const [invalid, warn] = useState(false)
  const { save, pending, problem, retryable } = useSave()
  const committed = useRef(false)
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !committed.current,
    enableBeforeUnload: dirty,
    withResolver: true,
  })
  useEffect(() => {
    focusTitle()
  }, [])
  const tags = noteTags(note.tags)
  const disabled = pending || loading || retryable
  function stay() {
    if (blocker.status === 'blocked') blocker.reset()
    ask(false)
  }
  function change() {
    touch(true)
    warn(false)
  }
  return (
    <form
      className="stack kn-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled || stale || current.isError || !dirty) return
        const value = Note.safeParse({ ...note.body, tags, origin: note.body.origin?.trim() || null })
        if (!value.success || !DocumentTitle.safeParse(note.name).success) {
          warn(true)
          return
        }
        save(
          note.name,
          value.data,
          () => {
            field.clear()
            committed.current = true
            close()
          },
          previous,
        )
      }}
    >
      <PageHeader
        title={t('knEditNote')}
        trail={[
          crumb(t('knTitle'), '/wissen', { site: site.workspaceId }),
          { label: previous.title, open: () => (dirty ? ask(true) : close()) },
        ]}
      />
      <Panel>
        <fieldset className="stack" disabled={disabled}>
          <DocumentFields
            draft={note}
            file={file}
            change={(next) => {
              change()
              if (next.body.content !== note.body.content) field.write(next.body.content)
              write(next)
            }}
          />
        </fieldset>
        <div className="stack kn-submit">
          {current.isError && <LoadProblem query={current} />}
          {stale && !pending && (
            <Notice
              alert
              tone="amber"
              title={t('knRevised')}
              description={t('knStaleHint')}
              action={<Button onClick={close}>{t('knLatest')}</Button>}
            />
          )}
          {invalid && tags && <Notice alert title={t('knInvalid')} tone="red" />}
          {problem}
          <div className="feature-row">
            <Button disabled={pending || loading} onClick={() => (dirty ? ask(true) : close())}>
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              icon={pending ? 'loading' : 'check'}
              disabled={
                disabled || stale || current.isError || !dirty || !tags || invalidDates(note.body)
              }
            >
              {t('save')}
            </Button>
          </div>
        </div>
      </Panel>
      {(confirm || blocker.status === 'blocked') && (
        <Dialog title={t('knDiscard')} closeLabel={t('close')} close={stay}>
          <div className="feature-row">
            <Button onClick={stay}>{t('knContinue')}</Button>
            <Button
              className="danger"
              disabled={pending}
              onClick={() => {
                field.clear()
                if (blocker.status === 'blocked') blocker.proceed()
                else close()
              }}
            >
              {t('knLeave')}
            </Button>
          </div>
        </Dialog>
      )}
    </form>
  )
}
