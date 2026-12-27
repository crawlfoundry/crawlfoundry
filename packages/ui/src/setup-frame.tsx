import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button, Icon, type SymbolName } from './primitives.tsx'
import { SetupWay, type SetupPart } from './setup-way.tsx'
import { Switch } from './switch.tsx'

type Act = { label: string; run: () => void; hint?: string }

// One question on the left, on the right the installation as it grows with every answer. Head,
// way, heading and foot keep their place on every page. The end takes the whole width.
export function SetupFrame({
  page,
  language,
  way,
  title,
  why,
  picture,
  children,
  left,
  back,
  main,
}: {
  // Changes with every page. The heading takes the focus.
  page: string
  language: ReactNode
  // Without it one page is changed on its own.
  way?: { label: string; parts: readonly SetupPart[] } | undefined
  title: string
  why: string
  // Without it the page takes the whole width.
  picture?: ReactNode
  children: ReactNode
  left?: Act | undefined
  back?: Act | undefined
  main: Act & { primary: boolean; busy?: boolean }
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [page])
  return (
    <main id="main" className="su-page operator-blue">
      <form
        className={'su ' + (picture ? 'split' : 'whole')}
        data-page={page}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (!main.busy) main.run()
        }}
      >
        <header className="su-top">
          <span className="brand-mark" aria-hidden="true" />
          <strong>Crawl Foundry</strong>
          <span className="su-lang">
            <Icon name="language" />
            {language}
          </span>
        </header>
        <div className="su-trail">{way && <SetupWay {...way} />}</div>
        {picture && (
          <div className="su-stage" aria-hidden="true">
            <div className="su-win">{picture}</div>
          </div>
        )}
        <div key={page + title} className="su-say">
          <h1 ref={heading} tabIndex={-1}>
            {title}
          </h1>
          <p>{why}</p>
        </div>
        <div key={page} className="su-do">
          {children}
        </div>
        <footer className="su-foot">
          <span>{left && <Quiet {...left} />}</span>
          {back && <Quiet {...back} />}
          <Button
            type="submit"
            variant={main.primary ? 'primary' : 'plain'}
            className="su-main"
            aria-busy={main.busy || undefined}
            disabled={main.busy}
            icon={main.busy ? 'loading' : undefined}
          >
            {main.label}
          </Button>
        </footer>
      </form>
    </main>
  )
}
function Quiet({ label, run, hint }: Act) {
  return (
    <Button variant="ghost" className="su-quiet" title={hint} onClick={run}>
      {label}
    </Button>
  )
}

export function SetupForm({ children }: { children: ReactNode }) {
  return <div className="su-form">{children}</div>
}
export function SetupField({
  label,
  value,
  change,
  type = 'text',
  mode,
  placeholder,
  complete,
  code = false,
  note,
  wrong = false,
  end,
  limit,
}: {
  label: string
  value: string
  change: (value: string) => void
  type?: 'text' | 'password' | 'email' | 'url'
  mode?: 'email' | 'url'
  placeholder?: string
  complete?: string
  // A code is compared character by character.
  code?: boolean
  // Takes its line even while it is empty, so nothing moves when it appears.
  note?: string | undefined
  wrong?: boolean
  end?: { label: string; run: () => void } | undefined
  limit?: number
}) {
  const id = useId()
  return (
    <div className={'su-field' + (wrong ? ' wrong' : '')}>
      <label htmlFor={id}>{label}</label>
      <span className="su-put">
        <input
          id={id}
          className={code ? 'code' : undefined}
          type={type}
          inputMode={mode}
          value={value}
          placeholder={placeholder}
          autoComplete={complete ?? 'off'}
          autoCapitalize={type === 'text' && !code ? undefined : 'off'}
          spellCheck={false}
          maxLength={limit}
          aria-invalid={wrong || undefined}
          aria-describedby={note ? id + '-note' : undefined}
          onChange={(event) => change(event.target.value)}
        />
        {end && (
          <Button className="su-in" onClick={end.run}>
            {end.label}
          </Button>
        )}
      </span>
      {note !== undefined && (
        <small id={id + '-note'} className="su-note" role={wrong && note ? 'alert' : undefined}>
          {wrong && note && <Icon name="error" />}
          <span>{note}</span>
        </small>
      )}
    </div>
  )
}
// A question with two short answers beside it.
export function SetupSplit({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="su-ask">
      <span>{label}</span>
      {children}
    </div>
  )
}
export function SetupAgain({
  label,
  wrong,
  children,
}: {
  label: string
  wrong: boolean
  children: ReactNode
}) {
  return (
    <div className={'su-again' + (wrong ? ' wrong' : '')}>
      <span>{label}</span>
      {children}
    </div>
  )
}
export function SetupHint({ icon, wait, text }: { icon: SymbolName; wait?: boolean; text: ReactNode }) {
  return (
    <p className={'su-hint' + (wait ? ' wait' : '')} role="status">
      <Icon name={icon} />
      <span>{text}</span>
    </p>
  )
}

export type SetupChoice<T extends string> = {
  value: T
  icon: SymbolName
  title: string
  text: string
}
export function SetupChoices<T extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string
  value: T
  options: readonly SetupChoice<T>[]
  change: (value: T) => void
}) {
  const name = useId()
  return (
    <div className="su-picks" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} className="su-pick">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => change(option.value)}
          />
          <span className="su-pick-mark">
            <Icon name={option.icon} />
          </span>
          <span className="su-pick-text">
            <strong>{option.title}</strong>
            <small>{option.text}</small>
          </span>
          <i className="su-dot" />
        </label>
      ))}
    </div>
  )
}

export type SetupModuleGroup<T extends string> = {
  label: string
  items: { id: T; icon: SymbolName; label: string; hint: string; on: boolean }[]
}
export function SetupModules<T extends string>({
  groups,
  toggle,
}: {
  groups: readonly SetupModuleGroup<T>[]
  toggle: (id: T) => void
}) {
  const id = useId()
  return (
    <div className="su-mods">
      {groups.map((group) => (
        <section key={group.label}>
          <h2>{group.label}</h2>
          <div>
            {group.items.map((item) => (
              <label
                key={item.id}
                className={'su-mod' + (item.on ? ' on' : '')}
                htmlFor={id + item.id}
                title={item.hint}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
                <Switch id={id + item.id} on={item.on} change={() => toggle(item.id)} />
              </label>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

export type SetupService = {
  id: string
  state: 'ok' | 'bad' | 'off' | 'wait'
  title: string
  text: string
  end?: ReactNode
}
const lamps = { ok: 'check', bad: 'error', off: 'pause', wait: 'clock' } as const
export function SetupServices({ rows, busy }: { rows: readonly SetupService[]; busy: boolean }) {
  return (
    <ul className="su-serve" aria-busy={busy}>
      {rows.map((row) => (
        <li key={row.id} className={row.state}>
          <span className="su-mini" aria-hidden="true">
            <Icon name={busy && row.state === 'bad' ? 'loading' : lamps[row.state]} />
          </span>
          <div>
            <strong>{row.title}</strong>
            <small>{row.text}</small>
          </div>
          {row.end}
        </li>
      ))}
    </ul>
  )
}
