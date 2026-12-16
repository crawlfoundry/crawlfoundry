import { useEffect, useRef, useState } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { DocumentTitle, Note, Profile } from '@crawlfoundry/contracts/documents'
import {
  Button,
  Check,
  Dialog,
  Field,
  FileField,
  Heading,
  Notice,
  Panel,
  Select,
  TextArea,
} from '@crawlfoundry/ui'
import { categories, chambers, options } from './knowledge-index.ts'
import { usePage } from './context.ts'
import { useDocument, useSave } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { type Entry, noteTags, profileTitle, readKnowledgeFile } from './knowledge-data.ts'

export type Editing = { kind: 'profile' | 'note'; previous?: Entry }

function ProfileFields({ value, change }: { value: Profile; change: (profile: Profile) => void }) {
  const { t } = usePage()
  return (
    <>
      <Field
        label={t('knBrand')}
        type="text"
        maxLength={120}
        value={value.brand}
        change={(brand) => change({ ...value, brand })}
      />
      <TextArea
        label={t('knAudience')}
        placeholder={t('knAudienceHint')}
        rows={3}
        required
        maxLength={2400}
        value={value.audience}
        change={(audience) => change({ ...value, audience })}
      />
      <TextArea
        label={t('knOffer')}
        placeholder={t('knOfferHint')}
        rows={4}
        required
        maxLength={5000}
        value={value.offer}
        change={(offer) => change({ ...value, offer })}
      />
      <TextArea
        label={t('knTone')}
        placeholder={t('knToneHint')}
        rows={3}
        maxLength={1600}
        value={value.tone ?? ''}
        change={(tone) => change({ ...value, tone: tone || null })}
      />
    </>
  )
}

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
  loading,
  setLoading,
}: {
  draft: DocumentDraft
  change: (draft: DocumentDraft) => void
  loading: boolean
  setLoading: (state: boolean) => void
}) {
  const { t } = usePage()
  const [failed, fail] = useState(false)
  const { name, body, tags } = draft
  function amend(values: Partial<Note>, fields?: Partial<Pick<DocumentDraft, 'name' | 'tags'>>) {
    // Review applies to the whole entry, including its title and tags in the brief.
    change({ ...draft, ...fields, body: { ...body, reviewed: false, ...values } })
  }
  async function load(file: File) {
    fail(false)
    setLoading(true)
    try {
      const data = await readKnowledgeFile(file)
      if (!data) fail(true)
      else
        change({
          ...draft,
          name: name || data.title,
          body: { ...body, reviewed: false, content: data.content, origin: body.origin || data.origin },
        })
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      {!body.content && (
        <div className="stack compact">
          <p className="sub">{t('knFileHint')}</p>
          <div>
            <FileField
              label={t('knFile')}
              accept=".txt,.md"
              disabled={loading}
              change={([file]) => {
                if (file) load(file).catch(() => fail(true))
              }}
            />
          </div>
          {failed && <Notice alert title={t('knFileError')} tone="red" />}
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

export function KnowledgeEditor({ target, close }: { target: Editing; close: () => void }) {
  const { t, site, go, search } = usePage()
  const { kind, previous } = target
  const isProfile = kind === 'profile'
  const original = previous?.body
  const current = useDocument(kind, previous?.id)
  const stale = previous && current.data && current.data.version !== previous.version
  const [profile, update] = useState<Profile>(
    original?.kind === 'profile'
      ? original
      : {
          kind: 'profile',
          brand: site.displayName ?? '',
          audience: '',
          offer: '',
          tone: null,
        },
  )
  const [note, write] = useState<DocumentDraft>({
    name: previous?.title ?? '',
    body:
      original?.kind === 'note'
        ? original
        : {
            kind: 'note',
            category: 'fact',
            chamber: 'client',
            content: '',
            origin: null,
            tags: [],
            reviewed: false,
          },
    tags: original?.kind === 'note' ? original.tags.join('\n') : '',
  })
  const [dirty, touch] = useState(false)
  const [confirm, ask] = useState(false)
  const [loading, setLoading] = useState(false)
  const [invalid, warn] = useState(false)
  const { save, pending, problem, retryable } = useSave()
  const committed = useRef(false)
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !committed.current,
    enableBeforeUnload: dirty,
    withResolver: true,
  })
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus()
  }, [])
  const title = isProfile ? profileTitle(profile.brand, previous) : note.name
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
  const action = isProfile
    ? previous
      ? 'knEditProfile'
      : 'knNewProfile'
    : previous
      ? 'knEditNote'
      : 'knNewNote'
  return (
    <form
      className="stack kn-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled || stale || current.isError || !dirty) return
        const value = isProfile
          ? Profile.safeParse({ ...profile, tone: profile.tone?.trim() || null })
          : Note.safeParse({ ...note.body, tags, origin: note.body.origin?.trim() || null })
        if (!value.success || !DocumentTitle.safeParse(title).success) {
          warn(true)
          return
        }
        save(
          title,
          value.data,
          (saved) => {
            committed.current = true
            close()
            if (!previous)
              go('/wissen', {
                site: site.workspaceId,
                entry: saved.id,
                page: search.page,
                status: search.status,
                filter: search.filter,
              })
          },
          previous,
        )
      }}
    >
      <Heading title={t(action)} subtitle={t('knForSite', { domain: site.domain })} />
      <Panel>
        <fieldset className="stack" disabled={disabled}>
          {isProfile ? (
            <ProfileFields
              value={profile}
              change={(next) => {
                change()
                update(next)
              }}
            />
          ) : (
            <DocumentFields
              draft={note}
              loading={loading}
              setLoading={setLoading}
              change={(next) => {
                change()
                write(next)
              }}
            />
          )}
        </fieldset>
        <div className="stack kn-submit">
          {current.isError && (
            <LoadProblem
              error={current.error}
              retry={() => {
                current.refetch().catch(() => undefined)
              }}
            />
          )}
          {stale && !pending && (
            <Notice
              alert
              tone="amber"
              title={t('knRevised')}
              description={t('knStaleHint')}
              action={<Button onClick={close}>{t('knLatest')}</Button>}
            />
          )}
          {invalid && (tags || isProfile) && <Notice alert title={t('knInvalid')} tone="red" />}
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
                disabled ||
                stale ||
                current.isError ||
                !dirty ||
                (!isProfile && (!tags || invalidDates(note.body)))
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
