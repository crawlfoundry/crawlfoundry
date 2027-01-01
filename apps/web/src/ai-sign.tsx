import type { PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import { Icon } from '@crawlfoundry/ui'
import type { Tone } from './ai-connect-state.ts'

// Plain symbols, never the logos of the makers.
export function AiSign({ way }: { way: PersonalWay | undefined }) {
  if (way !== 'gemini_key')
    return <Icon name={way === 'claude_computer' ? 'monitor' : way ? 'report' : 'plug'} />
  return (
    <svg
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="7.5" cy="15.5" r="5" />
      <path d="m11.2 11.8 9.3-9.3M17 6l3 3M14 9l2 2" />
    </svg>
  )
}

// A name with its state below, in the same two lines everywhere.
export const Two = ({ who, state, tone = '' }: { who: string; state: string; tone?: Tone }) => (
  <span className="ai-two">
    <b>{who}</b>
    <small className={tone || undefined}>{state}</small>
  </span>
)
