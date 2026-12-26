import { useEffect, useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { Label, Translate } from './messages.ts'

export const copyText = (text: string) =>
  // Without HTTPS a browser offers no clipboard.
  navigator.clipboard
    ? navigator.clipboard.writeText(text).then(
        () => true,
        () => false,
      )
    : Promise.resolve(false)

export function CopyButton({
  text,
  label = 'vaCopy',
  about,
  variant = 'plain',
  t,
}: {
  text: string
  label?: Label
  // What is copied, for a button that only says "Copy".
  about?: string
  variant?: 'plain' | 'primary'
  t: Translate
}) {
  const [state, setState] = useState<Label>()
  useEffect(() => {
    if (!state) return
    const timer = window.setTimeout(() => setState(undefined), 2200)
    return () => window.clearTimeout(timer)
  }, [state])
  return (
    <Button
      variant={variant}
      icon={state === 'vaCopied' ? 'check' : 'copy'}
      aria-label={about && !state ? `${t(label)}: ${about}` : undefined}
      onClick={() => {
        copyText(text)
          .then((ok) => setState(ok ? 'vaCopied' : 'vaCopyFailed'))
          .catch(() => setState('vaCopyFailed'))
      }}
    >
      <span aria-live="polite">{t(state ?? label)}</span>
    </Button>
  )
}

// One value to hand over to another program, with its instruction above it.
export function CopyLine({ what, text, t }: { what: string; text: string; t: Translate }) {
  return (
    <>
      {what}
      <span className="va-give">
        <code>{text}</code>
        <CopyButton text={text} about={what} t={t} />
      </span>
    </>
  )
}
