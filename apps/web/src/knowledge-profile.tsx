import { useState, type FormEvent } from 'react'
import { DocumentId, Profile, type Stored } from '@crawlfoundry/contracts/documents'
import { Button, Field, Loading, Notice, TextArea } from '@crawlfoundry/ui'
import { AgentProblem } from './agents-dialogs.tsx'
import { RequestError } from './api.ts'
import {
  useCompany,
  useCompanyCommands,
  type Company,
  type CompanyDecision,
  type CompanyField,
} from './company-profile-api.ts'
import { usePage } from './context.ts'
import { RemoveDocument, useDocument, useSave } from './documents.tsx'
import { LoadProblem, useCommand } from './evidence.tsx'
import { useCommand as useSaving } from './feature-state.tsx'
import { useKnowledgeRoute } from './knowledge-brief-api.ts'
import { Side } from './knowledge-brief-side.tsx'
import { isOpen, profileLimits, suggestions } from './knowledge-brief-view.ts'
import { profileTitle } from './knowledge-data.ts'
import type { Label } from './messages.ts'

// The four sentences every agent starts with, and the goals a proposal may add.
const words = {
  brand: { label: 'fpBrand', hint: 'kxBrandHint' },
  offer: { label: 'fpOffer', hint: 'knOfferHint' },
  audience: { label: 'fpAudience', hint: 'knAudienceHint' },
  tone: { label: 'fpTone', hint: 'fpToneHint' },
  goals: { label: 'fpGoals', hint: 'fpGoalsHint' },
} as const satisfies Record<CompanyField, { label: Label; hint: Label }>
const optional = (id: CompanyField) => id === 'tone' || id === 'goals'

function Input({
  id,
  text,
  hint,
  write,
}: {
  id: CompanyField
  text: string
  hint?: string | undefined
  write: (text: string) => void
}) {
  const { t } = usePage()
  const name = t(words[id].label)
  if (id === 'brand')
    return <Field type="text" label={name} maxLength={profileLimits.brand} value={text} change={write} />
  return (
    <TextArea
      label={optional(id) ? t('fpOptional', { field: name }) : name}
      rows={2}
      required={!optional(id)}
      maxLength={profileLimits[id]}
      value={text}
      change={write}
      placeholder={hint ?? t(words[id].hint)}
    />
  )
}

const profileOf = (values: Partial<Record<CompanyField, string>>) =>
  Profile.safeParse({
    kind: 'profile',
    brand: values.brand?.trim(),
    offer: values.offer?.trim(),
    audience: values.audience?.trim(),
    tone: values.tone?.trim() || null,
  })

type Values = Record<'brand' | 'offer' | 'audience' | 'tone', string>
// What somebody typed stays per website while they look at a statement or another page. It keeps
// the version it was written against, so it never overwrites a newer one.
const drafts = new Map<string, { before: Stored | undefined; values: Values }>()

function ProfileForm({
  before,
  reload,
  saved,
  close,
}: {
  before: Stored | undefined
  reload: () => void
  saved: () => void
  close: () => void
}) {
  const { t, site } = usePage()
  const command = useSaving()
  const { save, pending, problem, retryable } = useSave(undefined, command)
  const old = before?.body.kind === 'profile' ? before.body : undefined
  const first: Values = {
    brand: old?.brand ?? site.displayName ?? '',
    offer: old?.offer ?? '',
    audience: old?.audience ?? '',
    tone: old?.tone ?? '',
  }
  const [values, set] = useState(() => {
    const draft = drafts.get(site.workspaceId)
    return draft && draft.before?.version === before?.version ? draft.values : first
  })
  const change = (next: Values) => {
    set(next)
    drafts.set(site.workspaceId, { before, values: next })
  }
  const drop = () => drafts.delete(site.workspaceId)
  const next = profileOf(values)
  const fields = ['brand', 'offer', 'audience', 'tone'] as const
  const dirty = !old || fields.some((id) => values[id] !== first[id])
  return (
    <form
      className="kx-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (next.success && dirty && !pending && !retryable)
          save(
            profileTitle(next.data.brand, before),
            next.data,
            () => {
              drop()
              saved()
            },
            before,
          )
      }}
    >
      <fieldset className="stack compact" disabled={pending || retryable}>
        {fields.map((id) => (
          <Input
            key={id}
            id={id}
            text={values[id]}
            write={(text) => change({ ...values, [id]: text })}
          />
        ))}
      </fieldset>
      {command.error instanceof RequestError && command.error.code === 'conflict' ? (
        <Notice
          alert
          tone="amber"
          title={t('knRevised')}
          description={t('knStaleHint')}
          action={
            <Button
              icon="refresh"
              onClick={() => {
                drop()
                reload()
              }}
            >
              {t('fpReload')}
            </Button>
          }
        />
      ) : (
        problem
      )}
      <div className="actions end">
        <Button
          disabled={pending}
          onClick={() => {
            drop()
            close()
          }}
        >
          {t('cancel')}
        </Button>
        <Button
          type="submit"
          variant="primary"
          icon={pending ? 'loading' : undefined}
          disabled={!next.success || !dirty || pending || retryable}
        >
          {t('save')}
        </Button>
      </div>
    </form>
  )
}

export function ProfileSide({
  id,
  saved,
  close,
}: {
  // Undefined while there is no company profile yet.
  id: string | undefined
  saved: () => void
  close: () => void
}) {
  const { t, site } = usePage()
  const query = useDocument('profile', id)
  // The text under the person's hands stays, whatever arrives in the background.
  const [held, hold] = useState(() => drafts.get(site.workspaceId)?.before)
  if (!held && query.data) hold(query.data)
  return (
    <Side
      icon="star"
      title={t('kxProfile')}
      close={close}
      tools={
        held && (
          <RemoveDocument
            record={held}
            done={() => {
              drafts.delete(site.workspaceId)
              close()
            }}
          />
        )
      }
    >
      {id && query.isError ? (
        <LoadProblem query={query} />
      ) : id && !held ? (
        <Loading label={t('loading')} />
      ) : (
        <ProfileForm
          key={held?.version}
          before={held}
          reload={() => {
            query
              .refetch()
              .then(({ data }) => hold(data))
              .catch(() => undefined)
          }}
          saved={saved}
          close={close}
        />
      )}
    </Side>
  )
}

// The overview cuts a longer goal. Saving that would lose the rest of the note.
const cut = (company: Company) => (company.goal?.content.length ?? 0) >= profileLimits.goals

function ProposalForm({
  company,
  before,
  decided,
  reload,
  close,
}: {
  company: Company
  before: Stored | undefined
  decided: (accepted: boolean) => void
  reload: () => void
  close: () => void
}) {
  const { t } = usePage()
  const commands = useCompanyCommands()
  const { refresh } = useKnowledgeRoute()
  const command = useCommand('company')
  const { goal, proposal, canManage } = company
  const old = before?.body.kind === 'profile' ? before.body : undefined
  const [items, set] = useState(() => suggestions(company, { ...old, goals: goal?.content ?? null }))
  // One ID per opened proposal, so a repeated request never saves twice.
  const [ids] = useState(() => ({ profile: crypto.randomUUID(), goal: crypto.randomUUID() }))
  const [refusing, refuse] = useState(false)
  const [reason, explain] = useState('')
  if (!proposal) return null
  const values = Object.fromEntries(items.map(({ id, text }) => [id, text]))
  const next = profileOf(values)
  // The pane goes with its proposal, so the answer is told before the page reads again.
  const decide = (accepted: boolean, body: CompanyDecision) =>
    command.run(async () => {
      await commands.decide(body)
      decided(accepted)
      await refresh()
    })
  function accept(event: FormEvent) {
    event.preventDefault()
    if (!next.success || !proposal) return
    const goals = values.goals?.trim() ?? ''
    const { brand } = next.data
    decide(true, {
      decision: 'accept',
      proposalId: proposal.id,
      documentId: before?.id ?? DocumentId.parse(ids.profile),
      version: before?.version ?? null,
      title: profileTitle(brand, before),
      profile: next.data,
      goal:
        goals && !cut(company) && goals !== goal?.content.trim()
          ? {
              documentId: goal?.id ?? DocumentId.parse(ids.goal),
              version: goal?.version ?? null,
              title: goal?.title ?? t('fpGoals'),
              content: goals,
            }
          : null,
    })
  }
  function reject(event: FormEvent) {
    event.preventDefault()
    if (!proposal) return
    decide(false, { decision: 'reject', proposalId: proposal.id, note: reason.trim() || null })
  }
  const problem =
    command.error instanceof RequestError && command.error.code === 'conflict' ? (
      <Notice
        alert
        tone="amber"
        title={t('fpConflict')}
        action={
          <Button icon="refresh" onClick={reload}>
            {t('fpReload')}
          </Button>
        }
      />
    ) : (
      <AgentProblem error={command.error} />
    )
  if (refusing)
    return (
      // Its own key: a button that turns into the submit button of the other form while it is
      // being clicked would send that form.
      <form key="refuse" className="kx-form" onSubmit={reject}>
        <TextArea
          label={t('fpReason')}
          rows={3}
          maxLength={1000}
          value={reason}
          change={explain}
          placeholder={t('fpReasonHint')}
        />
        <p className="sub">{t(before ? 'fpRejectKeep' : 'fpRejectText')}</p>
        {problem}
        <div className="actions end">
          <Button disabled={command.busy} onClick={() => refuse(false)}>
            {t('back')}
          </Button>
          <Button type="submit" variant="primary" disabled={command.busy}>
            {t('fpReject')}
          </Button>
        </div>
      </form>
    )
  return (
    <form key="accept" className="kx-form" onSubmit={accept}>
      {proposal.changedSince && <Notice icon="info" title={t('fpChanged')} />}
      {items.map((item) => (
        <div key={item.id} className="kx-ask" data-open={isOpen(item) || undefined}>
          {canManage && !(item.id === 'goals' && cut(company)) ? (
            <Input
              id={item.id}
              text={item.text}
              hint={item.question}
              write={(text) =>
                set(items.map((other) => (other.id === item.id ? { ...other, text } : other)))
              }
            />
          ) : (
            <div className="field">
              {t(words[item.id].label)}
              <p>{item.text || t('fpOpen')}</p>
            </div>
          )}
          {item.before && <p className="sub">{t('fpBefore', { text: item.before })}</p>}
          {item.sources.map((source, index) => (
            <blockquote key={index} className="kx-quote">
              <mark>{source.quote}</mark>
              <cite>
                <bdi>{source.ref}</bdi>
              </cite>
            </blockquote>
          ))}
        </div>
      ))}
      {problem}
      {canManage ? (
        <div className="actions kx-do">
          <Button
            type="submit"
            variant="primary"
            icon={command.busy ? 'loading' : 'done'}
            disabled={command.busy || !next.success}
          >
            {t('kxTake')}
          </Button>
          <Button
            icon="close"
            disabled={command.busy}
            onClick={() => {
              command.dismiss()
              refuse(true)
            }}
          >
            {t('fpReject')}
          </Button>
        </div>
      ) : (
        <>
          <p className="sub">{t('fpNoRight')}</p>
          <div className="actions">
            <Button onClick={close}>{t('close')}</Button>
          </div>
        </>
      )}
    </form>
  )
}

// Keeps the state it was opened with, so a refresh in the background never swaps the text
// under the person's hands.
export function ProposalSide({
  company,
  decided,
  later,
  close,
}: {
  company: Company
  decided: (accepted: boolean) => void
  later: (() => void) | undefined
  close: () => void
}) {
  const { t } = usePage()
  const latest = useCompany()
  const [opened, open] = useState(company)
  const profile = useDocument('profile', opened.profile?.id)
  const [base, keep] = useState<Stored>()
  if (!base && profile.data) keep(profile.data)
  async function reload() {
    const next = (await latest.refetch()).data?.company
    if (!next?.proposal) return close()
    keep(undefined)
    if (next.profile) await profile.refetch()
    open(next)
  }
  return (
    <Side
      icon="bot"
      title={t('kxProposal')}
      close={close}
      tools={
        later && (
          <Button
            variant="ghost"
            icon="right"
            className="icon-only"
            title={t('kxLater')}
            aria-label={t('kxLater')}
            onClick={later}
          />
        )
      }
    >
      {opened.profile && profile.isError ? (
        <LoadProblem query={profile} />
      ) : opened.profile && !base ? (
        <Loading label={t('loading')} />
      ) : (
        <ProposalForm
          key={String(opened.proposal?.id) + String(base?.version)}
          company={opened}
          before={base}
          decided={decided}
          reload={() => void reload().catch(close)}
          close={close}
        />
      )}
    </Side>
  )
}
