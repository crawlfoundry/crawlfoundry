import { useId, type ReactNode } from 'react'
import type { ProgramId } from '@crawlfoundry/contracts/agent/connections'
import { Icon } from '@crawlfoundry/ui'
import type { Translate } from './messages.ts'

// The marks of the programs, only to recognise them. A program without one of its own
// and every unknown program gets a neutral sign, own code gets brackets.
export type MarkId = ProgramId | 'own' | null
const claude =
  'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z'
const claudeCode =
  'M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0v-3.1h3V5h17.998zM6 10.949h1.488V8.102H6zm10.51 0H18V8.102h-1.49z'
const openai =
  'M11.248 18.25q-.825 0-1.568-.314a4.3 4.3 0 0 1-1.32-.874 4 4 0 0 1-1.304.214 4 4 0 0 1-2.046-.544 4.27 4.27 0 0 1-1.518-1.485 4 4 0 0 1-.56-2.095q0-.48.131-1.04A4.4 4.4 0 0 1 2.04 10.71a4.07 4.07 0 0 1 .017-3.4 4.2 4.2 0 0 1 1.056-1.418 3.8 3.8 0 0 1 1.6-.842 3.9 3.9 0 0 1 .76-1.683q.593-.759 1.451-1.188a4.04 4.04 0 0 1 1.832-.429q.825 0 1.567.313.742.314 1.32.875a4 4 0 0 1 1.304-.215q1.106 0 2.046.545a4.14 4.14 0 0 1 1.501 1.485q.578.941.578 2.095 0 .48-.132 1.04.66.61 1.023 1.419.363.792.363 1.666 0 .892-.38 1.717a4.3 4.3 0 0 1-1.072 1.435 3.8 3.8 0 0 1-1.584.825 3.8 3.8 0 0 1-.775 1.683 4.06 4.06 0 0 1-1.436 1.188 4.04 4.04 0 0 1-1.832.429m-4.076-2.062q.825 0 1.435-.347l3.103-1.782a.36.36 0 0 0 .164-.313v-1.42L7.881 14.62a.67.67 0 0 1-.726 0l-3.118-1.798a.5.5 0 0 1-.017.115v.198q0 .841.396 1.551.413.693 1.139 1.089a3.2 3.2 0 0 0 1.617.412m.165-2.69a.4.4 0 0 0 .181.05q.083 0 .165-.05l1.238-.71-3.977-2.31a.7.7 0 0 1-.363-.643v-3.58q-.825.362-1.32 1.122a2.9 2.9 0 0 0-.495 1.65q0 .809.413 1.55.412.743 1.072 1.123zm3.91 3.663q.875 0 1.585-.396a2.96 2.96 0 0 0 1.534-2.64v-3.564a.32.32 0 0 0-.165-.297l-1.254-.726v4.604a.7.7 0 0 1-.363.643l-3.119 1.799a3 3 0 0 0 1.783.577m.627-6.039V8.878L10.01 7.822 8.129 8.878v2.244l1.881 1.056zM7.057 5.859a.7.7 0 0 1 .363-.644l3.119-1.798a3 3 0 0 0-1.782-.578q-.874 0-1.584.396A2.96 2.96 0 0 0 6.05 4.324a3.07 3.07 0 0 0-.396 1.551v3.547q0 .199.165.314l1.237.726zm8.383 7.887q.825-.364 1.303-1.123.495-.758.495-1.65a3.15 3.15 0 0 0-.412-1.55q-.413-.743-1.073-1.123l-3.086-1.782q-.099-.065-.181-.049a.3.3 0 0 0-.165.05l-1.238.692 3.993 2.327a.6.6 0 0 1 .264.264.64.64 0 0 1 .1.363zm-3.317-8.382a.63.63 0 0 1 .726 0l3.135 1.831v-.297q0-.792-.396-1.501a2.86 2.86 0 0 0-1.105-1.155q-.71-.43-1.65-.43-.825 0-1.436.347L8.294 5.941a.36.36 0 0 0-.165.314v1.418z'
const codex =
  'M9.064 3.344a4.6 4.6 0 0 1 2.285-.312q1.5.173 2.673 1.275.016.015.037.021a.1.1 0 0 0 .043 0 4.55 4.55 0 0 1 3.046.275l.047.022.116.057a4.58 4.58 0 0 1 2.188 2.399q.313.765.315 1.595a4.2 4.2 0 0 1-.134 1.223.12.12 0 0 0 .03.115q.89.91 1.183 2.17.433 2.138-.887 3.854l-.136.166a4.55 4.55 0 0 1-2.201 1.388.12.12 0 0 0-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838q-1.78-.009-3.157-1.302a.11.11 0 0 0-.105-.024c-.388.125-.78.143-1.204.138a4.44 4.44 0 0 1-1.945-.466 4.54 4.54 0 0 1-1.61-1.335c-.152-.202-.303-.392-.414-.617a6 6 0 0 1-.37-.961 4.6 4.6 0 0 1-.014-2.298.1.1 0 0 0 .006-.056.1.1 0 0 0-.027-.048 4.5 4.5 0 0 1-1.034-1.651 3.9 3.9 0 0 1-.251-1.192 5.2 5.2 0 0 1 .141-1.6Q3.659 7.92 5.086 6.97q.318-.212.601-.33a6 6 0 0 1 .646-.227.1.1 0 0 0 .065-.066 4.5 4.5 0 0 1 .829-1.615 4.54 4.54 0 0 1 1.837-1.388m3.482 10.565a.637.637 0 0 0 0 1.272h3.636a.637.637 0 1 0 0-1.272zM8.462 9.23a.637.637 0 0 0-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 1 0 1.095.649l1.454-2.455a.64.64 0 0 0 .005-.64z'
const grokBuild =
  'M22.106 5.68 12.5.135a1 1 0 0 0-.998 0L1.893 5.68a.84.84 0 0 0-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a1 1 0 0 0 .998 0l9.608-5.547a.84.84 0 0 0 .42-.727V6.407a.84.84 0 0 0-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 0 0-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514'
const gemini =
  'M19.74 1.444a2.816 2.816 0 0 1 2.816 2.816v15.48a2.816 2.816 0 0 1-2.816 2.816H4.26a2.816 2.816 0 0 1-2.816-2.816V4.26A2.816 2.816 0 0 1 4.26 1.444zM7.236 8.564l7.752 3.728-7.752 3.727v2.802l9.557-4.596v-3.866L7.236 5.763z'

function Codex() {
  const id = useId()
  return (
    <svg viewBox="2 2 20 20">
      <linearGradient id={id} x1="12" x2="12" y1="3" y2="21" gradientUnits="userSpaceOnUse">
        <stop stopColor="#b1a7ff" />
        <stop offset=".5" stopColor="#7a9dff" />
        <stop offset="1" stopColor="#3941ff" />
      </linearGradient>
      <path fill={`url(#${id})`} d={codex} />
    </svg>
  )
}
function Gemini() {
  const id = useId()
  return (
    <svg viewBox="0 0 24 24">
      <linearGradient id={id} x1="24" x2="0" y1="6.6" y2="16.5" gradientUnits="userSpaceOnUse">
        <stop stopColor="#ee4d5d" />
        <stop offset=".33" stopColor="#b381dd" />
        <stop offset=".48" stopColor="#207cfe" />
      </linearGradient>
      <rect width="24" height="24" rx="4.4" fill={`url(#${id})`} />
      <path fill="#1e1e2e" fillRule="evenodd" clipRule="evenodd" d={gemini} />
    </svg>
  )
}
const marks: Partial<Record<ProgramId | 'own', () => ReactNode>> = {
  own: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="m17.5 7 4.5 5-4.5 5M6.5 7 2 12l4.5 5M14 5l-4 14"
      />
    </svg>
  ),
  claude: () => (
    <svg viewBox="0 0 24 24">
      <path fill="#d97757" d={claude} />
    </svg>
  ),
  claude_code: () => (
    <svg viewBox="0 0 24 24">
      <path fill="#d97757" fillRule="evenodd" clipRule="evenodd" d={claudeCode} />
    </svg>
  ),
  chatgpt: () => (
    <svg viewBox="0 0 20 20">
      <path fill="currentColor" d={openai} />
    </svg>
  ),
  codex: Codex,
  grok_build: () => (
    <svg viewBox="0 0 24 24">
      <path fill="currentColor" fillRule="evenodd" d={grokBuild} />
    </svg>
  ),
  gemini_cli: Gemini,
}

export function ProgramMark({ id, big = false }: { id: MarkId; big?: boolean }) {
  const Mark = id ? marks[id] : undefined
  return (
    <span className={'va-mark' + (big ? ' big' : '')} aria-hidden="true">
      {Mark ? <Mark /> : <Icon name="bot" />}
    </span>
  )
}

// The makers of AI models carry the marks of their programs, all others their first letter.
const makers: Record<string, ProgramId> = {
  OpenAI: 'chatgpt',
  Google: 'gemini_cli',
  Anthropic: 'claude',
}
export function MakerMark({ maker }: { maker: string }) {
  const id = Object.hasOwn(makers, maker) ? makers[maker] : undefined
  const Mark = id && marks[id]
  return (
    <span className="va-mark small" aria-hidden="true">
      {Mark ? <Mark /> : maker.charAt(0).toUpperCase()}
    </span>
  )
}

// The line between both programs: open, waiting or connected.
export function Wire({
  id,
  name,
  state,
  t,
}: {
  // The page that confirms a sign-in stands outside the app and passes its texts.
  t: Translate
  id: MarkId
  name: string
  state: 'open' | 'waiting' | 'done'
}) {
  return (
    <div
      className="va-wire"
      data-state={state}
      role="img"
      aria-label={t(state === 'done' ? 'vaWireDone' : 'vaWireOpen', { program: name })}
    >
      <span className="va-mark big">
        <span className="brand-mark" />
      </span>
      <span className="va-cable">{state === 'done' && <Icon name="check" />}</span>
      <ProgramMark id={id} big />
    </div>
  )
}

export function Waiting({ title, text }: { title: string; text: string }) {
  return (
    <p className="va-wait" role="status">
      <Icon name="loading" />
      <span>
        <strong>{title}</strong> {text}
      </span>
    </p>
  )
}
