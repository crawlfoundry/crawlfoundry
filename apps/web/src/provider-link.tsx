import './provider-link.css'
import type { ReactNode } from 'react'
import type { ProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Label, Translate } from './messages.ts'
import {
  accessPage,
  answerAccount,
  marketAccount,
  pageWords,
  providerLinks,
  type LinkPage,
  type ProviderPages,
} from './provider-links.ts'

const outside = { variant: 'link', icon: 'external', target: '_blank', rel: 'noreferrer' } as const

// One step that only works at the provider, in a new tab.
export function ProviderLink<T extends ProviderPages>({
  t,
  to,
  page,
  words = pageWords[page],
}: {
  t: Translate
  to: T
  page: Extract<keyof T, LinkPage>
  words?: Label
}) {
  const pages: ProviderPages = to
  const href = pages[page]
  return href ? (
    <Button {...outside} href={href}>
      {t(words, { name: to.name })}
    </Button>
  ) : null
}

// A field with the link to what belongs into it, at the end of the line of its name.
export function LinkedField({ children, link }: { children: ReactNode; link: ReactNode }) {
  return (
    <div className="linked-field">
      {children}
      {link}
    </div>
  )
}

const needs = { access: 'lkCheck', account: 'lkSupplier', credits: 'lkTopUp' } as const
// Where the operator settles a refused access or an empty account. Nobody else can, and a
// purchase from the balance has no such account.
export function SupplierLink({
  supplier,
  need,
  label,
}: {
  supplier: ProviderKind
  need: keyof typeof needs
  // The words of the message this belongs to. It then looks like its other buttons.
  label?: Label
}) {
  const { t, data, linked, formerConnect } = usePage()
  const pages: ProviderPages | null = providerLinks[supplier]
  if (!pages || !data.directory?.operator || linked || formerConnect) return null
  const access = accessPage(pages)
  const credits = need === 'credits' ? pages.credits : undefined
  const href = credits ?? (access && pages[access])
  return href ? (
    <Button {...outside} {...(label && { variant: 'plain' })} href={href} title={pages.name}>
      {t(need === 'credits' && !credits ? 'lkSupplier' : (label ?? needs[need]))}
    </Button>
  ) : null
}

// The same for a data request the supplier refused. The server names it only to the operator.
export function MarketLink({ issue }: { issue: Parameters<typeof marketAccount>[0] }) {
  const account = marketAccount(issue)
  return account && <SupplierLink {...account} />
}

// The same for assistants that did not answer. Several accounts at once are named in the settings.
export function AnswerLink({ providers, reason }: Parameters<typeof answerAccount>[0]) {
  const account = answerAccount({ providers, reason })
  return account && <SupplierLink {...account} />
}
