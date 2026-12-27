import { Fragment, type ReactNode } from 'react'
import { Dot, Icon } from '@crawlfoundry/ui'
import type { AiEngine } from '@crawlfoundry/contracts/ai-tools'
import { useSessionPage } from './context.ts'

export function Card({
  title,
  lead,
  hint,
  tools,
  className = '',
  children,
}: {
  title?: ReactNode
  // Switches what the card shows, in the place of its title.
  lead?: ReactNode
  hint?: string
  tools?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={'panel tl-card ' + className}>
      {(title || lead || tools) && (
        <header>
          {lead}
          {title && <h2>{title}</h2>}
          {hint && (
            <span className="tl-hint" title={hint} tabIndex={0} role="img" aria-label={hint}>
              <Icon name="info" />
            </span>
          )}
          {tools && <div className="tl-tools">{tools}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

export function Emphasis({ text }: { text: string }) {
  return text
    .split('*')
    .map((part, i) => (i % 2 ? <em key={i}>{part}</em> : <Fragment key={i}>{part}</Fragment>))
}

export function useEngineName() {
  const { t } = useSessionPage()
  return (engine: AiEngine, short = false) =>
    engine === 'aiMode'
      ? t(short ? 'tlAiModeShort' : 'tlAiMode')
      : engine === 'aiOverview'
        ? t(short ? 'tlAiOverviewShort' : 'tlAiOverview')
        : { chatgpt: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity', claude: 'Claude' }[engine]
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// The answer as the engine wrote it: paragraphs, headings, lists and bold text.
// It is quoted material, so it only ever becomes text, never markup or links.
export function AnswerText({
  text,
  own = [],
  mark = [],
}: {
  text: string
  own?: string[]
  mark?: string[]
}) {
  const names = [...own, ...mark].filter((name) => name.trim())
  const found = names.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])(${names.map(escaped).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
    : null
  const marked = (part: string) =>
    found
      ? part.split(found).map((piece, i) =>
          i % 2 ? (
            <mark
              key={i}
              className={own.some((name) => name.toLowerCase() === piece.toLowerCase()) ? 'own' : ''}
            >
              {piece}
            </mark>
          ) : (
            <Fragment key={i}>{piece}</Fragment>
          ),
        )
      : part
  const rich = (value: string) =>
    value
      .split(/\*\*(.+?)\*\*/gu)
      .map((part, i) =>
        i % 2 ? (
          <strong key={i}>{marked(part)}</strong>
        ) : (
          <Fragment key={i}>{marked(part.replace(/(^|[^*])\*([^*]+)\*(?!\*)/gu, '$1$2'))}</Fragment>
        ),
      )
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^\|?[-| :]+\|?$/u.test(line))
  return (
    <div className="tl-text">
      {lines.map((line, i) => {
        if (/^#+\s/u.test(line))
          return <h3 key={i}>{marked(line.replace(/^#+\s+/u, '').replaceAll('**', ''))}</h3>
        if (/^[-*•]\s/u.test(line))
          return (
            <p key={i} className="item">
              {rich(line.slice(2))}
            </p>
          )
        if (line.startsWith('|'))
          return (
            <p key={i} className="item">
              {rich(
                line
                  .split('|')
                  .map((cell) => cell.trim())
                  .filter(Boolean)
                  .join(', '),
              )}
            </p>
          )
        return <p key={i}>{rich(line)}</p>
      })}
    </div>
  )
}

export function Sites({ names, own }: { names: string[]; own?: string | null }) {
  return (
    <ul className="tl-sites">
      {names.map((name) => (
        <li key={name} className={name === own ? 'own' : ''}>
          <Dot name={name} own={name === own} />
          <bdi>{name}</bdi>
        </li>
      ))}
    </ul>
  )
}
