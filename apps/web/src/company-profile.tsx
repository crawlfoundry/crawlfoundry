import './company-profile.css'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Button, Dialog, Field, Notice, TextArea, type SymbolName } from '@crawlfoundry/ui'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { DocumentId, Profile, type Stored } from '@crawlfoundry/contracts/documents'
import { useAgents, useTaskBoard } from './action-api.ts'
import { useReadFailure } from './action-failure.tsx'
import { AgentProblem } from './agents-dialogs.tsx'
import { RequestError } from './api.ts'
import {
  companyFields,
  useCompany,
  useCompanyCommands,
  type Company,
  type CompanyField,
  type CompanyProposal,
  type CompanySource,
} from './company-profile-api.ts'
import { usePage } from './context.ts'
import { useDocument } from './documents.tsx'
import { useCommand } from './evidence.tsx'
import type { Label, Translate } from './messages.ts'

const labels = {
  brand: 'fpBrand',
  offer: 'fpOffer',
  audience: 'fpAudience',
  tone: 'fpTone',
  goals: 'fpGoals',
} as const satisfies Record<CompanyField, Label>
const hints = {
  offer: 'knOfferHint',
  audience: 'knAudienceHint',
  tone: 'fpToneHint',
  goals: 'fpGoalsHint',
} as const satisfies Record<Exclude<CompanyField, 'brand'>, Label>
const limits = { brand: 120, offer: 5000, audience: 2400, tone: 1600, goals: 4000 } as const
const needed = (id: CompanyField) => id !== 'tone' && id !== 'goals'
// The overview cuts a longer goal. Saving that would lose the rest of the note.
const cut = (company: Company) => (company.goal?.content.length ?? 0) >= limits.goals

type Item = {
  id: CompanyField
  text: string
  // The confirmed text, when the proposal differs from it.
  before?: string
  question?: string
  sources: CompanySource[]
  own: boolean
}
// What the person stated comes first. The proposal fills the rest, and what it
// cannot prove stays a question.
function itemsOf({ goal }: Company, { body }: CompanyProposal, profile: Profile | undefined): Item[] {
  return companyFields.map((id) => {
    const known = (id === 'goals' ? goal?.content : profile?.[id]) ?? ''
    const found = body.statements.filter((row) => row.field === id)
    const text = found
      .map((row) => row.text)
      .join(id === 'brand' ? ' ' : '\n')
      .slice(0, limits[id])
    const own = !!known && (id === 'goals' || !text || text === known)
    const question = body.questions.find((row) => row.field === id)?.text
    return {
      id,
      text: own ? known : text,
      own,
      sources: own ? [] : found.flatMap((row) => row.sources),
      ...(known && !own ? { before: known } : {}),
      ...(question && !known && !text ? { question } : {}),
    }
  })
}

function Input({ item, write }: { item: Item; write: (id: CompanyField, text: string) => void }) {
  const { t } = usePage()
  const { id, text } = item
  const label = needed(id) ? t(labels[id]) : t('fpOptional', { field: t(labels[id]) })
  const change = (value: string) => write(id, value)
  return id === 'brand' ? (
    <Field type="text" label={label} maxLength={limits[id]} value={text} change={change} />
  ) : (
    <TextArea
      label={label}
      rows={2}
      required={needed(id)}
      maxLength={limits[id]}
      value={text}
      change={change}
      placeholder={item.question ?? t(hints[id])}
    />
  )
}
function Proof({ item }: { item: Item }) {
  const { t } = usePage()
  return (
    <>
      {item.before && <p className="sub">{t('fpBefore', { text: item.before })}</p>}
      {item.own ? (
        <span className="sub">{t('fpOwn')}</span>
      ) : (
        item.sources.length > 0 && (
          <details className="fp-sources">
            <summary>{t('fpSources', { count: item.sources.length })}</summary>
            <ul className="feature-plain">
              {item.sources.map((source, i) => (
                <li key={i}>
                  <span>„{source.quote}“</span>
                  <span className="sub">{source.ref}</span>
                </li>
              ))}
            </ul>
          </details>
        )
      )}
    </>
  )
}

function Review({
  company,
  proposal,
  profile,
  close,
  start,
  reload,
}: {
  company: Company
  proposal: CompanyProposal
  profile: Stored | undefined
  close: () => void
  start: (packageId: PackageId) => void
  reload: () => void
}) {
  const { t, site } = usePage()
  const team = site.modules?.includes('agents')
  const commands = useCompanyCommands()
  const command = useCommand('company')
  const before = profile?.body.kind === 'profile' ? profile.body : undefined
  const [first] = useState(() => itemsOf(company, proposal, before))
  const [items, set] = useState(first)
  // One new ID per opened dialog, so a repeated request never saves twice.
  const [ids] = useState(() => ({ profile: crypto.randomUUID(), goal: crypto.randomUUID() }))
  const [view, show] = useState<'review' | 'reject' | 'accepted' | 'rejected'>('review')
  const [reason, setReason] = useState('')
  const write = (id: CompanyField, text: string) =>
    set((now) => now.map((item) => (item.id === id ? { ...item, text } : item)))
  const value = (id: CompanyField) => items.find((item) => item.id === id)?.text.trim() ?? ''
  const conflict =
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
  const frame = (title: Label, children: ReactNode) => (
    <Dialog title={t(title)} closeLabel={t('close')} close={() => !command.busy && close()}>
      {children}
    </Dialog>
  )

  function accept(event: FormEvent) {
    event.preventDefault()
    const brand = value('brand')
    const goal = value('goals')
    const next = Profile.safeParse({
      kind: 'profile',
      brand,
      offer: value('offer'),
      audience: value('audience'),
      tone: value('tone') || null,
    })
    if (!next.success) return
    command.run(
      () =>
        commands.decide({
          decision: 'accept',
          proposalId: proposal.id,
          documentId: profile?.id ?? DocumentId.parse(ids.profile),
          version: profile?.version ?? null,
          // A title of its own stays, one that repeats the brand follows it.
          title: profile && before && profile.title !== before.brand ? profile.title : brand,
          profile: next.data,
          goal:
            goal && !cut(company) && goal !== company.goal?.content.trim()
              ? {
                  documentId: company.goal?.id ?? DocumentId.parse(ids.goal),
                  version: company.goal?.version ?? null,
                  title: company.goal?.title ?? t('fpGoals'),
                  content: goal,
                }
              : null,
        }),
      () => show('accepted'),
    )
  }
  function reject(event: FormEvent) {
    event.preventDefault()
    command.run(
      () =>
        commands.decide({ decision: 'reject', proposalId: proposal.id, note: reason.trim() || null }),
      () => show('rejected'),
    )
  }

  if (view === 'accepted')
    return frame(
      'fpDone',
      <div className="stack">
        <p>{t(team ? 'fpDoneText' : 'fpDoneAlone')}</p>
        <div className="actions end">
          <Button variant="primary" onClick={close}>
            {t('fpFinish')}
          </Button>
        </div>
      </div>,
    )
  if (view === 'rejected')
    return frame(
      'fpRejected',
      <div className="stack">
        {(profile || team) && <p>{t(profile ? 'fpRejectedKeep' : 'fpRejectedText')}</p>}
        <AgentProblem error={command.error} />
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('fpFinish')}
          </Button>
          {!profile && team && (
            <Button
              variant="primary"
              icon="play"
              disabled={command.busy}
              onClick={() =>
                command.run(commands.analyse, (packageId) => {
                  close()
                  start(packageId)
                })
              }
            >
              {t('fpAgain')}
            </Button>
          )}
        </div>
      </div>,
    )
  if (view === 'reject')
    return frame(
      'fpRejectTitle',
      <form className="stack fp-review" onSubmit={reject}>
        <TextArea
          label={t('fpReason')}
          rows={3}
          maxLength={1000}
          value={reason}
          change={setReason}
          placeholder={t('fpReasonHint')}
        />
        <p className="sub">{t(profile ? 'fpRejectKeep' : 'fpRejectText')}</p>
        {conflict}
        <div className="actions end">
          <Button type="button" disabled={command.busy} onClick={() => show('review')}>
            {t('back')}
          </Button>
          <Button type="submit" variant="primary" disabled={command.busy}>
            {t('fpReject')}
          </Button>
        </div>
      </form>,
    )

  const lead = <p className="ac-lead">{t(profile ? 'fpAskChange' : 'fpAsk')}</p>
  if (!company.canManage)
    return frame(
      'fpTitle',
      <div className="stack">
        {lead}
        <dl className="ac-rows">
          {first.map((item) => (
            <div key={item.id}>
              <dt>{t(labels[item.id])}</dt>
              <dd className="fp-field">
                <span>{item.text || t('fpOpen')}</span>
                <Proof item={item} />
              </dd>
            </div>
          ))}
        </dl>
        <p className="sub">{t('fpNoRight')}</p>
        <div className="actions end">
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </div>,
    )
  // Asked is only what is missing or changes. Everything else stays folded.
  const asked = new Set(
    first.filter((item) => (profile ? item.before !== undefined : !item.text)).map((item) => item.id),
  )
  const rest = items.filter((item) => !asked.has(item.id))
  const shown = (id: CompanyField) => !asked.has(id) && value(id)
  return frame(
    'fpTitle',
    <form className="stack fp-review" onSubmit={accept}>
      {lead}
      {proposal.changedSince && <Notice icon="info" title={t('fpChanged')} />}
      {!profile && (
        <div className="fp-summary">
          {shown('brand') && <strong>{shown('brand')}</strong>}
          {shown('offer') && <p>{shown('offer')}</p>}
          {(['audience', 'tone', 'goals'] as const).map(
            (id) => shown(id) && <p key={id}>{t(labels[id]) + ': ' + shown(id)}</p>,
          )}
        </div>
      )}
      {items
        .filter((item) => asked.has(item.id))
        .map((item) => (
          <div key={item.id} className="fp-field">
            <Input item={item} write={write} />
            <Proof item={item} />
          </div>
        ))}
      {rest.length > 0 && (
        <details className="fp-more">
          <summary>{t(profile ? 'fpRest' : 'fpMore')}</summary>
          <div className="stack compact">
            {rest.map((item) => (
              <div key={item.id} className="fp-field">
                {item.id === 'goals' && cut(company) ? (
                  <span>{item.text}</span>
                ) : (
                  <Input item={item} write={write} />
                )}
                <Proof item={item} />
              </div>
            ))}
          </div>
        </details>
      )}
      {conflict}
      <div className="actions end fp-actions">
        <Button
          type="button"
          variant="ghost"
          disabled={command.busy}
          onClick={() => {
            command.dismiss()
            show('reject')
          }}
        >
          {t('fpReject')}
        </Button>
        <Button
          type="submit"
          variant="primary"
          icon={command.busy ? 'loading' : 'check'}
          disabled={command.busy}
        >
          {t('fpConfirm')}
        </Button>
      </div>
    </form>,
  )
}

// Keeps the state it was opened with, so a refresh in the background neither
// swaps the text under the person's hands nor closes the answer.
export function CompanyDialog({
  company,
  close,
  start,
}: {
  company: Company
  close: () => void
  start: (packageId: PackageId) => void
}) {
  const { t } = usePage()
  const latest = useCompany()
  const [opened, open] = useState(company)
  const profile = useDocument('profile', opened.profile?.id)
  const [base, keep] = useState<Stored>()
  const failure = useReadFailure(profile.error, () => profile.refetch())
  if (!base && profile.data) keep(profile.data)
  if (!opened.proposal) return null
  if (opened.profile && !base)
    return (
      <Dialog title={t('fpTitle')} closeLabel={t('close')} close={close}>
        {profile.isError ? (
          <Notice alert tone="red" title={failure.title} action={failure.action} />
        ) : (
          <p className="sub">{t('loading')}</p>
        )}
      </Dialog>
    )
  async function reload() {
    const next = (await latest.refetch()).data?.company
    if (!next?.proposal) return close()
    keep(undefined)
    if (next.profile) await profile.refetch()
    open(next)
  }
  return (
    <Review
      key={opened.proposal.id + String(base?.version)}
      company={opened}
      proposal={opened.proposal}
      profile={base}
      close={close}
      start={start}
      reload={() => {
        reload().catch(close)
      }}
    />
  )
}

type Hint = { title: Label; text: Label; icon: SymbolName; action?: 'review' | 'analyse'; again?: true }
// Why the plan stands still, or undefined when the profile keeps nothing waiting.
function hintOf(company: Company, reading: boolean): Hint | undefined {
  if (company.proposal && company.profile)
    return { title: 'fpChange', text: 'fpChangeHint', icon: 'eye', action: 'review' }
  if (company.proposal)
    return company.canManage
      ? { title: 'fpWaits', text: 'fpWaitsHint', icon: 'eye', action: 'review' }
      : { title: 'fpWaitsOther', text: 'fpWaitsOtherHint', icon: 'eye', action: 'review' }
  if (company.profile) return undefined
  if (reading) return { title: 'fpReads', text: 'fpReadsHint', icon: 'activity' }
  if (company.rejectedAt)
    return { title: 'fpRefused', text: 'fpRefusedHint', icon: 'info', action: 'analyse', again: true }
  return { title: 'fpStart', text: 'fpStartHint', icon: 'bot', action: 'analyse' }
}

// One line above the plan. `start` opens the usual start dialog of a task with
// its price preview, so nothing here ever starts a paid run.
// `hidden` holds back a hint that has no place yet. Keep the component in the page
// then: an open dialog still has to show the answer to the decision.
export function CompanyHint({
  start,
  hidden = false,
}: {
  start: (packageId: PackageId) => void
  hidden?: boolean
}) {
  const { t } = usePage()
  const query = useCompany()
  const agents = useAgents().data?.view?.agents
  const work = useTaskBoard().data?.work
  const commands = useCompanyCommands()
  const command = useCommand('company-analysis')
  const failure = useReadFailure(query.error, () => query.refetch())
  const [opened, open] = useState<Company>()
  const company = query.data?.company
  const team = agents?.some((agent) => agent.type === 'strategist' && agent.state !== 'removed')
  const reading = !!company?.analysis && work?.get(company.analysis)?.lane === 'working'
  const shown = !hidden && (team || company?.proposal)
  const hint = company && shown ? hintOf(company, reading) : undefined
  const label = hint && company && actionLabel(t, hint, company)
  function act() {
    if (hint?.action === 'review') open(company ?? undefined)
    else command.run(commands.analyse, start)
  }
  // The dialog keeps its place in the tree. It still shows the answer once the
  // decision has made the hint go away.
  return (
    <>
      {query.isError ? (
        <div className="panel fp-hint">
          <Notice alert tone="red" title={failure.title} action={failure.action} />
        </div>
      ) : (
        hint && (
          <div className="panel fp-hint">
            <Notice
              icon={hint.icon}
              tone={hint.action ? 'amber' : 'neutral'}
              title={t(hint.title)}
              description={t(hint.text)}
              action={
                label && (
                  <Button
                    variant={hint.action === 'review' && company?.canManage ? 'primary' : 'plain'}
                    icon={hint.action === 'review' ? 'eye' : 'play'}
                    disabled={command.busy}
                    onClick={act}
                  >
                    {label}
                  </Button>
                )
              }
            />
            <AgentProblem error={command.error} />
          </div>
        )
      )}
      {opened && <CompanyDialog company={opened} close={() => open(undefined)} start={start} />}
    </>
  )
}
// Where the area Agents is off there is no plan above which a proposal could wait. An agent
// connected from outside still sends one, so the knowledge page shows it. The dialog belongs
// to whoever renders this, because the page loads again after a decision.
export function CompanyProposal({ open }: { open: (company: Company) => void }) {
  const { t } = usePage()
  const company = useCompany().data?.company
  if (!company?.proposal) return null
  return (
    <div className="panel fp-hint">
      <Notice
        icon="eye"
        tone="amber"
        title={t('fpSent')}
        description={t(company.canManage ? 'fpSentHint' : 'fpSentOtherHint')}
        action={
          <Button icon="eye" onClick={() => open(company)}>
            {t(company.canManage ? 'fpReview' : 'fpView')}
          </Button>
        }
      />
    </div>
  )
}
function actionLabel(t: Translate, { action, again }: Hint, { canManage }: Company) {
  if (action === 'review') return t(canManage ? 'fpReview' : 'fpView')
  return action && canManage ? t(again ? 'fpAgain' : 'fpAnalyse') : undefined
}
