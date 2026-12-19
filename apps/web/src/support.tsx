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
import { RequestError, errorLabel, read } from './api.ts'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

const support = hc<SupportApi>('/').api.v1.support
const faces = {
  bug: { icon: 'bug', title: 'spBug', text: 'spBugText' },
  help: { icon: 'help', title: 'spHelp', text: 'spHelpText' },
} as const

// The operator decides whether reports can be sent. Without a recipient the
// button stays visible but explains why it does nothing.
export function ReportButton({ open }: { open: () => void }) {
  const { t, data } = usePage()
  const session = data.identity.session
  const status = useQuery({
    queryKey: ['support', session],
    queryFn: ({ signal }) =>
      read(
        support.$get({}, { init: { signal }, headers: { 'X-Crawl-Session': session } }),
        SupportStatus,
      ),
    staleTime: Infinity,
    retry: false,
  })
  const off = status.data?.available === false
  return (
    <Button
      data-help="report"
      variant="ghost"
      icon="bug"
      aria-label={t('report')}
      aria-disabled={off || undefined}
      title={t(off ? 'spUnavailable' : 'spTooltip')}
      className={off ? 'sp-off' : undefined}
      onClick={() => {
        if (!off) open()
      }}
    />
  )
}

export function Report({ close, sent }: { close: () => void; sent: () => void }) {
  const { t, data, site } = usePage()
  const hint = useId()
  const [kind, pick] = useState<SupportKind>('bug')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const text = message.trim()
    if (text.length < supportMessage.min) return setProblem(t('spTooShort', { min: supportMessage.min }))
    setBusy(true)
    setProblem(undefined)
    read(
      support.$post(
        {
          json: { kind, message: text, page: window.location.pathname, workspaceId: site.workspaceId },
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
          e instanceof RequestError && e.code === 'limit_reached' ? 'spLimit' : errorLabel(e)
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
          <span className="sub">{t('spAttached')}</span>
          <span className="sub sp-count">
            {t('spCount', { count: message.length, max: supportMessage.max })}
          </span>
        </div>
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
        <Button type="submit" variant="primary" icon={busy ? 'loading' : 'mail'} disabled={busy}>
          {t(busy ? 'spSending' : 'spSend')}
        </Button>
      </div>
    </form>
  )
}
