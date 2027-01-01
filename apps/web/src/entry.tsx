import './entry.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Brand, Button, Field, Panel } from '@crawlfoundry/ui'
import type { Shell } from './context.ts'
import { EntryLanguage } from './appearance.tsx'
import { Showcase } from './showcase.tsx'

// Every page before the app. `news` puts the area for news beside the card.
export function EntryPage({
  shell,
  title,
  news,
  home,
  foot,
  children,
}: {
  shell: Shell
  title?: string
  news?: 'cloud' | 'selfhost' | undefined
  home?: () => void
  foot?: ReactNode
  children: ReactNode
}) {
  useEffect(() => {
    if (title) document.title = title + ' · Crawl Foundry'
  }, [title])
  const card = (
    <>
      <div className="entry-controls">
        <EntryLanguage {...shell} />
      </div>
      <div className="entry-wrap">
        <Brand {...(home ? { home } : {})} />
        <Panel className="login">{children}</Panel>
        {foot && <div className="entry-foot">{foot}</div>}
      </div>
    </>
  )
  if (!news)
    return (
      <main id="main" className="entry entry-page">
        {card}
      </main>
    )
  return (
    <main id="main" className="entry-split entry-page">
      <div className="entry">{card}</div>
      <aside className="entry-side">
        <Showcase locale={shell.locale} audience={news} />
      </aside>
    </main>
  )
}

export function Steps({ t, at, of }: Pick<Shell, 't'> & { at: number; of: number }) {
  return (
    <ol className="entry-steps" aria-label={t('suStep', { at, of })}>
      {Array.from({ length: of }, (_, index) => (
        <li key={index} data-on={index < at} />
      ))}
    </ol>
  )
}

export function Head({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="entry-head">
      <h1>{title}</h1>
      {children && <p>{children}</p>}
    </div>
  )
}

// The next step replaces the last one, so the cursor moves along.
export function EntryForm({
  submit,
  focus = false,
  children,
}: {
  submit: () => void
  focus?: boolean
  children: ReactNode
}) {
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (focus) form.current?.querySelector('input')?.focus()
  }, [focus])
  return (
    <form
      ref={form}
      method="post"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      {children}
    </form>
  )
}

export function Password({
  t,
  value,
  change,
  fresh = false,
  children,
}: Pick<Shell, 't'> & {
  value: string
  change: (value: string) => void
  // A new password names its length, a known one offers the way back.
  fresh?: boolean
  children?: ReactNode
}) {
  const [seen, show] = useState(false)
  return (
    <div className="entry-password">
      <Field
        type={seen ? 'text' : 'password'}
        name="password"
        label={t('password')}
        value={value}
        change={change}
        maxLength={128}
        autoComplete={fresh ? 'new-password' : 'current-password'}
      />
      <div className="entry-hint">
        <span>{fresh && t(value.length >= 12 ? 'suLongEnough' : 'suTooShort')}</span>
        {children}
        <Button variant="link" aria-pressed={seen} onClick={() => show(!seen)}>
          {t(seen ? 'suHide' : 'suShow')}
        </Button>
      </div>
    </div>
  )
}

export function CodeField({
  label,
  value,
  change,
}: {
  label: string
  value: string
  change: (value: string) => void
}) {
  return (
    <div className="entry-code">
      <Field
        type="text"
        name="code"
        label={label}
        value={value}
        // Pasted codes often carry a space.
        change={(next) => change(next.replace(/\D/g, '').slice(0, 6))}
        maxLength={20}
        autoComplete="one-time-code"
      />
    </div>
  )
}
