import './ai-connect.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import {
  BareInput,
  Button,
  GuideDialog,
  GuideQuiet,
  Icon,
  Loading,
  type SymbolName,
} from '@crawlfoundry/ui'
import type { AiControl } from './ai-connect-control.ts'
import { ConnectPicture, Preview } from './ai-connect-pictures.tsx'
import { AiSign, Two } from './ai-sign.tsx'
import {
  connectedAny,
  leaving,
  names,
  payerOf,
  sightOf,
  type Sight,
  type Step,
} from './ai-connect-state.ts'
import { useWords } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { Label } from './messages.ts'

// The own AI of a person: as a card where a question stands, and as a window with a picture for
// the first time and beside a text.

const platforms = { windows: 'myWindows', macos: 'myMac', linux: 'myLinux' } as const
const kinds: Record<PersonalWay, Label> = {
  claude_computer: 'myWithPlanOn',
  chatgpt_plan: 'myWithPlan',
  gemini_key: 'myWithKey',
}
const waits: Record<PersonalWay, Label> = {
  claude_computer: 'myWaitPlan',
  chatgpt_plan: 'myChatgptWait',
  gemini_key: 'myGeminiWait',
}
const google = 'https://aistudio.google.com/apikey'

// The words of the open connection, with everything that changes in them.
function useSight(control: AiControl) {
  const { t, locale } = useWords()
  const { link, way, status, cutting, chosen, starter, problem, busy, waiting, code, stale } = control
  const device = starter?.device
  const args = {
    name: names[way],
    device: t(device ? platforms[device.platform] : 'myComputer'),
    time: device
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(device.seenAt)
      : '',
  }
  const found: Sight | undefined =
    link && status !== undefined
      ? cutting
        ? leaving[way]
        : sightOf(link, status, chosen, starter?.reopenCommand)
      : undefined
  const sight =
    found?.text === 'myOffText' && !device ? { ...found, text: 'myOffPlain' as const } : found
  const say = (label: Label) => t(label, args)
  const asks = sight?.steps?.some(({ kind }) => kind === 'code') === true
  let note: readonly ['info' | 'warn' | 'wait', string] | undefined
  if (problem) note = ['warn', say(problem)]
  else if (cutting) note = undefined
  else if (waiting || busy === 'key') note = ['wait', say(waits[way])]
  else if (stale) note = ['warn', say('myStale')]
  else if (asks && code)
    note = [
      'info',
      t('myValid', {
        time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(code.expiresAt),
      }),
    ]
  else if (asks) note = ['wait', say('myCommandWait')]
  else if (sight?.note) note = [sight.note[0], say(sight.note[1])]
  const first = sight?.steps?.[0]
  const command = first?.kind === 'command' ? first.value : asks ? code?.command : undefined
  return { sight, say, note, command }
}

function useCopy() {
  const [done, tell] = useState<boolean>()
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => tell(true),
      () => tell(false),
    )
  }
  return [done, copy] as const
}
function Command({
  value,
  again,
  busy,
}: {
  value: string | undefined
  // Asks for a new one, where this one only works once.
  again?: (() => void) | undefined
  busy?: boolean
}) {
  const { t } = useWords()
  const [done, copy] = useCopy()
  const old = !value && !!again && !busy
  return (
    <div className="ai-command">
      <code tabIndex={0} title={value}>
        {value ?? '…'}
      </code>
      <Button
        variant="primary"
        icon={busy ? 'loading' : old ? 'refresh' : done ? 'check' : 'copy'}
        disabled={busy || (!value && !old)}
        onClick={() => (value ? copy(value) : again?.())}
      >
        {t(old ? 'myCommandNew' : done ? 'myCopied' : done === false ? 'myCopyBy' : 'myCommand')}
      </Button>
    </div>
  )
}
function KeyField({ control }: { control: AiControl }) {
  const { t } = useWords()
  const [value, type] = useState('')
  const busy = control.busy === 'key'
  const submit = (text: string) => {
    control.key(text)
    // It stays in no field once the server has it.
    type('')
  }
  return (
    <form
      className="ai-key"
      onSubmit={(event) => {
        event.preventDefault()
        if (value.trim()) submit(value)
      }}
    >
      <BareInput
        type="password"
        aria-label={t('myGeminiField')}
        placeholder={t('myGeminiPaste')}
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        value={value}
        onChange={(event) => type(event.target.value)}
        onPaste={(event) => {
          event.preventDefault()
          submit(event.clipboardData.getData('text'))
        }}
      />
      <Button type="submit" icon={busy ? 'loading' : undefined} disabled={busy || !value.trim()}>
        {t('myGeminiTry')}
      </Button>
    </form>
  )
}
function Do({ step, control }: { step: Step; control: AiControl }) {
  const { t } = useWords()
  const { code, busy, fresh, chatgpt } = control
  if (step.kind === 'code')
    return (
      <Command value={code?.command} again={fresh} busy={busy === 'code' || control.joining === true} />
    )
  if (step.kind === 'command') return <Command value={step.value} />
  if (step.kind === 'key') return <KeyField control={control} />
  if (step.kind === 'google')
    return (
      <a className="btn plain ai-way" href={google} target="_blank" rel="noreferrer">
        {t('myGeminiGo')}
        <Icon name="external" />
      </a>
    )
  if (step.kind === 'chatgpt')
    return (
      <Button
        className="ai-way"
        variant="primary"
        disabled={!!busy}
        aria-busy={busy === 'chatgpt'}
        onClick={chatgpt}
      >
        {t(step.label)}
        <Icon name={busy === 'chatgpt' ? 'loading' : 'external'} />
      </Button>
    )
  return (
    <span>
      {t(step.label)}
      {step.tip && (
        <span className="ai-tip" tabIndex={0} role="note" title={t(step.tip)} aria-label={t(step.tip)}>
          <Icon name="help" />
        </span>
      )}
    </span>
  )
}
function Steps({ sight, control, className }: { sight: Sight; control: AiControl; className: string }) {
  return (
    sight.steps && (
      <ol className={className}>
        {sight.steps.map((step, index) => (
          <li key={step.kind + String(index)} data-kind={step.kind}>
            <i aria-hidden="true">{index + 1}</i>
            <Do step={step} control={control} />
          </li>
        ))}
      </ol>
    )
  )
}
const signs = { info: 'info', warn: 'warning', wait: 'loading' } as const satisfies Record<
  string,
  SymbolName
>
function Note({ note }: { note: readonly [keyof typeof signs, string] | undefined }) {
  return (
    <p className={'ai-note ' + (note?.[0] ?? '')} role="status">
      {note && (
        <>
          <Icon name={signs[note[0]]} />
          <span>{note[1]}</span>
        </>
      )}
    </p>
  )
}

// One connection. Every line has its place, so nothing moves from one state to the next.
function Body({ control, done }: { control: AiControl; done?: (() => void) | undefined }) {
  const { t } = useWords()
  const { link, way, status, cutting, chosen, busy } = control
  const { sight, say, note } = useSight(control)
  if (!sight || !link) return null
  const cut = link.connected && !control.joining && !cutting && (
    <Button disabled={!!busy} onClick={() => control.cut(true)}>
      {t('myCut')}
    </Button>
  )
  let action: ReactNode
  if (cutting)
    action = (
      <>
        <Button disabled={!!busy} onClick={() => control.cut(false)}>
          {t('myKeep')}
        </Button>
        <Button
          icon={busy === 'cut' ? 'loading' : 'offline'}
          disabled={!!busy}
          onClick={control.disconnect}
        >
          {say('myCutName')}
        </Button>
      </>
    )
  else if (status === 'ready' && !chosen)
    action = (
      <Button
        variant="primary"
        icon={busy === 'use' ? 'loading' : undefined}
        disabled={!!busy}
        onClick={control.use}
      >
        {t('myUse')}
      </Button>
    )
  else if (status === 'ready')
    action = done && (
      <Button variant="primary" onClick={done}>
        {t('myDone')}
      </Button>
    )
  else if (sight.check)
    action = (
      <Button icon={busy === 'check' ? 'loading' : 'refresh'} disabled={!!busy} onClick={control.check}>
        {t('myCheck')}
      </Button>
    )
  return (
    <div className="ai-body" key={way}>
      <h3>{say(sight.title)}</h3>
      <p>{say(sight.text)}</p>
      <div className="ai-middle">
        <Steps sight={sight} control={control} className="ai-steps" />
        {sight.facts && (
          <dl className="ai-facts">
            {sight.facts.map(([name, text]) => (
              <div key={name}>
                <dt>{t(name)}</dt>
                <dd>{say(text)}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div className="ai-end">
        <Note note={note} />
        {cut}
        {action}
      </div>
    </div>
  )
}

export function AiCard({ control, done }: { control: AiControl; done?: () => void }) {
  const { t } = useWords()
  const { view, error, links, way } = control
  // The button that opened it may be gone. Then the keyboard goes on here.
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (done && document.activeElement?.matches(':disabled, body')) card.current?.focus()
  }, [])
  return (
    <section ref={card} tabIndex={-1} className="ai-card" aria-label={t('myTitle')}>
      {view ? (
        <>
          <div className="ai-tiles" role="group" aria-label={t('myWhich')}>
            {links.map((link) => (
              <Button
                key={link.way}
                variant="ghost"
                aria-pressed={link.way === way}
                disabled={control.busy === 'cut'}
                onClick={() => control.pick(link.way)}
              >
                <AiSign way={link.way} />
                {names[link.way]}
              </Button>
            ))}
          </div>
          <Body control={control} done={done} />
        </>
      ) : error ? (
        <LoadProblem error={error} retry={() => void control.reload().catch(() => undefined)} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </section>
  )
}

// The window: for the first time in two steps with a picture, later the one state that matters.
export function AiWindow({ control, close }: { control: AiControl; close: () => void }) {
  const { t } = useWords()
  const { view, links, link, way, status, cutting, busy, chosen } = control
  const { sight, say, note, command } = useSight(control)
  const [first] = useState(() => !view || !connectedAny(view))
  const [page, turn] = useState<'choose' | 'link'>(first ? 'choose' : 'link')
  const frame = { tone: 'website' as const, entered: false, close, closeLabel: t('close') }
  const steps = (['myPick', 'myLink'] as const).map((label, index) => ({
    ...{ id: label, label: t(label), pages: 1 },
    done: page === 'link' && (index === 0 || status === 'ready'),
  }))
  // Above another window this one still gets its full size (ai-connect.css).
  const room = <span className="ai-room" hidden />
  const later = <GuideQuiet label={t('myLater')} run={close} />
  if (page === 'choose' || !sight || !link)
    return (
      <GuideDialog
        {...frame}
        name={t('myConnect')}
        view="choose"
        steps={steps}
        at={{ step: 0, page: 0 }}
        title={t('myWhich')}
        why={t('myWhichNote')}
        picture={<Preview way={way} />}
        left={later}
        main={{ label: t('next'), primary: true, disabled: !link, run: () => turn('link') }}
      >
        <div className="ai-choice" role="group" aria-label={t('myWhich')}>
          {links.map((item) => (
            <Button
              key={item.way}
              variant="ghost"
              aria-pressed={item.way === way}
              onClick={() => control.pick(item.way)}
            >
              <span className="ai-tile">
                <AiSign way={item.way} />
              </span>
              <Two who={names[item.way]} state={t(kinds[item.way])} />
              <i>
                <Icon name="check" />
              </i>
            </Button>
          ))}
        </div>
        {room}
      </GuideDialog>
    )
  const main = cutting
    ? { label: say('myCutName'), busy: busy === 'cut', run: control.disconnect }
    : status === 'ready'
      ? chosen
        ? { label: t('myDone'), primary: true, run: close }
        : { label: t('myUse'), primary: true, busy: busy === 'use', run: control.use }
      : sight.check
        ? { label: t('myCheck'), busy: busy === 'check', run: control.check }
        : { label: t('myDone'), disabled: true }
  const left = cutting ? undefined : link.connected && !control.joining ? (
    <GuideQuiet label={t('myCut')} run={() => control.cut(true)} />
  ) : (
    later
  )
  return (
    <GuideDialog
      {...frame}
      name={t(first ? 'myConnect' : 'myTitle')}
      view={way + String(status) + String(cutting)}
      steps={steps}
      at={{ step: 1, page: 0 }}
      jump={() => turn('choose')}
      title={say(sight.title)}
      why={say(sight.text)}
      picture={<ConnectPicture way={way} status={status} cutting={cutting} command={command} />}
      left={left}
      back={
        cutting
          ? { label: t('myKeep'), run: () => control.cut(false) }
          : { label: t('back'), run: () => turn('choose') }
      }
      main={main}
    >
      <Steps sight={sight} control={control} className="guide-todo ai-todo" />
      {sight.facts && (
        <ul className="guide-facts">
          {sight.facts.map(([name, text]) => (
            <li key={name}>
              <div>
                <strong>{t(name)}</strong>
                <span>{say(text)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Note note={note} />
      {room}
    </GuideDialog>
  )
}

// Who answers the next question. Opens the card with everything about it.
export function AiHead({
  control,
  open,
  toggle,
  running,
}: {
  control: AiControl
  open: boolean
  toggle: () => void
  // It answers right now, so being busy is no trouble.
  running: boolean
}) {
  const { t } = useWords()
  const { view } = control
  const payer = view && payerOf(view, 'chat')
  const calm = running && payer?.own
  return (
    <Button variant="ghost" className="ai-head" aria-expanded={open} disabled={!view} onClick={toggle}>
      <span className="ai-tile">
        <AiSign way={payer?.own ?? undefined} />
      </span>
      {payer ? (
        <Two
          who={t(payer.who)}
          state={t(calm ? 'myReady' : payer.state)}
          tone={calm ? 'good' : payer.tone}
        />
      ) : (
        <span />
      )}
      <Icon name="expand" />
    </Button>
  )
}
