import { useRef, useState, type ReactNode } from 'react'
import { Button, Field, Icon, State } from '@crawlfoundry/ui'
import { BackToList } from './backlinks-duo.tsx'
import { Two } from './admin-parts.tsx'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import type { DocsPage } from './docs-links.ts'
import { ProblemReference } from './evidence.tsx'
import type { Label } from './messages.ts'
import { refused } from './payment-board.ts'
import { CopyButton } from './program-copy.tsx'
import { GuideLink } from './server-command.tsx'

// ---------- Selling ----------
type Selling = {
  cloud: boolean
  board: { attention: { welcome: { available: boolean }; connectLimitCents: number | null } } | undefined
}
// Whether this installation sells at all. An own server only pays its providers itself.
export const sells = ({ cloud, board }: Selling) =>
  cloud ||
  !!board?.attention.welcome.available ||
  (board !== undefined && board.attention.connectLimitCents !== null)

// ---------- States ----------
// A part that could not be read says what that means and offers another try.
export function Broken({
  title,
  text,
  query,
}: {
  title: Label
  text: Label
  query: { error: unknown; isFetching: boolean; refetch: () => Promise<unknown> }
}) {
  const { t } = useSessionPage()
  return (
    <State
      kind="error"
      title={t(title)}
      description={
        <>
          {t(text)} <ProblemReference error={query.error} />
        </>
      }
      action={
        <Button
          icon="refresh"
          disabled={query.isFetching}
          onClick={() => {
            query.refetch().catch(() => undefined)
          }}
        >
          {t('retry')}
        </Button>
      }
    />
  )
}
export function Calm({ top, sub }: { top: string; sub: string }) {
  return (
    <div className="ad-calm" role="status">
      <span className="ad-mark-tone teal">
        <Icon name="done" />
      </span>
      <Two top={top} sub={sub} />
    </div>
  )
}

// ---------- Beside the list ----------
export function Pane({
  title,
  sub,
  close,
  foot,
  children,
}: {
  title: string
  sub?: ReactNode
  close: () => void
  foot?: ReactNode
  children: ReactNode
}) {
  const { t } = useSessionPage()
  return (
    <aside className="ln-side ob-pane" aria-label={title}>
      <header className="ln-side-head">
        <BackToList close={close} />
        <div className="ln-side-name">
          <h2>{title}</h2>
          {sub && <p className="sub">{sub}</p>}
        </div>
        <Button
          variant="ghost"
          icon="close"
          className="icon-only ln-shut"
          aria-label={t('close')}
          title={t('close')}
          onClick={close}
        />
      </header>
      <div className="ob-body">{children}</div>
      {foot && <footer className="ob-foot">{foot}</footer>}
    </aside>
  )
}
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  )
}
// A word that explains itself on hover and focus.
export function Hint({ text, help }: { text: ReactNode; help: string }) {
  return (
    <span className="ob-hint" title={help}>
      {text}
    </span>
  )
}
export type Fact = { name: string; value: ReactNode; hint?: string | undefined }
export function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className="ad-prices">
      {facts.map(({ name, value, hint }) => (
        <div key={name}>
          <dt>{hint ? <Hint text={name} help={hint} /> : name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
// A command that reads a file from the server. The published image cannot see it.
export function ServerLine({ line, guide }: { line: string | undefined; guide: DocsPage }) {
  const { t } = useSessionPage()
  const text = line && 'node dist/cf.mjs ' + line
  return (
    <div className="stack compact sy-command">
      {text && (
        <span className="va-give">
          {/* An option never breaks after its dashes. */}
          <code title={text}>
            {text.split(' ').map((part, index) => (
              <span key={index}>{part + ' '}</span>
            ))}
          </code>
          <CopyButton text={text} about={t('syCommandStep')} t={t} />
        </span>
      )}
      <GuideLink page={guide} />
    </div>
  )
}

// ---------- Fields ----------
// A reason in the own words, with the usual ones to pick.
export function Reason({
  value,
  change,
  placeholder,
  picks,
}: {
  value: string
  change: (value: string) => void
  placeholder: string
  picks: readonly string[]
}) {
  const { t } = useSessionPage()
  return (
    <div className="ob-reason">
      <Field
        type="text"
        label={t('adReason')}
        placeholder={placeholder}
        value={value}
        change={change}
        maxLength={500}
        autoComplete="off"
      />
      <Picks options={picks} value={value} change={change} label={t('obSuggestions')} />
    </div>
  )
}
export function Picks({
  options,
  value,
  change,
  label,
}: {
  options: readonly string[]
  value: string
  change: (value: string) => void
  label: string
}) {
  return (
    <div className="ob-picks" role="group" aria-label={label}>
      {options.map((option) => (
        <Button
          key={option}
          className={value === option ? 'active' : ''}
          aria-pressed={value === option}
          onClick={() => change(option)}
        >
          {option}
        </Button>
      ))}
    </div>
  )
}

// ---------- Decisions ----------
// One request at a time. A refusal stays beside its buttons until the next try.
export function useDecision(done: () => void) {
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Label>()
  const decide = (request: () => Promise<unknown>) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setFailure(undefined)
    request()
      .then(done)
      .catch((error: unknown) => setFailure(refused(error) ?? errorLabel(error)))
      .finally(() => {
        running.current = false
        setBusy(false)
      })
  }
  return { busy, failure, decide }
}
export function Failure({ label }: { label: Label | undefined }) {
  const { t } = useSessionPage()
  return (
    label && (
      <p role="alert" className="feature-error">
        {t(label)}
      </p>
    )
  )
}
