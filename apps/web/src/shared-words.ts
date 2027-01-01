import type { SharedWords } from '@crawlfoundry/ui'
import type { Translate } from './messages.ts'

// What the shared components say in the language of the page.
export const sharedWords = (t: Translate): SharedWords => ({
  more: t('more'),
  tools: t('moreTools'),
  path: t('path'),
  above: t('pathAbove'),
  back: (place: string) => t('pathBack', { place }),
  discard: {
    title: t('dlDiscard'),
    text: t('dlDiscardText'),
    stay: t('dlStay'),
    leave: t('dlLeave'),
  },
  steps: {
    back: t('back'),
    next: t('next'),
    cancel: t('cancel'),
    at: (at: number, of: number) => t('dlStep', { at, of }),
  },
})
