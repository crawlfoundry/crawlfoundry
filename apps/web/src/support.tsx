import { useId, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { SupportApi } from '@crawlfoundry/server/support'
import {
  SupportResult,
  SupportStatus,
  supportKinds,
  supportMessage,
  type SupportKind,
} from '@crawlfoundry/contracts/support'
import { Button, ChoiceCard, TextArea } from '@crawlfoundry/ui'
import { shortReference } from '@crawlfoundry/contracts/errors'
import { RequestError, errorLabel, read, recentProblems, type RecentProblem } from './api.ts'
import { displayDate, usePage } from './context.ts'
import type { Label } from './messages.ts'

const support = hc<SupportApi>('/').api.v1.support
const faces = {
  bug: { icon: 'bug', title: 'spBug', text: 'spBugText' },
  help: { icon: 'help', title: 'spHelp', text: 'spHelpText' },
} as const

// The operator decides how reports travel: through the mail server of the
// installation, or without one from the person's own mail program to the contact.
function useSupport() {
  const session = usePage().data.identity.session
  return useQuery({
    queryKey: ['support', session],
    queryFn: ({ signal }) =>
      read(
        support.$get({}, { init: { signal }, headers: { 'X-Crawl-Session': session } }),
        SupportStatus,
      ),
    staleTime: Infinity,
    retry: false,
  })
}

export function ReportButton({ open }: { open: () => void }) {
  const { t } = usePage()
  useSupport()
  return (
    <Button
      className="desktop"
      data-help="report"
      variant="ghost"
      icon="bug"
      aria-label={t('report')}
      title={t('spTooltip')}
      onClick={open}
    />
  )
}

// The draft for the person's own mail program: the description first, then the
// facts the operator would otherwise get from the server.
function draftMail(
  contact: string,
  facts: { kind: SupportKind; message: string; domain: string; problems: RecentProblem[] },
) {
  const lines = [
    facts.message,
    '',
    '—',
    'Seite / Page: ' + window.location.pathname,
    'Workspace: ' + facts.domain,
    ...facts.problems.map(
      (p, i) =>
        'Problem ' +
        String(i + 1) +
        ': ' +
        [p.code, p.reference ?? '–', new Date(p.at).toISOString(), p.page].join(' · '),
    ),
  ]
  const subject =
    'Crawl Foundry · ' +
    (facts.kind === 'bug' ? 'Bug' : 'Hilfe / Help') +
    ' · ' +
    facts.message.slice(0, 60)
  return (
    'mailto:' +
    contact +
    '?subject=' +
    encodeURIComponent(subject.replace(/\s+/g, ' ')) +
    '&body=' +
    encodeURIComponent(lines.join('\r\n'))
  )
}

export function Report({ close, sent }: { close: () => void; sent: () => void }) {
  const { t, data, site, locale } = usePage()
  const status = useSupport().data
  const direct = status?.available === false
  const contact = status?.contact
  const hint = useId()
  // The last refusals before the report, as they were when the dialog opened.
  const [problems] = useState(recentProblems)
  const [kind, pick] = useState<SupportKind>('bug')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const text = message.trim()
    if (text.length < supportMessage.min) return setProblem(t('spTooShort', { min: supportMessage.min }))
    if (direct) {
      if (!contact) return
      window.location.href = draftMail(contact, { kind, message: text, domain: site.domain, problems })
      return close()
    }
    setBusy(true)
    setProblem(undefined)
    read(
      support.$post(
        {
          json: {
            kind,
            message: text,
            page: window.location.pathname,
            workspaceId: site.workspaceId,
            ...(problems.length ? { problems } : {}),
          },
        },
        { headers: { 'X-Crawl-Session': data.identity.session } },
      ),
      SupportResult,
    ).then(
      (result) => {
        setBusy(false)
        if (!result.ok) return setProblem(t('spNoMail'))
        sent()
        close()
      },
      (e: unknown) => {
        setBusy(false)
        const label: Label =
          e instanceof RequestError && e.code === 'rate_limited' ? 'spLimit' : errorLabel(e)
        setProblem(t(label))
      },
    )
  }
  return (
    <form className="sp-form stack" onSubmit={submit} noValidate>
      <p className="sub">{t('spIntro')}</p>
      <fieldset className="sp-kinds" disabled={busy}>
        <legend>{t('spType')}</legend>
        {supportKinds.map((value) => (
          <ChoiceCard
            key={value}
            name="support-kind"
            icon={faces[value].icon}
            title={t(faces[value].title)}
            description={t(faces[value].text)}
            checked={kind === value}
            change={() => pick(value)}
          />
        ))}
      </fieldset>
      <div className="sp-message">
        <TextArea
          label={t('spMessage')}
          value={message}
          rows={6}
          maxLength={supportMessage.max}
          disabled={busy}
          placeholder={t('spPlaceholder')}
          describedBy={hint}
          invalid={problem !== undefined}
          change={(value) => {
            setMessage(value)
            setProblem(undefined)
          }}
        />
        <div className="sp-meta" id={hint}>
          <span className="sub">
            {direct
              ? t(contact ? 'spDirect' : 'spNoContact', { address: contact ?? '' })
              : t('spAttached')}
          </span>
          <span className="sub sp-count">
            {t('spCount', { count: message.length, max: supportMessage.max })}
          </span>
        </div>
        {problems.map((problem) => (
          <p key={problem.at + problem.code} className="sub">
            {t('fvAttached', {
              code: problem.code,
              id: problem.reference ? shortReference(problem.reference) : '–',
              time: displayDate(problem.at, locale),
            })}
          </p>
        ))}
      </div>
      {problem && (
        <p className="sp-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        <Button disabled={busy} onClick={close}>
          {t('cancel')}
        </Button>
        <Button
          type="submit"
          variant="primary"
          icon={busy ? 'loading' : 'mail'}
          disabled={busy || (direct && !contact)}
        >
          {t(busy ? 'spSending' : direct ? 'spOpenMail' : 'spSend')}
        </Button>
      </div>
    </form>
  )
}
