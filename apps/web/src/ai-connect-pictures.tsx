import type { PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import {
  Icon,
  LinkPicture,
  Sketch,
  SketchBox,
  SketchEnd,
  SketchGroup,
  SketchHead,
  SketchPerson,
  SketchPush,
} from '@crawlfoundry/ui'
import { AiSign, Two } from './ai-sign.tsx'
import { payerLabel } from './ai-connect-state.ts'
import { useWords } from './context.ts'

// Where the command or the key belongs. Drawn, never a screenshot.

function Terminal({ command, lines }: { command: string; lines: readonly string[] }) {
  const { t } = useWords()
  return (
    <div className="guide-sketch deep ai-terminal" aria-hidden="true">
      <div className="sketch-top">
        <span className="sketch-pill">
          <Icon name="monitor" />
          <span>{t('myTerminal')}</span>
        </span>
      </div>
      <div className="sketch-main">
        <SketchGroup n={2}>
          <code>&gt; {command}</code>
        </SketchGroup>
        {lines.length > 0 && (
          <ul>
            {lines.map((line) => (
              <li key={line}>
                <Icon name="clock" />
                {line}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export function ConnectPicture({
  way,
  status,
  cutting,
  command,
}: {
  way: PersonalWay
  status: string | undefined
  cutting: boolean
  command: string | undefined
}) {
  const { t } = useWords()
  const icon = way === 'claude_computer' ? 'monitor' : way === 'chatgpt_plan' ? 'report' : 'shield'
  if (cutting) return <LinkPicture icon={icon} state="open" />
  if (status === 'ready') return <LinkPicture icon={icon} state="ok" />
  if (way === 'claude_computer') {
    if (!command) return <LinkPicture icon={icon} state="late" />
    const lines =
      status === 'signed_out' || status === 'outdated' ? [] : [t('myLine1'), t('myLine2'), t('myLine3')]
    return <Terminal command={command} lines={lines} />
  }
  if (way === 'gemini_key' && !/^(daily_limit|blocked|setup)$/.test(status ?? ''))
    return (
      <Sketch host="aistudio.google.com" first={1}>
        <SketchHead title={t('mySketchKeys')}>
          <span className="ai-push">{t('mySketchCreate')}</span>
        </SketchHead>
        <SketchGroup n={2}>
          <SketchBox label={t('mySketchKey')} value="••••••••••••••• 7f2K" copy />
        </SketchGroup>
      </Sketch>
    )
  if (status === 'disconnected' || status === 'reconnect')
    return (
      <Sketch host="auth.openai.com">
        <SketchHead title={t('mySketchAsk')} />
        <SketchPerson letter="M" />
        <SketchEnd>
          <SketchPush n={2}>{t('mySketchAgree')}</SketchPush>
        </SketchEnd>
      </Sketch>
    )
  return <LinkPicture icon={icon} state="late" />
}

// What the chat looks like afterwards.
export function Preview({ way }: { way: PersonalWay }) {
  const { t } = useWords()
  return (
    <div className="guide-sheet ai-preview" aria-hidden="true">
      <p className="ai-asked">{t('mySampleAsk')}</p>
      <p>{t('mySampleAnswer')}</p>
      <footer>
        <span className="ai-tile">
          <AiSign way={way} />
        </span>
        <Two who={t(payerLabel(way))} state={t(way === 'gemini_key' ? 'myCostsGoogle' : 'myNoCost')} />
      </footer>
    </div>
  )
}
