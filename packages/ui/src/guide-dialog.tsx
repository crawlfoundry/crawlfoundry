import { useEffect, useRef, type ComponentPropsWithRef, type ReactNode } from 'react'
import { DialogFrame } from './dialog.tsx'
import { Button, Icon, type SymbolName } from './primitives.tsx'
import { useSharedWords } from './words.ts'

// A guided setup: small pages on the left, on the right where to find it at the provider. The
// window keeps its size and place on every page and knows no provider.
export type GuideTone = 'operator' | 'website'
export type GuideTrailStep = { id: string; label: string; pages: number; done: boolean }
export type GuideButton = {
  label: ReactNode
  run?: () => void
  href?: string | undefined
  disabled?: boolean
  busy?: boolean
  // Exactly one coloured button stands in the window, always the next thing to do.
  primary?: boolean
}

export function GuideDialog({
  name,
  title,
  why,
  view,
  tone,
  steps,
  at,
  jump,
  picture,
  list = false,
  children,
  below,
  left,
  back,
  main,
  entered,
  close,
  closeLabel,
}: {
  // The small line on top, such as "Set up Polar".
  name: string
  title: string
  why: ReactNode
  // Changes with every page. The heading takes the focus and the marked spots light up once.
  view: string
  tone: GuideTone
  // Without steps the window only shows what applies.
  steps?: readonly GuideTrailStep[] | undefined
  // Missing once every step is done.
  at?: { step: number; page: number } | undefined
  jump?: ((step: number) => void) | undefined
  picture: ReactNode
  // The right side is a list to choose from instead of a picture.
  list?: boolean
  children: ReactNode
  // What belongs to the list. On a phone it stands below it.
  below?: ReactNode
  left?: ReactNode
  back?: GuideButton | undefined
  main: GuideButton
  // Something is entered that nobody has stored yet.
  entered: boolean
  close: () => void
  closeLabel: string
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [view])
  const stage = (
    <div key={view} className="guide-stage">
      {picture}
    </div>
  )
  return (
    <DialogFrame
      className={'guide' + (tone === 'operator' ? ' operator-blue' : '')}
      close={close}
      closeLabel={closeLabel}
      entered={entered}
      dismissible
    >
      {(leave, id, returnToPage) => (
        <div className="guide-view" data-list={list}>
          <p className="guide-top">{name}</p>
          <Trail steps={steps} at={at} jump={jump} />
          <header className="guide-say">
            {returnToPage}
            <h2 id={id} ref={heading} tabIndex={-1}>
              {title}
            </h2>
            <p>{why}</p>
          </header>
          <div className="guide-do">{children}</div>
          {list && stage}
          {below && <div className="guide-below">{below}</div>}
          <footer className="guide-foot">
            <span className="guide-left">{left}</span>
            {back && <GuideQuiet {...back} />}
            <MainButton {...main} />
          </footer>
          {!list && stage}
          <Button
            variant="ghost"
            icon="close"
            className="guide-close"
            aria-label={closeLabel}
            onClick={leave}
          />
        </div>
      )}
    </DialogFrame>
  )
}

// One bar per big step. The current one is divided into its pages.
function Trail({
  steps = [],
  at,
  jump,
}: {
  steps?: readonly GuideTrailStep[] | undefined
  at?: { step: number; page: number } | undefined
  jump?: ((step: number) => void) | undefined
}) {
  const words = useSharedWords()?.steps
  if (!steps.length) return <div className="guide-way" />
  return (
    <ol className="guide-way" aria-label={at && words?.at(at.step + 1, steps.length)}>
      {steps.map(({ id, label, pages, done }, index) => {
        const now = index === at?.step
        // Whatever lies behind has been passed, also a choice that is stored with the last page.
        const passed = done || (at !== undefined && index < at.step)
        const inner = (
          <>
            <span className="guide-bars" aria-hidden="true">
              {now ? (
                Array.from({ length: pages }, (_, page) => (
                  <i
                    key={page}
                    className={page < at.page ? 'full' : page === at.page ? 'now' : undefined}
                  />
                ))
              ) : (
                <i className={passed ? 'full' : undefined} />
              )}
            </span>
            <span className="guide-name">{label}</span>
          </>
        )
        return (
          <li key={id} aria-current={now ? 'step' : undefined}>
            {passed && !now && at && jump ? (
              // On a phone only the current name is shown.
              <button type="button" aria-label={label} onClick={() => jump(index)}>
                {inner}
              </button>
            ) : (
              <div>{inner}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

export function GuideQuiet({
  label,
  about,
  run,
  href,
  disabled,
}: Pick<GuideButton, 'label' | 'run' | 'href' | 'disabled'> & {
  // Names the button where several of them say the same.
  about?: string
}) {
  return (
    <Button
      variant="ghost"
      className="guide-quiet"
      aria-label={about}
      href={href}
      disabled={disabled}
      onClick={run}
    >
      {label}
    </Button>
  )
}
function MainButton({ label, run, href, disabled = false, busy = false, primary = false }: GuideButton) {
  return (
    <Button
      variant={primary ? 'primary' : 'plain'}
      className="guide-main"
      icon={busy ? 'loading' : undefined}
      href={href}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={run}
    >
      {label}
    </Button>
  )
}

// At most three instructions. Their numbers go on over the pages of a step and stand in the picture too.
export function GuideTodo({
  from = 1,
  items,
}: {
  from?: number
  items: readonly { content: ReactNode; button?: boolean }[]
}) {
  return (
    <ol className="guide-todo" start={from}>
      {items.map(({ content, button }, index) => (
        <li key={index} data-step={from + index} className={button ? 'with-button' : undefined}>
          <i aria-hidden="true">{from + index}</i>
          <div>{content}</div>
        </li>
      ))}
    </ol>
  )
}

// The way to a page of the provider, in a new tab.
export function GuideOpen({
  label,
  href,
  opened,
  primary,
  open,
}: {
  label: string
  href: string
  opened: boolean
  primary: boolean
  open: () => void
}) {
  return (
    <a
      className={'btn guide-go ' + (primary ? 'primary' : 'plain')}
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={open}
      // The middle button opens a tab as well.
      onAuxClick={open}
    >
      {label}
      <Icon name={opened ? 'check' : 'external'} />
    </a>
  )
}

export type GuideState = 'open' | 'busy' | 'ok' | 'bad' | 'late'
const signs = { busy: 'loading', ok: 'check', bad: 'close', late: 'clock' } as const
function Sign({ state }: { state: GuideState }) {
  return state === 'open' ? null : (
    <span className={'guide-sign ' + state} aria-hidden="true">
      <Icon name={signs[state]} />
    </span>
  )
}

// A value and its button in one frame. The result always has its place below, so nothing jumps.
export function GuideFields({
  children,
  pair = false,
}: {
  children: ReactNode
  // Two short values share a line.
  pair?: boolean
}) {
  return <div className={'guide-fields' + (pair ? ' pair' : '')}>{children}</div>
}
export function GuideField({
  label,
  named = false,
  state = 'open',
  action,
  children,
}: {
  label: string
  // The name stands above the field instead of inside it.
  named?: boolean
  state?: GuideState
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <label className={'guide-field ' + state + (named ? ' named' : '')}>
      <span className={named ? undefined : 'sr'}>{label}</span>
      <span className="guide-put">
        {children}
        {action ?? <Sign state={state} />}
      </span>
    </label>
  )
}
// The value itself. A hidden one shows its end while and after it is checked.
export function GuideEntry({
  mask,
  ...input
}: ComponentPropsWithRef<'input'> & {
  mask?: string | undefined
}) {
  return (
    <>
      <input autoComplete="off" spellCheck={false} {...input} />
      {mask && (
        <span className="guide-mask" aria-hidden="true">
          {mask}
        </span>
      )}
    </>
  )
}
const results = { open: undefined, busy: 'loading', ok: 'done', bad: 'error', late: 'clock' } as const
export function GuideResult({ state, children }: { state: GuideState; children: ReactNode }) {
  const icon: SymbolName | undefined = results[state]
  return (
    <p className={'guide-result ' + state} role="status">
      {icon && <Icon name={icon} />}
      <span>{children}</span>
    </p>
  )
}

// Shows a value and copies it with one click. With `words` it shows these instead.
export function GuideCopy({
  value,
  words,
  label,
  title,
  copied,
  copy,
}: {
  value: string
  words?: string | undefined
  label: string
  title: string
  copied: boolean
  copy: () => void
}) {
  return (
    <button
      type="button"
      className={'guide-copy' + (words ? ' word' : '')}
      title={title}
      aria-label={label}
      onClick={copy}
    >
      <span>{words ?? value}</span>
      <Icon name={copied ? 'check' : 'copy'} />
    </button>
  )
}

export type GuideRow = { id: string; icon: SymbolName; title: string; text: string; state: GuideState }
// What we create at the provider ourselves, one row each.
export function GuideMake({ rows }: { rows: readonly GuideRow[] }) {
  return (
    <ul className="guide-make">
      {rows.map(({ id, icon, title, text, state }) => (
        <li key={id} className={state}>
          <span className="guide-tile" aria-hidden="true">
            <Icon name={icon} />
          </span>
          <div>
            <strong>{title}</strong>
            <small>{text}</small>
          </div>
          <Sign state={state} />
        </li>
      ))}
    </ul>
  )
}

export type GuideFact = {
  id: string
  label: string
  value: ReactNode
  state?: GuideState
  action?: ReactNode
}
// What already stands, at a glance.
export function GuideRecap({ facts }: { facts: readonly GuideFact[] }) {
  return (
    <ul className="guide-recap">
      {facts.map(({ id, label, value, state = 'ok' }) => (
        <li key={id}>
          <Sign state={state} />
          <div>
            <strong>{label}</strong>
            <small>{value}</small>
          </div>
        </li>
      ))}
    </ul>
  )
}
// What applies, with the way to change it in place.
export function GuideFacts({ facts }: { facts: readonly GuideFact[] }) {
  return (
    <ul className="guide-facts">
      {facts.map(({ id, label, value, state = 'ok', action }) => (
        <li key={id} className={state}>
          <div>
            <strong>{label}</strong>
            <span>{value}</span>
          </div>
          {action}
        </li>
      ))}
    </ul>
  )
}
