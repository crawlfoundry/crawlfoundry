import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { Button, GuideCopy, Icon } from '@crawlfoundry/ui'
import { useWords } from './context.ts'
import type { Locale } from './messages.ts'
import { copyText } from './program-copy.tsx'

// A sentence of the catalogs with marks: *words of the provider* stand out, [name] is replaced
// and [name|words] becomes what the slot makes of the words, such as a link.
export type Slots = Record<string, ReactNode | ((words: string) => ReactNode)>
export function say(text: string, slots: Slots = {}): ReactNode {
  return text.split(/(\*[^*]+\*|\[[^\]]+\])/).map((part, index) => {
    if (part.startsWith('*') && part.length > 1) return <b key={index}>{part.slice(1, -1)}</b>
    if (!part.startsWith('[')) return part
    const [name = '', words = ''] = part.slice(1, -1).split('|')
    const slot = slots[name]
    return <Fragment key={index}>{typeof slot === 'function' ? slot(words) : slot}</Fragment>
  })
}

// Leads to a page of the provider from inside a sentence.
export const goTo = (href: string) => (words: string) => (
  <a className="guide-link-to" href={href} target="_blank" rel="noreferrer">
    {words}
    <Icon name="external" />
  </a>
)
// Does something in this window from inside a sentence.
export const press = (run: () => void) => (words: string) => (
  <Button variant="link" onClick={run}>
    {words}
  </Button>
)

// Shows a value and copies it with one click.
export function Give({ value, words }: { value: string; words?: string }) {
  const { t } = useWords()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <GuideCopy
      value={value}
      words={words}
      label={t('gdCopy', { name: words ?? value })}
      title={t(copied ? 'copied' : 'pcCopy')}
      copied={copied}
      copy={() => {
        copyText(value).then(setCopied, () => undefined)
      }}
    />
  )
}

// The day of the last check. The hour helps nobody in an overview.
export const onDay = (at: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
