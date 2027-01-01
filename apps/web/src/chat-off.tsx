import './chat-dock.css'
import { useState } from 'react'
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import type { ChatTier } from '@crawlfoundry/contracts/chat'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Icon, Loading } from '@crawlfoundry/ui'
import { AiWindow } from './ai-connect.tsx'
import { useAiControl } from './ai-connect-control.ts'
import { connectedAny } from './ai-connect-state.ts'
import { useChatChange, useChatOff, type ChatOff, type Options } from './chat-options.ts'
import { Question } from './chat-turn.tsx'
import { refused } from './api-response.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { AccessSetUp } from './instance-providers.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { SideDock, type Dock } from './side-dock.tsx'

// The bar where nobody can ask yet: what is missing and, for whoever may change it, the switch
// itself. The typed question waits above it and goes on by itself once questions are allowed.

const words = {
  setup: ['chatNoModel', 'chatNoModelText'],
  operator: ['chatNoModel', 'chatNoModelOperator'],
  admins: ['chatIsOff', 'chatOffAdmins'],
  right: ['chatForbidden', 'chatOffRight'],
  closed: ['chatClosed', 'chatClosedText'],
} as const satisfies Partial<Record<ChatOff, readonly [Label, Label]>>

export function ChatOffDock({
  dock,
  question,
  chat,
}: {
  dock: Dock
  question: string | undefined
  // Whether questions are allowed here, as the page asks it.
  chat: UseQueryResult<ChatTier[]>
}) {
  const { t, site } = usePage()
  const { org, query, reason } = useChatOff(true)
  const options = query.data
  const content = () => {
    if (chat.isError && !refused(chat.error)) return <LoadProblem query={chat} />
    if (reason === 'pending' || (reason === 'right' && chat.isFetching))
      return <Loading label={t('loading')} />
    if (reason === 'failed') return <LoadProblem query={query} />
    if (reason === 'switch' || reason === 'model')
      return org && options && <TurnOn {...{ org, options, question }} other={reason === 'model'} />
    const [title, text] = words[reason]
    return (
      <section className="chat-card chat-off">
        <Head title={t(title)} />
        <p className="sub">{t(text, { org: site.organization, site: site.domain })}</p>
        {(reason === 'setup' || reason === 'operator') && (
          <Models options={options} operator={reason === 'setup'} />
        )}
      </section>
    )
  }
  return (
    <SideDock dock={dock} title={t('chatTitle')} note={site.domain}>
      <div className="dock-body chat">
        {question && <Question>{question}</Question>}
        {content()}
      </div>
    </SideDock>
  )
}

function Head({ title }: { title: string }) {
  return (
    <header>
      <span className="tile teal">
        <Icon name="report" />
      </span>
      <h3>{title}</h3>
    </header>
  )
}

function TurnOn({
  org,
  options,
  question,
  other,
}: {
  org: Organization
  options: Options
  question: string | undefined
  // Questions are allowed, only the chosen model does not answer.
  other: boolean
}) {
  const { t, locale } = usePage()
  const { change, command } = useChatChange(org, options)
  const label = other
    ? question
      ? 'chatOtherAsk'
      : 'chatOther'
    : question
      ? 'chatTurnOnAsk'
      : 'chatTurnOn'
  return (
    <section className="chat-card chat-off">
      <Head title={t(other ? 'chatResting' : 'chatIsOff')} />
      <p className="sub">{t(other ? 'chatRestingText' : 'chatTurnOnText', { org: org.name })}</p>
      <ul className="chat-notes">
        <li>{t('chatTurnOnFree')}</li>
        <li>
          {t('chatTurnOnMost', {
            each: euro(options.conversationCents, locale),
            month: euro(options.organizationMonthlyCents, locale),
          })}
        </li>
      </ul>
      {command.problem}
      <div className="actions">
        <Button
          variant="primary"
          icon={command.pending ? 'loading' : 'check'}
          disabled={command.pending}
          onClick={() => change({ enabled: true })}
        >
          {t(label)}
        </Button>
      </div>
    </section>
  )
}

// Everybody can connect an AI of their own, and the operator a model for all. Neither leaves the
// page. Afterwards the switch takes this place.
function Models({ options, operator }: { options: Options | undefined; operator: boolean }) {
  const { t, site } = usePage()
  const ai = useAiControl(site)
  const queries = useQueryClient()
  const [open, show] = useState<'local-chat' | 'openrouter'>()
  // An own account only answers where the installation runs its agents through one.
  const account = !!options?.models.some((name) => name !== 'local')
  const row = (word: 'local-chat' | 'openrouter', name: string, text: Label) => (
    <li>
      <div>
        <strong>{name}</strong>
        <span className="sub">{t(text)}</span>
      </div>
      <Button icon="plug" aria-label={t('prvSetUp') + ': ' + name} onClick={() => show(word)}>
        {t('prvSetUp')}
      </Button>
    </li>
  )
  return (
    <>
      <ul className="chat-models">
        {ai.view && (
          <li>
            <div>
              <strong>{t('myTitle')}</strong>
              <span className="sub">Claude, ChatGPT, Gemini</span>
            </div>
            <Button variant="primary" icon="plug" onClick={() => ai.show('window')}>
              {t(connectedAny(ai.view) ? 'myFix' : 'myConnect')}
            </Button>
          </li>
        )}
        {operator && row('local-chat', t('chatLocal'), 'chatModelLocal')}
        {operator && account && row('openrouter', 'OpenRouter', 'chatModelAccount')}
      </ul>
      {ai.open && <AiWindow control={ai} close={() => ai.show(undefined)} />}
      {open && (
        <AccessSetUp
          word={open}
          close={() => {
            show(undefined)
            queries.invalidateQueries({ queryKey: ['chat-options'] }).catch(() => undefined)
          }}
        />
      )}
    </>
  )
}
