import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { PurchasePayer } from '@crawlfoundry/contracts/agent/budgets'
import { Button, Icon } from '@crawlfoundry/ui'
import type { Locale, Translate } from './messages.ts'
import { ProviderWindow } from './instance-providers.tsx'
import { longest } from './program-rights.tsx'
import { Steady } from './program-sentence.tsx'

type Missing = PurchasePayer['consent']
// Programs get no bought data here before the administrator has confirmed the contract. Whoever
// connects one reads it, and the administrator confirms it in the same place. What was missing
// when the page opened keeps its line, so nothing moves with a choice or an answer.
export function useAllowing(
  shell: { t: Translate; locale: Locale },
  session: string,
  reload: () => void,
) {
  const { t } = shell
  const [open, setOpen] = useState(false)
  const text = (consent: Missing) =>
    !consent
      ? t('vaAllowed')
      : consent.mine
        ? t('vaAllowMissing')
        : t('vaAllowMissing') +
          ' ' +
          (consent.name ? t('vaAllowPerson', { name: consent.name }) : t('vaAllowAdmin'))
  return {
    line: (first: Missing, consent: Missing, buys: boolean) =>
      first && (
        <div className="va-allow" data-off={!buys || undefined} data-done={!consent || undefined}>
          <Icon name={consent ? 'warning' : 'check'} />
          <span role="status">
            <Steady spare={longest([first, consent, null].map(text))}>{text(consent)}</Steady>
          </span>
          {first.mine && (
            <Button onClick={() => setOpen(true)}>
              <Steady spare={longest([t('vaAllowOpen'), t('vaAllowChange')])}>
                {t(consent ? 'vaAllowOpen' : 'vaAllowChange')}
              </Steady>
            </Button>
          )}
        </div>
      ),
    // Beside the form of the page and never inside it: this window sends a form of its own.
    window:
      open &&
      createPortal(
        <ProviderWindow
          {...shell}
          kind="dataforseo"
          session={session}
          at="programs"
          close={() => {
            setOpen(false)
            reload()
          }}
        />,
        document.body,
      ),
  }
}
